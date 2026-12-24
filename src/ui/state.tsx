/**
 * The app's data in React: meals, profile and goals, loaded from IndexedDB, and
 * the sync with GitHub when one is set up.
 */
import type { LlmSettings } from "llm-connect";
import { useLlmSettings } from "llm-connect/react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { llm, loadLlmSettings, savedSettings } from "../ai/settings";
import { dayKey } from "../data/dates";
import * as db from "../data/db";
import {
  DEFAULT_GOALS,
  DEFAULT_PROFILE,
  type Entry,
  type Goals,
  type Profile,
} from "../data/model";
import { type SyncConfig, SyncError, syncRepo } from "../data/sync";

export interface SyncStatus {
  /** Where the data goes, without the token; null when sync is off. */
  target: { repo: string; path: string } | null;
  syncing: boolean;
  error: string | null;
  lastSync: number | null;
}

const NO_SYNC: SyncStatus = { target: null, syncing: false, error: null, lastSync: null };

/** How long after a change the sync waits for the next one. */
const SYNC_DELAY = 2000;

/** A request without an answer by then has failed. Long: years of photos take a while to upload. */
const SYNC_TIMEOUT = 300_000;

/** How long a deleted meal can be brought back with one tap. */
const UNDO_DELAY = 10_000;

/** The meal deleted last, which can come back, or could not be deleted. */
export interface Removed {
  entry: Entry;
  error?: string;
}

/** Today's key, right after midnight too on a page left open. */
function useToday(): string {
  const [today, setToday] = useState(() => dayKey());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      setToday(dayKey());
      const midnight = new Date();
      midnight.setHours(24, 0, 1, 0);
      clearTimeout(timer);
      timer = setTimeout(check, midnight.getTime() - Date.now());
    };
    check();
    // Timers sleep with the device: checked again when the page is looked at.
    document.addEventListener("visibilitychange", check);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);
  return today;
}

/** The previous value when the new one says the same, so that forms are not filled in again. */
const kept =
  <T,>(next: T) =>
  (previous: T): T =>
    JSON.stringify(previous) === JSON.stringify(next) ? previous : next;

interface AppState {
  ready: boolean;
  /** Local calendar day, YYYY-MM-DD. */
  today: string;
  /** The stored data could not be read: what shows is not what the user has. */
  unreadable: boolean;
  entries: Entry[];
  profile: Profile;
  goals: Goals;
  /** The saved AI settings, when they can call a model. */
  settings: LlmSettings | null;
  sync: SyncStatus;
  /** Goes up each time a sync rewrites the data, for views that read it themselves. */
  revision: number;
  saveEntry(entry: Entry): Promise<void>;
  /** Resolves with false when the storage refused it: the meal is still there. */
  removeEntry(id: string): Promise<boolean>;
  removed: Removed | null;
  undoRemove(): Promise<void>;
  dismissRemoved(): void;
  /** Adds back what a downloaded copy holds; resolves with what came back. */
  restore(text: string): Promise<db.Restored>;
  saveProfile(profile: Profile, goals: Goals): Promise<void>;
  /** Deletes everything this browser keeps for the app, the API key and the GitHub token included. */
  resetAll(): Promise<void>;
  /** Syncs once with this repository and keeps it if that works. */
  connectSync(config: SyncConfig): Promise<boolean>;
  disconnectSync(): Promise<void>;
  syncNow(): Promise<boolean>;
}

const Ctx = createContext<AppState | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [unreadable, setUnreadable] = useState(false);
  const [removed, setRemoved] = useState<Removed | null>(null);
  const today = useToday();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [profile, setProfile] = useState<Profile>(DEFAULT_PROFILE);
  const [goals, setGoals] = useState<Goals>(DEFAULT_GOALS);
  const [sync, setSync] = useState<SyncStatus>(NO_SYNC);
  const [revision, setRevision] = useState(0);
  const syncConfig = useRef<SyncConfig | null>(null);
  /** Whether `syncConfig` is the one stored in this browser, which every tab follows. */
  const syncStored = useRef(false);
  const running = useRef<Promise<boolean> | null>(null);
  const again = useRef(false);
  const requests = useRef<AbortController | null>(null);
  const llmState = useLlmSettings(llm);

  const reload = useCallback(async () => {
    const [list, s] = await Promise.all([db.allEntries(), db.loadSettings()]);
    setEntries(list);
    setProfile(kept(s.profile));
    setGoals(kept(s.goals));
    setUnreadable(false);
  }, []);

  /** The sync as this browser has it stored, or none. */
  const follow = useCallback((saved: db.SyncState | null) => {
    syncConfig.current = saved?.config ?? null;
    syncStored.current = saved !== null;
    setSync(saved ? { ...NO_SYNC, target: saved.config, lastSync: saved.lastSync } : NO_SYNC);
  }, []);

  const syncNow = useCallback((): Promise<boolean> => {
    const current = syncConfig.current;
    if (!current) return Promise.resolve(false);
    if (running.current) {
      // A change during a sync: one more round once it is done.
      again.current = true;
      return running.current;
    }
    const controller = new AbortController();
    requests.current = controller;
    const request = (url: string, init?: RequestInit) => {
      const late = new SyncError("GitHub did not answer in time.");
      const timer = setTimeout(() => controller.abort(late), SYNC_TIMEOUT);
      return fetch(url, { ...init, signal: controller.signal }).finally(() => clearTimeout(timer));
    };
    /** Turned off or changed in another tab while this ran, told or not: what is stored is followed. */
    const left = async (config: SyncConfig) => {
      if (!syncStored.current || (await db.syncsWith(config))) return false;
      const saved = await db.loadSync();
      if (syncConfig.current === config) follow(saved);
      return true;
    };
    const run = async () => {
      let config = current;
      setSync((s) => ({ ...s, syncing: true, error: null }));
      try {
        if (syncStored.current && !(await db.syncsWith(config))) {
          // Turned off or changed in another tab: nothing more goes where it went before.
          const saved = await db.loadSync();
          if (syncConfig.current !== config) return false;
          follow(saved);
          if (!saved) return false;
          config = saved.config;
          setSync((s) => ({ ...s, syncing: true }));
        }
        do {
          again.current = false;
          const merged = await syncRepo(config, await db.exportSnapshot(), request);
          if (syncConfig.current !== config || (await left(config))) return false;
          await db.applySnapshot(merged);
          if (syncConfig.current !== config) return false;
          if (again.current && (await left(config))) return false;
        } while (again.current);
        const now = Date.now();
        let kept = true;
        if (!syncStored.current) {
          kept = await db.saveSync(config, now);
          syncStored.current = kept;
        } else if (!(await db.noteSync(config, now))) {
          const saved = await db.loadSync();
          if (syncConfig.current === config) follow(saved);
          return false;
        }
        await reload();
        setRevision((r) => r + 1);
        setSync({
          target: config,
          syncing: false,
          error: kept ? null : db.STORED_FOR_PAGE,
          lastSync: now,
        });
        return true;
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        setSync((s) => ({ ...s, syncing: false, error }));
        return false;
      } finally {
        running.current = null;
      }
    };
    running.current = run();
    return running.current;
  }, [reload, follow]);

  /** Turns the sync off and waits for the one under way, which could still write. */
  const stopSync = useCallback(async () => {
    syncConfig.current = null;
    requests.current?.abort();
    await running.current;
  }, []);

  useEffect(() => {
    const data = reload().catch((err) => {
      setUnreadable(true);
      throw err;
    });
    Promise.all([data, db.loadSync(), loadLlmSettings()])
      .then(([, saved]) => {
        if (!saved) return;
        follow(saved);
        void syncNow();
      })
      .catch((err) => console.error("calorie-ai-tracker: could not load data", err))
      .finally(() => setReady(true));
  }, [reload, syncNow, follow]);

  // Sync shortly after each change, and when the app comes back to the foreground.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = db.onChange(() => {
      if (!syncConfig.current) return;
      clearTimeout(timer);
      timer = setTimeout(() => void syncNow(), SYNC_DELAY);
    });
    const visible = () => {
      if (document.visibilityState === "visible") void syncNow();
    };
    document.addEventListener("visibilitychange", visible);
    return () => {
      off();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [syncNow]);

  // A change made in another tab of this browser shows here too.
  useEffect(
    () =>
      db.onOtherTab((message) => {
        const settle = async () => {
          if (message === "changed") return;
          // Turned off there, or everything was deleted: a sync from here would undo it.
          await stopSync();
          if (message === "cleared") await llm.clear();
          follow(message === "cleared" ? null : await db.loadSync());
        };
        void settle()
          .then(reload)
          .then(() => setRevision((r) => r + 1))
          .catch(() => {});
      }),
    [reload, stopSync, follow],
  );

  // The offer to bring a meal back does not stay on the screen.
  useEffect(() => {
    if (!removed) return;
    const timer = setTimeout(() => setRemoved(null), UNDO_DELAY);
    return () => clearTimeout(timer);
  }, [removed]);

  const connectSync = useCallback(
    async (config: SyncConfig) => {
      const previous = syncConfig.current;
      const previousStored = syncStored.current;
      syncConfig.current = config;
      syncStored.current = false;
      setSync({ ...NO_SYNC, target: config });
      const ok = await syncNow();
      if (!ok) {
        syncConfig.current = previous;
        syncStored.current = previousStored;
        setSync((s) => ({ ...s, target: previous }));
      }
      return ok;
    },
    [syncNow],
  );

  const disconnectSync = useCallback(async () => {
    await stopSync();
    await db.clearSync();
    follow(null);
  }, [stopSync, follow]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-read when the store saves
  const settings = useMemo(() => savedSettings(), [llmState.saved]);

  const saveEntry = useCallback(async (entry: Entry) => {
    const saved = { ...entry, updated: Date.now() };
    await db.putEntry(saved);
    setEntries((list) =>
      [...list.filter((e) => e.id !== entry.id), saved].sort((a, b) => a.time - b.time),
    );
  }, []);

  const removeEntry = useCallback(
    async (id: string) => {
      const entry = entries.find((e) => e.id === id);
      if (!entry) return false;
      try {
        await db.deleteEntry(id);
      } catch {
        setRemoved({ entry, error: db.NOT_DELETED });
        return false;
      }
      setEntries((list) => list.filter((e) => e.id !== id));
      setRemoved({ entry });
      return true;
    },
    [entries],
  );

  const undoRemove = useCallback(async () => {
    if (!removed) return;
    try {
      await saveEntry(removed.entry);
      setRemoved(null);
    } catch {
      setRemoved({ entry: removed.entry, error: db.NOT_STORED });
    }
  }, [removed, saveEntry]);

  const dismissRemoved = useCallback(() => setRemoved(null), []);

  const restore = useCallback(
    async (text: string) => {
      const restored = await db.restoreCopy(text);
      await reload();
      setRevision((r) => r + 1);
      return restored;
    },
    [reload],
  );

  const saveProfile = useCallback(async (p: Profile, g: Goals) => {
    await db.saveSettings({ profile: p, goals: g });
    setProfile(p);
    setGoals(g);
  }, []);

  const resetAll = useCallback(async () => {
    await stopSync();
    try {
      await db.clearAll();
      // The model's settings and its key are in a store of their own.
      await llm.clear();
    } catch (err) {
      follow(await db.loadSync().catch(() => null));
      await reload().catch(() => {});
      throw err;
    }
    setRemoved(null);
    follow(null);
    setEntries([]);
    setProfile(DEFAULT_PROFILE);
    setGoals(DEFAULT_GOALS);
  }, [stopSync, follow, reload]);

  const value = useMemo(
    () => ({
      ready,
      today,
      unreadable,
      entries,
      profile,
      goals,
      settings,
      sync,
      revision,
      saveEntry,
      removeEntry,
      removed,
      undoRemove,
      dismissRemoved,
      restore,
      saveProfile,
      resetAll,
      connectSync,
      disconnectSync,
      syncNow,
    }),
    [
      ready,
      today,
      unreadable,
      entries,
      profile,
      goals,
      settings,
      sync,
      revision,
      saveEntry,
      removeEntry,
      removed,
      undoRemove,
      dismissRemoved,
      restore,
      saveProfile,
      resetAll,
      connectSync,
      disconnectSync,
      syncNow,
    ],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useApp outside AppProvider");
  return v;
}
