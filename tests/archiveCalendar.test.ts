import { describe, expect, it } from "vitest";
import {
  buildCalendarMonths,
  formatLongDate,
  formatShortDate,
  splitByRecency,
  type CalendarMonth,
  type DaySummary,
} from "../src/lib/archiveCalendar.js";

function day(date: string, overrides: Partial<DaySummary> = {}): DaySummary {
  return {
    date,
    storyCount: 20,
    mustReadCount: 0,
    leadTitle: `Lead for ${date}`,
    ...overrides,
  };
}

function monthByKey(months: CalendarMonth[], key: string): CalendarMonth {
  const month = months.find((candidate) => candidate.key === key);
  if (!month) throw new Error(`no month ${key}`);
  return month;
}

/** Day numbers per week, with 0 for a padding cell outside the month. */
function shape(month: CalendarMonth): number[][] {
  return month.weeks.map((week) => week.map((cell) => cell?.dayOfMonth ?? 0));
}

describe("date formatting", () => {
  it("writes a long date with the weekday", () => {
    expect(formatLongDate("2027-01-01")).toBe("Friday 1 January 2027");
    expect(formatLongDate("2026-09-06")).toBe("Sunday 6 September 2026");
  });

  it("writes a short date for list rows", () => {
    expect(formatShortDate("2026-12-31")).toBe("Thu 31 Dec");
  });
});

describe("buildCalendarMonths", () => {
  it("returns no months for no digests", () => {
    expect(buildCalendarMonths([])).toEqual([]);
  });

  it("covers every month from the first digest to the latest, newest first, across a year boundary", () => {
    const months = buildCalendarMonths([day("2026-11-30"), day("2027-01-01")]);

    expect(months.map((month) => month.key)).toEqual([
      "2027-01",
      "2026-12",
      "2026-11",
    ]);
    expect(monthByKey(months, "2026-12")).toMatchObject({
      year: 2026,
      name: "December",
      digests: [],
    });
  });

  it("lays weeks out Monday first, seven cells each", () => {
    // 1 January 2027 is a Friday: four empty cells before it.
    const [january] = buildCalendarMonths([day("2027-01-01")]);

    expect(shape(january)[0]).toEqual([0, 0, 0, 0, 1, 2, 3]);
    expect(shape(january).every((week) => week.length === 7)).toBe(true);
    expect(shape(january).flat().filter(Boolean)).toHaveLength(31);
  });

  it("gives February 29 days in a leap year", () => {
    const [february] = buildCalendarMonths([day("2028-02-10")]);

    expect(shape(february).flat().filter(Boolean)).toHaveLength(29);
  });

  it("attaches each digest to its own day and lists the month's digests newest first", () => {
    const [december] = buildCalendarMonths([
      day("2026-12-19", { mustReadCount: 2 }),
      day("2026-12-21"),
    ]);
    const cells = december.weeks.flat().filter((cell) => cell !== null);

    expect(cells.find((cell) => cell.date === "2026-12-19")?.digest).toEqual(
      day("2026-12-19", { mustReadCount: 2 }),
    );
    // 20 December has no digest: it stays a plain day.
    expect(cells.find((cell) => cell.date === "2026-12-20")?.digest).toBeNull();
    expect(december.digests.map((digest) => digest.date)).toEqual([
      "2026-12-21",
      "2026-12-19",
    ]);
  });
});

describe("splitByRecency", () => {
  const fourteenMonths = buildCalendarMonths([
    day("2026-01-05"),
    day("2027-02-01"),
  ]);

  it("keeps the newest months visible and groups the rest by year", () => {
    const { recent, olderByYear } = splitByRecency(fourteenMonths, 12);

    expect(recent).toHaveLength(12);
    expect(recent[0].key).toBe("2027-02");
    expect(recent.at(-1)?.key).toBe("2026-03");
    expect(
      olderByYear.map((group) => [
        group.year,
        group.months.map((month) => month.key),
      ]),
    ).toEqual([[2026, ["2026-02", "2026-01"]]]);
  });

  it("keeps a year of months visible by default", () => {
    const { recent, olderByYear } = splitByRecency(fourteenMonths);

    expect(recent).toHaveLength(12);
    expect(olderByYear.flatMap((group) => group.months)).toHaveLength(2);
  });

  it("folds nothing when every month fits", () => {
    const { recent, olderByYear } = splitByRecency(fourteenMonths, 24);

    expect(recent).toHaveLength(14);
    expect(olderByYear).toEqual([]);
  });

  it("makes one group per older year, newest year first", () => {
    const { olderByYear } = splitByRecency(
      buildCalendarMonths([day("2025-12-01"), day("2027-02-01")]),
      1,
    );

    expect(olderByYear.map((group) => group.year)).toEqual([2027, 2026, 2025]);
  });
});
