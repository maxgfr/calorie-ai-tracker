/** The meal before it is saved: items to fix by hand, or a correction for the AI. */
import { useState } from "react";
import type { FoodItem, MealType } from "../data/model";
import { MEAL_TYPES } from "../data/model";
import { entryTotals, roundItem } from "../data/stats";
import { Button, DecimalInput, Icon, MacroLine } from "./kit";

export interface Draft {
  title: string;
  mealType: MealType;
  date: string;
  items: FoodItem[];
  notes?: string | undefined;
  confidence?: "low" | "medium" | "high" | undefined;
}

export const EMPTY_ITEM: FoodItem = {
  name: "",
  quantity: "",
  kcal: 0,
  protein: 0,
  carbs: 0,
  fat: 0,
};
const NUMBERS = ["kcal", "protein", "carbs", "fat"] as const;

/** Food, portion and numbers on one line; on a phone, three lines without scrolling sideways. */
const ROW =
  "grid grid-cols-[repeat(4,minmax(0,1fr))_2.25rem] gap-1 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_5rem_4rem_4rem_4rem_2.25rem]";

/** Keeps every row with something in it: numbers without a food name take the meal's. */
export function filledItems(draft: Draft): FoodItem[] {
  return draft.items
    .filter((i) => i.name.trim() || i.quantity.trim() || NUMBERS.some((k) => i[k] > 0))
    .map((i) => roundItem({ ...i, name: i.name.trim() || draft.title.trim() }));
}

export function MealEditor({
  draft,
  onChange,
  onSave,
  onCorrect,
  onCancel,
  saving = false,
  correcting = false,
  saveLabel = "Save meal",
}: {
  draft: Draft;
  onChange: (d: Draft) => void;
  onSave: (draft: Draft) => void;
  onCorrect?: ((correction: string) => void) | undefined;
  onCancel?: (() => void) | undefined;
  saving?: boolean;
  correcting?: boolean;
  saveLabel?: string;
}) {
  const [correction, setCorrection] = useState("");
  const totals = entryTotals(draft);
  const setItem = (i: number, item: FoodItem) =>
    onChange({ ...draft, items: draft.items.map((it, j) => (j === i ? item : it)) });

  return (
    <div className="card grid gap-4">
      <div className="grid gap-3 sm:grid-cols-[1fr_auto_auto]">
        <label>
          <span className="label">Meal</span>
          <input
            className="input"
            dir="auto"
            value={draft.title}
            onChange={(e) => onChange({ ...draft, title: e.target.value })}
          />
        </label>
        <label>
          <span className="label">Type</span>
          <select
            className="input"
            value={draft.mealType}
            onChange={(e) => onChange({ ...draft, mealType: e.target.value as MealType })}
          >
            {MEAL_TYPES.map((t) => (
              <option key={t} value={t}>
                {t[0]?.toUpperCase()}
                {t.slice(1)}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="label">Day</span>
          <input
            className="input"
            type="date"
            value={draft.date}
            onChange={(e) => e.target.value && onChange({ ...draft, date: e.target.value })}
          />
        </label>
      </div>

      <div className="grid gap-3 text-sm sm:gap-1">
        <div
          className={`${ROW} hidden text-xs font-medium text-stone-500 sm:grid dark:text-stone-400`}
          aria-hidden="true"
        >
          <span>Food</span>
          <span>Portion</span>
          <span className="text-right">kcal</span>
          <span className="text-right text-protein">P g</span>
          <span className="text-right text-carbs">C g</span>
          <span className="text-right text-fat">F g</span>
        </div>
        {draft.items.map((item, i) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity of their own
            key={i}
            className={`${ROW} border-b border-stone-100 pb-3 sm:border-0 sm:pb-0 dark:border-stone-800`}
          >
            <input
              className="input col-span-full px-2 sm:col-span-1"
              aria-label="Food"
              placeholder="Food"
              dir="auto"
              value={item.name}
              onChange={(e) => setItem(i, { ...item, name: e.target.value })}
            />
            <input
              className="input col-span-full px-2 sm:col-span-1"
              aria-label="Portion"
              placeholder="Portion"
              dir="auto"
              value={item.quantity}
              onChange={(e) => setItem(i, { ...item, quantity: e.target.value })}
            />
            {NUMBERS.map((k) => (
              <div key={k}>
                <span
                  className="text-xs text-stone-500 sm:hidden dark:text-stone-400"
                  aria-hidden="true"
                >
                  {k}
                </span>
                <DecimalInput
                  label={k}
                  className="px-2 text-right"
                  value={item[k]}
                  onChange={(n) => setItem(i, { ...item, [k]: n })}
                />
              </div>
            ))}
            <button
              type="button"
              className="grid h-9 place-items-center self-end rounded-lg text-stone-500 dark:text-stone-400 hover:text-rose-600 sm:self-center"
              aria-label={`Remove ${item.name || "item"}`}
              onClick={() => onChange({ ...draft, items: draft.items.filter((_, j) => j !== i) })}
            >
              <Icon name="close" className="size-4" />
            </button>
          </div>
        ))}
        <div className={`${ROW} items-center font-semibold`}>
          <div className="col-span-full sm:col-span-2">
            <button
              type="button"
              className="chip"
              onClick={() => onChange({ ...draft, items: [...draft.items, EMPTY_ITEM] })}
            >
              + Add a food
            </button>
          </div>
          {NUMBERS.map((k) => (
            <span key={k} className="num pr-2 text-right">
              {Math.round(totals[k])}
            </span>
          ))}
        </div>
      </div>

      {draft.notes ? (
        <p className="text-sm text-stone-600 dark:text-stone-300">
          {draft.confidence ? (
            <span className="mr-2 rounded-full bg-stone-100 px-2 py-0.5 text-xs font-medium dark:bg-stone-800">
              {draft.confidence} confidence
            </span>
          ) : null}
          {draft.notes}
        </p>
      ) : null}

      {onCorrect ? (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (correction.trim()) onCorrect(correction);
          }}
        >
          <input
            className="input"
            aria-label="Correction for the AI"
            placeholder="Tell the AI what to fix: “it was a double portion”, “no butter”…"
            value={correction}
            onChange={(e) => setCorrection(e.target.value)}
          />
          <Button
            type="submit"
            variant="secondary"
            icon="spark"
            busy={correcting}
            disabled={!correction.trim()}
          >
            Fix
          </Button>
        </form>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-stone-100 pt-4 dark:border-stone-800">
        <MacroLine n={totals} className="text-sm" />
        <div className="flex gap-2">
          {onCancel ? (
            <Button variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
          ) : null}
          <Button
            busy={saving}
            disabled={draft.items.length === 0 || !draft.title.trim()}
            onClick={() => onSave({ ...draft, items: filledItems(draft) })}
          >
            {saveLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
