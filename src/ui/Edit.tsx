/** Change a saved meal by hand, or ask the AI to correct it. */
import { useEffect, useRef, useState } from "react";
import { analyzeMeal } from "../ai/meal";
import { NOT_STORED, storedEntry } from "../data/db";
import type { Entry } from "../data/model";
import { rebase, toDraft } from "./draft";
import { Button, Notice, PageTitle } from "./kit";
import { toAnswer } from "./Log";
import { type Draft, filledItems, MealEditor } from "./MealEditor";
import { go } from "./router";
import { useApp } from "./state";

export function Edit({ id }: { id: string }) {
  const { entries, settings, saveEntry, removeEntry } = useApp();
  const entry = entries.find((e) => e.id === id);
  const [draft, setDraft] = useState<Draft | null>(entry ? toDraft(entry) : null);
  /** The stored meal the draft was last compared with. */
  const base = useRef(draft);
  /** What was changed both here and elsewhere. */
  const [clashes, setClashes] = useState<string[]>([]);
  const [busy, setBusy] = useState<"save" | "fix" | null>(null);
  const [error, setError] = useState<string | null>(null);

  /** Takes over what changed elsewhere; what changed on both sides is said, never overwritten in silence. */
  function follow(mine: Draft, stored: Entry) {
    const theirs = toDraft(stored);
    const result = rebase(base.current ?? theirs, mine, theirs);
    base.current = theirs;
    setDraft(result.draft);
    if (result.clashes.length) setClashes(result.clashes);
    return result;
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the stored meal changes
  useEffect(() => {
    if (entry && draft && busy !== "save") follow(draft, entry);
  }, [entry]);

  if (!entry || !draft) {
    return (
      <>
        <PageTitle title="Meal not found" />
        <Button variant="secondary" onClick={() => go({ name: "day" })}>
          Back to today
        </Button>
      </>
    );
  }

  async function fix(correction: string) {
    if (!settings || !draft) return;
    setBusy("fix");
    setError(null);
    try {
      const a = await analyzeMeal({ settings }, { previous: toAnswer(draft), correction });
      setDraft((d) =>
        d
          ? {
              ...d,
              title: a.title,
              mealType: a.mealType,
              items: a.items,
              notes: a.notes,
              confidence: a.confidence,
            }
          : d,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    if (!entry || !draft) return;
    setBusy("save");
    setError(null);
    try {
      // Read again: a change made elsewhere a moment ago may not show here yet.
      const stored = (await storedEntry(entry.id)) ?? entry;
      const { draft: d, clashes: found } = follow(draft, stored);
      if (found.length) {
        setBusy(null);
        return;
      }
      await saveEntry({
        ...stored,
        title: d.title.trim(),
        mealType: d.mealType,
        date: d.date,
        items: filledItems(d),
        ...(d.notes ? { notes: d.notes } : {}),
        ...(d.confidence ? { confidence: d.confidence } : {}),
      });
      go({ name: "day", date: d.date }, { replace: true });
    } catch {
      setBusy(null);
      setError(NOT_STORED);
    }
  }

  return (
    <>
      <PageTitle title="Edit meal" subtitle={entry.input ? `“${entry.input}”` : undefined}>
        <Button
          variant="danger"
          icon="trash"
          onClick={() => {
            void removeEntry(entry.id).then((gone) => {
              if (gone) go({ name: "day", date: entry.date }, { replace: true });
            });
          }}
        >
          Delete
        </Button>
      </PageTitle>
      <MealEditor
        draft={draft}
        onChange={setDraft}
        saveLabel="Save changes"
        saving={busy === "save"}
        correcting={busy === "fix"}
        onCorrect={settings ? (c) => void fix(c) : undefined}
        onCancel={() => history.back()}
        onSave={() => void save()}
      />
      {clashes.length ? (
        <div className="mt-4">
          <Notice tone="warn">
            This meal was also changed elsewhere since you opened it: {clashes.join(", ")}. What you
            typed is still here: save to keep it, or cancel to keep the other change.
          </Notice>
        </div>
      ) : null}
      {error ? (
        <div className="mt-4">
          <Notice tone="error">{error}</Notice>
        </div>
      ) : null}
    </>
  );
}
