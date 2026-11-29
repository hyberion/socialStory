import type { CharacterAlignment } from "@socialstory/core";
import { ELEVEN_MODEL, ELEVEN_SETTINGS, type Speak } from "./narration.js";
import { budget } from "./spend.js";

/** Rough ElevenLabs price per character, for the demo's daily cap (on the high side). */
export const SPEECH_PRICE_PER_CHAR = 0.0003;

/** ElevenLabs, reading with timestamps. Counts against the daily budget. */
export function elevenSpeaker(apiKey: string, voice: string): Speak {
  return async ({ text, previous, next }) => {
    budget.check();
    budget.record(text.length * SPEECH_PRICE_PER_CHAR, "narration");
    const res = await fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}/with-timestamps?output_format=mp3_44100_128`,
      {
        method: "POST",
        headers: { "xi-api-key": apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          text,
          model_id: ELEVEN_MODEL,
          voice_settings: ELEVEN_SETTINGS,
          // The pages around this one keep the reading even from page to page.
          previous_text: previous,
          next_text: next,
        }),
      },
    );
    if (!res.ok) throw new Error(`The voice service said ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const body = (await res.json()) as { audio_base64: string; alignment: CharacterAlignment | null };
    if (!body.alignment) throw new Error("The voice came back without word timings, so words can't light up. Try again.");
    return { audio: Buffer.from(body.audio_base64, "base64"), alignment: body.alignment };
  };
}

