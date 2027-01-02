// How a day is summed up on the archive pages: its three best stories that had
// not run on an earlier day. Stories often stay in the feeds for days, so a
// day's plain top story is frequently yesterday's. Pure, no Astro imports.

import type { DigestItem } from "./digestSchema.js";
import { interestTier } from "./interestTier.js";
import { SOURCE_NAMES } from "./sourceNames.js";

export const HEADLINES_PER_DAY = 3;

/** Every fallback scorer in curation.ts writes this into its note. */
const RULE_MARKER = "placeholder score";

export interface GistEntry {
  id: string;
  data: Pick<
    DigestItem,
    "title" | "source" | "url" | "interest_score" | "why_read"
  >;
}

export interface Headline {
  id: string;
  title: string;
  source: DigestItem["source"];
  mustRead: boolean;
  ruleScored: boolean;
}

export interface GistDay {
  date: string;
  storyCount: number;
  /** Rule-scored stories are never counted as must-reads here. */
  mustReadCount: number;
  headlines: Headline[];
  /** The first headline's "why read" note. */
  note: string;
  noteRuleScored: boolean;
}

export function isRuleScored(whyRead: string): boolean {
  return whyRead.includes(RULE_MARKER);
}

export function storyHref(date: string, id: string): string {
  return `/archive/${date}/#${id}`;
}

/** The same story keeps this part of its id on every day it runs. */
export function storyKey(id: string): string {
  return id.slice(id.indexOf("/") + 1);
}

/** What is written under a headline, wherever one is shown. */
export function headlineLabels(headline: Headline): string {
  return [
    SOURCE_NAMES[headline.source],
    ...(headline.mustRead ? ["must-read"] : []),
    ...(headline.ruleScored ? ["rule-scored"] : []),
  ].join(", ");
}

function isMustRead(entry: GistEntry): boolean {
  return (
    !isRuleScored(entry.data.why_read) &&
    interestTier(entry.data.interest_score) === "must-read"
  );
}

/** New and model-scored first, then new but rule-scored, then repeats; by
 * score and id within each. One entry per address. */
function pickHeadlines(
  entries: readonly GistEntry[],
  isNew: (entry: GistEntry) => boolean,
): GistEntry[] {
  const rank = (entry: GistEntry): number =>
    (isNew(entry) ? 0 : 2) + (isRuleScored(entry.data.why_read) ? 1 : 0);
  const ordered = [...entries].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      b.data.interest_score - a.data.interest_score ||
      a.id.localeCompare(b.id),
  );
  return ordered
    .filter(
      (entry, index) =>
        ordered.findIndex((other) => other.data.url === entry.data.url) ===
        index,
    )
    .slice(0, HEADLINES_PER_DAY);
}

function firstDateByUrl(
  groups: readonly { date: string; entries: readonly GistEntry[] }[],
): ReadonlyMap<string, string> {
  const oldestFirst = [...groups].sort((a, b) => a.date.localeCompare(b.date));
  const firstSeen = new Map<string, string>();
  for (const group of oldestFirst) {
    for (const entry of group.entries) {
      if (!firstSeen.has(entry.data.url)) {
        firstSeen.set(entry.data.url, group.date);
      }
    }
  }
  return firstSeen;
}

/** One gist per day, in the order the days were given. */
export function buildDayGists(
  groups: readonly { date: string; entries: readonly GistEntry[] }[],
): GistDay[] {
  const firstSeen = firstDateByUrl(groups);

  return groups.map(({ date, entries }) => {
    const chosen = pickHeadlines(
      entries,
      (entry) => firstSeen.get(entry.data.url) === date,
    );
    const note = chosen[0]?.data.why_read ?? "";
    return {
      date,
      storyCount: entries.length,
      mustReadCount: entries.filter(isMustRead).length,
      headlines: chosen.map((entry) => ({
        id: entry.id,
        title: entry.data.title,
        source: entry.data.source,
        mustRead: isMustRead(entry),
        ruleScored: isRuleScored(entry.data.why_read),
      })),
      note,
      noteRuleScored: isRuleScored(note),
    };
  });
}

export function monthStats<T extends { date: string; mustReadCount: number }>(
  days: readonly T[],
): { digests: number; mustReads: number; best: T | null } {
  const best = days.reduce<T | null>(
    (found, day) =>
      day.mustReadCount > (found?.mustReadCount ?? 0) ? day : found,
    null,
  );
  return {
    digests: days.length,
    mustReads: days.reduce((total, day) => total + day.mustReadCount, 0),
    best,
  };
}
