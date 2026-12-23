import { describe, expect, test } from "bun:test";
import { rebase } from "./draft";
import type { Draft } from "./MealEditor";

const food = (kcal: number) => ({
  name: "Rice",
  quantity: "1",
  kcal,
  protein: 4,
  carbs: 44,
  fat: 1,
});
const base: Draft = { title: "Lunch", mealType: "lunch", date: "2026-10-26", items: [food(200)] };

describe("rebase", () => {
  test("takes what changed elsewhere, keeps what was typed here", () => {
    const mine = { ...base, title: "Office lunch" };
    const theirs = { ...base, items: [food(700)] };
    expect(rebase(base, mine, theirs)).toEqual({
      draft: { ...base, title: "Office lunch", items: [food(700)] },
      clashes: [],
    });
  });

  test("a field changed on both sides stays as typed, and is named", () => {
    const mine = { ...base, title: "Mine", items: [food(300)] };
    const theirs = { ...base, title: "Theirs", items: [food(300)] };
    expect(rebase(base, mine, theirs)).toEqual({ draft: mine, clashes: ["the name"] });
    // Told once: the next save is a choice.
    expect(rebase(theirs, mine, theirs)).toEqual({ draft: mine, clashes: [] });
  });
});
