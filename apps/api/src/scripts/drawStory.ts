/**
 * `pnpm draw-story [event] [--new-cast] [--pages 1,3]` from the repo root.
 *
 * Illustrates a story written by `pnpm write-story <event>`:
 *   1. Draws a reference portrait of each cast member (the "cast sheet").
 *   2. Draws each page, attaching the portraits of whoever is in it.
 *   3. Builds a contact sheet (index.html) to judge consistency by eye.
 *
 * Output: apps/api/.data/images/<event>/ (git-ignored).
 * Cast portraits are reused between runs to save money; pass --new-cast
 * to redraw them. --pages redraws only the listed page numbers.
 *
 * Photos: if a cast member's photo `src` points to a file (absolute, or
 * relative to apps/api/.data/photos/), its portrait is drawn from it.
 * After adding a photo, redraw portraits with --new-cast.
 *
 * History: an image that gets replaced is moved to history/<date-time>/
 * first, so the main folder always shows only the latest run.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { IMAGE_PRICE, Story, castFor, castOnPage, formatDollars, placeForPage, validateStory } from "@socialstory/core";
import { generateImage } from "../images.js";
import { archiveExtraPages, castFile, castToDraw, drawCast, drawPages, type DrawImage } from "../illustrate.js";
import { pageFile } from "../kits.js";
import { DATA_DIR } from "../paths.js";
import { pickEvent, pickPlayer } from "./report.js";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    "new-cast": { type: "boolean", default: false },
    pages: { type: "string" },
  },
});

const name = positionals[0] ?? "doctor";
const event = pickEvent(name);
const storyFile = resolve(DATA_DIR, "stories", `${name}.json`);
const outDir = resolve(DATA_DIR, "images", name);

// ---- Load the story -------------------------------------------------------

if (!existsSync(storyFile)) {
  console.error(`\nNo story found for "${name}". Run this first:  pnpm write-story ${name}\n`);
  process.exit(1);
}
const saved = JSON.parse(readFileSync(storyFile, "utf8"));
const rawPages: unknown[] = saved?.story?.pages ?? [];
if (!rawPages.every((p) => typeof p === "object" && p !== null && "inPicture" in p)) {
  console.error(
    `\nThe saved "${name}" story was written before pages listed who's in each picture.` +
      `\nWrite it again (about 10 seconds, ~$0.015):  pnpm write-story ${name}\n`,
  );
  process.exit(1);
}
const story = Story.parse(saved.story);
const player = pickPlayer(event);
const cast = castFor(event, player);

const unknown = validateStory(story, { castIds: cast.map((m) => m.id) }).issues.filter(
  (i) => i.code === "unknown-cast",
);
for (const issue of unknown) console.warn(`  ! Page ${(issue.page ?? 0) + 1}: ${issue.message} (skipping them)`);

// PowerShell turns "--pages 2,3,4" into "--pages 2 3 4", so stray page numbers after it count too.
const pageList = [values.pages ?? "", ...positionals.slice(1)].join(",");
const onlyPages = values.pages
  ? new Set(pageList.split(/[\s,]+/).filter(Boolean).map((n) => Number.parseInt(n.trim(), 10)).filter((n) => Number.isFinite(n)))
  : undefined;

mkdirSync(outDir, { recursive: true });
const started = Date.now();
const failedFiles = new Map<string, string>();
const seconds = new Map<string, number>();
let lastFile = "";
let lastStart = 0;

/** Draws through Muse Image, timing each picture for the contact sheet. */
const timedDraw: DrawImage = async (task, prompt, refs) => {
  const image = await generateImage(task, prompt, refs);
  if (lastFile) seconds.set(lastFile, (Date.now() - lastStart) / 1000);
  console.log(`      done in ${image.seconds.toFixed(1)}s`);
  return image;
};
const onStep = (file: (label: string) => string) => (label: string) => {
  lastFile = file(label);
  lastStart = Date.now();
  console.log(`  ... Drawing ${label}`);
};

// ---- 1. Cast sheet --------------------------------------------------------

console.log(`\nIllustrating "${story.title}" (${story.pages.length} pages, ${cast.length} cast members)\n`);
const castIds = values["new-cast"] ? cast.map((m) => m.id) : castToDraw(name, undefined).map((m) => m.id);
for (const m of cast) if (!castIds.includes(m.id)) console.log(`  ... Reusing the saved picture of ${m.name} (--new-cast redraws)`);
const castNames = new Map(cast.map((m) => [m.kind === "prop" ? `the drawing of ${m.name}` : `${m.name}'s portrait`, castFile(m.id)]));
const castRun = await drawCast(name, castIds, timedDraw, onStep((label) => castNames.get(label) ?? ""));

// ---- 2. Pages ---------------------------------------------------------------

if (!onlyPages) archiveExtraPages(name);
const pageIndexes = story.pages.map((_, i) => i).filter((i) => !onlyPages || onlyPages.has(i + 1));
const pageRun = await drawPages(name, pageIndexes, timedDraw, onStep((label) => pageFile(Number(label.split(" ")[1]) - 1)));
for (const f of [...castRun.failed, ...pageRun.failed]) {
  failedFiles.set(f.file, f.error);
  console.error(`      ! ${f.label}: ${f.error}`);
}
const drawn = castRun.drawn.length + pageRun.drawn.length;

interface Result {
  file?: string;
  seconds?: number;
  error?: string;
}
const resultFor = (file: string): Result =>
  failedFiles.has(file)
    ? { error: failedFiles.get(file) }
    : existsSync(resolve(outDir, file))
      ? { file, seconds: seconds.get(file) }
      : {};
const castResults = new Map(cast.map((m) => [m.id, resultFor(castFile(m.id))]));
const pageResults = story.pages.map((page, i) => {
  const at = placeForPage(page, event);
  return {
    ...resultFor(pageFile(i)),
    refs: castOnPage(page, cast),
    skipped: !pageIndexes.includes(i),
    placePhoto: at?.photo ? (at.where === "entrance" ? `${at.place.name} (front entrance)` : at.place.name) : undefined,
  };
});

// ---- 3. Contact sheet --------------------------------------------------------

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const stamp = Date.now();
const img = (r: Result | undefined, alt: string) =>
  r?.file
    ? `<img src="${r.file}?v=${stamp}" alt="${esc(alt)}">`
    : `<div class="missing">${esc(r?.error ?? "not drawn")}</div>`;

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(story.title)}: contact sheet</title>
<style>
  body { margin: 0; padding: 24px 16px 64px; background: #f4f1ea; color: #2b3236; font-family: system-ui, sans-serif; }
  main { max-width: 1200px; margin: 0 auto; }
  h1 { margin: 0 0 4px; } h2 { margin: 32px 0 12px; } .muted { color: #6b7478; }
  .cast { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 16px; }
  .pages { display: grid; grid-template-columns: repeat(auto-fill, minmax(340px, 1fr)); gap: 20px; }
  figure { margin: 0; background: #fbfaf6; border: 1px solid #ddd6c8; border-radius: 14px; padding: 12px; }
  img { width: 100%; border-radius: 10px; display: block; background: #eee8dc; }
  figcaption { margin-top: 10px; font-size: 14px; line-height: 1.5; }
  .text { font-size: 17px; margin: 6px 0; } .brief { color: #6b7478; font-style: italic; }
  .missing { aspect-ratio: 3/2; display: grid; place-items: center; text-align: center; padding: 12px;
             background: #f3e3df; color: #8a3b2e; border-radius: 10px; font-size: 13px; }
</style></head><body><main>
<h1>${esc(story.title)}</h1>
<p class="muted">Contact sheet for "${esc(event.title)}". Check that each person looks the same on every page,
that every picture matches its words, and that nobody appears who isn't listed.</p>

<h2>Cast (reference portraits)</h2>
<div class="cast">
${cast
  .map(
    (m) => `<figure>${img(castResults.get(m.id), m.name)}<figcaption><strong>${esc(m.name)}</strong>
<br><span class="muted">${esc(m.appearance ?? "no appearance given")}</span></figcaption></figure>`,
  )
  .join("\n")}
</div>

<h2>Pages</h2>
<div class="pages">
${story.pages
  .map((page, i) => {
    const r = pageResults[i]!;
    return `<figure>${img(r, `Page ${i + 1}`)}<figcaption>
<strong>Page ${i + 1}</strong> <span class="muted">(${page.section})${
      r.seconds ? ` · ${r.seconds.toFixed(1)}s` : r.skipped ? " · not redrawn this run" : ""
    }</span>
${page.sentences.map((s) => `<p class="text">${esc(s.text)}</p>`).join("")}
<p class="brief">Picture: ${esc(page.sceneBrief ?? "(no brief)")}</p>
<p class="muted">In the picture: ${r.refs.length ? esc(r.refs.map((m) => m.name).join(", ")) : "nobody"}${
      r.placePhoto ? ` · drawn from your photo of ${esc(r.placePhoto)}` : ""
    }</p>
</figcaption></figure>`;
  })
  .join("\n")}
</div>
</main></body></html>`;

const sheet = resolve(outDir, "index.html");
writeFileSync(sheet, html);

const failures = [...castResults.values(), ...pageResults].filter((r) => r.error).length;
console.log(
  `\n  Drew ${drawn} image(s) in ${((Date.now() - started) / 1000).toFixed(1)}s` +
    ` | about ${formatDollars(drawn * IMAGE_PRICE)}` +
    (failures ? ` | ${failures} failed (shown in red on the sheet)` : ""),
);
console.log(`\n  Contact sheet: ${pathToFileURL(sheet).href}`);
console.log("  (Ctrl+click the link, or paste it into your browser.)\n");
