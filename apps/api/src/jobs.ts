/**
 * Long tasks the user app starts and then watches: drawing pictures takes
 * 10 to 20 seconds each, so a whole story is a few minutes. One job per
 * story at a time; the app asks how it's going every couple of seconds.
 *
 * Kept in memory: a restart forgets finished jobs, and stops a running one
 * (what was already drawn or recorded is saved after every item).
 */

export type JobKind = "cast" | "pages" | "narration";

export interface JobView {
  kind: JobKind;
  /** What's happening now, in plain words ("Drawing page 3 of 7"). */
  label: string;
  /** The picture file being drawn right now, so the app can show it on that page. */
  current?: string;
  done: number;
  total: number;
  running: boolean;
  /** One line per thing that failed. */
  errors: string[];
  /** When it ended, with a plain summary of what came out. */
  finishedAt?: string;
  summary?: string;
}

export interface JobControls {
  /** Starts the next item; `done` counts the ones before it. */
  step(label: string, file?: string): void;
  fail(message: string): void;
}

export class JobBusy extends Error {
  constructor(job: JobView) {
    super(`Already busy with this story (${job.label}). Please wait for it to finish.`);
    this.name = "JobBusy";
  }
}

export function createJobs() {
  const jobs = new Map<string, JobView>();

  return {
    get: (id: string): JobView | undefined => jobs.get(id),

    /**
     * Starts `work` in the background and returns straight away. `verb`
     * labels each step ("Drawing" → "Drawing page 3 of 7").
     */
    start(
      id: string,
      kind: JobKind,
      total: number,
      verb: string,
      work: (job: JobControls) => Promise<string | void>,
    ): JobView {
      const current = jobs.get(id);
      if (current?.running) throw new JobBusy(current);
      const job: JobView = { kind, label: "Starting…", done: 0, total, running: true, errors: [] };
      jobs.set(id, job);
      let started = false;
      const controls: JobControls = {
        step(label, file) {
          if (started) job.done = Math.min(job.done + 1, job.total);
          started = true;
          job.label = `${verb} ${label}`;
          job.current = file;
        },
        fail(message) {
          job.errors.push(message);
        },
      };
      void work(controls)
        .then((summary) => {
          job.summary = summary ?? undefined;
        })
        .catch((err: Error) => {
          job.errors.push(err.message ?? String(err));
        })
        .finally(() => {
          job.done = job.total;
          job.running = false;
          job.current = undefined;
          job.label = job.errors.length ? "Finished, with problems" : "Done";
          job.finishedAt = new Date().toISOString();
        });
      return job;
    },
  };
}

export type Jobs = ReturnType<typeof createJobs>;
