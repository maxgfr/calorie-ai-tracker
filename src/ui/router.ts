/** Hash routes, so the app works from any folder of GitHub Pages. */
import { useEffect, useState } from "react";
import { realDay } from "../data/dates";

export type Route =
  | { name: "day"; date?: string }
  | { name: "log"; date?: string }
  | { name: "edit"; id: string }
  | { name: "week"; date?: string }
  | { name: "goals" }
  | { name: "coach"; ask?: string; week?: string }
  | { name: "settings" };

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A day of the calendar: a meal logged on 31 February would never show. */
const isDay = (key: string) => DATE.test(key) && realDay(key) === key;

export function parseRoute(hash: string): Route {
  const [path = "", query = ""] = hash.replace(/^#\/?/, "").split("?");
  const [name, arg] = path.split("/");
  const date = arg && isDay(arg) ? arg : undefined;
  switch (name) {
    case "log":
      return date ? { name: "log", date } : { name: "log" };
    case "edit":
      return arg ? { name: "edit", id: arg } : { name: "day" };
    case "week":
      return date ? { name: "week", date } : { name: "week" };
    case "goals":
      return { name: "goals" };
    case "coach": {
      const params = new URLSearchParams(query);
      const ask = params.get("ask");
      const week = params.get("week");
      if (!ask) return { name: "coach" };
      return week && isDay(week) ? { name: "coach", ask, week } : { name: "coach", ask };
    }
    case "settings":
      return { name: "settings" };
    default:
      return date ? { name: "day", date } : { name: "day" };
  }
}

export function href(route: Route): string {
  switch (route.name) {
    case "day":
      return route.date ? `#/day/${route.date}` : "#/";
    case "log":
      return route.date ? `#/log/${route.date}` : "#/log";
    case "edit":
      return `#/edit/${route.id}`;
    case "week":
      return route.date ? `#/week/${route.date}` : "#/week";
    case "coach":
      if (!route.ask) return "#/coach";
      return `#/coach?ask=${encodeURIComponent(route.ask)}${route.week ? `&week=${route.week}` : ""}`;
    default:
      return `#/${route.name}`;
  }
}

/**
 * `replace` takes the place of the current page in the history, for a form that
 * is done (a saved or deleted meal): Back then skips it.
 */
export function go(route: Route, { replace = false } = {}): void {
  if (replace) location.replace(href(route));
  else location.hash = href(route);
}

let ownQuestion: string | null = null;

/** Opens the coach and asks it this right away, about the week of that day when it is not the current one. */
export function askCoach(ask: string, week?: string): void {
  ownQuestion = ask;
  go({ name: "coach", ask, ...(week ? { week } : {}) });
}

/**
 * Whether the app itself asked this. A question in a link someone sent only fills
 * the message box: it would go out with the user's data, on the user's key.
 */
export function isOwnQuestion(ask: string): boolean {
  const own = ownQuestion === ask;
  ownQuestion = null;
  return own;
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(location.hash));
  useEffect(() => {
    const on = () => {
      setRoute(parseRoute(location.hash));
      window.scrollTo({ top: 0 });
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}
