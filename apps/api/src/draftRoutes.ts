import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { Hono } from "hono";
import { castFor, castOnPage, validateStory } from "@socialstory/core";
import { DATA_DIR, imagesDir } from "./paths.js";
import { draftContext, keepPicture, listDrafts, loadDraft, loadStory, rewritePage, saveDraft, type RewritePage } from "./drafts.js";
import { publishKit } from "./kits.js";
import { shrinkKitImages } from "./kitImages.js";
import { writeStory, type GenerateDraft } from "./storyWriter.js";
import {
  castFile,
  castToDraw,
  drawCast,
  drawPages,
  keepNewPicture,
  pagesToDraw,
  previousPictureFile,
  restorePreviousPicture,
  type DrawImage,
} from "./illustrate.js";
import { createJobs, JobBusy, type Jobs } from "./jobs.js";
import { narrationStatus, recordNarration, type ExplainWords, type Speak } from "./narration.js";

/**
 * The user app's editing routes. `rewrite` is passed in so tests run
 * without a Meta key.
 */
export function draftRoutes(options: {
  rewrite: RewritePage;
  /** Story writer for "Write it again" (care=false) and "Take more care" (care=true). */
  writer: (care: boolean) => GenerateDraft;
  /** Draws one picture (Muse Image). Without it, the drawing buttons say drawing isn't available. */
  draw?: DrawImage;
  /** Records the read-along. Without it (no ElevenLabs key), the app says read-along isn't set up. */
  narrator?: { voice: string; speak: Speak; explain: ExplainWords };
  jobs?: Jobs;
  dataDir?: string;
}) {
  const dataDir = options.dataDir ?? DATA_DIR;
  const jobs = options.jobs ?? createJobs();
  const routes = new Hono();

  routes.onError((err, c) => {
    if (err instanceof JobBusy) return c.json({ error: err.message }, 409);
    throw err;
  });

  routes.get("/", (c) => c.json(listDrafts(dataDir)));

  /** The editor's view of a story: the draft plus read-along status and what this server can do. */
  const view = (id: string) => {
    const draft = loadDraft(id, dataDir);
    return draft && { ...draft, narration: narrationStatus(id, dataDir), canDraw: !!options.draw, canNarrate: !!options.narrator };
  };

  routes.get("/:id", (c) => {
    const draft = view(c.req.param("id"));
    return draft ? c.json(draft) : c.json({ error: "No story with that id" }, 404);
  });

  /** The picture a redraw replaced, while the user compares them. */
  routes.get("/:id/previous/:file", (c) => {
    const path = previousPictureFile(c.req.param("id"), c.req.param("file"), dataDir);
    if (!path) return c.json({ error: "Not found" }, 404);
    return c.body(readFileSync(path), 200, { "Content-Type": "image/png", "Cache-Control": "no-cache" });
  });

  /** After a redraw: keep the new picture, or go back to the old one. */
  routes.post("/:id/pictures/:file/:choice{keep-new|go-back}", (c) => {
    const id = c.req.param("id");
    if (jobs.get(id)?.running) return c.json({ error: "Please wait until the drawing finishes." }, 409);
    try {
      if (c.req.param("choice") === "keep-new") keepNewPicture(id, c.req.param("file"), dataDir);
      else restorePreviousPicture(id, c.req.param("file"), dataDir);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
    return c.json(view(id));
  });

  /** How the story's current drawing or recording job is going (null when there's none). */
  routes.get("/:id/job", (c) => c.json(jobs.get(c.req.param("id")) ?? null));

  /**
   * Draws reference portraits. `members` lists cast ids to draw (or redraw);
   * without it, everyone who has no portrait yet.
   */
  routes.post("/:id/draw-cast", async (c) => {
    const id = c.req.param("id");
    if (!options.draw) return c.json({ error: "Drawing isn't available on this server." }, 400);
    if (!loadStory(id, dataDir)) return c.json({ error: "No story with that id" }, 404);
    const { members } = (await c.req.json().catch(() => ({}))) as { members?: unknown };
    const only = Array.isArray(members) ? members.filter((m): m is string => typeof m === "string") : undefined;
    const todo = castToDraw(id, only, dataDir);
    if (!todo.length) return c.json({ error: "Everyone already has a portrait." }, 400);
    const draw = options.draw;
    const job = jobs.start(id, "cast", todo.length, "Drawing", async (j) => {
      const result = await drawCast(id, todo.map((m) => m.id), draw, j.step, dataDir);
      for (const f of result.failed) j.fail(`Couldn't draw ${f.label}: ${f.error}`);
      return `Drew ${result.drawn.length} of ${todo.length}.`;
    });
    return c.json(job, 202);
  });

  /**
   * Draws pages. `pages` lists 0-based page numbers to draw (or redraw);
   * without it, every page with no picture yet. Everyone in those pictures
   * needs a portrait first, so they look the same on every page.
   */
  routes.post("/:id/draw-pages", async (c) => {
    const id = c.req.param("id");
    if (!options.draw) return c.json({ error: "Drawing isn't available on this server." }, 400);
    const story = loadStory(id, dataDir);
    const ctx = draftContext(id, dataDir);
    if (!story || !ctx) return c.json({ error: "No story with that id" }, 404);
    const { pages } = (await c.req.json().catch(() => ({}))) as { pages?: unknown };
    const only = Array.isArray(pages) ? pages.filter((n): n is number => Number.isInteger(n)) : undefined;
    const todo = pagesToDraw(id, only, dataDir);
    if (!todo.length) return c.json({ error: "Every page already has a picture." }, 400);
    const cast = castFor(ctx.event, ctx.player);
    const dir = imagesDir(id, dataDir);
    const missing = new Set(
      todo.flatMap((i) => castOnPage(story.pages[i]!, cast)).filter((m) => !existsSync(resolve(dir, castFile(m.id)))).map((m) => m.name),
    );
    if (missing.size) {
      return c.json({ error: `Draw the cast first: ${[...missing].join(", ")} ${missing.size === 1 ? "has" : "have"} no portrait yet.` }, 400);
    }
    const draw = options.draw;
    const job = jobs.start(id, "pages", todo.length, "Drawing", async (j) => {
      const result = await drawPages(id, todo, draw, j.step, dataDir);
      for (const f of result.failed) j.fail(`Couldn't draw ${f.label}: ${f.error}`);
      return `Drew ${result.drawn.length} of ${todo.length} page${todo.length === 1 ? "" : "s"}.`;
    });
    return c.json(job, 202);
  });

  /** Records the read-along: pages whose words changed since the last recording, or all with `redo`. */
  routes.post("/:id/narrate", async (c) => {
    const id = c.req.param("id");
    if (!options.narrator) return c.json({ error: "Read-along recording isn't set up on this server." }, 400);
    if (!loadStory(id, dataDir)) return c.json({ error: "No story with that id" }, 404);
    const { redo } = (await c.req.json().catch(() => ({}))) as { redo?: boolean };
    const status = narrationStatus(id, dataDir)!;
    const total = redo ? status.pages : status.pages - status.recorded;
    if (!total) return c.json({ error: "Every page is already recorded." }, 400);
    const narrator = options.narrator;
    const job = jobs.start(id, "narration", total + 1, "Recording", async (j) => {
      const result = await recordNarration(id, { ...narrator, redo: !!redo, onStep: j.step }, dataDir);
      if (result.helpError) j.fail(`The pages are recorded, but word help failed: ${result.helpError}`);
      return `Recorded ${result.recorded.length} page${result.recorded.length === 1 ? "" : "s"}; ${result.helpCount} word${result.helpCount === 1 ? "" : "s"} explained.`;
    });
    return c.json(job, 202);
  });

  routes.get("/:id/images/:file", (c) => {
    const id = c.req.param("id");
    const file = c.req.param("file");
    if (!draftContext(id, dataDir) || !/^(page-\d{2}|cast-[a-z0-9-]+)\.png$/.test(file)) return c.json({ error: "Not found" }, 404);
    const path = resolve(imagesDir(id, dataDir), file);
    if (!existsSync(path)) return c.json({ error: "Not found" }, 404);
    return c.body(readFileSync(path), 200, { "Content-Type": "image/png", "Cache-Control": "no-cache" });
  });

  routes.put("/:id", async (c) => {
    const body = await c.req.json();
    try {
      saveDraft(c.req.param("id"), body, dataDir);
      return c.json(loadDraft(c.req.param("id"), dataDir));
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  routes.post("/:id/pages/:n/keep", (c) => {
    try {
      keepPicture(c.req.param("id"), Number(c.req.param("n")), dataDir);
      return c.json(loadDraft(c.req.param("id"), dataDir));
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  routes.post("/:id/pages/:n/rewrite", async (c) => {
    const body = (await c.req.json()) as { story: unknown; note?: string };
    const page = await rewritePage(
      c.req.param("id"),
      { story: body.story, pageIndex: Number(c.req.param("n")), note: body.note },
      options.rewrite,
    );
    return c.json(page);
  });

  /**
   * "Write it again" / "Take more care": a whole new story. The old one goes
   * to history. Pictures stay on their page numbers and get flagged where
   * the new picture descriptions differ, so the user decides what to redraw.
   */
  routes.post("/:id/regenerate", async (c) => {
    const id = c.req.param("id");
    const ctx = draftContext(id, dataDir);
    const old = loadStory(id, dataDir);
    if (!ctx || !old) return c.json({ error: "No story with that id" }, 404);
    const { care } = (await c.req.json().catch(() => ({}))) as { care?: boolean };
    const result = await writeStory(ctx.event, ctx.player, options.writer(!!care));
    saveDraft(id, { story: result.story, origins: result.story.pages.map((_, i) => (i < old.pages.length ? i : null)) }, dataDir);
    return c.json(loadDraft(id, dataDir));
  });

  /** Publishes the saved story. The checker warns but never blocks: the user decides. */
  routes.post("/:id/publish", async (c) => {
    const id = c.req.param("id");
    const ctx = draftContext(id, dataDir);
    const story = loadStory(id, dataDir);
    if (!ctx || !story) return c.json({ error: "No story with that id" }, 404);
    const check = validateStory(story, { cast: castFor(ctx.event, ctx.player), readingLevel: ctx.player.readingLevel });
    const { kit, warnings } = publishKit({ id, event: ctx.event, player: ctx.player, story }, dataDir);
    await shrinkKitImages(id, dataDir); // small pictures, so pages turn without waiting
    return c.json({
      publishedAt: kit.publishedAt,
      warnings: [...check.issues.map((i) => ({ page: i.page, message: i.message })), ...warnings],
    });
  });

  return routes;
}
