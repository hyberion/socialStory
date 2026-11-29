import type { DetailLevel, ReadingLevel, Story, StoryPage } from "@socialstory/core";

export interface DraftView {
  id: string;
  story: Story;
  event: { title: string; startsAt: string };
  player: { name: string; readingLevel: ReadingLevel; detailLevel: DetailLevel };
  cast: Array<{ id: string; name: string; kind: "person" | "prop" }>;
  pictures: Record<string, number>;
  drawnFrom: Record<string, string>;
  /** On the child's shelf: when, and whether the shelf has exactly these words. */
  published?: { at: string; current: boolean };
  /** Picture file -> when it was redrawn, for pictures waiting for "Keep the new one" or "Go back". */
  previous: Record<string, string>;
  /** Pages with a read-along recording of their current words. */
  narration?: { recorded: number; pages: number };
  /** Whether this server can draw pictures and record the read-along. */
  canDraw?: boolean;
  canNarrate?: boolean;
}

/** A drawing or recording job running on the server (see apps/api/src/jobs.ts). */
export interface JobView {
  kind: "cast" | "pages" | "narration";
  label: string;
  /** The picture file being drawn right now. */
  current?: string;
  done: number;
  total: number;
  running: boolean;
  errors: string[];
  finishedAt?: string;
  summary?: string;
}

export interface PublishResult {
  publishedAt: string;
  warnings: Array<{ page?: number; message: string }>;
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error ?? `Request failed (${res.status})`);
  return body as T;
}

const base = (id: string) => `/api/drafts/${encodeURIComponent(id)}`;

export const api = {
  list: () => call<string[]>("/api/drafts"),
  load: (id: string) => call<DraftView>(base(id)),
  save: (id: string, story: Story, origins: Array<number | null>) =>
    call<DraftView>(base(id), { method: "PUT", body: JSON.stringify({ story, origins }) }),
  keep: (id: string, page: number) => call<DraftView>(`${base(id)}/pages/${page}/keep`, { method: "POST" }),
  rewrite: (id: string, story: Story, page: number, note: string) =>
    call<StoryPage>(`${base(id)}/pages/${page}/rewrite`, { method: "POST", body: JSON.stringify({ story, note }) }),
  regenerate: (id: string, care: boolean) =>
    call<DraftView>(`${base(id)}/regenerate`, { method: "POST", body: JSON.stringify({ care }) }),
  publish: (id: string) => call<PublishResult>(`${base(id)}/publish`, { method: "POST" }),
  /** Portraits: the cast ids listed, or everyone without one. */
  drawCast: (id: string, members?: string[]) =>
    call<JobView>(`${base(id)}/draw-cast`, { method: "POST", body: JSON.stringify({ members }) }),
  /** Pages (0-based): the ones listed, or every page without a picture. */
  drawPages: (id: string, pages?: number[]) =>
    call<JobView>(`${base(id)}/draw-pages`, { method: "POST", body: JSON.stringify({ pages }) }),
  narrate: (id: string, redo = false) =>
    call<JobView>(`${base(id)}/narrate`, { method: "POST", body: JSON.stringify({ redo }) }),
  job: (id: string) => call<JobView | null>(`${base(id)}/job`),
  /** After a redraw: keep the new picture, or put the old one back. */
  choosePicture: (id: string, file: string, choice: "keep-new" | "go-back") =>
    call<DraftView>(`${base(id)}/pictures/${file}/${choice}`, { method: "POST" }),
  previousUrl: (id: string, file: string, at: string) => `${base(id)}/previous/${file}?v=${encodeURIComponent(at)}`,
  imageUrl: (id: string, file: string, version?: number) =>
    `${base(id)}/images/${file}${version ? `?v=${version}` : ""}`,
};
