// Runs the real <script> from PwaClient.astro against a jsdom page built from
// the component's own markup, with fake browser APIs around it.
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as pwaClient from "../src/lib/pwaClient.js";

const source = readFileSync(
  new URL("../src/components/PwaClient.astro", import.meta.url),
  "utf-8",
);
const markup = source.split(/^---$/m)[2].split("<style")[0];
// A parser, not a pattern, finds the script: it reads tags as a browser does.
const componentScript = new JSDOM(source).window.document.querySelector("script")!.textContent!;
const script = ts.transpileModule(
  componentScript
    .replace(/^\s*import [^;]*;$/gm, "")
    .replaceAll("import.meta.env.PROD", "true"),
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
).outputText;

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function run({
  pathname = "/",
  userAgent = "Android",
  liveRevision = "new",
  storageStored = {} as Record<string, string>,
} = {}) {
  const dom = new JSDOM(
    `<body><main id="main-content" tabindex="-1" data-edition-rev="old"><h2>Latest</h2></main>${markup}</body>`,
  );
  const listeners = new Map<string, (event: any) => void>();
  const stored = new Map(Object.entries(storageStored));
  const put = vi.fn(async () => {});
  const postMessage = vi.fn();
  const serviceWorker = {
    controller: null,
    register: vi.fn(async () => {}),
    ready: Promise.resolve({ active: { postMessage } }),
    getRegistration: vi.fn(async () => ({ update: vi.fn() })),
  };
  const window = {
    matchMedia: () => ({ matches: false }),
    addEventListener: (type: string, listener: (event: any) => void) =>
      listeners.set(type, listener),
    caches: { has: async () => true, open: async () => ({ put }) },
  };
  const location = {
    pathname,
    origin: "https://site.test",
    href: `https://site.test${pathname}`,
    reload: vi.fn(),
  };
  const fetch = vi.fn(async (input: string, _init?: RequestInit) =>
    input === "/edition.json"
      ? new Response(JSON.stringify({ rev: liveRevision }))
      : new Response("home", { headers: { "content-type": "text/html" } }),
  );
  const localStorage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
  };
  const navigator = {
    userAgent,
    maxTouchPoints: 5,
    serviceWorker,
    storage: { persist: vi.fn() },
  };

  new Function(
    "window",
    "document",
    "navigator",
    "location",
    "localStorage",
    "fetch",
    "isNewEdition",
    "refreshHomeCopy",
    "shouldShowIosHint",
    script,
  )(
    window,
    dom.window.document,
    navigator,
    location,
    localStorage,
    fetch,
    pwaClient.isNewEdition,
    pwaClient.refreshHomeCopy,
    pwaClient.shouldShowIosHint,
  );

  const document = dom.window.document;
  const notices = () => [
    ...document.querySelectorAll(".pwa-notices .pwa-notice"),
  ];
  const button = (name: string) =>
    document.querySelector<HTMLButtonElement>(`.pwa-notices [${name}]`)!;
  const resume = async () => {
    listeners.get("pageshow")!({ persisted: true });
    await settle();
  };
  return {
    document,
    listeners,
    serviceWorker,
    postMessage,
    fetch,
    put,
    location,
    stored,
    notices,
    button,
    resume,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("PwaClient script", () => {
  it("registers the worker on load and asks it to save the first page", async () => {
    const page = run({ pathname: "/archive/2027-01-01/" });

    page.listeners.get("load")!({});
    await settle();

    expect(page.serviceWorker.register).toHaveBeenCalledWith("/sw.js", {
      scope: "/",
      updateViaCache: "none",
    });
    expect(page.postMessage).toHaveBeenCalledWith({
      type: "save-page",
      url: "https://site.test/archive/2027-01-01/",
    });
  });

  it("offers a newer edition once, without reloading by itself", async () => {
    const page = run();

    await page.resume();
    await page.resume();

    expect(page.notices()).toHaveLength(1);
    expect(page.notices()[0].textContent).toContain("A new edition is out.");
    expect(page.location.reload).not.toHaveBeenCalled();
  });

  it("says nothing when the edition has not changed", async () => {
    const page = run({ liveRevision: "old" });

    await page.resume();

    expect(page.notices()).toHaveLength(0);
  });

  it("shows that Refresh is working, then saves the new page and reloads", async () => {
    const page = run();
    await page.resume();
    const refresh = page.button("data-pwa-refresh");

    refresh.click();

    expect(refresh.disabled).toBe(true);
    expect(refresh.textContent).toBe("Refreshing…");
    await settle();
    await settle();
    expect(page.put).toHaveBeenCalledWith(
      "https://site.test/",
      expect.any(Response),
    );
    expect(page.location.reload).toHaveBeenCalled();
    // The wait is bounded, so a stalled connection cannot hang the button.
    const init = page.fetch.mock.calls.find(([input]) => input === "/")![1]!;
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("can be put off, handing focus back to the page", async () => {
    const page = run();
    await page.resume();

    page.button("data-pwa-later").click();

    expect(page.notices()).toHaveLength(0);
    expect(page.document.activeElement).toBe(
      page.document.querySelector("main"),
    );
  });

  it("shows the iPhone hint on the home page only and remembers a dismissal", () => {
    expect(
      run({ pathname: "/archive/", userAgent: IPHONE }).notices(),
    ).toHaveLength(0);
    expect(
      run({
        userAgent: IPHONE,
        storageStored: { "pwa-ios-hint": "dismissed" },
      }).notices(),
    ).toHaveLength(0);

    const page = run({ userAgent: IPHONE });
    expect(page.notices()[0].textContent).toContain("Add to Home Screen");

    page.button("data-pwa-dismiss").click();

    expect(page.stored.get("pwa-ios-hint")).toBe("dismissed");
    expect(page.notices()).toHaveLength(0);
    expect(page.document.activeElement).toBe(
      page.document.querySelector("main"),
    );
  });
});
