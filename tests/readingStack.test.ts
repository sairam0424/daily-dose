import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import type { GistDay } from "../src/lib/gist.js";
import {
  dedupeHeadlines,
  initReadingStack,
  MAX_STACK_DAYS,
  parseDaysHash,
} from "../src/lib/readingStack.js";

const gist = (date: string, titles: string[]): GistDay => ({
  date,
  storyCount: 20,
  mustReadCount: 1,
  note: `Note ${date}`,
  noteRuleScored: false,
  headlines: titles.map((title) => ({
    id: `${date}/hn-${title}`,
    title,
    source: "hn",
    mustRead: false,
    ruleScored: false,
  })),
});

const DATES = Array.from({ length: 40 }, (_, index) =>
  new Date(Date.UTC(2026, 10, 1 + index)).toISOString().slice(0, 10),
);

describe("parseDaysHash", () => {
  it("keeps only real digest days, once each, newest first", () => {
    expect(
      parseDaysHash(
        "#days=2026-11-02,nonsense,2026-11-05,2026-11-02,2031-01-01",
        DATES,
      ),
    ).toEqual(["2026-11-05", "2026-11-02"]);
  });

  it("is empty for any other fragment", () => {
    expect(parseDaysHash("#browse", DATES)).toEqual([]);
    expect(parseDaysHash("", DATES)).toEqual([]);
  });

  it("stops at the limit", () => {
    expect(parseDaysHash(`#days=${DATES.join(",")}`, DATES)).toHaveLength(
      MAX_STACK_DAYS,
    );
  });
});

describe("dedupeHeadlines", () => {
  it("shows a headline only under the newest day that has it", () => {
    const [newer, older] = dedupeHeadlines([
      gist("2026-11-02", ["Same", "New"]),
      gist("2026-11-01", ["Same", "Old"]),
    ]);

    expect(newer.headlines.map((h) => h.title)).toEqual(["Same", "New"]);
    expect(older.headlines.map((h) => h.title)).toEqual(["Old"]);
  });
});

const PAGE = `<!doctype html><html><body>
  <div data-stack hidden>
    <button type="button" data-pick>Pick days</button>
    <button type="button" data-last>Last 7 digests</button>
    <p data-stack-status aria-live="polite"></p>
    <div data-stack-tray hidden>
      <span data-stack-count></span>
      <button type="button" data-read>Read them</button>
      <button type="button" data-copy>Copy link</button>
      <button type="button" data-clear>Clear</button>
    </div>
    <section data-stack-sheet hidden>
      <h2 tabindex="-1" data-sheet-title>Your reading stack</h2>
      <button type="button" data-close>Close</button>
      <div data-sheet-days></div>
    </section>
  </div>
  <button type="button" data-range-read hidden></button>
  <table><tbody><tr>
    ${["2026-11-01", "2026-11-02", "2026-12-01"]
      .map(
        (date) =>
          `<td><a data-day="${date}" aria-label="${date}" href="/archive/${date}/">x</a></td>`,
      )
      .join("")}
  </tr></tbody></table>
</body></html>`;

function setup(
  options: {
    hash?: string;
    fail?: boolean;
    title?: string;
    /** Hold each load until the test releases it. */
    gates?: Array<() => void>;
    headline?: Partial<GistDay["headlines"][number]>;
  } = {},
) {
  const dom = new JSDOM(PAGE, { url: "https://site.test/archive/" });
  const document = dom.window.document;
  const loads: string[] = [];
  const copied: string[] = [];
  initReadingStack(document, {
    hash: options.hash ?? "",
    pageUrl: "https://site.test/archive/",
    loadMonth: (key) => {
      loads.push(key);
      if (options.fail) return Promise.reject(new Error("offline"));
      const dates = ["2026-11-01", "2026-11-02", "2026-12-01"];
      const days = dates
        .filter((date) => date.startsWith(key))
        .map((date) => {
          const day = gist(date, [options.title ?? `Lead ${date}`]);
          return {
            ...day,
            // One story per day unless a test says otherwise.
            headlines: day.headlines.map((h) => ({
              ...h,
              id: `${date}/hn-${date}`,
              ...options.headline,
            })),
          };
        });
      const gates = options.gates;
      if (!gates) return Promise.resolve(days);
      return new Promise<GistDay[]>((resolve) => {
        gates.push(() => resolve(days));
      });
    },
    copy: (text) => {
      copied.push(text);
      return Promise.resolve();
    },
  });
  const el = <T extends Element>(selector: string): T =>
    document.querySelector(selector) as T;
  const day = (date: string): HTMLAnchorElement => el(`a[data-day="${date}"]`);
  const click = (target: Element, init: MouseEventInit = {}): boolean => {
    const event = new dom.window.MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      ...init,
    });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  return {
    dom,
    document,
    loads,
    copied,
    el,
    day,
    click,
    settle: () => new Promise((resolve) => setTimeout(resolve, 0)),
    count: () => el("[data-stack-count]").textContent,
    status: () => el("[data-stack-status]").textContent,
    sheetDates: () =>
      [...document.querySelectorAll("[data-sheet-days] h3 a")].map((a) =>
        a.getAttribute("href"),
      ),
  };
}

describe("initReadingStack", () => {
  it("reveals the controls and leaves day links as plain links", () => {
    const page = setup();

    expect(page.el("[data-stack]").hasAttribute("hidden")).toBe(false);
    expect(page.day("2026-11-01").hasAttribute("role")).toBe(false);
    expect(page.loads).toEqual([]);
  });

  it("turns day links into toggle buttons while picking, and back again", () => {
    const page = setup();
    page.click(page.el("[data-pick]"));

    const link = page.day("2026-11-01");
    expect(link.getAttribute("role")).toBe("button");
    expect(link.getAttribute("aria-pressed")).toBe("false");

    // The click picks the day instead of opening it.
    expect(page.click(link)).toBe(true);
    expect(link.getAttribute("aria-pressed")).toBe("true");
    expect(page.count()).toBe("1 day picked");

    page.click(page.el("[data-pick]"));
    expect(link.hasAttribute("role")).toBe(false);
    expect(link.hasAttribute("aria-pressed")).toBe(false);
    expect(page.click(link)).toBe(false);
    // The picks stay until cleared.
    expect(page.count()).toBe("1 day picked");
  });

  it("toggles with Space, as a button does", () => {
    const page = setup();
    page.click(page.el("[data-pick]"));
    const space = new page.dom.window.KeyboardEvent("keydown", {
      key: " ",
      bubbles: true,
      cancelable: true,
    });
    page.day("2026-11-02").dispatchEvent(space);

    expect(space.defaultPrevented).toBe(true);
    expect(page.day("2026-11-02").getAttribute("aria-pressed")).toBe("true");
  });

  it("leaves a modified click alone, so a day can still open in a new tab", () => {
    const page = setup();
    page.click(page.el("[data-pick]"));

    expect(page.click(page.day("2026-11-01"), { metaKey: true })).toBe(false);
    expect(page.el("[data-stack-tray]").hasAttribute("hidden")).toBe(true);
  });

  it("reads the picked days, newest first, fetching each month once", async () => {
    const page = setup();
    page.click(page.el("[data-pick]"));
    for (const date of ["2026-11-01", "2026-12-01", "2026-11-02"]) {
      page.click(page.day(date));
    }
    page.click(page.el("[data-read]"));
    await page.settle();

    expect(page.loads.sort()).toEqual(["2026-11", "2026-12"]);
    expect(page.sheetDates()).toEqual([
      "/archive/2026-12-01/",
      "/archive/2026-11-02/",
      "/archive/2026-11-01/",
    ]);
    expect(page.el("[data-stack-sheet]").hasAttribute("hidden")).toBe(false);
    expect(page.document.activeElement).toBe(page.el("[data-sheet-title]"));
    expect(page.el("[data-sheet-days] li a").getAttribute("href")).toBe(
      "/archive/2026-12-01/#2026-12-01/hn-2026-12-01",
    );
  });

  it("copies a link that carries the picked days", async () => {
    const page = setup();
    page.click(page.el("[data-pick]"));
    page.click(page.day("2026-11-01"));
    page.click(page.day("2026-12-01"));
    page.click(page.el("[data-copy]"));
    await page.settle();

    expect(page.copied).toEqual([
      "https://site.test/archive/#days=2026-12-01,2026-11-01",
    ]);
    expect(page.status()).toBe("Link copied.");
  });

  it("opens the stack named in a shared link", async () => {
    const page = setup({ hash: "#days=2026-11-02,2026-12-01" });
    await page.settle();

    expect(page.sheetDates()).toEqual([
      "/archive/2026-12-01/",
      "/archive/2026-11-02/",
    ]);
    expect(page.count()).toBe("2 days picked");
  });

  it("picks the latest seven digests in one press", async () => {
    const page = setup();
    page.click(page.el("[data-last]"));
    await page.settle();

    expect(page.sheetDates()).toHaveLength(3);
  });

  it("offers to read a date-range result", async () => {
    const page = setup();
    page.document.dispatchEvent(
      new page.dom.window.CustomEvent("digest-range", {
        detail: { dates: ["2026-11-02", "2026-11-01"] },
      }),
    );
    const button = page.el<HTMLButtonElement>("[data-range-read]");
    expect(button.hidden).toBe(false);
    expect(button.textContent).toBe("Read these 2 days");

    page.click(button);
    await page.settle();
    expect(page.sheetDates()).toHaveLength(2);

    page.document.dispatchEvent(
      new page.dom.window.CustomEvent("digest-range", {
        detail: { dates: [] },
      }),
    );
    expect(button.hidden).toBe(true);
  });

  it("clears the picks and closes the stack", async () => {
    const page = setup({ hash: "#days=2026-11-02" });
    await page.settle();
    page.click(page.el("[data-clear]"));

    expect(page.el("[data-stack-tray]").hasAttribute("hidden")).toBe(true);
    expect(page.el("[data-stack-sheet]").hasAttribute("hidden")).toBe(true);
    expect(page.day("2026-11-02").classList.contains("picked")).toBe(false);
  });

  it("renders a headline as text, never as markup", async () => {
    const page = setup({
      hash: "#days=2026-11-02",
      title: "<img src=x onerror=alert(1)>",
    });
    await page.settle();

    expect(page.document.querySelector("img")).toBeNull();
  });

  it("says when the days could not be loaded", async () => {
    const page = setup({ hash: "#days=2026-11-02", fail: true });
    await page.settle();

    expect(page.status()).toBe("Could not load those days. Try again.");
    expect(page.el("[data-stack-sheet]").hasAttribute("hidden")).toBe(true);
  });
});

describe("initReadingStack, late and repeated input", () => {
  it("stays cleared when a load arrives after Clear", async () => {
    const gates: Array<() => void> = [];
    const page = setup({ gates });
    page.click(page.el("[data-last]"));
    page.click(page.el("[data-clear]"));
    gates.forEach((release) => release());
    await page.settle();

    expect(page.el("[data-stack-sheet]").hasAttribute("hidden")).toBe(true);
    expect(page.sheetDates()).toEqual([]);
  });

  it("shows the newest request, whichever load finishes last", async () => {
    const gates: Array<() => void> = [];
    const page = setup({ gates });
    page.click(page.el("[data-pick]"));
    page.click(page.day("2026-11-01"));
    page.click(page.el("[data-read]"));
    page.click(page.el("[data-last]"));
    // Release in reverse: the older request lands last.
    [...gates].reverse().forEach((release) => release());
    await page.settle();

    expect(page.sheetDates()).toHaveLength(3);
  });

  it("moves focus to the pick button and says so on Clear", async () => {
    const page = setup({ hash: "#days=2026-11-02" });
    await page.settle();
    page.el<HTMLButtonElement>("[data-clear]").focus();
    page.click(page.el("[data-clear]"));

    expect(page.document.activeElement).toBe(page.el("[data-pick]"));
    expect(page.status()).toBe("Picks cleared.");
  });

  it("drops the shared days from the address on Clear", async () => {
    const page = setup({ hash: "#days=2026-11-02" });
    page.dom.window.history.replaceState(null, "", "#days=2026-11-02");
    await page.settle();
    page.click(page.el("[data-clear]"));

    expect(page.dom.window.location.hash).toBe("");
  });

  it("opens a shared link pasted into the page already open", async () => {
    const page = setup();
    page.dom.window.location.hash = "#days=2026-11-01,2026-11-02";
    await page.settle();
    await page.settle();

    expect(page.sheetDates()).toHaveLength(2);
  });

  it("offers a single day in the singular", () => {
    const page = setup();
    page.document.dispatchEvent(
      new page.dom.window.CustomEvent("digest-range", {
        detail: { dates: ["2026-11-02"] },
      }),
    );

    expect(page.el("[data-range-read]").textContent).toBe("Read this day");
  });

  it("keeps the pick button's name and state from contradicting each other", () => {
    const page = setup();
    page.click(page.el("[data-pick]"));

    expect(page.el("[data-pick]").textContent).toBe("Done picking");
    expect(page.el("[data-pick]").hasAttribute("aria-pressed")).toBe(false);
  });

  it("shows a story once across the picked days, and keeps different stories with one title", async () => {
    const same = setup({ headline: { id: "2026-11-01/gh-repo" } });
    same.click(same.el("[data-last]"));
    await same.settle();
    expect(
      same.document.querySelectorAll("[data-sheet-days] li"),
    ).toHaveLength(1);

    const different = setup({ title: "Weekly round-up" });
    different.click(different.el("[data-last]"));
    await different.settle();
    expect(
      different.document.querySelectorAll("[data-sheet-days] li"),
    ).toHaveLength(3);
  });

  it("labels a rule-scored story in the stack", async () => {
    const page = setup({
      hash: "#days=2026-11-02",
      headline: { ruleScored: true },
    });
    await page.settle();

    expect(page.el("[data-sheet-days] li").textContent).toContain(
      "rule-scored",
    );
  });
});
