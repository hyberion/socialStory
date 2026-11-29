import { useEffect, useRef, useState } from "react";
import { api, type DraftView, type JobView } from "./api";

/** Muse Image, per picture (an estimate; see IMAGE_PRICE in core). */
const CENTS_PER_PICTURE = 1;
const SECONDS_PER_PICTURE = 15;

const castFile = (memberId: string) => `cast-${memberId}.png`;
const pageFile = (i: number) => `page-${String(i + 1).padStart(2, "0")}.png`;

/**
 * Watches the story's drawing or recording job: asks the server every two
 * seconds while one is running, and calls `onFinished` once when it ends.
 */
export function useJob(id: string, onFinished: (job: JobView) => void) {
  const [job, setJob] = useState<JobView | null>(null);
  const finished = useRef(onFinished);
  finished.current = onFinished;

  useEffect(() => {
    let stop = false;
    api.job(id).then((j) => !stop && setJob(j)).catch(() => {});
    return () => {
      stop = true;
    };
  }, [id]);

  useEffect(() => {
    if (!job?.running) return;
    const timer = setInterval(async () => {
      try {
        const next = await api.job(id);
        setJob(next);
        if (next && !next.running) finished.current(next);
      } catch {
        // A missed check is fine; the next one will catch up.
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [id, job?.running]);

  return { job, started: (j: JobView) => setJob(j), dismiss: () => setJob((j) => (j?.running ? j : null)) };
}

/** A calm progress line: what's happening now, and how far along. */
export function JobProgress({ job, onDismiss }: { job: JobView; onDismiss: () => void }) {
  const percent = job.total ? Math.round((job.done / job.total) * 100) : 0;
  return (
    <div className={`note job ${job.running ? "" : job.errors.length ? "bad" : "good"}`} role="status" aria-live="polite">
      {job.running ? (
        <>
          <p>
            <strong>{job.label}…</strong> {job.done} of {job.total} done. You can keep editing words while you wait.
          </p>
          <div className="progress" aria-hidden="true"><div style={{ width: `${Math.max(percent, 4)}%` }} /></div>
        </>
      ) : (
        <>
          <p>
            <strong>{job.summary ?? job.label}</strong>{" "}
            <button className="link" onClick={onDismiss}>OK</button>
          </p>
          {job.errors.length > 0 && <ul>{job.errors.map((e, i) => <li key={i}>{e}</li>)}</ul>}
        </>
      )}
    </div>
  );
}

/**
 * Pictures and read-along, in the order they have to happen:
 * 1. the cast (everyone's reference portrait), which the user checks,
 * 2. the pages, drawn to match the cast,
 * 3. the read-along recording.
 * Publishing stays in the toolbar.
 */
export function PicturesPanel(props: {
  id: string;
  draft: DraftView;
  pageCount: number;
  busy: boolean;
  /** Saves unsaved edits first; resolves false if it couldn't. */
  save: () => Promise<boolean>;
  start: (task: () => Promise<JobView>) => void;
}) {
  const { id, draft, pageCount, busy, save, start } = props;
  const [confirmCast, setConfirmCast] = useState<string>();
  const people = draft.cast;
  const missingCast = people.filter((m) => !draft.pictures[castFile(m.id)]);
  const castDone = missingCast.length === 0;
  const missingPages = Array.from({ length: pageCount }, (_, i) => i).filter((i) => !draft.pictures[pageFile(i)]);
  const narration = draft.narration;

  if (!draft.canDraw && !draft.canNarrate) return null;

  const go = (task: () => Promise<JobView>) => async () => {
    if (!(await save())) return;
    start(task);
  };

  return (
    <section className="card pictures">
      <h2>Pictures and read-along</h2>

      {draft.canDraw && (
        <>
          <h3>1. Meet the cast</h3>
          <p className="muted">
            One reference picture of each person and comfort item. Every page is drawn to match these, so check they look
            right before drawing the pages. About {SECONDS_PER_PICTURE} seconds and {CENTS_PER_PICTURE}¢ each.
          </p>
          <div className="cast-grid">
            {people.map((m) => {
              const version = draft.pictures[castFile(m.id)];
              return (
                <figure key={m.id}>
                  {version ? (
                    <img src={api.imageUrl(id, castFile(m.id), version)} alt={`${m.name}'s reference picture`} />
                  ) : (
                    <div className="no-picture">Not drawn yet</div>
                  )}
                  <figcaption>
                    <strong>{m.name}</strong>
                    {version &&
                      (confirmCast === m.id ? (
                        <span className="confirm">
                          Redraw {m.name}? Pages already drawn keep the old look until you redraw them.{" "}
                          <button
                            className="small primary"
                            disabled={busy}
                            onClick={() => {
                              setConfirmCast(undefined);
                              void go(() => api.drawCast(id, [m.id]))();
                            }}
                          >
                            Redraw
                          </button>{" "}
                          <button className="small" onClick={() => setConfirmCast(undefined)}>Cancel</button>
                        </span>
                      ) : (
                        <button className="small" disabled={busy} onClick={() => setConfirmCast(m.id)}>Redraw</button>
                      ))}
                  </figcaption>
                </figure>
              );
            })}
          </div>
          {!castDone && (
            <p>
              <button className="primary" disabled={busy} onClick={go(() => api.drawCast(id))}>
                Draw {missingCast.length === people.length ? "the cast" : `the missing ${missingCast.length}`} (about{" "}
                {missingCast.length * CENTS_PER_PICTURE}¢)
              </button>
            </p>
          )}

          <h3>2. Draw the pages</h3>
          {!castDone ? (
            <p className="muted">After the cast looks right.</p>
          ) : missingPages.length ? (
            <p>
              <span className="muted">
                {missingPages.length === pageCount ? "No pages are drawn yet." : `${missingPages.length} page${missingPages.length === 1 ? " has" : "s have"} no picture.`}{" "}
              </span>
              <button className="primary" disabled={busy} onClick={go(() => api.drawPages(id))}>
                Draw {missingPages.length === pageCount ? "every page" : `the missing ${missingPages.length}`} (about{" "}
                {missingPages.length * CENTS_PER_PICTURE}¢, {Math.ceil((missingPages.length * SECONDS_PER_PICTURE) / 60)} min)
              </button>
            </p>
          ) : (
            <p className="muted">Every page has a picture. To change one, use "Redraw" under it.</p>
          )}
        </>
      )}

      <h3>{draft.canDraw ? "3. " : ""}Read-along</h3>
      {!draft.canNarrate ? (
        <p className="muted">Recording the read-along isn't set up on this server. Your child's tablet will use its own voice instead.</p>
      ) : narration && narration.recorded < narration.pages ? (
        <p>
          <span className="muted">
            {narration.recorded === 0
              ? "Not recorded yet."
              : `${narration.pages - narration.recorded} page${narration.pages - narration.recorded === 1 ? "'s words have" : "s' words have"} changed since recording.`}{" "}
          </span>
          <button className="primary" disabled={busy} onClick={go(() => api.narrate(id))}>
            Record the read-along
          </button>
        </p>
      ) : (
        <p className="muted">Every page is recorded, with word help. It records again only the pages whose words you change.</p>
      )}
    </section>
  );
}
