/** A saved meal being changed, while it may also change elsewhere: another tab, or a sync. */
import type { Entry } from "../data/model";
import type { Draft } from "./MealEditor";

export function toDraft(entry: Entry): Draft {
  return {
    title: entry.title,
    mealType: entry.mealType,
    date: entry.date,
    items: entry.items,
    notes: entry.notes,
    confidence: entry.confidence,
  };
}

const NAMES = { title: "the name", mealType: "the type", date: "the day", items: "the foods" };

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * `mine`, started from `base`, with what changed elsewhere since: a field left
 * alone here takes the new value, one changed on both sides stays as typed here
 * and is named in `clashes`.
 */
export function rebase(
  base: Draft,
  mine: Draft,
  theirs: Draft,
): { draft: Draft; clashes: string[] } {
  let draft = mine;
  const clashes: string[] = [];
  for (const key of Object.keys(theirs) as (keyof Draft)[]) {
    if (same(theirs[key], base[key]) || same(theirs[key], mine[key])) continue;
    if (same(mine[key], base[key])) draft = { ...draft, [key]: theirs[key] };
    else if (key in NAMES) clashes.push(NAMES[key as keyof typeof NAMES]);
  }
  return { draft, clashes };
}
