# Fabulmea

*Picture stories that help children get ready for new and hard moments.* Started as "socialStory", an entry in the Meta Global AI Developer Hackathon 2026 (indie track).

**Try it live:** [fabulmea.com](https://fabulmea.com) · [play.fabulmea.com](https://play.fabulmea.com) (the child's app, open to all) · [app.fabulmea.com](https://app.fabulmea.com) (the parent's app; demo passcode needed)

Fabulmea (from the Latin *fabula mea*, "my story") helps autistic children get ready for new and hard moments: a doctor's visit, a haircut, a first day at school. A parent talks through who their child is and what's coming up, adds a few photos if they have them, and gets a short illustrated story about their child's real day, written to strict rules: describe more than you coach, never promise what the world can break, always offer choices the child controls. They check and approve every word; then their child reads it on a calm tablet app with read-along, tap-a-word help and a "Who's Who" to meet everyone first. No scores, streaks or timers. It informs and offers choices; it never scripts compliance.

Design principles and decisions: [`docs/design-principles.md`](docs/design-principles.md). Every user-facing setting and what it does: [`docs/user-guide-notes.md`](docs/user-guide-notes.md). Deploying: [`infra/README.md`](infra/README.md). Rules for coding agents: [`AGENTS.md`](AGENTS.md).

## Built with

- **Muse Voice Transcribe (realtime)**: parents answer the interview by voice, hands-free if they like
- **Muse Spark**: listens to each answer to fill the profile and event; writes and revises the story to the story rules with strict structured output; explains new words
- **SAM 3.1**: cuts real people and comfort toys out of parents' photos, as references for the drawings
- **Muse Image**: a reference portrait of everyone, then every page drawn to match, in the real rooms from the parent's photos
- ElevenLabs for the read-along voice (Meta has no text-to-speech model yet)
- React + Vite, Node + Hono, Docker + Caddy on DigitalOcean

*The story rules draw on Carol Gray's published criteria for Social Stories™, which is her trademark. Fabulmea is not affiliated with or endorsed by Carol Gray.*

## Repo layout

```
apps/
  api/          Backend; the only place that calls the Meta Model API
  user-web/     User app (parents, caregivers, teachers): describe, upload, review, approve
  player-app/   Player app (the child): installable PWA, works offline
packages/
  core/         Shared schemas, story-rules validator, model config
docs/           Design principles
infra/          Production Caddyfile and deploy notes
```

## Getting started (Windows)

Prerequisites: Node 22+, pnpm, Docker Desktop, Git.

```powershell
# 1. Install dependencies
pnpm install

# 2. Add your Meta key (use the app key, not the Muse Code key)
Copy-Item .env.example .env
notepad .env

# 3. Check the key works (one cheap model call)
pnpm smoke

# 4. Start Postgres (Docker Desktop must be running)
pnpm db:up

# 5. Run everything
pnpm dev
```

Then open:

| URL | What |
| --- | --- |
| http://localhost:5173 | User app (review, edit and publish stories) |
| http://localhost:5174 | Player app (story shelf; shows published stories) |
| http://localhost:8787/api/health | API health check |

## Scripts

| Command | Does |
| --- | --- |
| `pnpm dev` | Runs the API and both apps together |
| `pnpm dev:api` / `dev:user` / `dev:player` | Runs one piece |
| `pnpm smoke` | One Muse Spark call to verify the key |
| `pnpm write-story [event]` | Writes and validates a story (`--effort` to override) |
| `pnpm compare-effort [event]` | Same story at several reasoning levels, with costs |
| `pnpm draw-story [event]` | Illustrates a written story and builds a contact sheet. Replaced images move to `history/<date-time>/`. `--pages 2,5` redraws only those pages; `--new-cast` redraws the portraits |
| `pnpm publish-kit [event]` | Publishes the written story and its pictures to the player app as a locked copy. Warns about missing or out-of-date pictures |
| `pnpm style-test` | Draws the same scene in all 8 illustration looks (cast sheet + page each, ~$0.24) and builds a comparison sheet. `--looks clay,graphic` for some; `--redo` to draw again |
| `pnpm shrink-kits` | Makes the pictures of stories already on the shelf small for tablets (publishing does this from now on) |
| `pnpm demo-data <id> [id ...]` | Packs only these stories (and the profile and photos they use) into `demo-data/` for the server. See [`infra/README.md`](infra/README.md) |
| `pnpm narrate [event]` | Records the read-along for a written story with ElevenLabs (word timings included) and asks Spark for word help. Only pages whose words changed are recorded again; `--redo` for all. Then `pnpm publish-kit [event]` |
| `pnpm voice-questions` | Records the interview questions with ElevenLabs (once; commit the MP3s). With no voice set, lists your voices |
| `pnpm photo-list [event]` | Shows the photo checklist for an event (free) |
| `pnpm test` | Unit tests (the story validator lives here) |
| `pnpm typecheck` | Type-checks every package |
| `pnpm build` | Production builds |
| `pnpm db:up` / `db:down` | Starts or stops local Postgres |

## Privacy

Demo data is fictional. No real children's photos or details are used in this repo.
