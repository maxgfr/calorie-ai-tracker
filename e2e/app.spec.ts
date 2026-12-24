import { expect, type Page, test } from "@playwright/test";

const ENDPOINT = "https://llm.test/v1";

const MEAL = {
  title: "Oatmeal breakfast",
  mealType: "breakfast",
  items: [
    { name: "Oatmeal", quantity: "60 g", kcal: 230, protein: 8, carbs: 40, fat: 4 },
    { name: "Banana", quantity: "1 medium", kcal: 105, protein: 1.3, carbs: 27, fat: 0.4 },
  ],
  confidence: "high",
  notes: "Made with water.",
  heard: "",
};

/** No network: the catalog falls back to models.json, the model answers from here. */
async function offline(page: Page, errors: string[]) {
  // The catalog APIs are cut on purpose: their failed loads are expected.
  page.on("console", (m) => {
    if (m.type() === "error" && !m.text().startsWith("Failed to load resource"))
      errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route(/models\.dev|openrouter\.ai\/api\/v1\/models/, (r) => r.abort());
  await page.route(`${ENDPOINT}/**`, async (route) => {
    const cors = {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "*",
      "access-control-allow-methods": "*",
    };
    if (route.request().method() === "OPTIONS")
      return route.fulfill({ status: 204, headers: cors });
    if (route.request().url().endsWith("/models")) {
      return route.fulfill({ headers: cors, json: { data: [{ id: "mock-model" }] } });
    }
    if (route.request().url().endsWith("/audio/transcriptions")) {
      return route.fulfill({ headers: cors, json: { text: "oatmeal with a banana" } });
    }
    return route.fulfill({
      headers: cors,
      json: {
        id: "cmpl-1",
        object: "chat.completion",
        created: 1,
        model: "mock-model",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: JSON.stringify(MEAL) },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
      },
    });
  });
}

async function connectModel(page: Page) {
  await page.goto("./#/settings");
  await page.getByRole("tab", { name: "Local / custom" }).click();
  await page.getByLabel("Endpoint (OpenAI-compatible)").fill(ENDPOINT);
  await page.getByLabel("Model", { exact: true }).fill("mock-model");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
}

test("loads under the CSP with no error and navigates", async ({ page }) => {
  const errors: string[] = [];
  await offline(page, errors);
  await page.goto("./");
  await expect(page.getByRole("heading", { name: "Today" })).toBeVisible();
  for (const name of ["Week", "Goals", "Coach", "Today"]) {
    await page
      .getByRole("navigation", { name: "Main" })
      .first()
      .getByRole("link", { name })
      .click();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test("logs a meal with the AI and shows it today and in the week", async ({ page }) => {
  const errors: string[] = [];
  await offline(page, errors);
  await connectModel(page);

  await page.goto("./#/log");
  await page.getByPlaceholder(/What did you eat/).fill("oatmeal with a banana");
  await page.getByRole("button", { name: "Estimate" }).click();
  await expect(page.getByLabel("Food").first()).toHaveValue("Oatmeal");
  await page.getByRole("button", { name: "Save meal" }).click();

  await expect(page.getByRole("heading", { name: "Today" })).toBeVisible();
  await expect(page.getByText("Oatmeal breakfast")).toBeVisible();
  await expect(page.getByText("335", { exact: true }).first()).toBeVisible();

  await page.goto("./#/week");
  await expect(page.getByText("1/7")).toBeVisible();

  await page.reload();
  await page.goto("./");
  await expect(page.getByText("Oatmeal breakfast")).toBeVisible();
  expect(errors).toEqual([]);
});

test("goals persist after a reload", async ({ page }) => {
  const errors: string[] = [];
  await offline(page, errors);
  await page.goto("./#/goals");
  await page.getByRole("button", { name: "Lose weight" }).click();
  await page.getByRole("button", { name: "Use the baseline" }).click();
  await page.getByLabel("Calories").fill("1850");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Calories")).toHaveValue("1850");
  await page.goto("./");
  await expect(page.getByText("of 1850 kcal")).toBeVisible();
  expect(errors).toEqual([]);
});

test("a full storage (at the old address, many sites shared it): says what is not saved", async ({
  page,
}) => {
  const errors: string[] = [];
  await offline(page, errors);
  await page.addInitScript(() => {
    const full = () => {
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    };
    Storage.prototype.setItem = full;
    IDBObjectStore.prototype.put = full;
    IDBObjectStore.prototype.add = full;
  });
  await page.goto("./#/settings");
  await page.getByRole("tab", { name: "Local / custom" }).click();
  await page.getByLabel("Endpoint (OpenAI-compatible)").fill(ENDPOINT);
  await page.getByLabel("Model", { exact: true }).fill("mock-model");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(/kept for this page only/)).toBeVisible();
  await expect(page.getByText("Saved.")).toHaveCount(0);

  await page.goto("./#/log");
  await page.getByPlaceholder(/What did you eat/).fill("oatmeal with a banana");
  await page.getByRole("button", { name: "Estimate" }).click();
  await page.getByRole("button", { name: "Save meal" }).click();
  await expect(page.getByText(/^Not saved/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Save meal" })).toBeEnabled();

  await page.goto("./#/goals");
  await page.getByRole("button", { name: "Use the baseline" }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(/^Not saved/)).toBeVisible();
  await expect(page.getByText("Saved.")).toHaveCount(0);
  expect(errors).toEqual([]);
});

async function record(page: Page) {
  await page.goto("./#/log");
  await page.getByRole("tab", { name: "Voice" }).click();
  await page.getByRole("button", { name: "Start recording" }).click();
  await page.waitForTimeout(1200);
  await page.getByRole("button", { name: "Stop and estimate" }).click();
}

test("voice goes straight to a model that hears audio", async ({ page }) => {
  const errors: string[] = [];
  await offline(page, errors);
  let body = "";
  await page.route("https://openrouter.ai/api/v1/chat/completions", async (route) => {
    body = route.request().postData() ?? "";
    await route.fulfill({
      headers: { "access-control-allow-origin": "*" },
      json: {
        id: "cmpl-2",
        object: "chat.completion",
        created: 1,
        model: "google/gemini-3-flash-preview",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: JSON.stringify({ ...MEAL, heard: "oatmeal with a banana" }),
            },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
      },
    });
  });
  await page.goto("./#/settings");
  await page.getByLabel("Provider").selectOption("openrouter");
  await page.getByPlaceholder("Search models…").fill("gemini-3-flash-preview");
  await page
    .getByRole("option", { name: /gemini-3-flash-preview|Gemini 3 Flash Preview/i })
    .first()
    .click();
  await page.getByLabel(/API key/).fill("sk-or-test-123456");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("The recording goes straight to your model.")).toBeVisible();

  await record(page);
  await expect(page.getByLabel("Food").first()).toHaveValue("Oatmeal");
  expect(body).toContain("input_audio");
  expect(body).toContain('"format":"wav"');
  await page.getByRole("button", { name: "Save meal" }).click();
  await expect(page.getByText("Oatmeal breakfast")).toBeVisible();
  expect(errors).toEqual([]);
});

test("voice goes through the provider's transcription otherwise", async ({ page }) => {
  const errors: string[] = [];
  await offline(page, errors);
  const calls: string[] = [];
  await page.route("https://api.mistral.ai/v1/**", async (route) => {
    const url = route.request().url();
    calls.push(url.replace("https://api.mistral.ai/v1/", ""));
    const cors = { "access-control-allow-origin": "*" };
    if (url.endsWith("/audio/transcriptions")) {
      return route.fulfill({
        headers: cors,
        json: { model: "voxtral-mini-latest", text: "oatmeal with a banana", language: "en" },
      });
    }
    return route.fulfill({
      headers: cors,
      json: {
        id: "cmpl-3",
        object: "chat.completion",
        created: 1,
        model: "mistral-large-latest",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: JSON.stringify(MEAL) },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
      },
    });
  });
  await page.goto("./#/settings");
  await page.getByLabel("Provider").selectOption("mistral");
  await page.getByLabel(/API key/).fill("mistral-test-123456");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(/Your provider transcribes the recording/)).toBeVisible();
  await record(page);
  await expect(page.getByLabel("Food").first()).toHaveValue("Oatmeal");
  await expect(page.getByPlaceholder(/What did you eat/)).toHaveCount(0);
  expect(calls).toEqual(["audio/transcriptions", "chat/completions"]);
  expect(errors).toEqual([]);
});

/** The coach streams: an OpenAI-compatible stream with one answer. */
async function streamingCoach(page: Page, answer: string) {
  await page.route(`${ENDPOINT}/chat/completions`, (route) => {
    const chunk = (delta: object, finish: string | null) =>
      `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "mock-model", choices: [{ index: 0, delta, finish_reason: finish }] })}`;
    const body = [
      chunk({ role: "assistant", content: answer }, null),
      chunk({}, "stop"),
      "data: [DONE]",
      "",
    ].join("\n\n");
    return route.fulfill({
      headers: { "access-control-allow-origin": "*", "content-type": "text/event-stream" },
      body,
    });
  });
}

test("the coach works with a model connected, and Back goes through the tabs", async ({ page }) => {
  const errors: string[] = [];
  await offline(page, errors);
  await streamingCoach(
    page,
    [
      "You did **great** this week.",
      "",
      "- Protein on target",
      "- Fewer snacks",
      "",
      "| Day | kcal |",
      "| --- | ---: |",
      "| Mon | 1950 |",
      "",
      "<script>alert(1)</script> ![x](https://example.com/x.png)",
    ].join("\n"),
  );
  await connectModel(page);
  const nav = page.getByRole("navigation", { name: "Main" }).first();

  await nav.getByRole("link", { name: "Today" }).click();
  await nav.getByRole("link", { name: "Coach" }).click();
  await page.getByRole("button", { name: "How did I do this week?" }).click();
  // The answer is rendered from Markdown, without raw HTML or images.
  const answer = page.locator(".markdown");
  await expect(answer.locator("strong")).toHaveText("great");
  await expect(answer.getByRole("listitem")).toHaveText(["Protein on target", "Fewer snacks"]);
  await expect(answer.getByRole("cell", { name: "1950" })).toBeVisible();
  await expect(answer.locator("script, img")).toHaveCount(0);

  await nav.getByRole("link", { name: "Week" }).click();
  await expect(page.getByRole("heading", { name: "This week" })).toBeVisible();
  await page.goBack();
  await expect(answer.locator("strong")).toHaveText("great");
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Today" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("the coach offers to try again after a failure, and asks before clearing", async ({
  page,
}) => {
  const errors: string[] = [];
  await offline(page, errors);
  await streamingCoach(page, "Lentils and eggs.");
  // Added last, so checked first: the first question fails, its own retry included.
  let failures = 2;
  await page.route(`${ENDPOINT}/chat/completions`, (route) => {
    if (failures === 0) return route.fallback();
    failures--;
    return route.fulfill({
      status: 500,
      headers: { "access-control-allow-origin": "*" },
      json: { error: { message: "upstream down" } },
    });
  });
  await connectModel(page);
  await page.goto("./#/coach");

  const message = page.getByLabel("Message");
  await message.fill("Dinner idea?");
  await message.press("Enter");
  await expect(page.getByText(/The provider ran into an error/)).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("Lentils and eggs.")).toBeVisible();
  await expect(page.getByText("Dinner idea?")).toHaveCount(1);

  await page.getByRole("button", { name: "Clear" }).click();
  await expect(page.getByText("Clear the conversation?")).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText("Lentils and eggs.")).toBeVisible();
  await page.getByRole("button", { name: "Clear" }).click();
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(page.getByRole("button", { name: "How did I do this week?" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("Back after saving a meal does not reopen the form", async ({ page }) => {
  const errors: string[] = [];
  await offline(page, errors);
  await connectModel(page);
  await page.goto("./#/week");
  await page.goto("./#/log");
  await page.getByPlaceholder(/What did you eat/).fill("oatmeal with a banana");
  await page.getByRole("button", { name: "Estimate" }).click();
  await page.getByRole("button", { name: "Save meal" }).click();
  await expect(page.getByText("Oatmeal breakfast")).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "This week" })).toBeVisible();
  expect(errors).toEqual([]);
});

/** One repository file on a mocked GitHub, shared by every page of the test. */
function mockGitHub() {
  const repo = { content: null as string | null, sha: 0 };
  const cors = {
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "*",
    "access-control-allow-methods": "*",
  };
  return async (page: Page) => {
    await page.route("https://api.github.com/repos/me/calorie-data/contents/**", (route) => {
      const req = route.request();
      if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
      if (req.headers().authorization !== "Bearer github_pat_test") {
        return route.fulfill({ status: 401, headers: cors, json: { message: "Bad credentials" } });
      }
      if (req.method() === "PUT") {
        const body = req.postDataJSON() as { content: string; sha?: string };
        if ((body.sha ?? null) !== (repo.content ? `sha-${repo.sha}` : null)) {
          return route.fulfill({ status: 409, headers: cors, json: { message: "conflict" } });
        }
        repo.content = body.content;
        repo.sha++;
        return route.fulfill({ headers: cors, json: { content: { sha: `sha-${repo.sha}` } } });
      }
      if (!repo.content) {
        return route.fulfill({ status: 404, headers: cors, json: { message: "Not Found" } });
      }
      return route.fulfill({
        headers: cors,
        json: { sha: `sha-${repo.sha}`, encoding: "base64", content: repo.content },
      });
    });
  };
}

async function connectGitHub(page: Page, token = "github_pat_test") {
  await page.goto("./#/settings");
  await page.getByLabel("Repository").fill("me/calorie-data");
  await page.getByLabel("GitHub token").fill(token);
  await page.getByRole("button", { name: "Connect and sync" }).click();
}

test("syncs meals and goals between two devices through GitHub", async ({ browser }) => {
  const errors: string[] = [];
  const github = mockGitHub();
  const laptop = await (await browser.newContext()).newPage();
  const phone = await (await browser.newContext()).newPage();
  for (const page of [laptop, phone]) {
    await offline(page, errors);
    await github(page);
  }

  await connectModel(laptop);
  await laptop.goto("./#/log");
  await laptop.getByPlaceholder(/What did you eat/).fill("oatmeal with a banana");
  await laptop.getByRole("button", { name: "Estimate" }).click();
  await laptop.getByRole("button", { name: "Save meal" }).click();
  await expect(laptop.getByText("Oatmeal breakfast")).toBeVisible();

  await connectGitHub(phone, "wrong");
  await expect(phone.getByText("GitHub refused the token.")).toBeVisible();
  await expect(phone.getByRole("button", { name: "Connect and sync" })).toBeVisible();

  await connectGitHub(laptop);
  await expect(laptop.getByText(/Last synced/)).toBeVisible();

  await connectGitHub(phone);
  await expect(phone.getByText(/Last synced/)).toBeVisible();
  await phone.goto("./");
  await expect(phone.getByText("Oatmeal breakfast")).toBeVisible();

  // A change on the phone reaches the laptop on its next sync.
  await phone.goto("./#/goals");
  await phone.getByLabel("Calories").fill("1850");
  await phone.getByRole("button", { name: "Save", exact: true }).click();
  await expect(phone.getByText("Saved.")).toBeVisible();
  await phone.goto("./#/settings");
  await phone.getByRole("button", { name: "Sync now" }).click();
  await expect(phone.getByText(/Last synced/)).toBeVisible();

  await laptop.getByRole("button", { name: "Sync now" }).click();
  await expect(laptop.getByText(/Last synced/)).toBeVisible();
  await laptop.goto("./");
  await expect(laptop.getByText("of 1850 kcal")).toBeVisible();
  expect(errors).toEqual([]);
});

/** Every record of a database, as text: strings as they are, bytes decoded. */
async function dump(page: Page, name: string): Promise<string> {
  return page.evaluate(
    (dbName) =>
      new Promise<string>((resolve, reject) => {
        const req = indexedDB.open(dbName);
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const stores = [...db.objectStoreNames];
          if (stores.length === 0) return resolve("");
          const tx = db.transaction(stores);
          const out: string[] = [];
          const text = (v: unknown): string => {
            if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) {
              const bytes =
                v instanceof ArrayBuffer
                  ? new Uint8Array(v)
                  : new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
              return new TextDecoder().decode(bytes);
            }
            if (v && typeof v === "object") return Object.values(v).map(text).join(" ");
            return String(v);
          };
          for (const s of stores) {
            const all = tx.objectStore(s).getAll();
            all.onsuccess = () => out.push(...all.result.map(text));
          }
          tx.oncomplete = () => {
            db.close();
            resolve(out.join("\n"));
          };
        };
      }),
    name,
  );
}

test("the GitHub token is sealed at rest, and forgotten on disconnect", async ({ page }) => {
  const errors: string[] = [];
  await offline(page, errors);
  await mockGitHub()(page);
  await connectGitHub(page);
  await expect(page.getByText(/Last synced/)).toBeVisible();
  for (const db of ["calorie-ai-tracker", "calorie-ai-tracker-sealed"]) {
    expect(await dump(page, db)).not.toContain("github_pat_test");
  }
  expect(await dump(page, "calorie-ai-tracker-sealed")).not.toBe("");

  await page.reload();
  await expect(page.getByText(/Last synced/)).toBeVisible();
  await page.getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByRole("button", { name: "Connect and sync" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "Connect and sync" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("a token sealed by an older version moves to the sealed store", async ({ page }) => {
  const errors: string[] = [];
  await offline(page, errors);
  const seen: string[] = [];
  page.on("request", (r) => {
    if (r.url().startsWith("https://api.github.com/") && r.method() !== "OPTIONS") {
      seen.push(r.headers().authorization ?? "");
    }
  });
  await mockGitHub()(page);
  await page.goto("./#/settings");
  await expect(page.getByRole("button", { name: "Connect and sync" })).toBeVisible();
  // The layout before: the key and the sealed token in the app's own "meta" store.
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const req = indexedDB.open("calorie-ai-tracker");
        req.onerror = () => reject(req.error);
        req.onsuccess = async () => {
          const db = req.result;
          const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
            "encrypt",
            "decrypt",
          ]);
          const iv = crypto.getRandomValues(new Uint8Array(12));
          const data = await crypto.subtle.encrypt(
            { name: "AES-GCM", iv },
            key,
            new TextEncoder().encode("github_pat_test"),
          );
          const tx = db.transaction("meta", "readwrite");
          tx.objectStore("meta").put(key, "crypto-key");
          tx.objectStore("meta").put(
            { repo: "me/calorie-data", path: "calorie-ai-tracker.json", token: { iv, data } },
            "sync",
          );
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );

  await page.reload();
  await expect(page.getByText(/Last synced/)).toBeVisible();
  expect(seen).toContain("Bearer github_pat_test");
  const meta = await page.evaluate(
    () =>
      new Promise<{ keys: string[]; sync: Record<string, unknown> }>((resolve, reject) => {
        const req = indexedDB.open("calorie-ai-tracker");
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const store = req.result.transaction("meta").objectStore("meta");
          const keys = store.getAllKeys();
          const sync = store.get("sync");
          store.transaction.oncomplete = () => {
            req.result.close();
            resolve({ keys: keys.result.map(String), sync: sync.result });
          };
        };
      }),
  );
  expect(meta.keys).not.toContain("crypto-key");
  expect(meta.sync).not.toHaveProperty("token");
  expect(meta.sync).toMatchObject({ repo: "me/calorie-data" });

  // Still there after another load, from the sealed store this time.
  seen.length = 0;
  await page.reload();
  await expect(page.getByText(/Last synced/)).toBeVisible();
  expect(seen).toContain("Bearer github_pat_test");
  expect(errors).toEqual([]);
});

test("a token the full storage could not keep: said, and not connected after a reload", async ({
  page,
}) => {
  const errors: string[] = [];
  await offline(page, errors);
  await mockGitHub()(page);
  await page.addInitScript(() => {
    for (const method of ["put", "add"] as const) {
      const original = IDBObjectStore.prototype[method];
      IDBObjectStore.prototype[method] = function (this: IDBObjectStore, ...args) {
        if (this.transaction.db.name === "calorie-ai-tracker-sealed") {
          throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
        }
        return original.apply(this, args as Parameters<typeof original>);
      };
    }
  });
  await connectGitHub(page);
  await expect(page.getByText(/kept for this page only/)).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "Connect and sync" })).toBeVisible();
  expect(errors).toEqual([]);
});

/** Logs a meal by hand from the current page's day, without a model. */
async function logByHand(page: Page, title: string, kcal: string, food = title) {
  await page.goto("./#/log");
  await page.getByRole("button", { name: /enter it by hand/i }).click();
  await page.getByLabel("Meal", { exact: true }).fill(title);
  if (food) await page.getByLabel("Food").first().fill(food);
  await page.getByLabel("kcal").first().fill(kcal);
  await page.getByRole("button", { name: "Save meal" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Today" })).toBeVisible();
}

/** Every meal stored, straight from IndexedDB. */
function storedMeals(page: Page) {
  return page.evaluate(
    () =>
      new Promise<{ id: string; title: string; items: { name: string; protein: number }[] }[]>(
        (resolve, reject) => {
          const req = indexedDB.open("calorie-ai-tracker");
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const all = req.result.transaction("entries").objectStore("entries").getAll();
            all.onsuccess = () => {
              req.result.close();
              resolve(all.result);
            };
          };
        },
      ),
  );
}

/** Puts a meal in IndexedDB as another tab would, with a photo when asked. */
function putMeal(page: Page, id: string, title: string, photo = false, date = "") {
  return page.evaluate(
    ([mealId, mealTitle, withPhoto, day]) =>
      new Promise<void>((resolve, reject) => {
        const req = indexedDB.open("calorie-ai-tracker");
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const now = new Date();
          const pad = (n: number) => String(n).padStart(2, "0");
          const tx = req.result.transaction("entries", "readwrite");
          tx.objectStore("entries").put({
            id: mealId,
            date: day || `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
            time: now.getTime(),
            updated: now.getTime(),
            mealType: "lunch",
            title: mealTitle,
            items: [{ name: "Rice", quantity: "1", kcal: 200, protein: 4, carbs: 44, fat: 1 }],
            source: "manual",
            ...(withPhoto ? { photo: new Blob(["jpeg"], { type: "image/jpeg" }) } : {}),
          });
          tx.oncomplete = () => {
            req.result.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    [id, title, photo, date] as const,
  );
}

test("a deleted meal can be brought back", async ({ page }) => {
  await offline(page, []);
  await logByHand(page, "Canteen lunch", "640");
  await page.getByRole("button", { name: "Delete Canteen lunch" }).click();
  await expect(page.getByRole("link", { name: /Canteen lunch/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("link", { name: /Canteen lunch/ })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("link", { name: /Canteen lunch/ })).toBeVisible();
});

test("calories typed next to an empty food name are kept", async ({ page }) => {
  await offline(page, []);
  await logByHand(page, "Canteen lunch", "640", "");
  await expect(page.getByText("640", { exact: true }).first()).toBeVisible();
  expect((await storedMeals(page))[0]?.items).toMatchObject([{ name: "Canteen lunch", kcal: 640 }]);
});

test("numbers take a decimal comma or a point, and can be emptied while typing", async ({
  page,
}) => {
  await offline(page, []);
  await page.goto("./#/log");
  await page.getByRole("button", { name: /enter it by hand/i }).click();
  await page.getByLabel("Meal", { exact: true }).fill("Yogurt");
  await page.getByLabel("Food").first().fill("Yogurt");
  const protein = page.getByLabel("protein").first();
  await protein.click();
  await protein.press("ControlOrMeta+a");
  await protein.press("Backspace");
  await expect(protein).toHaveValue("");
  await protein.pressSequentially("4,5");
  const fat = page.getByLabel("fat").first();
  await fat.press("ControlOrMeta+a");
  await fat.pressSequentially("1.5");
  await page.getByRole("button", { name: "Save meal" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Today" })).toBeVisible();
  expect((await storedMeals(page))[0]?.items).toMatchObject([{ protein: 4.5, fat: 1.5 }]);
});

test("a meal can be entered by hand with a model connected, when the model fails", async ({
  page,
}) => {
  await offline(page, []);
  await connectModel(page);
  await logByHand(page, "Canteen lunch", "640");
  await expect(page.getByRole("link", { name: /Canteen lunch/ })).toBeVisible();
});

test("a photo can come from the library as well as from the camera", async ({ page }) => {
  await offline(page, []);
  await connectModel(page);
  await page.goto("./#/log");
  await page.getByRole("tab", { name: "Photo" }).click();
  await expect(page.locator('input[type="file"][capture]')).toHaveCount(1);
  await expect(page.locator('input[type="file"]:not([capture])')).toHaveCount(1);
});

test("goals being typed survive a sync", async ({ page }) => {
  await offline(page, []);
  await mockGitHub()(page);
  await connectGitHub(page);
  await expect(page.getByText(/Last synced/)).toBeVisible();
  await page.goto("./#/goals");
  await page.getByLabel("Calories").fill("2100");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
  await page.getByLabel("Calories").fill("1850");
  // Back from another app: the page syncs again.
  const synced = page.waitForResponse((r) => r.url().startsWith("https://api.github.com/"));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await synced;
  await page.waitForTimeout(1500);
  await expect(page.getByLabel("Calories")).toHaveValue("1850");
});

/** Reading a photo takes a while, as with hundreds of them: the sync's writes come late. */
async function slowPhotos(page: Page) {
  await page.addInitScript(() => {
    const read = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = async function (this: Blob) {
      await new Promise((r) => setTimeout(r, 1500));
      return read.call(this);
    };
  });
}

test("a meal saved while a sync writes is kept", async ({ page, context }) => {
  await offline(page, []);
  await slowPhotos(page);
  await mockGitHub()(page);
  await page.goto("./");
  await expect(page.getByRole("heading", { name: "Today" })).toBeVisible();
  await putMeal(page, "with-photo", "With a photo", true);
  const other = await context.newPage();
  await offline(other, []);
  await other.goto("./");
  await expect(other.getByRole("link", { name: /With a photo/ })).toBeVisible();

  const pushed = page.waitForRequest(
    (r) => r.url().startsWith("https://api.github.com/") && r.method() === "PUT",
  );
  await connectGitHub(page);
  await pushed;
  await page.waitForTimeout(500);
  await putMeal(other, "meanwhile", "Saved meanwhile");
  await expect(page.getByText(/Last synced/)).toBeVisible();
  expect((await storedMeals(page)).map((m) => m.id).sort()).toEqual(["meanwhile", "with-photo"]);
});

test("deleting everything during a sync leaves nothing behind", async ({ page }) => {
  await offline(page, []);
  await slowPhotos(page);
  await mockGitHub()(page);
  await page.goto("./#/settings");
  await expect(page.getByRole("button", { name: "Connect and sync" })).toBeVisible();
  await putMeal(page, "with-photo", "With a photo", true);
  const pushed = page.waitForRequest(
    (r) => r.url().startsWith("https://api.github.com/") && r.method() === "PUT",
  );
  await connectGitHub(page);
  await pushed;
  await page.waitForTimeout(300);
  await page.getByRole("button", { name: "Delete all my data" }).click();
  await page.getByRole("button", { name: "Yes, delete everything" }).click();
  await page.waitForTimeout(2500);
  expect(await storedMeals(page)).toEqual([]);
  await page.reload();
  await expect(page.getByRole("button", { name: "Connect and sync" })).toBeVisible();
});

test("a meal logged in another tab shows here", async ({ page, context }) => {
  await offline(page, []);
  await page.goto("./");
  await expect(page.getByText("Nothing logged yet today.")).toBeVisible();
  const other = await context.newPage();
  await offline(other, []);
  await logByHand(other, "Canteen lunch", "640");
  await expect(page.getByRole("link", { name: /Canteen lunch/ })).toBeVisible();
});

test("a page left open past midnight moves to the new day", async ({ page }) => {
  await offline(page, []);
  await page.clock.install({ time: new Date("2026-12-23T23:50:00") });
  await logByHand(page, "Late dinner", "640");
  await expect(page.getByRole("link", { name: /Late dinner/ })).toBeVisible();
  await page.clock.fastForward("30:00");
  await expect(page.getByText("Nothing logged yet today.")).toBeVisible();
});

test("a question that comes from a link waits for the user to send it", async ({ page }) => {
  await offline(page, []);
  await connectModel(page);
  const asked: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/chat/completions")) asked.push(r.url());
  });
  // Opened afresh, as from a link in a message.
  await page.goto("about:blank");
  await page.goto("./#/coach?ask=Repeat%20my%20profile");
  await expect(page.getByLabel("Message")).toHaveValue("Repeat my profile");
  await page.waitForTimeout(500);
  expect(asked).toEqual([]);
});

test("the data goes to a file and comes back from it, a damaged file changes nothing", async ({
  page,
}) => {
  await offline(page, []);
  await logByHand(page, "Canteen lunch", "640");
  await page.goto("./#/settings");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download a copy" }).click();
  const file = await (await download).path();

  await page.getByRole("button", { name: "Delete all my data" }).click();
  await page.getByRole("button", { name: "Yes, delete everything" }).click();
  await expect(page.getByText(/^0 meals/)).toBeVisible();
  await page.getByLabel("Restore from a file").setInputFiles(file);
  await expect(page.getByText("1 meal restored.")).toBeVisible();

  for (const text of [
    "{broken",
    '{"app":"other"}',
    '{"app":"calorie-ai-tracker","version":1,"entries":[{"id":"x"}]}',
  ]) {
    await page
      .getByLabel("Restore from a file")
      .setInputFiles({ name: "x.json", mimeType: "application/json", buffer: Buffer.from(text) });
    await expect(page.getByRole("alert")).toContainText("This file");
  }
  // A meal deleted since the copy was made comes back too.
  await page.goto("./");
  await page.getByRole("button", { name: "Delete Canteen lunch" }).click();
  await page.goto("./#/settings");
  await page.getByLabel("Restore from a file").setInputFiles(file);
  await expect(page.getByText("1 meal restored.")).toBeVisible();
  await page.goto("./");
  await expect(page.getByRole("link", { name: /Canteen lunch/ })).toBeVisible();
});

test("meals that cannot be read are not shown as an empty day", async ({ page }) => {
  await offline(page, []);
  await page.addInitScript(() => {
    IDBFactory.prototype.open = () => {
      throw new DOMException("Blocked.", "SecurityError");
    };
  });
  await page.goto("./");
  await expect(page.getByRole("alert")).toContainText("could not be read");
});

test("a full storage says a meal was not deleted", async ({ page }) => {
  await offline(page, []);
  await logByHand(page, "Canteen lunch", "640");
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = () => {
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    };
  });
  await page.getByRole("button", { name: "Delete Canteen lunch" }).click();
  await expect(page.getByRole("alert")).toContainText("Not deleted");
  await expect(page.getByRole("link", { name: /Canteen lunch/ })).toBeVisible();
  // Still there for real, not only on this page.
  expect(await storedMeals(page)).toMatchObject([{ title: "Canteen lunch" }]);
  await page.reload();
  await expect(page.getByRole("link", { name: /Canteen lunch/ })).toBeVisible();
});

test("a meal is saved after the browser closed the database", async ({ page }) => {
  await offline(page, []);
  await logByHand(page, "Canteen lunch", "640");
  // What Safari does to a page in the background, and any browser when site data is cleared.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Storage.clearDataForOrigin", {
    origin: new URL(page.url()).origin,
    storageTypes: "indexeddb",
  });
  await page.waitForTimeout(300);
  await logByHand(page, "Evening soup", "240");
  await expect(page.getByRole("link", { name: /Evening soup/ })).toBeVisible();
});

test("a sync that fails is said on every page, not only in Settings", async ({ page }) => {
  await offline(page, []);
  await mockGitHub()(page);
  await connectGitHub(page);
  await expect(page.getByText(/Last synced/)).toBeVisible();
  await page.route("https://api.github.com/**", (r) =>
    r.fulfill({
      status: 401,
      headers: { "access-control-allow-origin": "*" },
      json: { message: "Bad credentials" },
    }),
  );
  await page.goto("./");
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("GitHub refused the token.");
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 360, height: 740 }, hasTouch: true });

  test("the meal editor fits the screen, and its fields do not make iOS zoom", async ({ page }) => {
    await offline(page, []);
    await page.goto("./#/log");
    await page.getByRole("button", { name: /enter it by hand/i }).click();
    await expect(page.getByLabel("Food").first()).toBeVisible();
    for (const name of ["Food", "Portion", "kcal", "protein", "carbs", "fat"]) {
      const field = page.getByLabel(name, { exact: true }).first();
      const box = await field.boundingBox();
      expect(box?.width, name).toBeGreaterThan(44);
      expect((box?.x ?? 0) + (box?.width ?? 999), name).toBeLessThanOrEqual(360);
      const size = await field.evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize));
      expect(size, name).toBeGreaterThanOrEqual(16);
    }
  });
});

test("the next day is not reachable from today, with the keyboard either", async ({ page }) => {
  await offline(page, []);
  await page.goto("./");
  await expect(page.getByLabel("Next day")).toHaveAttribute("aria-disabled", "true");
  await page.getByLabel("Previous day").focus();
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Next day")).not.toBeFocused();
});

/** The copy of the data that Settings offers, as a file on disk. */
async function downloadCopy(page: Page): Promise<string> {
  await page.goto("./#/settings");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download a copy" }).click();
  return (await download).path();
}

/** Asks the coach, and waits for the answer to be shown. */
async function askTheCoach(page: Page, question: string, answers: number) {
  const message = page.getByLabel("Message");
  await message.fill(question);
  await message.press("Enter");
  await expect(page.locator(".markdown")).toHaveCount(answers);
  await expect(page.getByText(question, { exact: true })).toBeVisible();
}

const daysAgo = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  const pad = (v: number) => String(v).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

test("deleting everything forgets the remembered API key, in the other tabs too", async ({
  page,
  context,
}) => {
  await offline(page, []);
  await page.goto("./#/settings");
  await page.getByRole("tab", { name: "Local / custom" }).click();
  await page.getByLabel("Endpoint (OpenAI-compatible)").fill(ENDPOINT);
  await page.getByLabel("Model", { exact: true }).fill("mock-model");
  await page.getByLabel(/^API key/).fill("local-secret-123456");
  await page.getByLabel(/Remember the key/).check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
  expect(await dump(page, "calorie-ai-secrets")).not.toBe("");
  const other = await context.newPage();
  await offline(other, []);
  await other.goto("./#/coach");
  await expect(other.getByLabel("Message")).toBeVisible();

  await page.getByRole("button", { name: "Delete all my data" }).click();
  await page.getByRole("button", { name: "Yes, delete everything" }).click();
  await expect(page.getByLabel(/^API key/)).toHaveValue("");
  await expect(other.getByText("The coach needs a model.")).toBeVisible();
  for (const tab of [page, other]) {
    await tab.reload();
    await tab.goto("./#/log");
    await expect(tab.getByText("Connect a model first.")).toBeVisible();
  }
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(ENDPOINT);
  expect(await dump(page, "calorie-ai-secrets")).toBe("");
});

test("data that could not be deleted is said, and still shown", async ({ page }) => {
  await offline(page, []);
  await logByHand(page, "Canteen lunch", "640");
  await page.goto("./#/settings");
  await page.evaluate(() => {
    IDBObjectStore.prototype.clear = () => {
      throw new DOMException("Blocked.", "UnknownError");
    };
  });
  await page.getByRole("button", { name: "Delete all my data" }).click();
  await page.getByRole("button", { name: "Yes, delete everything" }).click();
  await expect(page.getByRole("alert")).toContainText("Not deleted");
  await expect(page.getByText(/^1 meal,/)).toBeVisible();
});

for (const told of [true, false]) {
  test(`a sync turned off in one tab stops in the others${told ? "" : ", even one that was not told"}`, async ({
    page,
    context,
  }) => {
    const github = mockGitHub();
    await offline(page, []);
    await github(page);
    await connectGitHub(page);
    await expect(page.getByText(/Last synced/)).toBeVisible();
    const other = await context.newPage();
    await offline(other, []);
    await github(other);
    if (!told) {
      await other.addInitScript(() => Reflect.deleteProperty(globalThis, "BroadcastChannel"));
    }
    await other.goto("./#/settings");
    await expect(other.getByText(/Last synced/)).toBeVisible();

    await page.getByRole("button", { name: "Disconnect" }).click();
    await expect(page.getByRole("button", { name: "Connect and sync" })).toBeVisible();
    await logByHand(page, "Private dinner", "640");
    const sent: string[] = [];
    other.on("request", (r) => {
      if (r.url().startsWith("https://api.github.com/")) sent.push(r.method());
    });
    await other.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await other.waitForTimeout(1500);
    expect(sent).toEqual([]);
    await expect(other.getByRole("button", { name: "Connect and sync" })).toBeVisible();
    await page.reload();
    await page.goto("./#/settings");
    await expect(page.getByRole("button", { name: "Connect and sync" })).toBeVisible();
  });
}

test("restoring a copy keeps an edit made after a deletion was undone", async ({ page }) => {
  await offline(page, []);
  await logByHand(page, "Canteen lunch", "640");
  const file = await downloadCopy(page);
  await page.goto("./");
  await page.getByRole("button", { name: "Delete Canteen lunch" }).click();
  await page.getByRole("button", { name: "Undo" }).click();
  await page.getByRole("link", { name: /Canteen lunch/ }).click();
  await page.getByLabel("Meal", { exact: true }).fill("Half a lunch");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("link", { name: /Half a lunch/ })).toBeVisible();
  await page.goto("./#/settings");
  await page.getByLabel("Restore from a file").setInputFiles(file);
  await expect(page.getByText("0 meals restored.")).toBeVisible();
  expect(await storedMeals(page)).toMatchObject([{ title: "Half a lunch" }]);
});

test("a meal edited in two tabs keeps both edits, and says when they are of the same field", async ({
  page,
  context,
}) => {
  await offline(page, []);
  await logByHand(page, "Canteen lunch", "640");
  const other = await context.newPage();
  await offline(other, []);
  await other.goto("./");
  const edit = async (tab: Page, link: RegExp) => {
    await tab.getByRole("link", { name: link }).click();
    await expect(tab.getByRole("heading", { level: 1, name: "Edit meal" })).toBeVisible();
  };
  await edit(page, /Canteen lunch/);
  await edit(other, /Canteen lunch/);
  await other.getByLabel("Meal", { exact: true }).fill("Office lunch");
  await page.getByLabel("kcal").first().fill("700");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Today" })).toBeVisible();
  await other.getByRole("button", { name: "Save changes" }).click();
  await expect(other.getByRole("heading", { level: 1, name: "Today" })).toBeVisible();
  expect(await storedMeals(page)).toMatchObject([
    { title: "Office lunch", items: [{ kcal: 700 }] },
  ]);

  await expect(page.getByRole("link", { name: /Office lunch/ })).toBeVisible();
  await edit(page, /Office lunch/);
  await edit(other, /Office lunch/);
  await other.getByLabel("Meal", { exact: true }).fill("Lunch with Ana");
  await page.getByLabel("Meal", { exact: true }).fill("Team lunch");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(other.getByText(/also changed elsewhere/)).toContainText("the name");
  await expect(other.getByLabel("Meal", { exact: true })).toHaveValue("Lunch with Ana");
  await other.getByRole("button", { name: "Save changes" }).click();
  await expect(other.getByRole("link", { name: /Lunch with Ana/ })).toBeVisible();
  expect(await storedMeals(page)).toMatchObject([{ title: "Lunch with Ana" }]);
});

test("a partly damaged file gives its good meals, and says what was left out or changed", async ({
  page,
}) => {
  await offline(page, []);
  await page.goto("./#/settings");
  const meal = (id: string, title: string, over: object) => ({
    id,
    title,
    date: "2026-03-01",
    time: Date.parse("2026-03-01T12:00:00Z"),
    mealType: "lunch",
    items: [{ name: title, quantity: "1", kcal: 200, protein: 4, carbs: 44, fat: 1 }],
    source: "manual",
    ...over,
  });
  const file = {
    app: "calorie-ai-tracker",
    version: 1,
    entries: [
      meal("a", "Rice", { items: [{ name: "Rice", quantity: "1", kcal: "640" }] }),
      meal("b", "Soup", { date: "2026-02-31" }),
      meal("c", "Lost", { items: null }),
    ],
  };
  await page.getByLabel("Restore from a file").setInputFiles({
    name: "copy.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(file)),
  });
  const said = page.getByText(/^2 meals restored\./);
  await expect(said).toContainText("1 damaged meal left out");
  await expect(said).toContainText("Soup (2026-03-03)");
  await expect(said).not.toContainText("Rice");
  await page.goto("./#/day/2026-03-03");
  await expect(page.getByRole("link", { name: /Soup/ })).toBeVisible();
  await page.goto("./#/day/2026-03-01");
  await expect(page.getByRole("link", { name: /Rice/ })).toBeVisible();
  await expect(page.getByText("640", { exact: true }).first()).toBeVisible();
});

test("a meal logged by an older version on a day that does not exist can be found", async ({
  page,
}) => {
  await offline(page, []);
  await page.goto("./");
  await expect(page.getByText("Nothing logged yet today.")).toBeVisible();
  await putMeal(page, "lost", "Lost soup", false, "2026-02-31");
  await page.reload();
  await page.goto("./#/day/2026-03-03");
  await expect(page.getByRole("link", { name: /Lost soup/ })).toBeVisible();
});

test("a conversation cleared since the copy was made comes back with it", async ({ page }) => {
  await offline(page, []);
  await streamingCoach(page, "Lentils and eggs.");
  await connectModel(page);
  await page.goto("./#/coach");
  await askTheCoach(page, "Dinner idea?", 1);
  const file = await downloadCopy(page);
  await page.goto("./#/coach");
  await page.getByRole("button", { name: "Clear" }).click();
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(page.locator(".markdown")).toHaveCount(0);
  await askTheCoach(page, "And for lunch?", 1);

  await page.goto("./#/settings");
  await page.getByLabel("Restore from a file").setInputFiles(file);
  await expect(page.getByText(/2 messages of the coach conversation restored/)).toBeVisible();
  await page.reload();
  await page.goto("./#/coach");
  await expect(page.locator(".markdown")).toHaveCount(2);
  const log = (await page.getByRole("log").textContent()) ?? "";
  expect(log.indexOf("Dinner idea?")).toBeGreaterThanOrEqual(0);
  expect(log.indexOf("And for lunch?")).toBeGreaterThan(log.indexOf("Dinner idea?"));
});

test("a meal entered by hand without a model says when it is not saved, and stays typed", async ({
  page,
}) => {
  await offline(page, []);
  await page.goto("./#/log");
  await page.getByRole("button", { name: /enter it by hand/i }).click();
  await page.getByLabel("Meal", { exact: true }).fill("Canteen lunch");
  await page.getByLabel("Food").first().fill("Pasta");
  await page.getByLabel("kcal").first().fill("640");
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = () => {
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    };
  });
  await page.getByRole("button", { name: "Save meal" }).click();
  await expect(page.getByRole("alert")).toContainText("Not saved");
  await expect(page.getByLabel("Meal", { exact: true })).toHaveValue("Canteen lunch");
  await expect(page.getByRole("button", { name: "Save meal" })).toBeEnabled();
});

test("coach messages that are not saved are said, stay on the page, and are saved once there is room", async ({
  page,
  context,
}) => {
  await offline(page, []);
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args) {
      if (this.name === "chat" && (globalThis as { full?: boolean }).full) {
        throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      }
      return put.apply(this, args);
    };
  });
  await streamingCoach(page, "Lentils and eggs.");
  await connectModel(page);
  await page.goto("./#/coach");
  const full = (value: boolean) =>
    page.evaluate((v) => {
      (globalThis as { full?: boolean }).full = v;
    }, value);
  await full(true);
  await askTheCoach(page, "Dinner idea?", 1);
  await expect(page.getByRole("alert")).toContainText("not saved");

  // A change in another tab reads the conversation again.
  const other = await context.newPage();
  await offline(other, []);
  await logByHand(other, "Canteen lunch", "640");
  await page.waitForTimeout(500);
  await expect(page.getByText("Dinner idea?", { exact: true })).toBeVisible();

  await full(false);
  await askTheCoach(page, "And for lunch?", 2);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".markdown")).toHaveCount(2);
  await expect(page.getByText("Dinner idea?", { exact: true })).toBeVisible();
});

test("asked from an earlier week, the coach gets that week's meals", async ({ page }) => {
  await offline(page, []);
  await streamingCoach(page, "A steady week.");
  await connectModel(page);
  await putMeal(page, "old", "Stew of last week", false, daysAgo(7));
  await page.reload();
  const sent: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/chat/completions")) {
      sent.push(r.postData() ?? "");
    }
  });
  await page.goto("./#/week");
  await page.getByRole("link", { name: "Previous week" }).click();
  await expect(page.getByText("1/7")).toBeVisible();
  await page.getByRole("button", { name: "Ask the coach about this week" }).click();
  await expect(page.getByText("A steady week.")).toBeVisible();
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain("Stew of last week");
});

test("Settings say that the coach sends the profile, the meals and the conversation", async ({
  page,
}) => {
  await offline(page, []);
  await connectModel(page);
  const said = page.getByText(/go to your model\./);
  await expect(said).toContainText("your profile with its notes and your goals");
  await expect(said).toContainText("your meals of the week and the conversation");
});

/** Keeps the microphones the page opens, to tell whether one still listens. */
async function watchMicrophones(page: Page, delay = 0) {
  await page.addInitScript((wait) => {
    const streams: MediaStream[] = [];
    Object.assign(globalThis, { __streams: streams });
    const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      await new Promise((r) => setTimeout(r, wait));
      const stream = await open(constraints);
      streams.push(stream);
      return stream;
    };
  }, delay);
  return () =>
    page.evaluate(() =>
      (globalThis as unknown as { __streams: MediaStream[] }).__streams.map((s) =>
        s.getTracks().some((t) => t.readyState === "live"),
      ),
    );
}

/** A provider that transcribes, so that Voice is available. */
async function connectOpenAi(page: Page) {
  await page.goto("./#/settings");
  await page.getByLabel("Provider").selectOption("openai");
  await page.getByLabel(/API key/).fill("sk-test-123456");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
}

test("the microphone stops when its button goes away", async ({ page }) => {
  await offline(page, []);
  const listening = await watchMicrophones(page);
  await connectOpenAi(page);
  await page.goto("./#/log");
  const start = page.getByRole("button", { name: "Start recording" });
  await page.getByRole("tab", { name: "Voice" }).click();
  await start.click();
  await expect(page.getByText("Listening… tap to stop.")).toBeVisible();
  expect(await listening()).toEqual([true]);
  await page.getByRole("tab", { name: "Describe" }).click();
  await expect.poll(listening).toEqual([false]);

  await page.getByRole("tab", { name: "Voice" }).click();
  await start.click();
  await expect(page.getByText("Listening… tap to stop.")).toBeVisible();
  await page.getByRole("button", { name: "Enter it by hand" }).click();
  await expect.poll(listening).toEqual([false, false]);
});

test("a microphone allowed after leaving the page does not listen", async ({ page }) => {
  await offline(page, []);
  const listening = await watchMicrophones(page, 800);
  await connectOpenAi(page);
  await page.goto("./#/log");
  await page.getByRole("tab", { name: "Voice" }).click();
  await page.getByRole("button", { name: "Start recording" }).click();
  await page.goto("./#/week");
  await expect(page.getByRole("heading", { name: "This week" })).toBeVisible();
  await expect.poll(listening).toEqual([false]);
});

test("asked about this week, the coach does not get a meal planned for a later one", async ({
  page,
}) => {
  await offline(page, []);
  await streamingCoach(page, "A steady week.");
  await connectModel(page);
  await putMeal(page, "now", "Rice of today");
  await putMeal(page, "later", "Stew of next week", false, daysAgo(-7));
  await page.reload();
  const sent: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/chat/completions")) {
      sent.push(r.postData() ?? "");
    }
  });
  await page.goto("./#/coach");
  await askTheCoach(page, "How did I do this week?", 1);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain("Rice of today");
  expect(sent[0]).not.toContain("Stew of next week");
});

for (const button of ["Disconnect", "Delete all my data"]) {
  test(`${button} in one tab stops a sync under way in one that was not told`, async ({
    page,
    context,
  }) => {
    const github = mockGitHub();
    await offline(page, []);
    await github(page);
    await logByHand(page, "Shared lunch", "640");
    await connectGitHub(page);
    await expect(page.getByText(/Last synced/)).toBeVisible();
    const other = await context.newPage();
    await offline(other, []);
    await github(other);
    await other.addInitScript(() => Reflect.deleteProperty(globalThis, "BroadcastChannel"));
    await other.goto("./#/settings");
    await expect(other.getByText(/Last synced/)).toBeVisible();

    // The next answer of GitHub takes its time in the other tab, which asks for one more round.
    const sent: string[] = [];
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await other.route("https://api.github.com/**", async (route) => {
      if (route.request().method() !== "OPTIONS") sent.push(route.request().method());
      await held;
      await route.fallback();
    });
    const look = () => document.dispatchEvent(new Event("visibilitychange"));
    await other.evaluate(look);
    await expect.poll(() => sent.length).toBe(1);
    await other.evaluate(look);

    await page.getByRole("button", { name: button }).click();
    if (button !== "Disconnect") {
      await page.getByRole("button", { name: "Yes, delete everything" }).click();
    }
    await expect(page.getByRole("button", { name: "Connect and sync" })).toBeVisible();
    const before = (await storedMeals(page)).length;
    await putMeal(page, "private", "Private dinner");
    release();
    await expect(other.getByRole("button", { name: "Connect and sync" })).toBeVisible();
    expect(sent).toEqual(["GET"]);
    expect(await storedMeals(page)).toHaveLength(before + 1);
  });
}
