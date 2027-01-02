import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import {
  buildSearchIndex,
  initArchiveSearch,
  searchStories,
  type SearchStory,
} from "../src/lib/archiveSearch.js";

const entry = (
  id: string,
  title: string,
  url: string,
  score = 5,
  source: "hn" | "github" = "hn",
) => ({ id, data: { title, url, source, interest_score: score } });

const GROUPS = [
  {
    date: "2026-12-30",
    entries: [
      entry("2026-12-30/gh-repo", "Tiny Compiler", "https://a.test/repo", 9),
      entry(
        "2026-12-30/hn-1",
        "Café agents at scale",
        "https://a.test/cafe",
        4,
      ),
    ],
  },
  {
    date: "2026-12-29",
    entries: [
      entry("2026-12-29/gh-repo", "Tiny Compiler", "https://a.test/repo", 7),
      entry("2026-12-29/hn-2", "Agents and compilers", "https://a.test/two", 8),
    ],
  },
];

describe("buildSearchIndex", () => {
  it("keeps one row per address, newest appearance first, with every date it ran", () => {
    expect(buildSearchIndex(GROUPS)).toEqual([
      {
        t: "Tiny Compiler",
        s: "hn",
        d: ["2026-12-30/gh-repo", "2026-12-29/gh-repo"],
      },
      { t: "Café agents at scale", s: "hn", d: ["2026-12-30/hn-1"] },
      { t: "Agents and compilers", s: "hn", d: ["2026-12-29/hn-2"] },
    ]);
  });
});

describe("searchStories", () => {
  const index = buildSearchIndex(GROUPS);
  const titles = (query: string) =>
    searchStories(index, query).map((story) => story.t);

  it("needs every word, in any order and case", () => {
    expect(titles("COMPILERS agents")).toEqual(["Agents and compilers"]);
    expect(titles("compiler")).toEqual([
      "Tiny Compiler",
      "Agents and compilers",
    ]);
  });

  it("ignores accents", () => {
    expect(titles("cafe")).toEqual(["Café agents at scale"]);
  });

  it("treats curly and straight quotes as the same", () => {
    const quoted = [
      { t: "Who’s at your table", s: "hn" as const, d: ["2026-12-30/hn-1"] },
      { t: "It's a \"quoted\" name", s: "hn" as const, d: ["2026-12-30/hn-2"] },
    ];

    expect(searchStories(quoted, "who's")).toHaveLength(1);
    expect(searchStories(quoted, "it’s “quoted”")).toHaveLength(1);
  });

  it("returns nothing for a blank or one-letter query", () => {
    expect(titles("  ")).toEqual([]);
    expect(titles("a")).toEqual([]);
  });
});

const PAGE = `<!doctype html><html><body>
  <div data-archive-search hidden>
    <input type="search" data-search-input>
    <p data-search-status aria-live="polite"></p>
    <ol data-search-results></ol>
    <button type="button" data-search-more hidden>Show more</button>
  </div>
</body></html>`;

function setup(load: () => Promise<SearchStory[]>) {
  const dom = new JSDOM(PAGE);
  const document = dom.window.document;
  initArchiveSearch(document, load);
  const input = document.querySelector<HTMLInputElement>(
    "[data-search-input]",
  )!;
  return {
    document,
    input,
    settle: () => new Promise((resolve) => setTimeout(resolve, 0)),
    type: (value: string) => {
      input.value = value;
      input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    },
    focus: () => input.dispatchEvent(new dom.window.Event("focus")),
    status: () =>
      document.querySelector("[data-search-status]")?.textContent ?? "",
    rows: () => [...document.querySelectorAll("[data-search-results] li")],
    more: () =>
      document.querySelector<HTMLButtonElement>("[data-search-more]")!,
  };
}

const many = (count: number): SearchStory[] =>
  Array.from({ length: count }, (_, index) => ({
    t: `Agent story ${index}`,
    s: "hn" as const,
    d: [`2026-12-30/hn-${index}`],
  }));

describe("initArchiveSearch", () => {
  it("shows the field and fetches nothing until it is used", () => {
    let calls = 0;
    const page = setup(() => {
      calls += 1;
      return Promise.resolve([]);
    });

    expect(
      page.document
        .querySelector("[data-archive-search]")
        ?.hasAttribute("hidden"),
    ).toBe(false);
    expect(calls).toBe(0);
  });

  it("fetches once, then lists matches that link to the story, with its other dates", async () => {
    let calls = 0;
    const page = setup(() => {
      calls += 1;
      return Promise.resolve(buildSearchIndex(GROUPS));
    });

    page.focus();
    page.type("tiny");
    page.type("tiny comp");
    await page.settle();

    expect(calls).toBe(1);
    expect(page.status()).toBe("1 story matches.");
    const [row] = page.rows();
    expect(row.querySelector("a")?.getAttribute("href")).toBe(
      "/archive/2026-12-30/#2026-12-30/gh-repo",
    );
    expect(row.textContent).toContain("Hacker News, Wed 30 Dec 2026");
    expect(row.textContent).toContain("Also on Tue 29 Dec 2026");
  });

  it("says so when nothing matches, and clears for a blank query", async () => {
    const page = setup(() => Promise.resolve(buildSearchIndex(GROUPS)));

    page.type("zebra");
    await page.settle();
    expect(page.status()).toBe("No headline matches “zebra”.");

    page.type("");
    await page.settle();
    expect(page.status()).toBe("");
    expect(page.rows()).toHaveLength(0);
  });

  it("shows thirty at a time", async () => {
    const page = setup(() => Promise.resolve(many(65)));

    page.type("agent");
    await page.settle();
    expect(page.rows()).toHaveLength(30);
    expect(page.more().hidden).toBe(false);

    page.more().click();
    page.more().click();
    expect(page.rows()).toHaveLength(65);
    expect(page.more().hidden).toBe(true);
    expect(page.status()).toBe("65 stories match.");
  });

  it("moves focus to the first new result when Show more runs out", async () => {
    const page = setup(() => Promise.resolve(many(35)));
    page.type("agent");
    await page.settle();
    page.more().focus();
    page.more().click();

    expect(page.more().hidden).toBe(true);
    expect(page.document.activeElement).toBe(
      page.rows()[30].querySelector("a"),
    );
  });

  it("renders a headline as text, never as markup", async () => {
    const page = setup(() =>
      Promise.resolve([
        {
          t: "<img src=x onerror=alert(1)> agent",
          s: "hn" as const,
          d: ["2026-12-30/hn-1"],
        },
      ]),
    );

    page.type("agent");
    await page.settle();

    expect(page.document.querySelector("img")).toBeNull();
    expect(page.rows()[0].textContent).toContain("<img");
  });

  it("reports a failed fetch and tries again next time", async () => {
    let calls = 0;
    const page = setup(() => {
      calls += 1;
      return calls === 1
        ? Promise.reject(new Error("offline"))
        : Promise.resolve(many(1));
    });

    page.type("agent");
    await page.settle();
    expect(page.status()).toBe("Search could not load. Type again to retry.");

    page.type("agent ");
    await page.settle();
    expect(page.rows()).toHaveLength(1);
  });
});
