/**
 * Sync with GitHub: the whole data set as one JSON file in a repository of
 * yours, read and written with the Contents API straight from the browser.
 *
 * Each device merges the file with what it has before writing it back: meals
 * and messages are joined by id, the latest edit of a meal wins, a deleted
 * meal leaves a tombstone so it is not brought back, and the profile with its
 * goals goes with the latest save.
 */
import { parseDay, realDay } from "./dates";
import {
  ACTIVITIES,
  type ChatMessage,
  DEFAULT_GOALS,
  DEFAULT_PROFILE,
  type Entry,
  type FoodItem,
  type Goals,
  MEAL_TYPES,
  OBJECTIVES,
  type Profile,
  SEXES,
} from "./model";

export const SYNC_FILE = "calorie-ai-tracker.json";

export interface SyncConfig {
  /** "owner/name". */
  repo: string;
  /** Path of the file in the repository. */
  path: string;
  /** A token that can read and write the repository's contents. */
  token: string;
}

/** A meal as stored in the file: its photo as a data: URL. */
export type SyncedEntry = Omit<Entry, "photo"> & { photo?: string };

export interface Snapshot {
  app: "calorie-ai-tracker";
  version: 1;
  entries: SyncedEntry[];
  /** Deleted meals: id → when. */
  deleted: Record<string, number>;
  /** Null until the profile is first saved. */
  settings: { profile: Profile; goals: Goals; updated: number } | null;
  chat: ChatMessage[];
  /** When the conversation was last cleared: older messages are gone. */
  chatCleared: number;
}

export function emptySnapshot(): Snapshot {
  return {
    app: "calorie-ai-tracker",
    version: 1,
    entries: [],
    deleted: {},
    settings: null,
    chat: [],
    chatCleared: 0,
  };
}

/** When a meal was last changed. */
export const stamp = (e: { time: number; updated?: number }) => e.updated ?? e.time;

/** Both sides joined. Order-independent, and merging a result again changes nothing. */
export function merge(a: Snapshot, b: Snapshot): Snapshot {
  const deleted = { ...a.deleted };
  for (const [id, time] of Object.entries(b.deleted)) {
    deleted[id] = Math.max(deleted[id] ?? 0, time);
  }

  const entries = new Map<string, SyncedEntry>();
  for (const e of [...a.entries, ...b.entries]) {
    const prev = entries.get(e.id);
    if (!prev || stamp(e) > stamp(prev)) entries.set(e.id, e);
  }

  const chatCleared = Math.max(a.chatCleared, b.chatCleared);
  const chat = new Map<string, ChatMessage>();
  for (const m of [...a.chat, ...b.chat]) if (m.time > chatCleared) chat.set(m.id, m);

  const settings =
    !a.settings || (b.settings && b.settings.updated > a.settings.updated)
      ? b.settings
      : a.settings;

  return {
    app: "calorie-ai-tracker",
    version: 1,
    entries: [...entries.values()]
      .filter((e) => (deleted[e.id] ?? -1) < stamp(e))
      .sort((x, y) => x.time - y.time || x.id.localeCompare(y.id)),
    deleted,
    settings,
    chat: [...chat.values()].sort((x, y) => x.time - y.time || x.id.localeCompare(y.id)),
    chatCleared,
  };
}

/**
 * A downloaded copy, ready to be merged with what is here so that all it holds is
 * back: a meal deleted here since, and messages from before the conversation was
 * cleared, would count as gone. A meal that is still here is left to `merge`: the
 * latest edit wins, whatever was deleted and undone before it.
 */
export function restorable(copy: Snapshot, here: Snapshot, now: number): Snapshot {
  const known = new Set(here.entries.map((e) => e.id));
  const entries = copy.entries.map((e) => {
    const deleted = here.deleted[e.id];
    return known.has(e.id) || deleted === undefined || deleted < stamp(e)
      ? e
      : { ...e, updated: Math.max(now, deleted + 1) };
  });

  const said = new Set(here.chat.map((m) => m.id));
  const cleared = here.chatCleared;
  const missing = copy.chat.filter((m) => !said.has(m.id)).sort((x, y) => x.time - y.time);
  const gone = missing.filter((m) => m.time <= cleared);
  const after = [...here.chat, ...missing].map((m) => m.time).filter((t) => t > cleared);
  // Every device drops what is older than the clearing: they go right after it, in their order,
  // and before anything said since.
  const room = after.reduce((least, t) => Math.min(least, t - cleared), 1000);
  const chat = missing.map((m) => {
    const i = gone.indexOf(m);
    return i < 0 ? m : { ...m, time: cleared + (room * (i + 1)) / (gone.length + 1) };
  });
  return { ...copy, entries, chat, deleted: {}, chatCleared: 0 };
}

export class SyncError extends Error {
  override name = "SyncError";
}

/** Base64 without the call-stack limit of spreading a large array. */
export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replace(/\s/g, ""));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

type Raw = Record<string, unknown>;

const isObject = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);
/** A number, also one written as text ("640", "4,5"); undefined for anything else. */
const numeric = (v: unknown): number | undefined => {
  const n =
    typeof v === "string" && /^\s*-?\d+(?:[.,]\d+)?\s*$/.test(v) ? Number(v.replace(",", ".")) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
};
const number = (v: unknown, fallback = 0) => numeric(v) ?? fallback;
const string = (v: unknown, fallback = "") => (typeof v === "string" ? v : fallback);
const oneOf = <T extends string>(v: unknown, values: readonly T[], fallback: T) =>
  values.includes(v as T) ? (v as T) : fallback;

function readItem(raw: unknown): FoodItem {
  const item = isObject(raw) ? raw : {};
  return {
    ...item,
    name: string(item.name),
    quantity: string(item.quantity),
    kcal: number(item.kcal),
    protein: number(item.protein),
    carbs: number(item.carbs),
    fat: number(item.fat),
  };
}

/** Whether a food's numbers are all there or absent: one that is neither counts for zero. */
const readable = (raw: unknown) =>
  isObject(raw) &&
  (["kcal", "protein", "carbs", "fat"] as const).every(
    (k) => raw[k] === undefined || raw[k] === null || numeric(raw[k]) !== undefined,
  );

/** What a file holds that could not be used as it was. */
export interface Damage {
  /** Meals without an id, a day or foods. */
  leftOut: number;
  /** Meals kept with another day, or a number counted as zero: "Soup (2026-03-03)". */
  changed: string[];
}

/** A meal every view can show, or null when it has no id, no day or no foods. */
function readEntry(raw: unknown): SyncedEntry | null {
  if (!isObject(raw) || !Array.isArray(raw.items)) return null;
  const { id } = raw;
  if (typeof id !== "string" || !id) return null;
  if (typeof raw.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw.date)) return null;
  // A day that does not exist is on no page: the meal would be there, and never show.
  const date = realDay(raw.date);
  const entry = {
    ...raw,
    id,
    date,
    time: number(raw.time, parseDay(date).getTime()),
    mealType: oneOf(raw.mealType, MEAL_TYPES, "snack"),
    title: string(raw.title),
    items: raw.items.map(readItem),
  } as SyncedEntry;
  for (const key of ["photo", "input", "notes"] as const) {
    if (key in entry && typeof entry[key] !== "string") delete entry[key];
  }
  if ("updated" in entry && !Number.isFinite(entry.updated)) delete entry.updated;
  return entry;
}

function readSettings(raw: unknown): Snapshot["settings"] {
  if (!isObject(raw)) return null;
  const p = isObject(raw.profile) ? raw.profile : {};
  const g = isObject(raw.goals) ? raw.goals : {};
  return {
    profile: {
      ...p,
      sex: oneOf(p.sex, SEXES, DEFAULT_PROFILE.sex),
      age: number(p.age, DEFAULT_PROFILE.age),
      heightCm: number(p.heightCm, DEFAULT_PROFILE.heightCm),
      weightKg: number(p.weightKg, DEFAULT_PROFILE.weightKg),
      activity: oneOf(
        p.activity,
        Object.keys(ACTIVITIES) as Profile["activity"][],
        DEFAULT_PROFILE.activity,
      ),
      objective: oneOf(
        p.objective,
        Object.keys(OBJECTIVES) as Profile["objective"][],
        DEFAULT_PROFILE.objective,
      ),
      notes: string(p.notes),
    },
    goals: {
      kcal: number(g.kcal, DEFAULT_GOALS.kcal),
      protein: number(g.protein, DEFAULT_GOALS.protein),
      carbs: number(g.carbs, DEFAULT_GOALS.carbs),
      fat: number(g.fat, DEFAULT_GOALS.fat),
      ...(typeof g.rationale === "string" ? { rationale: g.rationale } : {}),
    },
    updated: number(raw.updated),
  };
}

function readChat(raw: unknown): ChatMessage[] {
  return (Array.isArray(raw) ? raw : [])
    .filter(
      (m) =>
        isObject(m) &&
        typeof m.id === "string" &&
        (m.role === "user" || m.role === "assistant") &&
        typeof m.text === "string" &&
        Number.isFinite(m.time),
    )
    .map((m) => {
      if (!("sources" in m)) return m;
      const { sources, ...rest } = m;
      const pages = (Array.isArray(sources) ? sources : []).filter(
        (s) => isObject(s) && typeof s.url === "string" && /^https?:\/\//i.test(s.url),
      );
      return pages.length ? { ...rest, sources: pages } : rest;
    });
}

/**
 * A file of this app, with every field present and of the right kind: it comes
 * from outside, and one odd value would break every page that shows it. A file
 * with a damaged meal is refused whole, so that it is never written over; with
 * `damage`, the good meals are read and the others counted there.
 */
export function parseSnapshot(
  text: string,
  name = "The file on GitHub",
  damage?: Damage,
): Snapshot {
  let data: Partial<Snapshot> | null;
  try {
    data = JSON.parse(text);
  } catch {
    throw new SyncError(`${name} is not valid JSON.`);
  }
  if (data?.app !== "calorie-ai-tracker" || !Array.isArray(data.entries)) {
    throw new SyncError(`${name} is not calorie-ai-tracker data.`);
  }
  if (data.version !== 1) {
    throw new SyncError(`${name} comes from a newer version of the app: reload it.`);
  }
  const entries: SyncedEntry[] = [];
  for (const [i, raw] of data.entries.entries()) {
    const entry = readEntry(raw);
    if (entry) entries.push(entry);
    else if (damage) damage.leftOut++;
    else throw new SyncError(`${name} is damaged (meal ${i + 1}): nothing was changed.`);
    if (entry && damage && (entry.date !== raw.date || !raw.items.every(readable))) {
      damage.changed.push(`${entry.title || "Unnamed meal"} (${entry.date})`);
    }
  }
  if (damage?.leftOut && entries.length === 0) {
    throw new SyncError(`${name} is damaged: none of its meals can be read, nothing was changed.`);
  }
  const deleted = isObject(data.deleted) ? data.deleted : {};
  return {
    app: "calorie-ai-tracker",
    version: 1,
    entries,
    deleted: Object.fromEntries(
      Object.entries(deleted).filter(([, time]) => Number.isFinite(time)),
    ),
    settings: readSettings(data.settings),
    chat: readChat(data.chat),
    chatCleared: number(data.chatCleared),
  };
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

const REPO = /^[\w.-]+\/[\w.-]+$/;

export function validRepo(repo: string): boolean {
  return REPO.test(repo.trim());
}

function contentsUrl(config: SyncConfig): string {
  const path = config.path.split("/").filter(Boolean).map(encodeURIComponent).join("/");
  return `https://api.github.com/repos/${config.repo.trim()}/contents/${path}`;
}

function headers(config: SyncConfig, accept = "application/vnd.github+json"): HeadersInit {
  return {
    accept,
    authorization: `Bearer ${config.token.trim()}`,
    "x-github-api-version": "2022-11-28",
  };
}

async function failure(res: Response): Promise<SyncError> {
  if (res.status === 401) return new SyncError("GitHub refused the token.");
  if (res.status === 403) {
    return new SyncError(
      res.headers.get("x-ratelimit-remaining") === "0"
        ? "GitHub's rate limit is reached: try again later."
        : "The token cannot write to this repository (Contents: read and write).",
    );
  }
  if (res.status === 404) {
    return new SyncError("Repository not found, or the token has no access to it.");
  }
  const body = (await res.json().catch(() => null)) as { message?: string } | null;
  return new SyncError(`GitHub answered ${res.status}${body?.message ? `: ${body.message}` : ""}.`);
}

/** The file and its blob sha, or nulls when it does not exist yet. */
export async function pull(
  config: SyncConfig,
  fetchImpl: Fetch = fetch,
): Promise<{ snapshot: Snapshot | null; sha: string | null }> {
  const url = contentsUrl(config);
  const res = await fetchImpl(url, { headers: headers(config), cache: "no-store" });
  if (res.status === 404) {
    // A missing file, or a repository the token cannot see: the latter fails on write.
    return { snapshot: null, sha: null };
  }
  if (!res.ok) throw await failure(res);
  const file = (await res.json()) as { sha: string; content?: string; encoding?: string };
  let text: string;
  if (file.encoding === "base64" && file.content) {
    text = new TextDecoder().decode(fromBase64(file.content));
  } else {
    // Over 1 MB the JSON comes without the content: ask for the raw file.
    const raw = await fetchImpl(url, {
      headers: headers(config, "application/vnd.github.raw+json"),
      cache: "no-store",
    });
    if (!raw.ok) throw await failure(raw);
    text = await raw.text();
  }
  return { snapshot: parseSnapshot(text), sha: file.sha };
}

class Conflict extends Error {}

async function push(
  config: SyncConfig,
  snapshot: Snapshot,
  sha: string | null,
  fetchImpl: Fetch,
): Promise<void> {
  const content = toBase64(new TextEncoder().encode(`${JSON.stringify(snapshot, null, 1)}\n`));
  const res = await fetchImpl(contentsUrl(config), {
    method: "PUT",
    headers: { ...headers(config), "content-type": "application/json" },
    body: JSON.stringify({
      message: "Sync calorie-ai-tracker data",
      content,
      ...(sha ? { sha } : {}),
    }),
  });
  // Another device wrote in between: its sha no longer matches.
  if (res.status === 409 || (res.status === 422 && sha === null)) throw new Conflict();
  if (!res.ok) throw await failure(res);
}

const same = (a: Snapshot, b: Snapshot) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Merges what this device has with the file on GitHub and writes the result
 * back when it differs. Resolves with the merged data, for this device to keep.
 */
export async function syncRepo(
  config: SyncConfig,
  local: Snapshot,
  fetchImpl: Fetch = fetch,
): Promise<Snapshot> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const remote = await pull(config, fetchImpl);
    const merged = remote.snapshot ? merge(local, remote.snapshot) : merge(local, emptySnapshot());
    if (remote.snapshot && same(merged, remote.snapshot)) return merged;
    try {
      await push(config, merged, remote.sha, fetchImpl);
      return merged;
    } catch (err) {
      if (!(err instanceof Conflict)) throw err;
    }
  }
  throw new SyncError("The file kept changing on GitHub while syncing: try again.");
}
