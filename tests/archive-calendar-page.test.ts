// Reads already-built output (run `npm run build` first), like the other
// archive tests. Covers what /archive/ promises: every committed digest is
// reachable by its date, with no JavaScript needed.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { beforeAll, describe, expect, it } from "vitest";
import {
  buildCalendarMonths,
  formatLongDate,
  RECENT_MONTHS_SHOWN,
} from "../src/lib/archiveCalendar.js";
import { initDateFinder } from "../src/lib/dateFinder.js";
import { DIST_DIR } from "./testUtils.js";

const PAGE_PATH = join(DIST_DIR, "archive", "index.html");
const DIGEST_BASE = join(import.meta.dirname, "..", "src", "data", "digest");

const committed = readdirSync(DIGEST_BASE, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => {
    const items = readdirSync(join(DIGEST_BASE, entry.name))
      .filter((file) => file.endsWith(".json"))
      .map((file) =>
        JSON.parse(readFileSync(join(DIGEST_BASE, entry.name, file), "utf-8")),
      );
    const topScore = Math.max(...items.map((item) => item.interest_score));
    return {
      date: entry.name,
      storyCount: items.length,
      mustReadCount: items.filter((item) => item.interest_score >= 8).length,
      // Ties are real, so a day's lead title is any of its top-scored ones.
      topTitles: items
        .filter((item) => item.interest_score === topScore)
        .map((item) => String(item.title).trim()),
    };
  })
  .filter((day) => day.storyCount > 0)
  .sort((a, b) => a.date.localeCompare(b.date));

const first = committed[0];
const latest = committed[committed.length - 1];

let document: Document;

beforeAll(() => {
  if (!existsSync(PAGE_PATH)) {
    throw new Error(
      "dist/client/archive/index.html not found - run `npm run build` first.",
    );
  }
  document = new JSDOM(readFileSync(PAGE_PATH, "utf-8")).window.document;
});

describe("/archive/ calendar", () => {
  it("has exactly one calendar day link for every committed digest date", () => {
    const linked = [...document.querySelectorAll("a[data-day]")].map((link) => [
      link.getAttribute("data-day"),
      link.getAttribute("href"),
    ]);

    expect(linked.sort()).toEqual(
      committed.map(({ date }) => [date, `/archive/${date}/`]),
    );
  });

  it("shows one table per month from the first digest to the latest", () => {
    const expected = buildCalendarMonths(
      committed.map((day) => ({ ...day, leadTitle: "" })),
    ).map((month) => `${month.name} ${month.year}`);
    const headings = [...document.querySelectorAll("h3")].map((heading) =>
      heading.textContent?.trim(),
    );

    expect(headings).toEqual(expected);
    expect(document.querySelectorAll("table")).toHaveLength(expected.length);
  });

  it("names each day link with its full date and counts, and dots its must-reads", () => {
    for (const day of committed) {
      const link = document.querySelector(`a[data-day="${day.date}"]`);
      // "1 January 2027": the long date without its weekday. Starting with
      // the visible day number is what WCAG 2.5.3 asks for.
      const spoken = formatLongDate(day.date).split(" ").slice(1).join(" ");
      const counts = [
        `${day.storyCount} ${day.storyCount === 1 ? "story" : "stories"}`,
        ...(day.mustReadCount > 0 ? [`${day.mustReadCount} must-read`] : []),
        ...(day.date === latest.date ? ["latest"] : []),
      ].join(", ");

      expect(link?.getAttribute("aria-label")).toBe(`${spoken}: ${counts}`);
      expect(link?.getAttribute("data-dots")).toBe(
        String(Math.min(day.mustReadCount, 3)),
      );
      expect(link?.textContent?.trim()).toBe(String(Number(day.date.slice(8))));
    }
  });

  it("puts every day under its own weekday, Monday first", () => {
    const headers = [
      ...document.querySelectorAll("table:first-of-type thead th"),
    ].map((header) => header.getAttribute("abbr"));
    expect(headers.slice(0, 7)).toEqual([
      "Monday",
      "Tuesday",
      "Wednesday",
      "Thursday",
      "Friday",
      "Saturday",
      "Sunday",
    ]);

    for (const { date } of committed) {
      const cell = document.querySelector(`a[data-day="${date}"]`)
        ?.parentElement as HTMLTableCellElement;
      const mondayFirst = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
      expect(cell.cellIndex, date).toBe(mondayFirst);
    }
  });

  it("keeps the newest months outside any fold", () => {
    const headings = [...document.querySelectorAll("h3")];
    const open = headings.filter((heading) => !heading.closest("details"));

    expect(open).toHaveLength(Math.min(headings.length, RECENT_MONTHS_SHOWN));
  });

  it("states how many digests there are and the span they cover", () => {
    expect(document.querySelector(".tagline")?.textContent).toBe(
      `${committed.length} digests, ${formatLongDate(first.date)} to ${formatLongDate(latest.date)}.`,
    );
  });

  it("has a month list with one row per digest, each linking to it with its lead title", () => {
    const rows = [
      ...document.querySelectorAll(".month-list li[data-row-date]"),
    ];

    expect(
      rows
        .map((row) => [
          row.getAttribute("data-row-date"),
          row.querySelector("a")?.getAttribute("href"),
        ])
        .sort(),
    ).toEqual(committed.map(({ date }) => [date, `/archive/${date}/`]));

    for (const day of committed) {
      const title = document.querySelector(
        `.month-list li[data-row-date="${day.date}"] .row-title`,
      );
      expect(day.topTitles, day.date).toContain(title?.textContent?.trim());
    }
  });

  it("has jump links that land on headings outside any fold", () => {
    const targets = [...document.querySelectorAll(".month-jump a")].map(
      (link) => link.getAttribute("href")?.slice(1) ?? "",
    );
    expect(targets.length).toBeGreaterThan(0);
    for (const id of targets) {
      const target = document.getElementById(id);
      expect(target, `missing jump target #${id}`).toBeTruthy();
      expect(target?.closest("details")).toBeNull();
    }
  });

  it("ships the date finder hidden, limited to the real date span, and sending nothing", () => {
    const finder = document.querySelector("[data-date-finder]");
    const inputs = [...document.querySelectorAll('input[type="date"]')];

    expect(finder?.hasAttribute("hidden")).toBe(true);
    expect(inputs).toHaveLength(2);
    for (const input of inputs) {
      expect(input.getAttribute("min")).toBe(first.date);
      expect(input.getAttribute("max")).toBe(latest.date);
    }
    const form = finder?.querySelector("form");
    expect(form?.hasAttribute("action")).toBe(false);
    expect(form?.hasAttribute("novalidate")).toBe(true);
  });

  it("gives the skip link its target without relying on script", () => {
    const main = document.querySelector("main");

    expect(main?.id).toBe("main-content");
    expect(main?.getAttribute("tabindex")).toBe("-1");
  });

  it("shows the latest digest's date in words", () => {
    const time = document.querySelector(".preview-date time");

    expect(time?.getAttribute("datetime")).toBe(latest.date);
    expect(time?.textContent).toBe(formatLongDate(latest.date));
    expect(document.querySelectorAll(".preview-card")).toHaveLength(1);
    expect(latest.topTitles).toContain(
      document.querySelector(".preview-card .preview-title")?.textContent,
    );
  });

  it("ships the script that wires the finder to this page's real markup", () => {
    const html = readFileSync(PAGE_PATH, "utf-8");
    const external = [
      ...html.matchAll(/<script[^>]*src="(\/_astro\/[^"]+\.js)"/g),
    ]
      .map((match) => readFileSync(join(DIST_DIR, match[1]), "utf-8"))
      .join("\n");
    const shipped = `${html}\n${external}`;
    expect(shipped).toContain("[data-find-results]");
    expect(shipped).toContain("location.assign");

    const page = new JSDOM(html).window.document;
    const visited: string[] = [];
    initDateFinder(page, (path) => visited.push(path));
    const from = page.querySelector("[data-from]") as HTMLInputElement;
    const to = page.querySelector("[data-to]") as HTMLInputElement;
    const button = page.querySelector("[data-find]") as HTMLButtonElement;

    expect(
      page.querySelector("[data-date-finder]")?.hasAttribute("hidden"),
    ).toBe(false);
    from.value = latest.date;
    button.click();
    expect(visited).toEqual([`/archive/${latest.date}/`]);

    from.value = first.date;
    to.value = latest.date;
    button.click();
    expect(
      page.querySelectorAll("[data-find-results] li[data-row-date]"),
    ).toHaveLength(committed.length);
  });
});
