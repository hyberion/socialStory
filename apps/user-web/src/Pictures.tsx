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
  choose: (file: string, choice: "keep-new" | "go-back") => void;
}) {
  const { id, draft, pageCount, busy, save, start, choose } = props;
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
          {people
            .filter((m) => draft.previous[castFile(m.id)])
            .map((m) => (
              <Compare
                key={m.id}
                id={id}
                file={castFile(m.id)}
                at={draft.previous[castFile(m.id)]!}
                version={draft.pictures[castFile(m.id)]}
                label={m.kind === "prop" ? `drawing of ${m.name}` : `portrait of ${m.name}`}
                busy={busy}
                small
                hint={`Is this how ${m.name} should look on every page? Pages already drawn keep the old look until you redraw them.`}
                onChoose={(choice) => choose(castFile(m.id), choice)}
                onRetry={go(() => api.drawCast(id, [m.id]))}
              />
            ))}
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

/**
 * After a redraw: the old and new picture together, so the user can see
 * what changed and decide. Side by side, or one over the other with a
 * slider to wipe between them (small changes are easier to spot that way).
 */
export function Compare(props: {
  id: string;
  file: string;
  /** When it was redrawn (from DraftView.previous). */
  at: string;
  /** The new picture's version, for its URL. */
  version: number | undefined;
  label: string;
  busy: boolean;
  /** What to check, in a sentence. */
  hint: string;
  onChoose: (choice: "keep-new" | "go-back") => void;
  onRetry: () => void;
  /** Smaller pictures (cast portraits). */
  small?: boolean;
}) {
  const { id, file, at, version, label, busy } = props;
  const [mode, setMode] = useState<"side" | "slide">("side");
  const [split, setSplit] = useState(50);
  const before = api.previousUrl(id, file, at);
  const after = api.imageUrl(id, file, version);

  return (
    <div className={props.small ? "compare small" : "compare"} role="group" aria-label={`Compare the new ${label} with the old one`}>
      <p>
        <strong>New {label}.</strong> {props.hint}
      </p>
      <div className="compare-modes" role="tablist">
        <button role="tab" aria-selected={mode === "side"} className={mode === "side" ? "chip on" : "chip"} onClick={() => setMode("side")}>
          Side by side
        </button>
        <button role="tab" aria-selected={mode === "slide"} className={mode === "slide" ? "chip on" : "chip"} onClick={() => setMode("slide")}>
          Slide to compare
        </button>
      </div>
      {mode === "side" ? (
        <div className="compare-pair">
          <figure>
            <figcaption>Before</figcaption>
            <a href={before} target="_blank" rel="noreferrer"><img src={before} alt={`The old ${label}`} /></a>
          </figure>
          <figure>
            <figcaption>After (new)</figcaption>
            <a href={after} target="_blank" rel="noreferrer"><img src={after} alt={`The new ${label}`} /></a>
          </figure>
        </div>
      ) : (
        <div className="compare-slide">
          <div className="slide-frame">
            <img src={after} alt={`The new ${label}`} />
            <img src={before} alt={`The old ${label}`} className="slide-before" style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }} />
            <div className="slide-line" style={{ left: `${split}%` }} aria-hidden="true" />
            <span className="slide-tag left">Before</span>
            <span className="slide-tag right">After</span>
          </div>
          <input
            type="range"
            min={0}
            max={100}
            value={split}
            onChange={(e) => setSplit(Number(e.target.value))}
            aria-label="Slide between the old and new picture"
          />
        </div>
      )}
      <div className="compare-actions">
        <button className="primary" disabled={busy} onClick={() => props.onChoose("keep-new")}>Keep the new one</button>
        <button disabled={busy} onClick={() => props.onChoose("go-back")}>Go back to the old one</button>
        <button disabled={busy} onClick={props.onRetry}>Try again</button>
        <span className="muted small-note">Try again keeps "Before" as the original, so you can always go back to it. Click a picture to see it full size.</span>
      </div>
    </div>
  );
}
