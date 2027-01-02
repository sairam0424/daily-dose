import { describe, expect, it } from "vitest";
import { editionRevision } from "../src/lib/editionRevision.js";

const entry = (id: string, score: number, why = "why") =>
  ({
    id,
    data: { title: "A story", interest_score: score, why_read: why },
  }) as any;

describe("editionRevision", () => {
  const edition = [entry("2027-01-02/hn-1", 8), entry("2027-01-02/hn-2", 6)];

  it("is a short hex string that is the same on every build", () => {
    expect(editionRevision(edition)).toMatch(/^[0-9a-f]{12}$/);
    expect(editionRevision(edition)).toBe(editionRevision(edition));
  });

  it("does not depend on the order the entries arrive in", () => {
    expect(editionRevision([...edition].reverse())).toBe(
      editionRevision(edition),
    );
  });

  it.each([
    ["a story is added", [...edition, entry("2027-01-02/hn-3", 5)]],
    ["a score changes", [edition[0], entry("2027-01-02/hn-2", 7)]],
    ["the note is rewritten", [edition[0], entry("2027-01-02/hn-2", 6, "new")]],
  ])("changes when %s", (_label, changed) => {
    expect(editionRevision(changed)).not.toBe(editionRevision(edition));
  });
});

describe("editionRevision on corrections", () => {
  const story = (title: string, url: string) =>
    ({ id: "2027-01-02/hn-1", data: { title, url, interest_score: 8, why_read: "why" } }) as any;
  const before = editionRevision([story("A story", "https://a.example/")]);

  it("changes when a title or a link is corrected", () => {
    expect(editionRevision([story("A better story", "https://a.example/")])).not.toBe(before);
    expect(editionRevision([story("A story", "https://b.example/")])).not.toBe(before);
  });
});
