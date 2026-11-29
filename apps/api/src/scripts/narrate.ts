/**
 * `pnpm narrate [event]` from the repo root.
 *
 * Records the read-along for a written story: ElevenLabs reads each page and
 * says when each letter is spoken (which becomes when each word is spoken),
 * and Spark picks the words on each page the reader may not know and explains
 * them plainly. Then `pnpm publish-kit [event]` puts it in the player app.
 *
 * What's sent where: each page's words (which include the child's name) go to
 * ElevenLabs; the story's words go to Meta, as when the story was written.
 *
 * Only pages whose words changed since the last recording are read again, so
 * running it twice costs nothing. --redo records every page again.
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { WordHelpReply, buildWordHelpPrompt } from "@socialstory/core";
import { config } from "../config.js";
import { runStructuredTask } from "../meta.js";
import { recordNarration } from "../narration.js";
import { storiesDir } from "../paths.js";
import { elevenSpeaker } from "../speech.js";
import { pickEvent, printRequestError } from "./report.js";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { redo: { type: "boolean", default: false } } });
const name = positionals[0] ?? "doctor";

const key = config.ELEVENLABS_API_KEY;
const voice = config.ELEVENLABS_VOICE_ID;
if (!key || !voice) {
  console.error("\nAdd ELEVENLABS_API_KEY and ELEVENLABS_VOICE_ID to your .env first (pnpm voice-questions lists your voices).\n");
  process.exit(1);
}
pickEvent(name); // exits with the list of events if the name is wrong
if (!existsSync(resolve(storiesDir(), `${name}.json`))) {
  console.error(`\nNo story found for "${name}". Write it first:  pnpm write-story ${name}\n`);
  process.exit(1);
}

console.log(`\nRead-along for "${name}"\n`);
const started = Date.now();
try {
  const result = await recordNarration(name, {
    redo: values.redo,
    voice,
    speak: elevenSpeaker(key, voice),
    explain: async (texts, level) => {
      const { data } = await runStructuredTask("wordHelp", WordHelpReply, "word_help", buildWordHelpPrompt(texts, level));
      return texts.map((_, n) => data.pages.find((p) => p.page === n + 1)?.words ?? []);
    },
    onStep: (label) => console.log(`  Recording ${label}…`),
  });
  for (const i of result.skipped) console.log(`  Page ${i + 1}: already recorded`);
  if (result.helpError) console.log(`  Word help skipped: ${result.helpError}`);
  else if (result.recorded.length) console.log(`  ${result.helpCount} word(s) explained`);
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  console.log(result.recorded.length ? `\n  Recorded ${result.recorded.length} page(s) in ${secs}s.` : "\n  Nothing new to record.");
  console.log(`  Next:  pnpm publish-kit ${name}   then open the player app.\n`);
} catch (err) {
  printRequestError(err);
  process.exit(1);
}
