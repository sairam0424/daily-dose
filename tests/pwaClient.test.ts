import { describe, expect, it, vi } from "vitest";
import {
  PAGE_CACHE_NAME,
  isNewEdition,
  refreshHomeCopy,
  shouldShowIosHint,
} from "../src/lib/pwaClient.js";

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";
const IPAD_AS_MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";
const ANDROID =
  "Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36";

const base = {
  userAgent: IPHONE,
  maxTouchPoints: 5,
  standalone: false,
  dismissed: false,
};

describe("shouldShowIosHint", () => {
  it("shows on an iPhone browser tab", () => {
    expect(shouldShowIosHint(base)).toBe(true);
  });

  it("shows on an iPad that reports itself as a Mac", () => {
    expect(shouldShowIosHint({ ...base, userAgent: IPAD_AS_MAC })).toBe(true);
  });

  it.each([
    ["a desktop Mac", { userAgent: IPAD_AS_MAC, maxTouchPoints: 0 }],
    ["Android, which offers its own install prompt", { userAgent: ANDROID }],
    ["an app already on the home screen", { standalone: true }],
    ["a reader who dismissed it", { dismissed: true }],
  ])("stays hidden for %s", (_label, change) => {
    expect(shouldShowIosHint({ ...base, ...change })).toBe(false);
  });
});

describe("isNewEdition", () => {
  it("is true when the live revision differs from the page's", () => {
    expect(isNewEdition("abc", { rev: "def" })).toBe(true);
  });

  it.each([
    ["the same revision", "abc", { rev: "abc" }],
    ["a page with no revision", undefined, { rev: "def" }],
    ["a reply with no revision", "abc", {}],
    ["a reply that is not an object", "abc", "oops"],
    ["no reply", "abc", null],
  ])("is false for %s", (_label, shown, live) => {
    expect(isNewEdition(shown, live)).toBe(false);
  });
});

describe("refreshHomeCopy", () => {
  const deps = (response: Response | Error) => {
    const put = vi.fn(async () => {});
    return {
      put,
      origin: "https://site.test",
      fetch: vi.fn(async () => {
        if (response instanceof Error) throw response;
        return response;
      }),
      caches: { has: vi.fn(async () => true), open: vi.fn(async () => ({ put })) },
    };
  };

  it("fetches the home page past the HTTP cache and saves it", async () => {
    const d = deps(
      new Response("new", { headers: { "content-type": "text/html" } }),
    );

    await refreshHomeCopy(d as any);

    expect(d.fetch).toHaveBeenCalledWith("/", { cache: "reload" });
    expect(d.caches.open).toHaveBeenCalledWith(PAGE_CACHE_NAME);
    expect(d.put).toHaveBeenCalledWith(
      "https://site.test/",
      expect.any(Response),
    );
  });

  it.each([
    ["an error reply", new Response("x", { status: 500 })],
    ["a network failure", new TypeError("offline")],
  ])("saves nothing after %s", async (_label, reply) => {
    const d = deps(reply);

    await expect(refreshHomeCopy(d as any)).resolves.toBeUndefined();
    expect(d.put).not.toHaveBeenCalled();
  });
});

describe("refreshHomeCopy edge cases", () => {
  const page = () => new Response("new", { headers: { "content-type": "text/html" } });
  const deps = (reply: Response, { has = true, put = vi.fn(async () => {}) } = {}) => ({
    put,
    origin: "https://site.test",
    fetch: vi.fn(async () => reply),
    caches: { has: vi.fn(async () => has), open: vi.fn(async () => ({ put })) },
  });

  it("saves nothing once the worker has removed its caches", async () => {
    const d = deps(page(), { has: false });

    await refreshHomeCopy(d as any);

    expect(d.caches.open).not.toHaveBeenCalled();
  });

  it("does not save a redirected reply", async () => {
    const d = deps(Object.defineProperty(page(), "redirected", { value: true }));

    await refreshHomeCopy(d as any);

    expect(d.put).not.toHaveBeenCalled();
  });

  it("does not finish before the copy is written", async () => {
    let release!: () => void;
    const put = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));
    let finished = false;

    const pending = refreshHomeCopy(deps(page(), { put }) as any).then(() => (finished = true));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(finished).toBe(false);

    release();
    await pending;
    expect(finished).toBe(true);
  });
});

describe("shouldShowIosHint in apps that cannot add to the home screen", () => {
  it.each([
    ["Instagram", "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 400.0"],
    ["Facebook", "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari/604.1 [FBAN/FBIOS]"],
    ["LinkedIn", "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari/604.1 [LinkedInApp]"],
  ])("stays hidden inside %s", (_label, userAgent) => {
    expect(shouldShowIosHint({ ...base, userAgent })).toBe(false);
  });
});
