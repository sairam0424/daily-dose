import { JSDOM } from "jsdom";
import { beforeEach, describe, expect, it } from "vitest";
import { findDigests, initDateFinder } from "../src/lib/dateFinder.js";

const AVAILABLE = [
  "2026-09-17",
  "2026-09-10",
  "2026-12-19",
  "2026-12-21",
  "2027-01-01",
];

describe("findDigests", () => {
  it("asks for a date when both fields are empty", () => {
    expect(findDigests(AVAILABLE, "", "")).toEqual({ kind: "missing-input" });
  });

  it("opens the digest when a single existing day is chosen", () => {
    expect(findDigests(AVAILABLE, "2026-12-19", "")).toEqual({
      kind: "open",
      date: "2026-12-19",
    });
  });

  it("treats a lone To date as that single day", () => {
    expect(findDigests(AVAILABLE, "", "2027-01-01")).toEqual({
      kind: "open",
      date: "2027-01-01",
    });
  });

  it("names the nearest digests around a missing day", () => {
    expect(findDigests(AVAILABLE, "2026-12-20", "")).toEqual({
      kind: "none",
      from: "2026-12-20",
      to: "2026-12-20",
      earlier: "2026-12-19",
      later: "2026-12-21",
    });
  });

  it("has no earlier digest before the first, and no later one after the latest", () => {
    expect(findDigests(AVAILABLE, "2026-01-01", "")).toMatchObject({
      earlier: null,
      later: "2026-09-10",
    });
    expect(findDigests(AVAILABLE, "2027-03-01", "")).toMatchObject({
      earlier: "2027-01-01",
      later: null,
    });
  });

  it("lists the digests in a range, newest first, both ends included", () => {
    expect(findDigests(AVAILABLE, "2026-12-19", "2027-01-01")).toEqual({
      kind: "list",
      from: "2026-12-19",
      to: "2027-01-01",
      dates: ["2027-01-01", "2026-12-21", "2026-12-19"],
    });
  });

  it("swaps a reversed range", () => {
    expect(findDigests(AVAILABLE, "2026-12-21", "2026-12-19")).toMatchObject({
      kind: "list",
      from: "2026-12-19",
      to: "2026-12-21",
    });
  });

  it("reports an empty range with its nearest neighbours", () => {
    expect(findDigests(AVAILABLE, "2026-09-11", "2026-09-16")).toEqual({
      kind: "none",
      from: "2026-09-11",
      to: "2026-09-16",
      earlier: "2026-09-10",
      later: "2026-09-17",
    });
  });
});

const PAGE = `<!doctype html><html><body>
  <div data-date-finder hidden>
    <form novalidate>
      <input type="date" data-from>
      <input type="date" data-to>
      <button type="submit" data-find>Show digests</button>
    </form>
    <p data-find-status aria-live="polite"></p>
    <ul data-find-results></ul>
  </div>
  <table><tbody><tr>
    <td><a data-day="2026-12-19" href="/archive/2026-12-19/">19</a></td>
    <td><a data-day="2026-12-21" href="/archive/2026-12-21/">21</a></td>
  </tr></tbody></table>
  <details><summary>List 2 digests</summary><ol>
    <li data-row-date="2026-12-21"><a href="/archive/2026-12-21/">Mon 21 Dec</a></li>
    <li data-row-date="2026-12-19"><a href="/archive/2026-12-19/">Sat 19 Dec</a></li>
  </ol></details>
</body></html>`;

describe("initDateFinder", () => {
  let dom: JSDOM;
  let visited: string[];

  const query = <T extends Element>(selector: string): T =>
    dom.window.document.querySelector(selector) as T;
  const setDates = (from: string, to = ""): void => {
    query<HTMLInputElement>("[data-from]").value = from;
    query<HTMLInputElement>("[data-to]").value = to;
  };
  const press = (): void => query<HTMLButtonElement>("[data-find]").click();
  const status = (): string => query("[data-find-status]").textContent ?? "";
  const resultLinks = (): string[] =>
    [...dom.window.document.querySelectorAll("[data-find-results] a")].map(
      (link) => link.getAttribute("href") ?? "",
    );

  beforeEach(() => {
    dom = new JSDOM(PAGE);
    visited = [];
    initDateFinder(dom.window.document, (path) => visited.push(path));
  });

  it("reveals the controls, which are hidden without JavaScript", () => {
    expect(query("[data-date-finder]").hasAttribute("hidden")).toBe(false);
  });

  it("opens a digest only on the button press, never on change", () => {
    setDates("2026-12-19");
    query("[data-from]").dispatchEvent(
      new dom.window.Event("change", { bubbles: true }),
    );
    expect(visited).toEqual([]);

    press();
    expect(visited).toEqual(["/archive/2026-12-19/"]);
  });

  it("runs on form submit, which is how Enter in a date field arrives", () => {
    setDates("2026-12-21");
    const form = query<HTMLFormElement>("[data-date-finder] form");
    const submit = new dom.window.Event("submit", {
      bubbles: true,
      cancelable: true,
    });
    form.dispatchEvent(submit);

    // Nothing is ever sent: the CSP sets form-action 'none'.
    expect(submit.defaultPrevented).toBe(true);
    expect(visited).toEqual(["/archive/2026-12-21/"]);
  });

  it("leaves Enter alone, so the date picker button still opens its picker", () => {
    const keydown = new dom.window.KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    query("[data-from]").dispatchEvent(keydown);

    expect(keydown.defaultPrevented).toBe(false);
  });

  /** jsdom never sets badInput, which is what a browser reports for an
   * incomplete or impossible date (its value reads as empty). */
  const markBad = (selector: string): void => {
    Object.defineProperty(query(selector), "validity", {
      value: { badInput: true },
      configurable: true,
    });
  };

  it("does not navigate when the other date is incomplete or impossible", () => {
    setDates("2026-12-19");
    markBad("[data-to]");
    press();

    expect(visited).toEqual([]);
    expect(status()).toBe("The To date is incomplete or does not exist.");
    expect(resultLinks()).toEqual([]);
  });

  it("names a bad From date rather than asking for a date", () => {
    markBad("[data-from]");
    press();

    expect(status()).toBe("The From date is incomplete or does not exist.");
  });

  it("lists the rows for a range without navigating, including rows inside a closed list", () => {
    setDates("2026-12-19", "2026-12-21");
    press();

    expect(visited).toEqual([]);
    expect(status()).toBe(
      "2 digests from Saturday 19 December 2026 to Monday 21 December 2026.",
    );
    expect(resultLinks()).toEqual([
      "/archive/2026-12-21/",
      "/archive/2026-12-19/",
    ]);
    // The originals stay where they were.
    expect(
      dom.window.document.querySelectorAll("details li[data-row-date]"),
    ).toHaveLength(2);
  });

  it("explains a missing day and links the nearest digests", () => {
    setDates("2026-12-20");
    press();

    expect(status()).toBe(
      "No digest on Sunday 20 December 2026. The nearest ones are below.",
    );
    expect(resultLinks()).toEqual([
      "/archive/2026-12-19/",
      "/archive/2026-12-21/",
    ]);
  });

  it("asks for a date when none is chosen", () => {
    press();

    expect(status()).toBe("Choose a date first.");
    expect(visited).toEqual([]);
  });

  it("announces a range result, and withdraws it for anything else", () => {
    const heard: string[][] = [];
    dom.window.document.addEventListener("digest-range", (event) => {
      heard.push((event as CustomEvent<{ dates: string[] }>).detail.dates);
    });

    setDates("2026-12-19", "2026-12-21");
    press();
    expect(heard.at(-1)).toEqual(["2026-12-21", "2026-12-19"]);

    setDates("2026-12-20");
    press();
    expect(heard.at(-1)).toEqual([]);
  });

  it("clears old results before showing new ones", () => {
    setDates("2026-12-19", "2026-12-21");
    press();
    press();

    expect(resultLinks()).toHaveLength(2);
  });
});
