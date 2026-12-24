/** Chat with a coach that sees your goals and your week. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { AiError, canSearch } from "../ai/call";
import { coachReply } from "../ai/coach";
import { addDays, weekStart } from "../data/dates";
import * as db from "../data/db";
import { type AnswerEnd, type ChatMessage, newId } from "../data/model";
import { streak, weekSummary } from "../data/stats";
import { Button, Icon, Notice, PageTitle, Spinner } from "./kit";
import { go, isOwnQuestion } from "./router";
import { useApp } from "./state";

const STARTERS = [
  "What should I eat for dinner to hit my protein goal?",
  "How did I do this week?",
  "Give me 3 high-protein snacks under 200 kcal.",
  "Why am I always over on weekends?",
];

/** Shown under an answer that did not end on its own. */
const END_NOTES: Record<AnswerEnd, string> = {
  stopped: "Stopped.",
  length: "Cut off at the model's length limit: ask it to go on.",
  truncated: "Cut off: the connection closed before the end.",
  refusal: "The model declined to go further.",
  "content-filter": "Cut off by the provider's content filter.",
};

/** The composer grows with its text up to this height, then scrolls. */
const COMPOSER_MAX = 160;

export function Coach({
  ask,
  week: asked,
}: {
  ask?: string | undefined;
  /** A day of the week the question is about, when it is not the current one. */
  week?: string | undefined;
}) {
  const { entries, profile, goals, settings, revision, today } = useApp();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<{ message: string; retry: boolean } | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  /** The question asked last on this screen: its exchange starts at the top. */
  const [turn, setTurn] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const reveal = useRef<string | null>(null);
  const handed = useRef(false);
  /** Messages the storage refused so far. */
  const unsaved = useRef(new Map<string, ChatMessage>());
  const [notKept, setNotKept] = useState(false);

  const context = useMemo(() => {
    const start = weekStart(today);
    const week = weekSummary(entries, start, goals);
    const during = (first: string) =>
      entries.filter((e) => e.date >= first && e.date <= addDays(first, 6));
    const other = asked ? weekStart(asked) : start;
    const about =
      other === start
        ? {}
        : {
            about: {
              week: weekSummary(entries, other, goals),
              entries: during(other),
            },
          };
    return {
      profile,
      goals,
      week,
      today,
      entries: during(start),
      streak: streak(entries, today),
      ...about,
    };
  }, [entries, profile, goals, today, asked]);

  // Read again after a sync brings messages from another device.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-read on each sync
  useEffect(() => {
    void db
      .chatHistory()
      .then((stored) => {
        const known = new Set(stored.map((m) => m.id));
        const others = [...unsaved.current.values()].filter((m) => !known.has(m.id));
        setMessages([...stored, ...others].sort((a, b) => a.time - b.time));
      })
      .finally(() => setLoaded(true));
  }, [revision]);

  useEffect(() => () => abort.current?.abort(), []);

  // Open on the latest exchange. The whole page scrolls, so its very bottom
  // keeps the last answer clear of the composer and the tab bar.
  useEffect(() => {
    if (loaded) window.scrollTo({ top: document.documentElement.scrollHeight });
  }, [loaded]);

  // A new question goes to the top of the screen: its answer is read from the start.
  // biome-ignore lint/correctness/useExhaustiveDependencies: run once the question is rendered
  useEffect(() => {
    if (!reveal.current) return;
    document.getElementById(`m-${reveal.current}`)?.scrollIntoView({ block: "start" });
    reveal.current = null;
  }, [messages]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: measure on each change of the text
  useLayoutEffect(() => {
    const el = composer.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, COMPOSER_MAX)}px`;
  }, [input]);

  /** Stores a message, and those refused before it; says so while some are only on this page. */
  async function keep(message: ChatMessage) {
    unsaved.current.set(message.id, message);
    for (const m of [...unsaved.current.values()]) {
      await db.putChat(m).then(
        () => unsaved.current.delete(m.id),
        () => {},
      );
    }
    setNotKept(unsaved.current.size > 0);
  }

  /** Answers the last question of `history`. */
  async function answer(history: ChatMessage[]) {
    if (!settings) return;
    setError(null);
    abort.current = new AbortController();
    setStreaming("");
    setSearching(false);
    try {
      const a = await coachReply({ settings, signal: abort.current.signal }, context, history, {
        onText: (t) => {
          setSearching(false);
          setStreaming(t);
        },
        onSearch: () => setSearching(true),
      });
      const reply: ChatMessage = {
        id: newId(),
        role: "assistant",
        text: a.text,
        time: Date.now(),
        ...(a.end ? { end: a.end } : {}),
        ...(a.sources ? { sources: a.sources } : {}),
      };
      await keep(reply);
      setMessages((m) => [...m, reply]);
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "AbortError")) {
        setError({
          message: err instanceof Error ? err.message : String(err),
          // A refused key or a model that cannot take the request fails the same way again.
          retry: !(err instanceof AiError) || err.retryable,
        });
      }
    } finally {
      setStreaming(null);
      setSearching(false);
    }
  }

  async function send(text: string) {
    if (!settings || !text.trim() || streaming !== null) return;
    const question: ChatMessage = {
      id: newId(),
      role: "user",
      text: text.trim(),
      time: Date.now(),
    };
    const history = [...messages, question];
    reveal.current = question.id;
    setTurn(question.id);
    setMessages(history);
    setInput("");
    setConfirmClear(false);
    await keep(question);
    await answer(history);
  }

  // A question handed over by another view (the week's "Ask the coach").
  useEffect(() => {
    if (ask && settings && loaded && !handed.current) {
      handed.current = true;
      history.replaceState(null, "", "#/coach");
      if (isOwnQuestion(ask)) void send(ask);
      else setInput(ask);
    }
  });

  if (!settings) {
    return (
      <>
        <PageTitle title="Coach" />
        <div className="card grid gap-3">
          <p>The coach needs a model. Connect one in Settings.</p>
          <div>
            <Button icon="gear" onClick={() => go({ name: "settings" })}>
              Open settings
            </Button>
          </div>
        </div>
      </>
    );
  }

  const busy = streaming !== null;
  const searches = canSearch(settings);
  const unanswered = messages.at(-1)?.role === "user";
  // On a touch keyboard Enter makes a new line; the send button sends.
  const enterSends = !window.matchMedia("(pointer: coarse)").matches;
  const split = turn ? messages.findIndex((m) => m.id === turn) : -1;
  const earlier = split < 0 ? messages : messages.slice(0, split);
  const current = split < 0 ? [] : messages.slice(split);

  const tail = (
    <>
      {busy && streaming ? (
        <Bubble message={{ id: "live", role: "assistant", text: streaming, time: 0 }} live />
      ) : null}
      {busy && (searching || !streaming) ? (
        <div className="flex items-center gap-2 text-sm text-stone-500 dark:text-stone-400">
          <Spinner /> {searching ? "Searching the web…" : "Thinking…"}
        </div>
      ) : null}
      {error ? (
        <Notice tone="error">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <span>{error.message}</span>
            {error.retry && unanswered && !busy ? (
              <button
                type="button"
                className="inline-flex items-center gap-1 font-semibold underline underline-offset-2"
                onClick={() => void answer(messages)}
              >
                <Icon name="retry" className="size-4" />
                Try again
              </button>
            ) : null}
          </div>
        </Notice>
      ) : null}
      {notKept ? (
        <Notice tone="error">
          The last messages are not saved: this site's storage in your browser is full or blocked.
          They are gone once you leave this page.
        </Notice>
      ) : null}
    </>
  );

  return (
    <div className="flex min-h-[calc(100dvh-11rem)] flex-col">
      <PageTitle
        title="Coach"
        subtitle={
          searches
            ? "Knows your goals and this week's meals, and searches the web."
            : "Knows your goals and this week's meals."
        }
      >
        {messages.length === 0 ? null : confirmClear ? (
          <div className="flex items-center gap-1">
            <span className="mr-1 text-sm text-stone-600 dark:text-stone-300">
              Clear the conversation?
            </span>
            <Button
              variant="danger"
              onClick={() =>
                void db.clearChat().then(
                  () => {
                    unsaved.current.clear();
                    setNotKept(false);
                    setMessages([]);
                    setTurn(null);
                    setError(null);
                    setConfirmClear(false);
                  },
                  () => {
                    setError({ message: db.NOT_DELETED, retry: false });
                    setConfirmClear(false);
                  },
                )
              }
            >
              Clear
            </Button>
            <Button variant="ghost" onClick={() => setConfirmClear(false)}>
              Cancel
            </Button>
          </div>
        ) : (
          <Button
            variant="ghost"
            icon="trash"
            disabled={busy}
            onClick={() => setConfirmClear(true)}
          >
            Clear
          </Button>
        )}
      </PageTitle>

      <div className="flex-1 space-y-3" role="log" aria-label="Conversation" aria-busy={busy}>
        {messages.length === 0 && !busy ? (
          <div className="grid gap-2">
            <p className="text-sm text-stone-500 dark:text-stone-400">Try one of these:</p>
            <div className="flex flex-wrap gap-2">
              {STARTERS.map((s) => (
                <button
                  key={s}
                  type="button"
                  className="chip text-left"
                  onClick={() => void send(s)}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        {earlier.map((m) => (
          <Bubble key={m.id} message={m} />
        ))}
        {split < 0 ? (
          tail
        ) : (
          // The exchange under way takes a screen, so its question can sit at the top.
          <div className="min-h-[calc(100dvh-15rem)] space-y-3 sm:min-h-[calc(100dvh-11rem)]">
            {current.map((m) => (
              <Bubble key={m.id} message={m} />
            ))}
            {tail}
          </div>
        )}
      </div>

      <form
        className="sticky bottom-[calc(5rem+env(safe-area-inset-bottom))] mt-4 flex items-end gap-2 rounded-2xl border border-stone-200 bg-white/90 p-2 shadow-lg backdrop-blur focus-within:border-brand-500 sm:bottom-4 dark:border-stone-800 dark:bg-stone-900/90"
        onSubmit={(e) => {
          e.preventDefault();
          void send(input);
        }}
      >
        <textarea
          ref={composer}
          rows={1}
          className="max-h-40 min-w-0 flex-1 resize-none bg-transparent px-2 py-1.5 text-base outline-none placeholder:text-stone-500 sm:text-sm dark:placeholder:text-stone-400"
          placeholder="Ask about your meals, goals, ideas…"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (enterSends && e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send(input);
            }
          }}
          enterKeyHint={enterSends ? "send" : "enter"}
          aria-label="Message"
        />
        {busy ? (
          <Button variant="secondary" icon="stop" onClick={() => abort.current?.abort()}>
            Stop
          </Button>
        ) : (
          <Button type="submit" disabled={!input.trim()} aria-label="Send">
            <Icon name="send" className="size-4" />
          </Button>
        )}
      </form>
    </div>
  );
}

/** Links leave the app; a wide table scrolls inside the bubble. */
const MARKDOWN: Components = {
  a: ({ node: _, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
  table: ({ node: _, ...props }) => (
    <div className="overflow-x-auto">
      <table {...props} />
    </div>
  ),
};

function Bubble({ message, live = false }: { message: ChatMessage; live?: boolean }) {
  const mine = message.role === "user";
  return (
    <div
      id={`m-${message.id}`}
      className={`flex scroll-mt-20 flex-col gap-1 ${mine ? "items-end" : "items-start"}`}
    >
      <div
        className={`max-w-[85%] min-w-0 rounded-2xl px-4 py-2.5 text-sm leading-relaxed wrap-anywhere ${
          mine
            ? "rounded-br-md bg-brand-700 whitespace-pre-wrap text-white"
            : "markdown rounded-bl-md border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900"
        }`}
      >
        {mine ? (
          message.text
        ) : (
          // The coach answers in Markdown: no raw HTML, and no images, which the CSP blocks.
          <Markdown remarkPlugins={[remarkGfm]} components={MARKDOWN} disallowedElements={["img"]}>
            {message.text}
          </Markdown>
        )}
      </div>
      {!mine && !live && message.sources?.length ? <Sources sources={message.sources} /> : null}
      {mine || live ? null : (
        <div className="flex flex-wrap items-center gap-x-3 px-1 text-xs text-stone-500 dark:text-stone-400">
          <CopyButton text={message.text} />
          {message.end ? (
            <span className={message.end === "stopped" ? "" : "text-amber-700 dark:text-amber-400"}>
              {END_NOTES[message.end]}
            </span>
          ) : null}
        </div>
      )}
    </div>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** The pages a web search brought, under the answer that used them. */
function Sources({ sources }: { sources: NonNullable<ChatMessage["sources"]> }) {
  return (
    <details className="max-w-[85%] px-1 text-xs text-stone-500 dark:text-stone-400">
      <summary className="cursor-pointer select-none hover:text-stone-900 dark:hover:text-white">
        {sources.length === 1 ? "1 source" : `${sources.length} sources`} from the web
      </summary>
      <ol className="mt-1 grid list-decimal gap-0.5 pl-5">
        {sources.map((s) => (
          <li key={s.url} className="min-w-0 truncate">
            <a
              href={/^https?:\/\//i.test(s.url) ? s.url : undefined}
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-2 hover:text-stone-900 dark:hover:text-white"
            >
              {s.title || hostOf(s.url)}
            </a>
            {s.title ? <span className="ml-1">{hostOf(s.url)}</span> : null}
          </li>
        ))}
      </ol>
    </details>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <button
      type="button"
      className="-mx-1 inline-flex items-center gap-1 rounded-md px-1 py-0.5 transition hover:text-stone-900 focus-visible:outline-2 focus-visible:outline-brand-500 dark:hover:text-white"
      onClick={() =>
        void navigator.clipboard.writeText(text).then(
          () => setCopied(true),
          () => undefined,
        )
      }
    >
      <Icon name={copied ? "check" : "copy"} className="size-3.5" />
      {copied ? "Copied" : "Copy"}
    </button>
  );
}
