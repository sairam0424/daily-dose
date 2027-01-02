// PRECONDITION: e2e-style test reading already-built output — run `npm run
// build` first.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { DIST_DIR, readAllPageCss } from "./testUtils.js";

const DIGEST_BASE = join(import.meta.dirname, "..", "src", "data", "digest");
const latestDate = readdirSync(DIGEST_BASE)
  .filter((entry) => statSync(join(DIGEST_BASE, entry)).isDirectory())
  .sort()
  .at(-1)!;

const read = (path: string) => readFileSync(join(DIST_DIR, path), "utf-8");

function pngSize(path: string): string {
  const bytes = readFileSync(join(DIST_DIR, path));
  expect(bytes.subarray(1, 4).toString("ascii"), `${path} is not a PNG`).toBe(
    "PNG",
  );
  return `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`;
}

/** Reads the constants out of the built worker by running it with inert globals. */
function workerConstants(): { SHELL_VERSION: string; PRECACHE_URLS: string[] } {
  const context = vm.createContext({
    self: {
      location: new URL("https://site.test/sw.js"),
      addEventListener() {},
    },
  });
  vm.runInContext(read("sw.js"), context);
  return JSON.parse(
    vm.runInContext(
      "JSON.stringify({ SHELL_VERSION, PRECACHE_URLS })",
      context,
    ),
  );
}

describe("web app manifest", () => {
  const manifest = () => JSON.parse(read("manifest.webmanifest"));

  it("describes an installable app that opens on the home page", () => {
    expect(manifest()).toMatchObject({
      id: "/",
      name: "The Daily Dose",
      short_name: "Daily Dose",
      start_url: "/",
      scope: "/",
      display: "standalone",
      lang: "en",
    });
  });

  it("ships icons at the sizes it declares, with a separate maskable one", () => {
    const icons = manifest().icons as Array<{
      src: string;
      sizes: string;
      purpose: string;
    }>;
    for (const icon of icons)
      expect(pngSize(icon.src), icon.src).toBe(icon.sizes);
    expect(icons.map((icon) => `${icon.sizes} ${icon.purpose}`).sort()).toEqual(
      ["192x192 any", "512x512 any", "512x512 maskable"],
    );
  });

  it("ships a 180px Apple touch icon", () => {
    expect(pngSize("apple-touch-icon.png")).toBe("180x180");
  });
});

describe("pages are ready to install", () => {
  it.each([
    "index.html",
    "archive/index.html",
    `archive/${latestDate}/index.html`,
    "privacy/index.html",
  ])("%s links the manifest, the touch icon and a theme colour", (page) => {
    const html = read(page);
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest"');
    expect(html).toContain(
      '<link rel="apple-touch-icon" href="/apple-touch-icon.png"',
    );
    expect(html).toMatch(/<meta name="theme-color" content="#f8f4e8"/);
  });

  it("puts the theme colour in step with a saved dark theme before first paint", () => {
    const head = read("index.html").match(/<head[^>]*>[\s\S]*?<\/head>/)![0];
    const bootstrap = [...head.matchAll(/<script>([\s\S]*?)<\/script>/g)]
      .map((match) => match[1])
      .find((code) => code.includes('localStorage.getItem("theme")'))!;
    const dom = new JSDOM(
      '<head><meta name="theme-color" content="#f8f4e8"></head>',
      {
        runScripts: "outside-only",
        url: "https://site.test/",
      },
    );
    dom.window.localStorage.setItem("theme", "dark");
    dom.window.eval(bootstrap);

    expect(
      dom.window.document
        .querySelector('meta[name="theme-color"]')!
        .getAttribute("content"),
    ).toBe("#201d16");
  });
});

describe("edition.json", () => {
  it("describes the latest edition and matches the home page", () => {
    const edition = JSON.parse(read("edition.json"));
    const files = readdirSync(join(DIGEST_BASE, latestDate)).filter((file) =>
      file.endsWith(".json"),
    );

    expect(edition.date).toBe(latestDate);
    expect(edition.count).toBe(files.length);
    expect(read("index.html")).toContain(`data-edition-rev="${edition.rev}"`);
  });
});

describe("service worker build", () => {
  it("precaches only files that exist", () => {
    for (const url of workerConstants().PRECACHE_URLS) {
      expect(existsSync(join(DIST_DIR, url)), url).toBe(true);
    }
  });

  it("has a shell version that matches what it precaches", () => {
    const { SHELL_VERSION, PRECACHE_URLS } = workerConstants();
    const hash = createHash("sha256").update(JSON.stringify(PRECACHE_URLS));
    for (const url of PRECACHE_URLS)
      hash.update(readFileSync(join(DIST_DIR, url)));

    // On a mismatch, copy the expected value into SHELL_VERSION in public/sw.js
    // so installed readers get the new files.
    expect(SHELL_VERSION).toBe(hash.digest("hex").slice(0, 12));
  });

  it("ships an offline page that needs nothing from the network", () => {
    const html = read("offline.html");
    expect(html).toContain('<html lang="en"');
    expect(html).toContain("<main");
    expect(html).not.toMatch(/<script[^>]+src=/);
    expect(html).not.toMatch(/<link[^>]+rel="stylesheet"/);
  });
});

describe("installed app layout", () => {
  const index = () => read("index.html");

  it("puts the notices right after the skip link, so they are not last in tab order", () => {
    expect(index()).toMatch(/class="skip-link"[^>]*>[^<]*<\/a>\s*<\/nav>\s*<div class="pwa-notices"/);
  });

  it("hides raw feed links when opened from the home screen", () => {
    const css = readAllPageCss(index()).replace(/\s+/g, "");
    // The minifier drops the quotes and escapes the characters instead.
    expect(css).toMatch(/@media\(display-mode:standalone\)\{a\[href\^=[^\]]*\]\[href\$=[^\]]*xml[^\]]*\]\{display:none/);
  });

  it("lets the notice wrap at large text sizes and leaves room to scroll past it", () => {
    const css = readAllPageCss(index()).replace(/\s+/g, "");
    expect(css).toMatch(/\.pwa-notice\{[^}]*flex-wrap:wrap/);
    expect(css).toContain(":has([data-pwa-shown])");
  });
});
