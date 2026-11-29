import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  NarrationFile,
  SENTENCE_PAUSE,
  cleanWordHelp,
  pageSpeechText,
  pageSpeechWithPauses,
  wordsFromAlignment,
  type CharacterAlignment,
  type Event,
  type NarrationPage,
  type ReadingLevel,
  type Story,
  type WordHelp,
} from "@socialstory/core";
import { draftContext, loadStory } from "./drafts.js";
import { DATA_DIR, imagesDir } from "./paths.js";

/**
 * Read-along recordings for one story, kept next to its pictures:
 *   .data/images/<story id>/narration.json   (timings, word help, voice)
 *   .data/images/<story id>/say-<key>.mp3    (one recording per page's words)
 */

export const ELEVEN_MODEL = "eleven_multilingual_v2";
/** The same calm, steady read as the interview questions. */
export const ELEVEN_SETTINGS = { stability: 0.75, similarity_boost: 0.75, style: 0, use_speaker_boost: true };

/** A recording's key: its exact words and the voice reading them. */
export const narrationKey = (text: string, voice: string) =>
  createHash("sha256").update(`${voice}\n${ELEVEN_MODEL}\npause ${SENTENCE_PAUSE}\n${text}`).digest("hex").slice(0, 12);

const narrationFile = (id: string, dataDir = DATA_DIR) => resolve(imagesDir(id, dataDir), "narration.json");

export function loadNarration(id: string, dataDir = DATA_DIR): NarrationFile | undefined {
  const file = narrationFile(id, dataDir);
  if (!existsSync(file)) return undefined;
  return NarrationFile.parse(JSON.parse(readFileSync(file, "utf8")));
}

export function saveNarration(id: string, narration: NarrationFile, dataDir = DATA_DIR) {
  writeFileSync(narrationFile(id, dataDir), JSON.stringify(narration, null, 2));
}

/** What each page of a story will say, in order (the first page also says its date and time). */
export function storySpeech(story: Story, event: Event): string[] {
  return story.pages.map((page, i) => pageSpeechText(page, i === 0 ? event.startsAt : undefined));
}

/** The same, as sent to the voice: with a short pause after each sentence. */
export function storySpeechWithPauses(story: Story, event: Event): string[] {
  return story.pages.map((page, i) => pageSpeechWithPauses(page, i === 0 ? event.startsAt : undefined));
}

/** The saved recording whose words match this page exactly, if there is one. */
export function recordingFor(narration: NarrationFile | undefined, text: string): NarrationPage | undefined {
  if (!narration) return undefined;
  const hit = narration.pages[narrationKey(text, narration.voice)];
  return hit && hit.text === text ? hit : undefined;
}

/** One page read aloud: the MP3 and when each letter was spoken. */
export type Speak = (args: { text: string; previous?: string; next?: string }) => Promise<{ audio: Buffer; alignment: CharacterAlignment }>;
/** Word help for some pages' text, one list per page in the same order. */
export type ExplainWords = (pageTexts: string[], level: ReadingLevel) => Promise<WordHelp[][]>;

export interface NarrateResult {
  recorded: number[];
  skipped: number[];
  helpCount: number;
  /** Word help failed (the recordings are kept either way). */
  helpError?: string;
}

/**
 * Records the read-along for a story: each page whose words changed since
 * the last recording (or every page with `redo`), then word help for those
 * pages in one Spark call.
 */
export async function recordNarration(
  id: string,
  options: { redo?: boolean; voice: string; speak: Speak; explain: ExplainWords; onStep?: (label: string) => void },
  dataDir = DATA_DIR,
): Promise<NarrateResult> {
  const ctx = draftContext(id, dataDir);
  const story = loadStory(id, dataDir);
  if (!ctx || !story) throw new Error("No story with that id");
  const { voice, speak, explain, onStep = () => {} } = options;
  const speech = storySpeech(story, ctx.event);
  const sent = storySpeechWithPauses(story, ctx.event);
  const dir = imagesDir(id, dataDir);
  mkdirSync(dir, { recursive: true });

  // A different voice starts a fresh set; old recordings stay on disk but aren't used.
  const old = loadNarration(id, dataDir);
  const narration: NarrationFile = old && old.voice === voice && old.model === ELEVEN_MODEL ? old : { voice, model: ELEVEN_MODEL, pages: {} };
  const result: NarrateResult = { recorded: [], skipped: [], helpCount: 0 };

  for (const [i, text] of speech.entries()) {
    const have = recordingFor(narration, text);
    if (!options.redo && have && existsSync(resolve(dir, have.audio))) {
      result.skipped.push(i);
      continue;
    }
    onStep(`page ${i + 1} of ${speech.length}`);
    const { audio, alignment } = await speak({ text: sent[i]!, previous: speech[i - 1], next: speech[i + 1] });
    const k = narrationKey(text, voice);
    const file = `say-${k}.mp3`;
    writeFileSync(resolve(dir, file), audio);
    narration.pages[k] = { text, audio: file, words: wordsFromAlignment(text, alignment), help: [] };
    saveNarration(id, narration, dataDir); // after every page, so a failure keeps what's done
    result.recorded.push(i);
  }

  if (result.recorded.length) {
    onStep("word help");
    try {
      const pageTexts = result.recorded.map((i) => story.pages[i]!.sentences.map((s) => s.text).join(" "));
      const lists = await explain(pageTexts, ctx.player.readingLevel);
      result.recorded.forEach((i, n) => {
        const rec = recordingFor(narration, speech[i]!)!;
        rec.help = cleanWordHelp(pageTexts[n]!, lists[n] ?? []);
        result.helpCount += rec.help.length;
      });
      saveNarration(id, narration, dataDir);
    } catch (err) {
      // Word help is a bonus: the recordings are saved either way.
      result.helpError = (err as Error).message ?? String(err);
    }
  }
  return result;
}

/** How many pages have a recording of their current words. */
export function narrationStatus(id: string, dataDir = DATA_DIR): { recorded: number; pages: number } | undefined {
  const ctx = draftContext(id, dataDir);
  const story = loadStory(id, dataDir);
  if (!ctx || !story) return undefined;
  const narration = loadNarration(id, dataDir);
  const dir = imagesDir(id, dataDir);
  const speech = storySpeech(story, ctx.event);
  const recorded = speech.filter((t) => {
    const r = recordingFor(narration, t);
    return !!r && existsSync(resolve(dir, r.audio));
  }).length;
  return { recorded, pages: speech.length };
}
