import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { extname, isAbsolute, resolve } from "node:path";
import {
  buildCastPortraitPrompt,
  buildPagePrompt,
  castFor,
  castOnPage,
  pageFingerprint,
  pageSetting,
  placeForPage,
  sampleUser,
  worldRulesFor,
  type CastMember,
  type ImageTaskName,
} from "@socialstory/core";
import type { ReferenceImage } from "./images.js";
import { draftContext, loadStory } from "./drafts.js";
import { pageFile, readDrawnFrom, writeDrawnFrom, type DrawnFrom } from "./kits.js";
import { DATA_DIR, imagesDir } from "./paths.js";

/**
 * Drawing a story's pictures: the cast sheet (one reference portrait per
 * person or comfort item), then each page, with the portraits of whoever is
 * in it and the user's photo of the place attached. Used by the user app
 * (through background jobs) and by `pnpm draw-story`.
 *
 * Nothing is ever deleted: a picture that gets replaced moves to
 * history/<date-time>/ first.
 */

export type DrawImage = (task: ImageTaskName, prompt: string, references: ReferenceImage[]) => Promise<{ data: Buffer }>;

export interface DrawResult {
  /** File names drawn, e.g. cast-player.png, page-03.png. */
  drawn: string[];
  failed: Array<{ file: string; label: string; error: string }>;
}

/** Called before each picture: a plain label such as "Dr. Patel's portrait", and the file being drawn. */
export type OnStep = (label: string, file?: string) => void;

export const castFile = (memberId: string) => `cast-${memberId}.png`;

function timeStamp(d = new Date()) {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}_${two(d.getHours())}-${two(d.getMinutes())}-${two(d.getSeconds())}`;
}

function context(id: string, dataDir: string) {
  const ctx = draftContext(id, dataDir);
  const story = loadStory(id, dataDir);
  if (!ctx || !story) throw new Error("No story with that id");
  return { ...ctx, story, cast: castFor(ctx.event, ctx.player), outDir: imagesDir(id, dataDir) };
}

function loadImage(src: string | undefined, dataDir: string): ReferenceImage | undefined {
  if (!src) return undefined;
  const path = isAbsolute(src) ? src : resolve(dataDir, "photos", src);
  const mimeType = ({ ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" } as const)[
    extname(path).toLowerCase() as ".png"
  ];
  if (!existsSync(path) || !mimeType) return undefined;
  return { data: readFileSync(path), mimeType };
}

/**
 * Moves replaced pictures aside, all into one history folder per run.
 * Returns where the picture went (relative to the images folder), if there was one.
 */
function archiver(outDir: string) {
  const stamp = timeStamp();
  return (file: string): string | undefined => {
    const from = resolve(outDir, file);
    if (!existsSync(from)) return undefined;
    // Never overwrite an older picture: a second save in the same second gets its own folder.
    let folder = stamp;
    for (let n = 2; existsSync(resolve(outDir, "history", folder, file)); n++) folder = `${stamp}_${n}`;
    mkdirSync(resolve(outDir, "history", folder), { recursive: true });
    renameSync(from, resolve(outDir, "history", folder, file));
    return `history/${folder}/${file}`;
  };
}

/**
 * Remembers the picture a redraw replaced, so the user can compare and go
 * back. A second redraw before they choose keeps the original as "before".
 */
function rememberPrevious(drawn: DrawnFrom, file: string, archivedTo: string | undefined, fingerprint: string | undefined) {
  if (!archivedTo) return;
  drawn.previous ??= {};
  if (drawn.previous[file]) return;
  drawn.previous[file] = { path: archivedTo, fingerprint, at: new Date().toISOString() };
}

/** Which cast members still need a portrait (the ones listed in `only`, or everyone without one). */
export function castToDraw(id: string, only?: string[], dataDir = DATA_DIR): CastMember[] {
  const { cast, outDir } = context(id, dataDir);
  if (only) return cast.filter((m) => only.includes(m.id));
  return cast.filter((m) => !existsSync(resolve(outDir, castFile(m.id))));
}

/** Which pages to draw: the ones listed (0-based), or every page without a picture. */
export function pagesToDraw(id: string, only?: number[], dataDir = DATA_DIR): number[] {
  const { story, outDir } = context(id, dataDir);
  const all = story.pages.map((_, i) => i);
  if (only) return all.filter((i) => only.includes(i));
  return all.filter((i) => !existsSync(resolve(outDir, pageFile(i))));
}

/** Draws reference portraits for these cast members (replacing any they had). */
export async function drawCast(
  id: string,
  memberIds: string[],
  draw: DrawImage,
  onStep: OnStep = () => {},
  dataDir = DATA_DIR,
): Promise<DrawResult> {
  const { cast, player, outDir } = context(id, dataDir);
  mkdirSync(outDir, { recursive: true });
  const archive = archiver(outDir);
  const result: DrawResult = { drawn: [], failed: [] };
  const drawnFrom = readDrawnFrom(id, dataDir);
  for (const member of cast.filter((m) => memberIds.includes(m.id))) {
    const file = castFile(member.id);
    const label = member.kind === "prop" ? `the drawing of ${member.name}` : `${member.name}'s portrait`;
    onStep(label, file);
    // The cutout (just the person or object) is the cleaner reference.
    const photo = loadImage(member.photo?.cutout ?? member.photo?.src, dataDir);
    try {
      const image = await draw(
        "castPortrait",
        buildCastPortraitPrompt(member, { fromPhoto: !!photo, look: player.illustrationLook }),
        photo ? [photo] : [],
      );
      rememberPrevious(drawnFrom, file, archive(file), undefined);
      writeFileSync(resolve(outDir, file), image.data);
      writeDrawnFrom(id, drawnFrom, dataDir);
      result.drawn.push(file);
    } catch (err) {
      result.failed.push({ file, label, error: (err as Error).message ?? String(err) });
    }
  }
  return result;
}

/**
 * Draws these pages (0-based). Only cast members with a portrait are
 * attached; draw the cast first. Records what each picture was drawn from,
 * so the app can say when a page's words or picture description change.
 */
export async function drawPages(
  id: string,
  pageIndexes: number[],
  draw: DrawImage,
  onStep: OnStep = () => {},
  dataDir = DATA_DIR,
): Promise<DrawResult> {
  const { story, event, player, cast, outDir } = context(id, dataDir);
  mkdirSync(outDir, { recursive: true });
  const archive = archiver(outDir);
  const result: DrawResult = { drawn: [], failed: [] };
  const portraits = new Map<string, ReferenceImage>();
  for (const m of cast) {
    const path = resolve(outDir, castFile(m.id));
    if (existsSync(path)) portraits.set(m.id, { data: readFileSync(path), mimeType: "image/png" });
  }
  const worldRules = worldRulesFor(sampleUser.region);
  const drawnFrom = readDrawnFrom(id, dataDir);

  for (const i of pageIndexes) {
    const page = story.pages[i];
    if (!page) continue;
    const file = pageFile(i);
    const label = `page ${i + 1} of ${story.pages.length}`;
    onStep(label, file);
    const refs = castOnPage(page, cast).filter((m) => portraits.has(m.id));
    // The user's photo of where this page happens, if any: the drawn room looks like the real one.
    const at = placeForPage(page, event);
    const placeImage = at?.photo ? loadImage(at.photo.src, dataDir) : undefined;
    const placeLabel = placeImage && at ? (at.where === "entrance" ? `${at.place.name} (front entrance)` : at.place.name) : undefined;
    try {
      const image = await draw(
        "page",
        buildPagePrompt(page, refs, worldRules, pageSetting(page, event), player.illustrationLook, placeLabel),
        [...refs.map((m) => portraits.get(m.id)!), ...(placeImage ? [placeImage] : [])],
      );
      rememberPrevious(drawnFrom, file, archive(file), drawnFrom.pages[file]);
      writeFileSync(resolve(outDir, file), image.data);
      drawnFrom.pages[file] = pageFingerprint(page);
      writeDrawnFrom(id, drawnFrom, dataDir); // after every page, so a failure keeps what's done
      result.drawn.push(file);
    } catch (err) {
      result.failed.push({ file, label, error: (err as Error).message ?? String(err) });
    }
  }
  return result;
}

/** A shorter story than last time leaves old page pictures behind: move them to history. */
export function archiveExtraPages(id: string, dataDir = DATA_DIR): number {
  const { story, outDir } = context(id, dataDir);
  if (!existsSync(outDir)) return 0;
  const archive = archiver(outDir);
  let moved = 0;
  for (const file of readdirSync(outDir)) {
    const match = /^page-(\d+)\.png$/.exec(file);
    if (match && Number(match[1]) > story.pages.length) {
      archive(file);
      moved++;
    }
  }
  return moved;
}

/** A picture file the user can compare and choose for: a page or a cast portrait. */
export const PICTURE_FILE = /^(page-\d{2}|cast-[a-z0-9-]+)\.png$/;

/** "Keep the new one": forget the old picture (it stays in history). */
export function keepNewPicture(id: string, file: string, dataDir = DATA_DIR) {
  if (!PICTURE_FILE.test(file)) throw new Error("Not a picture");
  const drawn = readDrawnFrom(id, dataDir);
  if (!drawn.previous?.[file]) return;
  delete drawn.previous[file];
  writeDrawnFrom(id, drawn, dataDir);
}

/** "Go back to the old one": the new picture goes to history and the old one comes back. */
export function restorePreviousPicture(id: string, file: string, dataDir = DATA_DIR) {
  if (!PICTURE_FILE.test(file)) throw new Error("Not a picture");
  const outDir = imagesDir(id, dataDir);
  const drawn = readDrawnFrom(id, dataDir);
  const previous = drawn.previous?.[file];
  if (!previous) throw new Error("There's no earlier picture to go back to.");
  const oldPath = resolve(outDir, previous.path);
  if (!oldPath.startsWith(resolve(outDir, "history")) || !existsSync(oldPath)) throw new Error("The earlier picture is missing from history.");
  archiver(outDir)(file);
  renameSync(oldPath, resolve(outDir, file));
  if (file.startsWith("page-")) {
    if (previous.fingerprint) drawn.pages[file] = previous.fingerprint;
    else delete drawn.pages[file];
  }
  delete drawn.previous![file];
  writeDrawnFrom(id, drawn, dataDir);
}

/** The old picture waiting for a choice, as a path on disk (for showing it). */
export function previousPictureFile(id: string, file: string, dataDir = DATA_DIR): string | undefined {
  if (!PICTURE_FILE.test(file)) return undefined;
  const outDir = imagesDir(id, dataDir);
  const previous = readDrawnFrom(id, dataDir).previous?.[file];
  if (!previous) return undefined;
  const path = resolve(outDir, previous.path);
  return path.startsWith(resolve(outDir, "history")) && existsSync(path) ? path : undefined;
}
