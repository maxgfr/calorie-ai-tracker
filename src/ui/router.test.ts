import { describe, expect, test } from "bun:test";
import { href, parseRoute, type Route } from "./router";

describe("router", () => {
  test("round-trips every route", () => {
    const routes: Route[] = [
      { name: "day" },
      { name: "day", date: "2026-10-20" },
      { name: "log", date: "2026-10-20" },
      { name: "edit", id: "abc" },
      { name: "week", date: "2026-10-19" },
      { name: "goals" },
      { name: "coach", ask: "How did I do?" },
      { name: "settings" },
    ];
    for (const r of routes) expect(parseRoute(href(r))).toEqual(r);
  });

  test("a question about an earlier week keeps its week", () => {
    const route: Route = { name: "coach", ask: "How did I do?", week: "2026-10-19" };
    expect(parseRoute(href(route))).toEqual(route);
    expect(parseRoute("#/coach?ask=Hi&week=2026-02-31")).toEqual({ name: "coach", ask: "Hi" });
  });

  test("anything unknown is today", () => {
    expect(parseRoute("")).toEqual({ name: "day" });
    expect(parseRoute("#/nope/zzz")).toEqual({ name: "day" });
    expect(parseRoute("#/day/not-a-date")).toEqual({ name: "day" });
  });

  test("a date that does not exist is left out: a meal logged on it would never show", () => {
    expect(parseRoute("#/log/2026-02-31")).toEqual({ name: "log" });
    expect(parseRoute("#/day/2026-13-45")).toEqual({ name: "day" });
    expect(parseRoute("#/log/2028-02-29")).toEqual({ name: "log", date: "2028-02-29" });
  });
});
