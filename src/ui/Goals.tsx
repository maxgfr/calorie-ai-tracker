/** Your profile, and daily goals proposed by the AI or set by hand. */
import { useEffect, useMemo, useRef, useState } from "react";
import { suggestGoals } from "../ai/goals";
import { weekStart } from "../data/dates";
import { NOT_STORED } from "../data/db";
import { baselineGoals, maintenanceKcal } from "../data/energy";
import {
  ACTIVITIES,
  type Activity,
  type Goals as GoalsT,
  OBJECTIVES,
  type Objective,
  type Profile,
  SEXES,
  type Sex,
} from "../data/model";
import { kcalFromMacros, weekSummary } from "../data/stats";
import { Button, DecimalInput, Notice, PageTitle } from "./kit";
import { useApp } from "./state";

function NumberField({
  label,
  value,
  unit,
  onChange,
}: {
  label: string;
  value: number;
  unit: string;
  onChange: (n: number) => void;
}) {
  return (
    <div>
      <span className="label" aria-hidden="true">
        {label}
      </span>
      <div className="relative">
        <DecimalInput label={label} className="pr-12" value={value} onChange={onChange} />
        <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs text-stone-500 dark:text-stone-400">
          {unit}
        </span>
      </div>
    </div>
  );
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function Goals() {
  const { profile: saved, goals: savedGoals, entries, settings, today, saveProfile } = useApp();
  const [profile, setProfile] = useState<Profile>(saved);
  const [goals, setGoals] = useState<GoalsT>(savedGoals);
  const [busy, setBusy] = useState<"ai" | "save" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Saved elsewhere (another device, another tab): shown, unless it is being changed here.
  const shown = useRef({ saved, savedGoals });
  useEffect(() => {
    const before = shown.current;
    shown.current = { saved, savedGoals };
    setProfile((p) => (same(p, before.saved) ? saved : p));
    setGoals((g) => (same(g, before.savedGoals) ? savedGoals : g));
  }, [saved, savedGoals]);

  const baseline = useMemo(() => baselineGoals(profile), [profile]);
  const macroKcal = Math.round(kcalFromMacros(goals));
  const dirty = !same(profile, saved) || !same(goals, savedGoals);
  const set = <K extends keyof Profile>(k: K, v: Profile[K]) => setProfile({ ...profile, [k]: v });

  async function askAi() {
    if (!settings) return;
    setBusy("ai");
    setError(null);
    try {
      const week = weekSummary(entries, weekStart(today), savedGoals);
      setGoals(await suggestGoals({ settings }, profile, baseline, week));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    setBusy("save");
    setSaveError(null);
    try {
      await saveProfile(profile, goals);
      setSavedAt(Date.now());
    } catch {
      setSaveError(NOT_STORED);
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <PageTitle
        title="Goals"
        subtitle="Tell the AI about you; it proposes daily targets you can adjust."
      />

      <section className="card grid gap-4">
        <h2 className="font-semibold">About you</h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <label>
            <span className="label">Sex</span>
            <select
              className="input"
              value={profile.sex}
              onChange={(e) => set("sex", e.target.value as Sex)}
            >
              {SEXES.map((s) => (
                <option key={s} value={s}>
                  {s === "female" ? "Female" : "Male"}
                </option>
              ))}
            </select>
          </label>
          <NumberField
            label="Age"
            unit="years"
            value={profile.age}
            onChange={(n) => set("age", n)}
          />
          <NumberField
            label="Height"
            unit="cm"
            value={profile.heightCm}
            onChange={(n) => set("heightCm", n)}
          />
          <NumberField
            label="Weight"
            unit="kg"
            value={profile.weightKg}
            onChange={(n) => set("weightKg", n)}
          />
        </div>
        <div>
          <span className="label">Activity</span>
          <div className="flex flex-wrap gap-2">
            {(Object.keys(ACTIVITIES) as Activity[]).map((a) => (
              <button
                key={a}
                type="button"
                className="chip"
                aria-pressed={profile.activity === a}
                title={ACTIVITIES[a].hint}
                onClick={() => set("activity", a)}
              >
                {ACTIVITIES[a].label}
              </button>
            ))}
          </div>
          <p className="mt-1 text-xs text-stone-500 dark:text-stone-400">
            {ACTIVITIES[profile.activity].hint}
          </p>
        </div>
        <div>
          <span className="label">Objective</span>
          <div className="flex flex-wrap gap-2">
            {(Object.keys(OBJECTIVES) as Objective[]).map((o) => (
              <button
                key={o}
                type="button"
                className="chip"
                aria-pressed={profile.objective === o}
                onClick={() => set("objective", o)}
              >
                {OBJECTIVES[o]}
              </button>
            ))}
          </div>
        </div>
        <label>
          <span className="label">Anything else for the AI</span>
          <textarea
            className="input min-h-20"
            placeholder="“Weight training 4× a week”, “vegetarian”, “lose 5 kg by summer, slowly”…"
            value={profile.notes}
            onChange={(e) => set("notes", e.target.value)}
          />
        </label>
        <p className="text-sm text-stone-600 dark:text-stone-300">
          Maintenance estimate:{" "}
          <strong className="num">{Math.round(maintenanceKcal(profile))} kcal</strong> a day
          (Mifflin–St Jeor). Baseline for your objective:{" "}
          <span className="num">{baseline.kcal} kcal</span>.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            icon="spark"
            busy={busy === "ai"}
            disabled={!settings}
            onClick={() => void askAi()}
          >
            Suggest goals with AI
          </Button>
          <Button variant="secondary" onClick={() => setGoals(baseline)}>
            Use the baseline
          </Button>
        </div>
        {!settings ? (
          <Notice tone="warn">Connect a model in Settings to get AI suggestions.</Notice>
        ) : null}
        {error ? <Notice tone="error">{error}</Notice> : null}
      </section>

      <section className="card mt-4 grid gap-4">
        <h2 className="font-semibold">Daily goals</h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <NumberField
            label="Calories"
            unit="kcal"
            value={goals.kcal}
            onChange={(n) => setGoals({ ...goals, kcal: n })}
          />
          <NumberField
            label="Protein"
            unit="g"
            value={goals.protein}
            onChange={(n) => setGoals({ ...goals, protein: n })}
          />
          <NumberField
            label="Carbs"
            unit="g"
            value={goals.carbs}
            onChange={(n) => setGoals({ ...goals, carbs: n })}
          />
          <NumberField
            label="Fat"
            unit="g"
            value={goals.fat}
            onChange={(n) => setGoals({ ...goals, fat: n })}
          />
        </div>
        {Math.abs(macroKcal - goals.kcal) > goals.kcal * 0.08 ? (
          <Notice tone="warn">
            The macros add up to <span className="num">{macroKcal}</span> kcal, not {goals.kcal}.
          </Notice>
        ) : null}
        {goals.rationale ? <Notice>{goals.rationale}</Notice> : null}
        <div className="flex items-center gap-3">
          <Button busy={busy === "save"} disabled={!dirty} onClick={() => void save()}>
            Save
          </Button>
          {savedAt && !dirty ? (
            <span className="text-sm text-brand-700 dark:text-brand-400">Saved.</span>
          ) : null}
        </div>
        {saveError ? <Notice tone="error">{saveError}</Notice> : null}
      </section>
    </>
  );
}
