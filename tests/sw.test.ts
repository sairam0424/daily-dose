// Runs the real public/sw.js inside node:vm against fake `self`, `caches` and
// `fetch`, so the routing and caching rules are tested without a browser or a
// network. The worker is plain JS served as-is, so what runs here is what ships.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PAGE_CACHE_NAME } from "../src/lib/pwaClient.js";

const ORIGIN = "https://site.test";
const SOURCE_PATH = join(import.meta.dirname, "..", "public", "sw.js");

type Listener = (event: any) => void;

function asBasic(response: Response): Response {
  const clone = response.clone.bind(response);
  Object.defineProperty(response, "type", { value: "basic" });
  Object.defineProperty(response, "clone", { value: () => asBasic(clone()) });
  return response;
}

function html(body: string, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  if (!headers.has("content-type"))
    headers.set("content-type", "text/html; charset=utf-8");
  return asBasic(new Response(body, { ...init, headers }));
}

class FakeCache {
  entries: Array<[string, Response]> = [];
  constructor(private readonly fetcher: (request: any) => Promise<Response>) {}
  private key(request: any): string {
    return new URL(typeof request === "string" ? request : request.url, ORIGIN)
      .href;
  }
  async match(request: any): Promise<Response | undefined> {
    return this.entries.find(([url]) => url === this.key(request))?.[1].clone();
  }
  async put(request: any, response: Response): Promise<void> {
    await this.delete(request);
    this.entries.push([this.key(request), response]);
  }
  async delete(request: any): Promise<boolean> {
    const before = this.entries.length;
    this.entries = this.entries.filter(([url]) => url !== this.key(request));
    return this.entries.length !== before;
  }
  async keys(): Promise<Array<{ url: string }>> {
    return this.entries.map(([url]) => ({ url }));
  }
  async addAll(requests: any[]): Promise<void> {
    for (const request of requests) {
      const response = await this.fetcher(request);
      if (!response.ok)
        throw new TypeError(`addAll failed for ${this.key(request)}`);
      await this.put(request, response);
    }
  }
  urls(): string[] {
    return this.entries.map(([url]) => url.replace(ORIGIN, ""));
  }
}

class FakeCacheStorage {
  readonly all = new Map<string, FakeCache>();
  constructor(private readonly fetcher: (request: any) => Promise<Response>) {}
  async open(name: string): Promise<FakeCache> {
    if (!this.all.has(name)) this.all.set(name, new FakeCache(this.fetcher));
    return this.all.get(name)!;
  }
  async keys(): Promise<string[]> {
    return [...this.all.keys()];
  }
  async delete(name: string): Promise<boolean> {
    return this.all.delete(name);
  }
  async match(request: any): Promise<Response | undefined> {
    for (const cache of this.all.values()) {
      const hit = await cache.match(request);
      if (hit) return hit;
    }
    return undefined;
  }
}

function loadWorker({ kill = false }: { kill?: boolean } = {}) {
  const original = readFileSync(SOURCE_PATH, "utf-8");
  // Both kill-switch states are tested whatever value is committed, so that
  // flipping it in an emergency never turns this suite red.
  const source = original.replace(
    /^const KILL = (?:true|false);$/m,
    `const KILL = ${kill};`,
  );
  expect(original).toMatch(/^const KILL = (?:true|false);$/m);

  const listeners = new Map<string, Listener[]>();
  const fetchMock = vi.fn(async (_request: any): Promise<Response> => {
    throw new TypeError("offline");
  });
  const caches = new FakeCacheStorage((request) => fetchMock(request));
  const self = {
    location: new URL(`${ORIGIN}/sw.js`),
    addEventListener: (type: string, listener: Listener) => {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
    skipWaiting: vi.fn(async () => {}),
    clients: { claim: vi.fn(async () => {}) },
  };
  const context = vm.createContext({
    self,
    caches,
    fetch: fetchMock,
    URL,
    Request,
    Response,
    Headers,
    console,
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
  });
  vm.runInContext(source, context);
  return { listeners, fetchMock, caches, self, context };
}

type Worker = ReturnType<typeof loadWorker>;

interface FakeRequest {
  url: string;
  method: string;
  mode: string;
  headers: Headers;
}

function request(
  path: string,
  options: {
    method?: string;
    mode?: string;
    headers?: Record<string, string>;
  } = {},
): FakeRequest {
  return {
    url: new URL(path, ORIGIN).href,
    method: options.method ?? "GET",
    mode: options.mode ?? "no-cors",
    headers: new Headers(options.headers),
  };
}

const navigate = (path: string) => request(path, { mode: "navigate" });

function dispatchFetch(worker: Worker, req: FakeRequest) {
  let responded: Promise<Response> | undefined;
  const waits: Array<Promise<unknown>> = [];
  const event = {
    request: req,
    respondWith: (value: Promise<Response>) => {
      responded = Promise.resolve(value);
    },
    waitUntil: (value: Promise<unknown>) => waits.push(value),
  };
  for (const listener of worker.listeners.get("fetch") ?? []) listener(event);
  return { responded, waits };
}

async function respond(worker: Worker, req: FakeRequest): Promise<Response> {
  const { responded, waits } = dispatchFetch(worker, req);
  expect(responded, `expected the worker to handle ${req.url}`).toBeDefined();
  const response = await responded!;
  await Promise.all(waits);
  return response;
}

async function dispatchLifecycle(
  worker: Worker,
  type: string,
  extra: object = {},
): Promise<void> {
  const waits: Array<Promise<unknown>> = [];
  const event = {
    ...extra,
    waitUntil: (value: Promise<unknown>) => waits.push(value),
  };
  for (const listener of worker.listeners.get(type) ?? []) listener(event);
  await Promise.all(waits);
}

async function pageCache(worker: Worker): Promise<FakeCache> {
  return worker.caches.open("dd-pages-v1");
}

const PAGE =
  '<!doctype html><html lang="en"><head></head><body><nav><a href="#main-content">Skip</a></nav>' +
  '<header></header><main data-edition-rev="abc"><h2>Latest</h2></main></body></html>';

const online = (worker: Worker, make: () => Response) =>
  worker.fetchMock.mockImplementation(async () => make());

afterEach(() => {
  vi.useRealTimers();
});

/** Parses the reply and runs its inline scripts, as a browser would. */
function rendered(body: string): Document {
  return new JSDOM(body, { runScripts: "dangerously" }).window.document;
}

describe("sw.js routing", () => {
  it.each([
    ["a POST", request("/", { method: "POST", mode: "navigate" })],
    [
      "a request with credentials",
      request("/", { mode: "navigate", headers: { Authorization: "Basic x" } }),
    ],
    ["a third-party image", request("https://images.example.net/a.png")],
    ["the private stats page", navigate("/stats")],
    ["the private stats page with a slash", navigate("/stats/")],
    ["latest.json", request("/latest.json")],
    ["edition.json", request("/edition.json")],
    ["the RSS feed", request("/rss.xml")],
    ["a per-source feed", request("/rss/hn.xml")],
    ["the sitemap", request("/sitemap-index.xml")],
    ["robots.txt", request("/robots.txt")],
    ["the worker itself", request("/sw.js")],
    ["the manifest", request("/manifest.webmanifest")],
    ["analytics", request("/_vercel/insights/script.js")],
    ["the image endpoint", request("/_image?href=x")],
    ["an unlisted file", request("/og-image.png")],
  ])("leaves %s to the browser", (_label, req) => {
    const worker = loadWorker();
    expect(dispatchFetch(worker, req).responded).toBeUndefined();
  });

  it.each([
    ["the home page", navigate("/")],
    ["an edition page", navigate("/archive/2027-01-01/")],
    ["a built stylesheet", request("/_astro/page.css")],
    ["a font", request("/fonts/a.woff2")],
    ["an icon", request("/icons/icon-192.png")],
    ["the search index", request("/archive/search.json")],
    ["a month summary", request("/archive/gist/2027-01.json")],
  ])("handles %s", async (_label, req) => {
    const worker = loadWorker();
    online(worker, () => html(PAGE));
    expect(dispatchFetch(worker, req).responded).toBeDefined();
  });
});

describe("sw.js pages", () => {
  it("returns the network copy when online, even if a saved copy exists", async () => {
    const worker = loadWorker();
    await (await pageCache(worker)).put(`${ORIGIN}/`, html("<main>old</main>"));
    online(worker, () => html("<main>new</main>"));

    const response = await respond(worker, navigate("/"));

    expect(await response.text()).toBe("<main>new</main>");
    expect(
      await (await (await pageCache(worker)).match(`${ORIGIN}/`))!.text(),
    ).toBe("<main>new</main>");
  });

  it("saves a page under its path with the query dropped and a trailing slash", async () => {
    const worker = loadWorker();
    online(worker, () => html(PAGE));

    await respond(worker, navigate("/archive/2027-01-01?utm=x"));

    expect((await pageCache(worker)).urls()).toEqual(["/archive/2027-01-01/"]);
  });

  it("serves the saved copy offline and says it is a saved copy", async () => {
    const worker = loadWorker();
    await (
      await pageCache(worker)
    ).put(`${ORIGIN}/`, html(PAGE, { headers: { "content-length": "9999" } }));

    const response = await respond(worker, navigate("/"));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-length")).toBeNull();
    const document = rendered(await response.text());
    const line = document.querySelector("main > p[data-saved-copy]")!;
    // First thing inside <main>, so it is in a landmark and after the skip link.
    expect(document.querySelector("main")!.firstElementChild).toBe(line);
    expect(line.textContent).toContain("may not be the newest edition");
    // Neutral about the cause: the server may be what is failing.
    expect(line.textContent).not.toContain("connection");
    expect(line.querySelector("a")!.getAttribute("href")).toBe("");
    expect(line.querySelector("a")!.textContent).toBe("Reload");
  });

  it("never lets a headline in the page head become markup in the saved copy", async () => {
    const worker = loadWorker();
    const headline = "led by <main><img src=x onerror=alert(1)>.";
    const page =
      `<!doctype html><html lang="en"><head><meta name="description" content="${headline}">` +
      "</head><body><main><h2>Latest</h2></main></body></html>";
    await (await pageCache(worker)).put(`${ORIGIN}/`, html(page));

    const document = rendered(await (await respond(worker, navigate("/"))).text());

    expect(document.querySelector("img")).toBeNull();
    expect(document.querySelector('meta[name="description"]')!.getAttribute("content")).toBe(headline);
    expect(document.querySelectorAll("[data-saved-copy]")).toHaveLength(1);
    expect(document.querySelector("main > [data-saved-copy]")).not.toBeNull();
  });

  it("still serves pages and files from the network when cache storage fails", async () => {
    const worker = loadWorker();
    worker.caches.open = async () => {
      throw new DOMException("broken", "UnknownError");
    };
    worker.caches.match = async () => {
      throw new DOMException("broken", "UnknownError");
    };
    online(worker, () => html("<main>fresh</main>"));

    expect(await (await respond(worker, navigate("/"))).text()).toBe("<main>fresh</main>");
    expect(await (await respond(worker, request("/_astro/a.css"))).text()).toBe("<main>fresh</main>");
  });

  it("keeps the security headers on the offline page", async () => {
    const worker = loadWorker();
    const shell = await worker.caches.open("dd-shell-test");
    await shell.put(
      `${ORIGIN}/offline.html`,
      html("<main>You are offline</main>", {
        headers: { "content-security-policy": "default-src 'self'", "content-length": "9999" },
      }),
    );

    const response = await respond(worker, navigate("/archive/2026-11-11/"));

    expect(response.headers.get("content-security-policy")).toBe("default-src 'self'");
    expect(response.headers.get("content-length")).toBeNull();
  });

  it("answers with plain text when even the offline page is missing", async () => {
    const worker = loadWorker();

    const response = await respond(worker, navigate("/archive/2026-11-11/"));

    expect(response.status).toBe(503);
    expect(await response.text()).toBe("You are offline.");
  });

  it("falls back to the offline page when nothing is saved", async () => {
    const worker = loadWorker();
    const shell = await worker.caches.open("dd-shell-test");
    await shell.put(
      `${ORIGIN}/offline.html`,
      html("<main>You are offline</main>"),
    );

    const response = await respond(worker, navigate("/archive/2026-11-11/"));

    expect(await response.text()).toContain("You are offline");
    expect(response.headers.get("content-type")).toContain("text/html");
  });

  it("serves the saved copy after 3 seconds on a slow network and still saves the late reply", async () => {
    vi.useFakeTimers();
    const worker = loadWorker();
    await (await pageCache(worker)).put(`${ORIGIN}/`, html("<main>old</main>"));
    let deliver!: (response: Response) => void;
    worker.fetchMock.mockImplementation(
      () => new Promise<Response>((resolve) => (deliver = resolve)),
    );

    const { responded, waits } = dispatchFetch(worker, navigate("/"));
    await vi.advanceTimersByTimeAsync(3000);
    expect(await (await responded!).text()).toContain("Saved copy");

    deliver(html("<main>new</main>"));
    await Promise.all(waits);
    expect(
      await (await (await pageCache(worker)).match(`${ORIGIN}/`))!.text(),
    ).toBe("<main>new</main>");
  });

  it("keeps waiting for a slow network when there is no saved copy", async () => {
    vi.useFakeTimers();
    const worker = loadWorker();
    let deliver!: (response: Response) => void;
    worker.fetchMock.mockImplementation(
      () => new Promise<Response>((resolve) => (deliver = resolve)),
    );

    const { responded } = dispatchFetch(
      worker,
      navigate("/archive/2027-01-01/"),
    );
    await vi.advanceTimersByTimeAsync(10_000);
    deliver(html("<main>finally</main>"));

    expect(await (await responded!).text()).toBe("<main>finally</main>");
  });

  it.each([500, 502, 503])(
    "serves the marked saved copy when the server answers %i",
    async (status) => {
      const worker = loadWorker();
      await (await pageCache(worker)).put(`${ORIGIN}/`, html("<main>saved</main>"));
      online(worker, () => html("<main>error</main>", { status }));

      const document = rendered(await (await respond(worker, navigate("/"))).text());

      expect(document.querySelector("main")!.textContent).toContain("saved");
      expect(document.querySelector("main > [data-saved-copy]")).not.toBeNull();
    },
  );

  it("passes 429 through, so a security check from the host can be answered", async () => {
    const worker = loadWorker();
    await (await pageCache(worker)).put(`${ORIGIN}/`, html("<main>saved</main>"));
    online(worker, () => html("<main>check your browser</main>", { status: 429 }));

    const response = await respond(worker, navigate("/"));

    expect(response.status).toBe(429);
    expect(await response.text()).toBe("<main>check your browser</main>");
  });

  it("waits the whole 3 seconds before giving up on the network", async () => {
    vi.useFakeTimers();
    const worker = loadWorker();
    await (await pageCache(worker)).put(`${ORIGIN}/`, html("<main>old</main>"));
    let deliver!: (response: Response) => void;
    worker.fetchMock.mockImplementation(() => new Promise<Response>((resolve) => (deliver = resolve)));

    const { responded } = dispatchFetch(worker, navigate("/"));
    await vi.advanceTimersByTimeAsync(2999);
    deliver(html("<main>new</main>"));

    expect(await (await responded!).text()).toBe("<main>new</main>");
  });

  it("passes the server error through when nothing is saved", async () => {
    const worker = loadWorker();
    online(worker, () => html("<main>error</main>", { status: 503 }));

    expect((await respond(worker, navigate("/"))).status).toBe(503);
  });

  it("passes a 404 through even if a copy is saved", async () => {
    const worker = loadWorker();
    await (
      await pageCache(worker)
    ).put(`${ORIGIN}/gone/`, html("<main>saved</main>"));
    online(worker, () => html("<main>not found</main>", { status: 404 }));

    const response = await respond(worker, navigate("/gone/"));

    expect(response.status).toBe(404);
  });

  it.each([
    ["a 404", () => html("x", { status: 404 })],
    ["a 500", () => html("x", { status: 500 })],
    [
      "a redirected reply",
      () => Object.defineProperty(html("x"), "redirected", { value: true }),
    ],
    [
      "an opaque reply",
      () => new Response("x", { headers: { "content-type": "text/html" } }),
    ],
    [
      "a no-store reply",
      () => html("x", { headers: { "cache-control": "no-store" } }),
    ],
    [
      "a private reply",
      () => html("x", { headers: { "cache-control": "private, max-age=0" } }),
    ],
    [
      "a non-HTML reply",
      () => html("x", { headers: { "content-type": "application/json" } }),
    ],
  ])("never saves %s", async (_label, make) => {
    const worker = loadWorker();
    online(worker, make);

    await respond(worker, navigate("/archive/2027-01-01/"));

    expect((await pageCache(worker)).urls()).toEqual([]);
  });

  it("keeps at most 30 pages, dropping the oldest but never the home page", async () => {
    const worker = loadWorker();
    online(worker, () => html(PAGE));
    await respond(worker, navigate("/"));
    for (let day = 1; day <= 31; day += 1) {
      await respond(
        worker,
        navigate(`/archive/2027-01-${String(day).padStart(2, "0")}/`),
      );
    }

    const urls = (await pageCache(worker)).urls();

    expect(urls).toHaveLength(30);
    expect(urls).toContain("/");
    expect(urls).not.toContain("/archive/2027-01-01/");
    expect(urls).not.toContain("/archive/2027-01-02/");
    expect(urls).toContain("/archive/2027-01-31/");
  });

  it("still serves the page when the device has no room to save it", async () => {
    const worker = loadWorker();
    const cache = await pageCache(worker);
    cache.put = async () => {
      throw new DOMException("full", "QuotaExceededError");
    };
    online(worker, () => html("<main>ok</main>"));

    expect(await (await respond(worker, navigate("/"))).text()).toBe(
      "<main>ok</main>",
    );
  });

  it("uses the same page cache name as the in-page code", () => {
    const worker = loadWorker();
    expect(vm.runInContext("PAGE_CACHE", worker.context)).toBe(PAGE_CACHE_NAME);
  });
});

describe("sw.js files and data", () => {
  it("serves built files from the cache without asking the network again", async () => {
    const worker = loadWorker();
    online(worker, () =>
      asBasic(
        new Response("body{}", { headers: { "content-type": "text/css" } }),
      ),
    );

    await respond(worker, request("/_astro/page.css"));
    await respond(worker, request("/_astro/page.css"));

    expect(worker.fetchMock).toHaveBeenCalledTimes(1);
  });

  it("asks the network first for data and falls back to the saved copy", async () => {
    const worker = loadWorker();
    const json = (body: string) => () =>
      asBasic(
        new Response(body, { headers: { "content-type": "application/json" } }),
      );
    online(worker, json('{"v":1}'));
    await respond(worker, request("/archive/search.json"));
    online(worker, json('{"v":2}'));
    expect(
      await (await respond(worker, request("/archive/search.json"))).text(),
    ).toBe('{"v":2}');

    worker.fetchMock.mockRejectedValue(new TypeError("offline"));
    expect(
      await (await respond(worker, request("/archive/search.json"))).text(),
    ).toBe('{"v":2}');
  });
});

describe("sw.js install, activate and messages", () => {
  const site = async (req: any): Promise<Response> => {
    const path = new URL(typeof req === "string" ? req : req.url, ORIGIN)
      .pathname;
    if (path === "/")
      return html(
        '<link href="/_astro/site.css"><script src="/_astro/app.js"></script><main></main>',
      );
    return asBasic(
      new Response("file", {
        headers: { "content-type": "application/octet-stream" },
      }),
    );
  };

  it("saves the offline page, the fonts, the home page and its files on install", async () => {
    const worker = loadWorker();
    worker.fetchMock.mockImplementation(site);

    await dispatchLifecycle(worker, "install");

    const shellName = (await worker.caches.keys()).find((name) =>
      name.startsWith("dd-shell-"),
    )!;
    const shell = (await worker.caches.open(shellName)).urls();
    expect(shell).toContain("/offline.html");
    expect(shell).toContain("/icons/icon-192.png");
    expect(shell.filter((url) => url.startsWith("/fonts/"))).toHaveLength(4);
    expect((await pageCache(worker)).urls()).toEqual(["/"]);
    expect((await worker.caches.open("dd-assets-v1")).urls().sort()).toEqual([
      "/_astro/app.js",
      "/_astro/site.css",
    ]);
    expect(worker.self.skipWaiting).toHaveBeenCalled();
  });

  it("still installs when the home page cannot be fetched", async () => {
    const worker = loadWorker();
    worker.fetchMock.mockImplementation(async (req: any) => {
      if (new URL(req.url ?? req, ORIGIN).pathname === "/")
        throw new TypeError("offline");
      return site(req);
    });

    await expect(dispatchLifecycle(worker, "install")).resolves.toBeUndefined();
  });

  it("drops shell caches from older versions but keeps saved pages", async () => {
    const worker = loadWorker();
    await worker.caches.open("dd-shell-old");
    await worker.caches.open("dd-pages-v1");
    await worker.caches.open("someone-elses-cache");

    await dispatchLifecycle(worker, "activate");

    const names = await worker.caches.keys();
    expect(names).not.toContain("dd-shell-old");
    expect(names).toContain("dd-pages-v1");
    expect(names).toContain("someone-elses-cache");
    expect(worker.self.clients.claim).toHaveBeenCalled();
  });

  it("saves the page the reader landed on before the worker was in charge", async () => {
    const worker = loadWorker();
    online(worker, () => html(PAGE));

    await dispatchLifecycle(worker, "message", {
      data: { type: "save-page", url: `${ORIGIN}/archive/2027-01-01/?x=1` },
    });

    expect((await pageCache(worker)).urls()).toEqual(["/archive/2027-01-01/"]);
  });

  it.each([
    "https://other.example/page",
    `${ORIGIN}/stats`,
    `${ORIGIN}/latest.json`,
  ])("ignores a request to save %s", async (url) => {
    const worker = loadWorker();
    online(worker, () => html(PAGE));

    await dispatchLifecycle(worker, "message", {
      data: { type: "save-page", url },
    });

    expect(worker.fetchMock).not.toHaveBeenCalled();
  });
});

describe("sw.js kill switch", () => {
  it("stops handling requests and deletes only its own caches", async () => {
    const worker = loadWorker({ kill: true });
    await worker.caches.open("dd-pages-v1");
    await worker.caches.open("dd-shell-old");
    await worker.caches.open("someone-elses-cache");

    await dispatchLifecycle(worker, "install");
    await dispatchLifecycle(worker, "activate");

    expect(worker.listeners.get("fetch")).toBeUndefined();
    expect(worker.fetchMock).not.toHaveBeenCalled();
    expect(await worker.caches.keys()).toEqual(["someone-elses-cache"]);
    expect(worker.self.skipWaiting).toHaveBeenCalled();
    expect(worker.self.clients.claim).toHaveBeenCalled();
  });
});

describe("sw.js gaps found by breaking it on purpose", () => {
  const file = (body: string, status = 200) => () =>
    asBasic(new Response(body, { status, headers: { "content-type": "text/css" } }));

  it.each(["/icons/a.png", "/_astro/a.js", "/archive/search.json"])(
    "leaves another site's %s alone",
    (path) => {
      const worker = loadWorker();
      expect(dispatchFetch(worker, request(`https://other.example${path}`)).responded).toBeUndefined();
    },
  );

  it("does not keep a failed file reply", async () => {
    const worker = loadWorker();
    online(worker, file("broken", 500));
    await respond(worker, request("/_astro/page.css"));
    online(worker, file("fixed"));

    expect(await (await respond(worker, request("/_astro/page.css"))).text()).toBe("fixed");
  });

  it("does not let a failed data reply replace a good copy", async () => {
    const worker = loadWorker();
    online(worker, file("good"));
    await respond(worker, request("/archive/search.json"));
    online(worker, file("error", 500));
    await respond(worker, request("/archive/search.json"));
    worker.fetchMock.mockRejectedValue(new TypeError("offline"));

    expect(await (await respond(worker, request("/archive/search.json"))).text()).toBe("good");
  });

  it("keeps the worker alive while a file is being saved", async () => {
    const worker = loadWorker();
    online(worker, file("body{}"));

    const { responded, waits } = dispatchFetch(worker, request("/_astro/page.css"));
    await responded;

    expect(waits).toHaveLength(1);
  });

  it.each([
    ["built files", "dd-assets-v1", 80, (n: number) => `/_astro/${n}.css`],
    ["data files", "dd-data-v1", 12, (n: number) => `/archive/gist/${n}.json`],
  ])("caps the saved %s", async (_label, name, limit, path) => {
    const worker = loadWorker();
    online(worker, file("x"));
    for (let n = 0; n <= limit; n += 1) await respond(worker, request(path(n)));

    const urls = (await worker.caches.open(name)).urls();

    expect(urls).toHaveLength(limit);
    expect(urls).not.toContain(path(0));
    expect(urls).toContain(path(limit));
  });

  it("keeps its current shell, files and data when it takes over", async () => {
    const worker = loadWorker();
    const current = vm.runInContext("SHELL_CACHE", worker.context) as string;
    for (const name of [current, "dd-assets-v1", "dd-data-v1", "dd-shell-old"]) {
      await worker.caches.open(name);
    }

    await dispatchLifecycle(worker, "activate");

    expect((await worker.caches.keys()).sort()).toEqual([current, "dd-assets-v1", "dd-data-v1"].sort());
  });

  it("fetches the files it precaches past the browser's HTTP cache", async () => {
    const worker = loadWorker();
    online(worker, () => html("<main></main>"));
    await dispatchLifecycle(worker, "install");
    const precache = vm.runInContext("PRECACHE_URLS", worker.context) as string[];

    const requests = worker.fetchMock.mock.calls
      .map(([sent]) => sent)
      .filter((sent) => sent.url && precache.includes(new URL(sent.url).pathname));

    expect(requests).toHaveLength(precache.length);
    expect(requests.map((sent) => sent.cache)).toEqual(precache.map(() => "reload"));
  });

  it("only follows real built-file paths found in the home page", async () => {
    const worker = loadWorker();
    worker.fetchMock.mockImplementation(async (sent: any) => {
      const path = new URL(sent.url ?? sent, ORIGIN).pathname;
      if (path === "/") return html('<p>/_astro/../stats /_astro/%2e%2e/latest.json</p><main></main>');
      return file("x")();
    });

    await dispatchLifecycle(worker, "install");

    const asked = worker.fetchMock.mock.calls.map(([sent]) => new URL(sent.url ?? sent, ORIGIN).pathname);
    expect(asked).not.toContain("/stats");
    expect(asked).not.toContain("/latest.json");
  });

  it("does not listen for page messages once switched off", () => {
    expect(loadWorker({ kill: true }).listeners.get("message")).toBeUndefined();
  });
});
