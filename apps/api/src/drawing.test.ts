import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { castFor, sampleEvents, samplePlayer, sampleStory, type CharacterAlignment } from "@socialstory/core";
import { draftRoutes } from "./draftRoutes.js";
import { createJobs } from "./jobs.js";
import type { DrawImage } from "./illustrate.js";
import type { Speak } from "./narration.js";

/** A data folder with the sample story and no pictures yet. */
function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), "drawing-"));
  mkdirSync(join(dataDir, "stories"), { recursive: true });
  writeFileSync(join(dataDir, "stories", "doctor.json"), JSON.stringify({ story: sampleStory }));
  return { dataDir, images: join(dataDir, "images", "doctor") };
}

/** A fake artist: each picture's bytes say what it was asked for. */
function artist() {
  const calls: Array<{ task: string; refs: number }> = [];
  const draw: DrawImage = async (task, _prompt, refs) => {
    calls.push({ task, refs: refs.length });
    return { data: Buffer.from(`${task} #${calls.length}`) };
  };
  return { draw, calls };
}

/** A fake voice: every letter takes a tenth of a second. */
const speak: Speak = async ({ text }) => {
  const characters = [...text];
  const alignment: CharacterAlignment = {
    characters,
    character_start_times_seconds: characters.map((_, i) => i / 10),
    character_end_times_seconds: characters.map((_, i) => (i + 1) / 10),
  };
  return { audio: Buffer.from(`audio of ${text.length} letters`), alignment };
};

async function settled(jobs: ReturnType<typeof createJobs>, id = "doctor") {
  for (let i = 0; i < 200 && jobs.get(id)?.running; i++) await new Promise((r) => setTimeout(r, 5));
  return jobs.get(id)!;
}

function routes(dataDir: string, extra: Partial<Parameters<typeof draftRoutes>[0]> = {}) {
  const jobs = createJobs();
  const app = draftRoutes({
    dataDir,
    jobs,
    rewrite: async () => {
      throw new Error("not used");
    },
    writer: () => async () => {
      throw new Error("not used");
    },
    ...extra,
  });
  const post = (path: string, body: unknown = {}) =>
    app.request(`/doctor/${path}`, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
  return { app, jobs, post };
}

const cast = castFor(sampleEvents.doctor!, samplePlayer);

describe("drawing in the app", () => {
  it("says so when drawing isn't available", async () => {
    const { dataDir } = setup();
    const { post } = routes(dataDir);
    const res = await post("draw-cast");
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/isn't available/);
  });

  it("won't draw pages before the people in them have portraits", async () => {
    const { dataDir } = setup();
    const { post } = routes(dataDir, { draw: artist().draw });
    const res = await post("draw-pages");
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/Draw the cast first/);
  });

  it("draws the cast, then the pages, with progress, attaching portraits to pages", async () => {
    const { dataDir, images } = setup();
    const { draw, calls } = artist();
    const { app, jobs, post } = routes(dataDir, { draw });

    const started = await post("draw-cast");
    expect(started.status).toBe(202);
    expect(((await started.json()) as { total: number }).total).toBe(cast.length);
    const castJob = await settled(jobs);
    expect(castJob.running).toBe(false);
    expect(castJob.errors).toEqual([]);
    expect(castJob.done).toBe(cast.length);
    for (const m of cast) expect(existsSync(join(images, `cast-${m.id}.png`))).toBe(true);

    // Nothing left to draw for the cast.
    expect((await post("draw-cast")).status).toBe(400);

    expect((await post("draw-pages")).status).toBe(202);
    const pageJob = await settled(jobs);
    expect(pageJob.summary).toBe(`Drew ${sampleStory.pages.length} of ${sampleStory.pages.length} pages.`);
    const pageCalls = calls.filter((c) => c.task === "page");
    expect(pageCalls).toHaveLength(sampleStory.pages.length);
    expect(pageCalls.some((c) => c.refs > 0)).toBe(true);

    // The editor sees the pictures and that they match their pages.
    const view = (await (await app.request("/doctor")).json()) as any;
    expect(Object.keys(view.pictures)).toContain("page-01.png");
    expect(view.drawnFrom["page-01.png"]).toBeTruthy();
    expect(view.canDraw).toBe(true);
  });

  it("redraws one page and keeps the old picture in history", async () => {
    const { dataDir, images } = setup();
    const { draw } = artist();
    const { jobs, post } = routes(dataDir, { draw });
    await post("draw-cast");
    await settled(jobs);
    await post("draw-pages");
    await settled(jobs);
    const before = readFileSync(join(images, "page-02.png"), "utf8");

    expect((await post("draw-pages", { pages: [1] })).status).toBe(202);
    const job = await settled(jobs);
    expect(job.total).toBe(1);
    expect(readFileSync(join(images, "page-02.png"), "utf8")).not.toBe(before);
    const history = readdirSync(join(images, "history")).filter((d) => existsSync(join(images, "history", d, "page-02.png")));
    expect(readFileSync(join(images, "history", history[0]!, "page-02.png"), "utf8")).toBe(before);
  });

  it("refuses a second job while one is running", async () => {
    const { dataDir } = setup();
    let release!: () => void;
    const slow: DrawImage = () => new Promise((r) => (release = () => r({ data: Buffer.from("x") })));
    const { post, jobs } = routes(dataDir, { draw: slow });
    expect((await post("draw-cast")).status).toBe(202);
    const second = await post("draw-cast");
    expect(second.status).toBe(409);
    // Let the slow artist finish every portrait.
    for (let i = 0; i < cast.length; i++) {
      await new Promise((r) => setTimeout(r, 5));
      release();
    }
    expect((await settled(jobs)).running).toBe(false);
  });

  it("reports a picture that failed and keeps going", async () => {
    const { dataDir } = setup();
    let n = 0;
    const flaky: DrawImage = async () => {
      if (++n === 1) throw new Error("Meta was busy");
      return { data: Buffer.from("ok") };
    };
    const { jobs, post } = routes(dataDir, { draw: flaky });
    await post("draw-cast");
    const job = await settled(jobs);
    expect(job.errors).toHaveLength(1);
    expect(job.errors[0]).toMatch(/Meta was busy/);
    expect(job.summary).toBe(`Drew ${cast.length - 1} of ${cast.length}.`);
  });
});

describe("comparing a redraw with the picture it replaced", () => {
  async function drawnStory() {
    const { dataDir, images } = setup();
    const { draw } = artist();
    const r = routes(dataDir, { draw });
    await r.post("draw-cast");
    await settled(r.jobs);
    await r.post("draw-pages");
    await settled(r.jobs);
    return { ...r, dataDir, images };
  }
  const read = (images: string, file: string) => readFileSync(join(images, file), "utf8");
  const view = async (app: Awaited<ReturnType<typeof drawnStory>>["app"]) => (await (await app.request("/doctor")).json()) as any;

  it("a first drawing has nothing to compare", async () => {
    const { app } = await drawnStory();
    expect((await view(app)).previous).toEqual({});
  });

  it("shows the old picture after a redraw, and keeps the original through several tries", async () => {
    const { app, jobs, post, images } = await drawnStory();
    const original = read(images, "page-02.png");
    await post("draw-pages", { pages: [1] });
    await settled(jobs);
    await post("draw-pages", { pages: [1] });
    await settled(jobs);
    expect(Object.keys((await view(app)).previous)).toEqual(["page-02.png"]);
    const old = await app.request("/doctor/previous/page-02.png");
    expect(old.status).toBe(200);
    expect(await old.text()).toBe(original);
  });

  it("goes back to the original picture and its fingerprint", async () => {
    const { app, jobs, post, images } = await drawnStory();
    const original = read(images, "page-02.png");
    const fingerprint = (await view(app)).drawnFrom["page-02.png"];
    await post("draw-pages", { pages: [1] });
    await settled(jobs);
    expect(read(images, "page-02.png")).not.toBe(original);
    const res = await post("pictures/page-02.png/go-back");
    expect(res.status).toBe(200);
    const after = (await res.json()) as any;
    expect(after.previous).toEqual({});
    expect(after.drawnFrom["page-02.png"]).toBe(fingerprint);
    expect(read(images, "page-02.png")).toBe(original);
    // Nothing to go back to now.
    expect((await post("pictures/page-02.png/go-back")).status).toBe(400);
  });

  it("keeps the new one, for a cast portrait too", async () => {
    const { app, jobs, post, images } = await drawnStory();
    await post("draw-cast", { members: ["player"] });
    await settled(jobs);
    const redrawn = read(images, "cast-player.png");
    expect(Object.keys((await view(app)).previous)).toEqual(["cast-player.png"]);
    expect((await post("pictures/cast-player.png/keep-new")).status).toBe(200);
    expect((await view(app)).previous).toEqual({});
    expect(read(images, "cast-player.png")).toBe(redrawn);
  });

  it("refuses files that aren't pictures", async () => {
    const { post, app } = await drawnStory();
    expect((await post("pictures/narration.json/go-back")).status).toBe(400);
    expect((await app.request("/doctor/previous/..%2Fstories%2Fdoctor.json")).status).toBe(404);
  });
});

describe("read-along in the app", () => {
  it("says so when it isn't set up", async () => {
    const { dataDir } = setup();
    const res = await routes(dataDir).post("narrate");
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/isn't set up/);
  });

  it("records every page once, with word help, and nothing the second time", async () => {
    const { dataDir } = setup();
    const explained: string[][] = [];
    const { app, jobs, post } = routes(dataDir, {
      narrator: {
        voice: "test-voice",
        speak,
        explain: async (texts) => {
          explained.push(texts);
          return texts.map(() => []);
        },
      },
    });
    expect((await post("narrate")).status).toBe(202);
    const job = await settled(jobs);
    expect(job.errors).toEqual([]);
    expect(job.summary).toMatch(new RegExp(`^Recorded ${sampleStory.pages.length} pages`));
    expect(explained[0]).toHaveLength(sampleStory.pages.length);

    const view = (await (await app.request("/doctor")).json()) as any;
    expect(view.narration).toEqual({ recorded: sampleStory.pages.length, pages: sampleStory.pages.length });
    expect((await post("narrate")).status).toBe(400); // already recorded
  });
});
