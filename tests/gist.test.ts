import { describe, expect, it } from "vitest";
import {
  scoreArxivPlaceholder,
  scoreDevtoPlaceholder,
  scoreGithubPlaceholder,
  scoreStoryPlaceholder,
} from "../src/lib/curation.js";
import {
  buildDayGists,
  headlineLabels,
  storyKey,
  isRuleScored,
  monthStats,
  storyHref,
  type GistDay,
} from "../src/lib/gist.js";

function story(
  id: string,
  score: number,
  overrides: Record<string, unknown> = {},
) {
  return {
    id,
    data: {
      title: `Title ${id}`,
      source: "hn" as const,
      url: `https://site.test/${id}`,
      interest_score: score,
      why_read: `Note ${id}`,
      ...overrides,
    },
  };
}

const RULE_NOTE = "Currently at 5 points — deterministic placeholder score.";

function titles(day: GistDay): string[] {
  return day.headlines.map((headline) => headline.id);
}

describe("isRuleScored", () => {
  it("recognises the note written by every real fallback scorer", () => {
    const notes = [
      scoreStoryPlaceholder({
        title: "t",
        url: "https://a.test",
        points: 3,
        num_comments: 1,
        hn_id: 1,
        author: null,
      }).why_read,
      scoreArxivPlaceholder({
        title: "t",
        url: "https://a.test",
        arxivId: "1",
        publishedDate: "2026-09-01T00:00:00Z",
        authors: [],
        categories: ["cs.AI"],
        summary: "s",
      }).why_read,
      scoreGithubPlaceholder({
        fullName: "a/b",
        url: "https://a.test",
        description: "",
        stars: 2,
        forks: 0,
        language: null,
        createdAt: "2026-09-01T00:00:00Z",
      }).why_read,
      scoreDevtoPlaceholder({
        id: 1,
        title: "t",
        url: "https://a.test",
        bodyText: "",
        reactions: 1,
        comments: 0,
        tags: [],
        publishedAt: "2026-09-01T00:00:00Z",
      }).why_read,
    ];

    expect(notes.map(isRuleScored)).toEqual([true, true, true, true]);
  });

  it("leaves an ordinary note alone", () => {
    expect(isRuleScored("A compiler that placeholders its own scores.")).toBe(
      false,
    );
  });
});

describe("buildDayGists", () => {
  it("picks three stories, by score then id, with the first one's note", () => {
    const [day] = buildDayGists([
      {
        date: "2026-12-01",
        entries: [
          story("d", 5),
          story("b", 7),
          story("a", 7),
          story("c", 9),
          story("e", 1),
        ],
      },
    ]);

    expect(titles(day)).toEqual(["c", "a", "b"]);
    expect(day.note).toBe("Note c");
    expect(day.storyCount).toBe(5);
  });

  it("skips a story that ran on an earlier day, whatever order the days arrive in", () => {
    const again = { url: "https://site.test/repo" };
    const [newer, older] = buildDayGists([
      {
        date: "2026-12-02",
        entries: [story("again", 10, again), story("new", 4)],
      },
      { date: "2026-12-01", entries: [story("first", 8, again)] },
    ]);

    // Output keeps the input order (newest first).
    expect(newer.date).toBe("2026-12-02");
    expect(titles(older)).toEqual(["first"]);
    expect(titles(newer)[0]).toBe("new");
  });

  it("uses a repeat only when there are not three new stories", () => {
    const again = { url: "https://site.test/repo" };
    const [newer] = buildDayGists([
      {
        date: "2026-12-02",
        entries: [story("again", 10, again), story("new", 4)],
      },
      { date: "2026-12-01", entries: [story("first", 8, again)] },
    ]);

    expect(titles(newer)).toEqual(["new", "again"]);
  });

  it("never lists one address twice in a day", () => {
    const same = { url: "https://site.test/same" };
    const [day] = buildDayGists([
      {
        date: "2026-12-01",
        entries: [story("hn", 9, same), story("gh", 8, same), story("x", 1)],
      },
    ]);

    expect(titles(day)).toEqual(["hn", "x"]);
  });

  it("prefers model-scored stories, and labels a rule-scored one it must use", () => {
    const [day] = buildDayGists([
      {
        date: "2026-12-01",
        entries: [
          story("rule", 10, { why_read: RULE_NOTE }),
          story("model", 3),
        ],
      },
    ]);

    expect(titles(day)).toEqual(["model", "rule"]);
    expect(day.headlines[1]).toMatchObject({
      ruleScored: true,
      mustRead: false,
    });
    expect(day.noteRuleScored).toBe(false);
  });

  it("does not count rule-scored stories as must-reads", () => {
    const [day] = buildDayGists([
      {
        date: "2026-12-01",
        entries: [
          story("rule", 10, { why_read: RULE_NOTE }),
          story("real", 8),
          story("low", 5),
        ],
      },
    ]);

    expect(day.mustReadCount).toBe(1);
  });
});

describe("monthStats", () => {
  const day = (date: string, mustReadCount: number) => ({
    date,
    mustReadCount,
  });

  it("totals a month and names the day with the most must-reads", () => {
    expect(
      monthStats([
        day("2026-12-31", 0),
        day("2026-12-30", 4),
        day("2026-12-29", 4),
        day("2026-12-01", 1),
      ]),
    ).toEqual({ digests: 4, mustReads: 9, best: day("2026-12-30", 4) });
  });

  it("names no best day when there were no must-reads", () => {
    expect(monthStats([day("2026-12-31", 0)])).toMatchObject({ best: null });
  });
});

describe("headlineLabels", () => {
  const headline = {
    id: "2026-12-01/hn-1",
    title: "t",
    source: "hn" as const,
    mustRead: false,
    ruleScored: false,
  };

  it("names the source, then must-read or rule-scored", () => {
    expect(headlineLabels(headline)).toBe("Hacker News");
    expect(headlineLabels({ ...headline, mustRead: true })).toBe(
      "Hacker News, must-read",
    );
    expect(headlineLabels({ ...headline, ruleScored: true })).toBe(
      "Hacker News, rule-scored",
    );
  });
});

describe("storyKey", () => {
  it("is the part of an id that stays the same across days", () => {
    expect(storyKey("2026-12-30/github-a-b")).toBe("github-a-b");
    expect(storyKey("2026-12-29/github-a-b")).toBe("github-a-b");
  });
});

describe("storyHref", () => {
  it("points at the story's anchor on its date page", () => {
    expect(storyHref("2026-12-19", "2026-12-19/hn-1")).toBe(
      "/archive/2026-12-19/#2026-12-19/hn-1",
    );
  });
});
