/** Everything the app keeps, in this browser's IndexedDB. */
import { type DBSchema, type IDBPDatabase, openDB } from "idb";
import { sealedStore } from "llm-connect";
import { parseDay, realDay } from "./dates";
import {
  type ChatMessage,
  DEFAULT_GOALS,
  DEFAULT_PROFILE,
  type Entry,
  type Goals,
  type Profile,
} from "./model";
import {
  type Damage,
  emptySnapshot,
  fromBase64,
  merge,
  parseSnapshot,
  restorable,
  type Snapshot,
  type SyncConfig,
  type SyncedEntry,
  toBase64,
} from "./sync";

interface Settings {
  profile: Profile;
  goals: Goals;
  /** Epoch ms of the save, so the latest one wins when syncing. */
  updated?: number;
}

/** The sync settings; the token is in the sealed store. */
interface StoredSync {
  repo: string;
  path: string;
  lastSync?: number;
  /** Before llm-connect's sealed store: the token, sealed under meta's "crypto-key". */
  token?: { iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer };
}

interface Meta {
  "chat-cleared": number;
  /** Before llm-connect's sealed store: the key the token was sealed with. */
  "crypto-key": CryptoKey;
  sync: StoredSync;
}

interface Schema extends DBSchema {
  entries: { key: string; value: Entry; indexes: { date: string } };
  settings: { key: string; value: Settings };
  chat: { key: string; value: ChatMessage; indexes: { time: number } };
  /** Deleted meals: id → when, so a sync does not bring them back. */
  deleted: { key: string; value: number };
  meta: { key: keyof Meta; value: Meta[keyof Meta] };
}

const DB_NAME = "calorie-ai-tracker";

/** The GitHub token, sealed under a key the page can use but never read out. */
const secrets = sealedStore({ dbName: "calorie-ai-tracker-sealed" });
const TOKEN = "github-token";

/**
 * Once the origin's storage quota is used up (at the old address, every page of maxgfr.github.io
 * shared it) or the browser blocks site data, writes are refused. Said, not hidden.
 */
export const NOT_STORED = "Not saved: this site's storage in your browser is full or blocked.";
export const STORED_FOR_PAGE =
  "This site's storage in your browser is full or blocked: kept for this page only, gone after a reload.";
export const NOT_DELETED =
  "Not deleted: this site's storage in your browser is full or blocked. Try again once there is room.";
const SETTINGS_KEY = "me";

let db: Promise<IDBPDatabase<Schema>> | null = null;

function open(): Promise<IDBPDatabase<Schema>> {
  db ??= openDB<Schema>(DB_NAME, 2, {
    upgrade(d, oldVersion) {
      if (oldVersion < 1) {
        d.createObjectStore("entries", { keyPath: "id" }).createIndex("date", "date");
        d.createObjectStore("settings");
        d.createObjectStore("chat", { keyPath: "id" }).createIndex("time", "time");
      }
      if (oldVersion < 2) {
        d.createObjectStore("deleted");
        d.createObjectStore("meta");
      }
    },
    // The browser closed the database under the page (Safari in the background, site data
    // cleared): the next call opens it again, instead of failing until a reload.
    terminated() {
      db = null;
    },
  });
  // A database that did not open is tried again on the next call.
  db.catch(() => {
    db = null;
  });
  return db;
}

/**
 * Takes back what a transaction did before a step that failed: left alone, the
 * browser would still write it, and half of a change is lost data.
 */
function undo(tx: { abort(): void; readonly done: Promise<void> }): void {
  tx.done.catch(() => {});
  try {
    tx.abort();
  } catch {
    // Already over, with nothing written.
  }
}

/** What a tab tells the others: the data changed, all of it was deleted, or the sync was set up or turned off. */
export type TabMessage = "changed" | "cleared" | "sync";

const tabs = "BroadcastChannel" in globalThis ? new BroadcastChannel(DB_NAME) : null;

function tellTabs(message: TabMessage): void {
  tabs?.postMessage(message);
}

/** Called after each change another tab of this browser makes. */
export function onOtherTab(listener: (message: TabMessage) => void): () => void {
  const on = (e: MessageEvent<TabMessage>) => listener(e.data);
  tabs?.addEventListener("message", on);
  return () => tabs?.removeEventListener("message", on);
}

const listeners = new Set<() => void>();

/** Called after each change made in the app (not after a sync writes). */
export function onChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function changed(): void {
  tellTabs("changed");
  for (const l of listeners) l();
}

export async function allEntries(): Promise<Entry[]> {
  const list = await (await open()).getAll("entries");
  return list.map(shown).sort((a, b) => a.time - b.time);
}

/** A meal once logged on a day that does not exist, from a hand-made link, shows on the one it falls on. */
function shown(entry: Entry): Entry {
  const date = realDay(entry.date);
  if (date === entry.date) return entry;
  return { ...entry, date, time: entry.time || parseDay(date).getTime() };
}

/** One meal as it is stored now, whichever tab or device changed it last. */
export async function storedEntry(id: string): Promise<Entry | undefined> {
  const entry = await (await open()).get("entries", id);
  return entry && shown(entry);
}

export async function putEntry(entry: Entry): Promise<void> {
  await (await open()).put("entries", entry);
  changed();
}

export async function deleteEntry(id: string): Promise<void> {
  const tx = (await open()).transaction(["entries", "deleted"], "readwrite");
  try {
    await Promise.all([
      tx.objectStore("deleted").put(Date.now(), id),
      tx.objectStore("entries").delete(id),
      tx.done,
    ]);
  } catch (err) {
    undo(tx);
    throw err;
  }
  changed();
}

export async function loadSettings(): Promise<Settings> {
  const saved = await (await open()).get("settings", SETTINGS_KEY);
  return {
    profile: { ...DEFAULT_PROFILE, ...saved?.profile },
    goals: saved?.goals ?? DEFAULT_GOALS,
  };
}

export async function saveSettings(settings: Settings): Promise<void> {
  await (await open()).put("settings", { ...settings, updated: Date.now() }, SETTINGS_KEY);
  changed();
}

export async function chatHistory(): Promise<ChatMessage[]> {
  return (await open()).getAllFromIndex("chat", "time");
}

export async function putChat(message: ChatMessage): Promise<void> {
  await (await open()).put("chat", message);
  changed();
}

export async function clearChat(): Promise<void> {
  const tx = (await open()).transaction(["chat", "meta"], "readwrite");
  try {
    await Promise.all([
      tx.objectStore("meta").put(Date.now(), "chat-cleared"),
      tx.objectStore("chat").clear(),
      tx.done,
    ]);
  } catch (err) {
    undo(tx);
    throw err;
  }
  changed();
}

/** Removes every meal, the profile, the goals, the conversation and the sync settings. */
export async function clearAll(): Promise<void> {
  const stores = ["entries", "settings", "chat", "deleted", "meta"] as const;
  const tx = (await open()).transaction(stores, "readwrite");
  await Promise.all([...stores.map((s) => tx.objectStore(s).clear()), tx.done]);
  try {
    await secrets.destroy();
  } finally {
    tellTabs("cleared");
  }
}

async function photoToUrl(photo: Blob): Promise<string> {
  const bytes = new Uint8Array(await photo.arrayBuffer());
  return `data:${photo.type || "image/jpeg"};base64,${toBase64(bytes)}`;
}

function urlToPhoto(url: string): Blob | undefined {
  const match = /^data:(image\/[^;,]*);base64,(.*)$/s.exec(url);
  if (!match) return undefined;
  try {
    return new Blob([fromBase64(match[2] ?? "")], { type: match[1] ?? "image/jpeg" });
  } catch {
    // Damaged base64: the meal is kept without its photo.
    return undefined;
  }
}

/** Everything, in the form the sync file takes. */
export async function exportSnapshot(): Promise<Snapshot> {
  const d = await open();
  const [entries, settings, chat, deletedIds, deletedTimes, chatCleared] = await Promise.all([
    allEntries(),
    d.get("settings", SETTINGS_KEY),
    chatHistory(),
    d.getAllKeys("deleted"),
    d.getAll("deleted"),
    d.get("meta", "chat-cleared"),
  ]);
  const synced: SyncedEntry[] = await Promise.all(
    entries.map(async ({ photo, ...e }) => (photo ? { ...e, photo: await photoToUrl(photo) } : e)),
  );
  return {
    app: "calorie-ai-tracker",
    version: 1,
    entries: synced,
    deleted: Object.fromEntries(deletedIds.map((id, i) => [id, deletedTimes[i] ?? 0])),
    settings: settings
      ? { profile: settings.profile, goals: settings.goals, updated: settings.updated ?? 0 }
      : null,
    chat,
    chatCleared: typeof chatCleared === "number" ? chatCleared : 0,
  };
}

/**
 * Keeps synced data, by the rules of `merge`. What is here is read again and
 * written in one transaction, and only what differs is touched: a meal saved or
 * edited while the sync ran, here or in another tab, is not lost.
 */
export async function applySnapshot(snapshot: Snapshot): Promise<void> {
  const stores = ["entries", "settings", "chat", "deleted", "meta"] as const;
  const tx = (await open()).transaction(stores, "readwrite");
  const entries = tx.objectStore("entries");
  const chat = tx.objectStore("chat");
  const deleted = tx.objectStore("deleted");
  const [list, deletedIds, deletedTimes, settings, messages, cleared] = await Promise.all([
    entries.getAll(),
    deleted.getAllKeys(),
    deleted.getAll(),
    tx.objectStore("settings").get(SETTINGS_KEY),
    chat.getAll(),
    tx.objectStore("meta").get("chat-cleared"),
  ]);
  const here: Snapshot = {
    ...emptySnapshot(),
    // The photos stay out of it: they only follow their meal.
    entries: list.map(({ photo: _, ...e }) => e),
    deleted: Object.fromEntries(deletedIds.map((id, i) => [id, deletedTimes[i] ?? 0])),
    settings: settings ? { ...settings, updated: settings.updated ?? 0 } : null,
    chat: messages,
    chatCleared: typeof cleared === "number" ? cleared : 0,
  };
  const result = merge(here, snapshot);

  const writes: Promise<unknown>[] = [];
  try {
    const before = new Map(here.entries.map((e) => [e.id, e]));
    for (const entry of result.entries) {
      const mine = before.get(entry.id);
      before.delete(entry.id);
      if (mine === entry) continue;
      const { photo, ...e } = entry;
      const blob = photo ? urlToPhoto(photo) : undefined;
      writes.push(entries.put(blob ? { ...e, photo: blob } : e));
    }
    for (const id of before.keys()) writes.push(entries.delete(id));
    for (const [id, time] of Object.entries(result.deleted)) {
      if (here.deleted[id] !== time) writes.push(deleted.put(time, id));
    }
    const kept = new Set(result.chat.map((m) => m.id));
    const known = new Set(here.chat.map((m) => m.id));
    for (const m of result.chat) if (!known.has(m.id)) writes.push(chat.put(m));
    for (const id of known) if (!kept.has(id)) writes.push(chat.delete(id));
    if (result.settings && result.settings !== here.settings) {
      writes.push(tx.objectStore("settings").put(result.settings, SETTINGS_KEY));
    }
    if (result.chatCleared !== here.chatCleared) {
      writes.push(tx.objectStore("meta").put(result.chatCleared, "chat-cleared"));
    }
    await Promise.all([...writes, tx.done]);
  } catch (err) {
    for (const write of writes) write.catch(() => {});
    undo(tx);
    throw err;
  }
  if (writes.length > 0) tellTabs("changed");
}

/** What a downloaded copy brought back, and what of it could not be used as it was. */
export interface Restored extends Damage {
  meals: number;
  messages: number;
}

/**
 * Adds back what a downloaded copy holds, and resolves with what was missing
 * here. Nothing is removed, a newer edit made here stays, and a meal deleted or a
 * conversation cleared since the copy was made comes back.
 */
export async function restoreCopy(text: string): Promise<Restored> {
  const damage: Damage = { leftOut: 0, changed: [] };
  const copy = parseSnapshot(text, "This file", damage);
  const here = await exportSnapshot();
  const known = new Set(here.entries.map((e) => e.id));
  const missing = copy.entries.filter((e) => !known.has(e.id));
  const back = restorable(copy, here, Date.now());
  await applySnapshot(back);
  changed();
  return { ...damage, meals: missing.length, messages: back.chat.length };
}

export interface SyncState {
  config: SyncConfig;
  lastSync: number | null;
}

/**
 * A token saved before the sealed store: opened with the old key, moved to the
 * sealed store, and the old copy and key removed once the new one is stored.
 */
async function migrateToken(saved: StoredSync): Promise<string | null> {
  if (!saved.token) return null;
  const d = await open();
  const key = await d.get("meta", "crypto-key");
  if (!(key instanceof CryptoKey)) return null;
  let token: string;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: saved.token.iv },
      key,
      saved.token.data,
    );
    token = new TextDecoder().decode(plain);
  } catch {
    return null;
  }
  if (await secrets.set(TOKEN, token)) {
    const { token: _old, ...rest } = saved;
    const tx = d.transaction("meta", "readwrite");
    await Promise.all([tx.store.put(rest, "sync"), tx.store.delete("crypto-key"), tx.done]).catch(
      () => {},
    );
  }
  return token;
}

export async function loadSync(): Promise<SyncState | null> {
  const saved = (await (await open()).get("meta", "sync")) as StoredSync | undefined;
  if (!saved) return null;
  const token = saved.token ? await migrateToken(saved) : await secrets.get(TOKEN);
  if (token === null) return null;
  return {
    config: { repo: saved.repo, path: saved.path, token },
    lastSync: saved.lastSync ?? null,
  };
}

/** False when the token could not be stored (storage full or blocked): nothing is changed then. */
export async function saveSync(config: SyncConfig, lastSync?: number): Promise<boolean> {
  if ((await secrets.get(TOKEN)) !== config.token && !(await secrets.set(TOKEN, config.token))) {
    return false;
  }
  const stored: StoredSync = {
    repo: config.repo,
    path: config.path,
    ...(lastSync ? { lastSync } : {}),
  };
  const tx = (await open()).transaction("meta", "readwrite");
  await Promise.all([tx.store.put(stored, "sync"), tx.store.delete("crypto-key"), tx.done]);
  tellTabs("sync");
  return true;
}

const sameFile = (saved: Meta[keyof Meta] | undefined, config: SyncConfig): saved is StoredSync =>
  typeof saved === "object" &&
  "repo" in saved &&
  saved.repo === config.repo &&
  saved.path === config.path;

/** Whether this browser still syncs with that file: another tab may have turned it off or changed it. */
export async function syncsWith(config: SyncConfig): Promise<boolean> {
  return sameFile(await (await open()).get("meta", "sync"), config);
}

/** Notes a sync that worked; false, and nothing written, when it was turned off or changed meanwhile. */
export async function noteSync(config: SyncConfig, lastSync: number): Promise<boolean> {
  const tx = (await open()).transaction("meta", "readwrite");
  const saved = await tx.store.get("sync");
  const same = sameFile(saved, config);
  if (same) await tx.store.put({ ...saved, lastSync }, "sync");
  await tx.done;
  return same;
}

export async function clearSync(): Promise<void> {
  const d = await open();
  await Promise.all([
    d.delete("meta", "sync"),
    d.delete("meta", "crypto-key"),
    secrets.delete(TOKEN),
  ]);
  tellTabs("sync");
}
