// Reads already-built output (run `npm run build` first). Covers what version 2
// of /archive/ adds: front pages that show what was in each day, and month
// pages that work without JavaScript.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { formatLongDate } from "../src/lib/archiveCalendar.js";
import {
  initArchiveSearch,
  type SearchStory,
} from "../src/lib/archiveSearch.js";
import type { GistDay } from "../src/lib/gist.js";
import { initReadingStack } from "../src/lib/readingStack.js";
import { DIST_DIR, readAllPageCss } from "./testUtils.js";

const DIGEST_BASE = join(import.meta.dirname, "..", "src", "data", "digest");

const dates = readdirSync(DIGEST_BASE, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort()
  .reverse();
const monthKeys = [...new Set(dates.map((date) => date.slice(0, 7)))];

function pageAt(...parts: string[]): Document {
  const path = join(DIST_DIR, ...parts, "index.html");
  if (!existsSync(path)) {
    throw new Error(`${path} not found - run \`npm run build\` first.`);
  }
  return new JSDOM(readFileSync(path, "utf-8")).window.document;
}

/** Every headline link must land on a story that exists on its date page. */
function expectStoryLinksToResolve(links: Element[]): void {
  expect(links.length).toBeGreaterThan(0);
  const anchors = new Map<string, Set<string>>();
  for (const link of links) {
    const [path, id] = (link.getAttribute("href") ?? "").split("#");
    const date = path.split("/")[2];
    if (!anchors.has(date)) {
      anchors.set(
        date,
        new Set(
          [...pageAt("archive", date).querySelectorAll("[id]")].map(
            (element) => element.id,
          ),
        ),
      );
    }
    expect(anchors.get(date)?.has(id), `missing #${id} on ${date}`).toBe(true);
  }
}

describe("/archive/ recent front pages", () => {
  const document = pageAt("archive");
  const days = [...document.querySelectorAll(".front-pages .day-gist")];

  it("shows the three days before the latest, with three headlines each", () => {
    expect(
      days.map((day) => day.querySelector(".gist-date a")?.textContent?.trim()),
    ).toEqual(dates.slice(1, 4).map(formatLongDate));
    for (const day of days) {
      expect(day.querySelectorAll(".gist-headlines li")).toHaveLength(3);
      expect(day.querySelector(".gist-note")?.textContent).toBeTruthy();
    }
  });

  it("links each headline to that story on its date page", () => {
    expectStoryLinksToResolve([
      ...document.querySelectorAll(".front-pages .gist-headlines a"),
    ]);
  });

  it("comes after the calendar, with a link to it from the top", () => {
    const section = document.getElementById("front-pages");
    const calendar = document.querySelector("table");

    expect(document.querySelector('a[href="#front-pages"]')).toBeTruthy();
    expect(section).toBeTruthy();
    expect(
      calendar!.compareDocumentPosition(section!) &
        document.defaultView!.Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("gives every month a totals line and a link to its front-page view", () => {
    const sections = [...document.querySelectorAll("section.month")];

    expect(sections).toHaveLength(monthKeys.length);
    sections.forEach((section, index) => {
      const key = monthKeys[index];
      const count = dates.filter((date) => date.startsWith(key)).length;

      expect(section.querySelector(".month-line")?.textContent).toContain(
        `${count} ${count === 1 ? "digest" : "digests"}`,
      );
      expect(
        section.querySelector(`a[href="/archive/month/${key}/"]`),
      ).toBeTruthy();
    });
  });
});

describe("/archive/month/YYYY-MM/", () => {
  it("has one page per month with a dated heading for every digest in it", () => {
    for (const key of monthKeys) {
      const page = pageAt("archive", "month", key);
      const headings = [...page.querySelectorAll(".day-gist h2 a")].map(
        (link) => link.getAttribute("href"),
      );

      expect(headings).toEqual(
        dates
          .filter((date) => date.startsWith(key))
          .map((date) => `/archive/${date}/`),
      );
      expect(page.querySelector("main")?.id).toBe("main-content");
    }
  });

  it("names the days that have no digest", () => {
    // 20 December 2026 is a real gap between two digest days.
    expect(
      pageAt("archive", "month", "2026-12").querySelector(".missed")
        ?.textContent,
    ).toContain("20 December");
  });

  it("links headlines to stories that exist", () => {
    const page = pageAt("archive", "month", monthKeys[1]);

    expectStoryLinksToResolve([...page.querySelectorAll(".gist-headlines a")]);
  });

  it("steps to the neighbouring months only", () => {
    const newest = pageAt("archive", "month", monthKeys[0]);
    const links = [...newest.querySelectorAll(".month-nav a")].map((link) =>
      link.getAttribute("href"),
    );

    expect(links).toEqual([`/archive/month/${monthKeys[1]}/`]);
  });
});

const readJson = <T>(...parts: string[]): T =>
  JSON.parse(readFileSync(join(DIST_DIR, ...parts), "utf-8")) as T;

const settle = (): Promise<unknown> =>
  new Promise((resolve) => setTimeout(resolve, 0));

describe("search and reading-stack data", () => {
  const urls = new Set(
    dates.flatMap((date) =>
      readdirSync(join(DIGEST_BASE, date))
        .filter((file) => file.endsWith(".json"))
        .map(
          (file) =>
            JSON.parse(readFileSync(join(DIGEST_BASE, date, file), "utf-8"))
              .url as string,
        ),
    ),
  );

  it("indexes every distinct story once", () => {
    expect(readJson<SearchStory[]>("archive", "search.json")).toHaveLength(
      urls.size,
    );
  });

  it("writes one gist file per month, holding that month's days", () => {
    for (const key of monthKeys) {
      expect(
        readJson<GistDay[]>("archive", "gist", `${key}.json`).map(
          (day) => day.date,
        ),
      ).toEqual(dates.filter((date) => date.startsWith(key)));
    }
  });

  it("wires search to the real page and index", async () => {
    const page = pageAt("archive");
    initArchiveSearch(page, async () =>
      readJson<SearchStory[]>("archive", "search.json"),
    );
    const input = page.querySelector<HTMLInputElement>("[data-search-input]")!;
    const [story] = readJson<SearchStory[]>("archive", "search.json");

    input.value = story.t;
    input.dispatchEvent(new page.defaultView!.Event("input"));
    await settle();

    expect(
      page.querySelector("[data-search-results] a")?.textContent,
    ).toBe(story.t);
  });

  it("wires the reading stack to the real calendar and gist files", async () => {
    const page = pageAt("archive");
    initReadingStack(page, {
      hash: "",
      pageUrl: "https://site.test/archive/",
      loadMonth: async (key) =>
        readJson<GistDay[]>("archive", "gist", `${key}.json`),
      copy: async () => {},
    });

    page.querySelector<HTMLButtonElement>("[data-last]")!.click();
    await settle();

    expect(
      [...page.querySelectorAll("[data-sheet-days] h3 a")].map((link) =>
        link.getAttribute("href"),
      ),
    ).toEqual(dates.slice(0, 7).map((date) => `/archive/${date}/`));
  });

  it("prefetches a day on hover, and fades between pages", () => {
    const page = pageAt("archive");
    const dayLinks = [...page.querySelectorAll("a[data-day]")];
    const html = readFileSync(join(DIST_DIR, "archive", "index.html"), "utf-8");

    expect(
      dayLinks.every((link) => link.hasAttribute("data-astro-prefetch")),
    ).toBe(true);
    expect(readAllPageCss(html)).toMatch(/@view-transition\s*\{\s*navigation:\s*auto/);
  });
});

interface SourceStory {
  title: string;
  url: string;
  interest_score: number;
  why_read: string;
}

const source = new Map<string, SourceStory[]>(
  dates.map((date) => [
    date,
    readdirSync(join(DIGEST_BASE, date))
      .filter((file) => file.endsWith(".json"))
      .map(
        (file) =>
          JSON.parse(
            readFileSync(join(DIGEST_BASE, date, file), "utf-8"),
          ) as SourceStory,
      ),
  ]),
);

const firstRun = new Map<string, string>();
for (const date of [...dates].reverse()) {
  for (const { url } of source.get(date) ?? []) {
    if (!firstRun.has(url)) firstRun.set(url, date);
  }
}

/** A headline is new on a day if some story with that title first ran then. */
function expectNewThatDay(date: string, title: string | null): void {
  const ran = (source.get(date) ?? []).filter(
    (story) => story.title === title,
  );
  expect(
    ran.some((story) => firstRun.get(story.url) === date),
    `"${title}" is not new on ${date}`,
  ).toBe(true);
}

const isMustRead = (story: SourceStory): boolean =>
  story.interest_score >= 8 && !story.why_read.includes("placeholder score");

const longDay = (date: string): string =>
  formatLongDate(date).split(" ").slice(1).join(" ");

describe("the promises, checked against the source data", () => {
  it("headlines only stories that had not run before, on month pages and in gist files", () => {
    for (const key of monthKeys) {
      for (const day of pageAt("archive", "month", key).querySelectorAll(
        ".day-gist",
      )) {
        const date = day
          .querySelector(".gist-date a")!
          .getAttribute("href")!
          .split("/")[2];
        for (const link of day.querySelectorAll(".gist-headlines a")) {
          expectNewThatDay(date, link.textContent);
        }
      }
      for (const day of readJson<GistDay[]>("archive", "gist", `${key}.json`)) {
        day.headlines.forEach((h) => expectNewThatDay(day.date, h.title));
      }
    }
  });

  it("leaves rule-scored stories out of each month's must-read total and best day", () => {
    const sections = [...pageAt("archive").querySelectorAll("section.month")];

    sections.forEach((section, index) => {
      const days = dates
        .filter((date) => date.startsWith(monthKeys[index]))
        .map((date) => ({
          date,
          count: (source.get(date) ?? []).filter(isMustRead).length,
        }));
      const total = days.reduce((sum, day) => sum + day.count, 0);
      const most = Math.max(...days.map((day) => day.count));
      const line = section.querySelector(".month-line")!;

      expect(line.textContent).toContain(`${total} must-read`);
      expect(line.querySelector("a")?.getAttribute("href") ?? null).toBe(
        most > 0
          ? `/archive/${days.find((day) => day.count === most)!.date}/`
          : null,
      );
    });
  });

  it("lists exactly the missed days of each month", () => {
    for (const key of monthKeys) {
      const [year, month] = key.split("-").map(Number);
      const missed = Array.from(
        { length: new Date(Date.UTC(year, month, 0)).getUTCDate() },
        (_, day) => `${key}-${String(day + 1).padStart(2, "0")}`,
      ).filter(
        (date) =>
          !source.has(date) && date > dates.at(-1)! && date < dates[0],
      );

      expect(
        pageAt("archive", "month", key).querySelector(".missed")?.textContent ??
          "",
      ).toBe(
        missed.length > 0
          ? `No digest on ${missed.map(longDay).join(", ")}.`
          : "",
      );
    }
  });

  it("dates each finished month's page to that month's end in the sitemap", () => {
    const sitemap = readFileSync(join(DIST_DIR, "sitemap-0.xml"), "utf-8");

    for (const key of monthKeys.slice(1)) {
      const [year, month] = key.split("-").map(Number);
      const end = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
      expect(sitemap).toMatch(
        new RegExp(`/archive/month/${key}/</loc><lastmod>${end}`),
      );
    }
  });
});

describe("what actually ships with /archive/", () => {
  const html = readFileSync(join(DIST_DIR, "archive", "index.html"), "utf-8");
  const scripts = [
    html,
    ...[...html.matchAll(/<script[^>]*src="(\/_astro\/[^"]+\.js)"/g)].map(
      (match) => readFileSync(join(DIST_DIR, match[1]), "utf-8"),
    ),
  ].join("\n");
  const css = readAllPageCss(html);

  it("runs each component's own script, with its real data paths", () => {
    expect(scripts).toContain("/archive/search.json");
    expect(scripts).toContain("/archive/gist/");
    expect(scripts).toContain("clipboard.writeText");
    expect(scripts).toContain("astroPrefetch");
  });

  it("has every hook those scripts look for, and they work on the real markup", async () => {
    const page = pageAt("archive");
    for (const hook of [
      "data-pick",
      "data-last",
      "data-read",
      "data-copy",
      "data-clear",
      "data-close",
      "data-range-read",
      "data-stack-status",
      "data-stack-tray",
      "data-stack-count",
      "data-stack-sheet",
      "data-sheet-title",
      "data-sheet-days",
      "data-search-input",
      "data-search-status",
      "data-search-results",
      "data-search-more",
    ]) {
      expect(page.querySelector(`[${hook}]`), hook).toBeTruthy();
    }

    const copied: string[] = [];
    initReadingStack(page, {
      hash: `#days=${dates[1]}`,
      pageUrl: "https://site.test/archive/",
      loadMonth: async (key) =>
        readJson<GistDay[]>("archive", "gist", `${key}.json`),
      copy: async (text) => {
        copied.push(text);
      },
    });
    const press = (hook: string): void =>
      page.querySelector<HTMLButtonElement>(`[${hook}]`)!.click();
    const hidden = (hook: string): boolean =>
      page.querySelector<HTMLElement>(`[${hook}]`)!.hidden;
    await settle();

    press("data-close");
    expect(hidden("data-stack-sheet")).toBe(true);
    press("data-read");
    await settle();
    expect(hidden("data-stack-sheet")).toBe(false);
    press("data-copy");
    expect(copied).toEqual([`https://site.test/archive/#days=${dates[1]}`]);
    press("data-clear");
    expect(hidden("data-stack-tray")).toBe(true);
  });

  it("puts the picking tray after the calendar in keyboard order", () => {
    const page = pageAt("archive");
    const lastDay = [...page.querySelectorAll("a[data-day]")].at(-1)!;

    expect(
      lastDay.compareDocumentPosition(
        page.querySelector("[data-stack-tray]")!,
      ) & page.defaultView!.Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("keeps focus visible on a picked day, and the search hint readable", () => {
    expect(css).toMatch(/\.picked(\[[^\]]*\])?:focus-visible\s*\{[^}]*dashed/);
    expect(css).toMatch(/::placeholder\s*\{[^}]*var\(--ink-soft\)/);
  });

  it("only fades between pages for readers who accept motion", () => {
    expect(css).toMatch(
      /@media\s*\(prefers-reduced-motion:\s*no-preference\)\s*\{\s*@view-transition/,
    );
  });
});
