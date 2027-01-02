// Runs public/offline.html in jsdom with a fake cache of saved pages.
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { PAGE_CACHE_NAME } from "../src/lib/pwaClient.js";

const html = readFileSync(
  new URL("../public/offline.html", import.meta.url),
  "utf-8",
);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function open(saved: string[]) {
  const dom = new JSDOM(html, {
    runScripts: "dangerously",
    url: "https://site.test/archive/2026-11-11/",
    beforeParse(window) {
      Object.defineProperty(window, "caches", {
        value: {
          open: async (name: string) => ({
            keys: async () =>
              name === PAGE_CACHE_NAME
                ? saved.map((path) => ({ url: `https://site.test${path}` }))
                : [],
          }),
        },
      });
    },
  });
  await settle();
  const document = dom.window.document;
  return {
    intro: document.getElementById("saved-intro")!.textContent,
    hidden: document.getElementById("saved")!.hidden,
    links: [...document.querySelectorAll("#saved a")].map((a) =>
      a.getAttribute("href"),
    ),
  };
}

describe("offline page", () => {
  it("lists saved editions, home first and then newest first", async () => {
    const page = await open([
      "/archive/2026-12-30/",
      "/privacy/",
      "/archive/",
      "/archive/2027-01-01/",
      "/",
      "/archive/month/2026-12/",
    ]);

    expect(page.hidden).toBe(false);
    expect(page.links).toEqual([
      "/",
      "/archive/2027-01-01/",
      "/archive/2026-12-30/",
      "/archive/month/2026-12/",
      "/archive/",
    ]);
    expect(page.intro).toBe(
      "This page is not saved on this device. You can read these:",
    );
  });

  it("says plainly that the page is not saved when there is nothing to list", async () => {
    const page = await open([]);

    expect(page.hidden).toBe(true);
    expect(page.intro).toBe("This page is not saved on this device.");
  });
});
