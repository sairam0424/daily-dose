// Headline search over the whole archive: the index built at build time, the
// matching, and the page wiring. The index is fetched on first use only, and
// what a reader types is never put in the address or sent anywhere.

import { formatShortDate } from "./archiveCalendar.js";
import type { DigestItem } from "./digestSchema.js";
import { storyHref } from "./gist.js";
import { SOURCE_NAMES } from "./sourceNames.js";

export interface SearchStory {
  /** Title. */
  t: string;
  /** Source. */
  s: DigestItem["source"];
  /** Story ids ("2026-12-30/hn-1"), one per day it ran, newest first. */
  d: string[];
}

interface IndexEntry {
  id: string;
  data: Pick<DigestItem, "title" | "source" | "url" | "interest_score">;
}

const PAGE_SIZE = 30;
const MIN_QUERY_LENGTH = 2;

const dateOf = (id: string): string => id.slice(0, "YYYY-MM-DD".length);

/** One row per address, most recently run first. */
export function buildSearchIndex(
  groups: readonly { date: string; entries: readonly IndexEntry[] }[],
): SearchStory[] {
  const byUrl = new Map<string, SearchStory>();
  const newestFirst = [...groups].sort((a, b) => b.date.localeCompare(a.date));

  for (const { date, entries } of newestFirst) {
    const ranked = [...entries].sort(
      (a, b) =>
        b.data.interest_score - a.data.interest_score ||
        a.id.localeCompare(b.id),
    );
    for (const { id, data } of ranked) {
      const known = byUrl.get(data.url);
      if (!known) {
        byUrl.set(data.url, { t: data.title, s: data.source, d: [id] });
      } else if (dateOf(known.d[known.d.length - 1]) !== date) {
        byUrl.set(data.url, { ...known, d: [...known.d, id] });
      }
    }
  }
  return [...byUrl.values()];
}

function normalize(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    // Phones type curly quotes; many titles use straight ones, and the reverse.
    .replace(/[\u2018\u2019\u02BC]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .toLowerCase();
}

/** Stories whose title contains every word of the query, in index order. */
export function searchStories(
  index: readonly SearchStory[],
  query: string,
): SearchStory[] {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  if (words.join(" ").length < MIN_QUERY_LENGTH) return [];

  return index.filter((story) => {
    const title = normalize(story.t);
    return words.every((word) => title.includes(word));
  });
}

const longDay = (id: string): string =>
  `${formatShortDate(dateOf(id))} ${dateOf(id).slice(0, 4)}`;

function resultItem(doc: Document, story: SearchStory): Node {
  const [latest, ...earlier] = story.d;
  const item = doc.createElement("li");

  const link = doc.createElement("a");
  link.setAttribute("href", storyHref(dateOf(latest), latest));
  link.textContent = story.t;

  const meta = doc.createElement("span");
  meta.className = "search-meta";
  meta.textContent = `${SOURCE_NAMES[story.s]}, ${longDay(latest)}`;

  item.append(link, meta);
  if (earlier.length > 0) {
    const also = doc.createElement("span");
    also.className = "search-meta";
    also.textContent = `Also on ${earlier.map(longDay).join(", ")}`;
    item.append(also);
  }
  return item;
}

function matchText(count: number, query: string): string {
  if (count === 0) return `No headline matches “${query.trim()}”.`;
  return count === 1 ? "1 story matches." : `${count} stories match.`;
}

export function initArchiveSearch(
  doc: Document,
  load: () => Promise<SearchStory[]>,
): void {
  const root = doc.querySelector("[data-archive-search]");
  const input = root?.querySelector<HTMLInputElement>("[data-search-input]");
  const status = root?.querySelector("[data-search-status]");
  const list = root?.querySelector("[data-search-results]");
  const more = root?.querySelector<HTMLButtonElement>("[data-search-more]");
  if (!root || !input || !status || !list || !more) return;

  let pending: Promise<SearchStory[]> | null = null;
  let matches: SearchStory[] = [];

  // One fetch for the page's lifetime; a failed one is forgotten, so the next
  // keystroke tries again.
  const index = (): Promise<SearchStory[]> => {
    pending ??= load().catch((error: unknown) => {
      pending = null;
      throw error;
    });
    return pending;
  };

  const showMore = (): void => {
    const shown = list.children.length;
    list.append(
      ...matches
        .slice(shown, shown + PAGE_SIZE)
        .map((story) => resultItem(doc, story)),
    );
    more.hidden = list.children.length >= matches.length;
  };

  const clear = (message: string): void => {
    matches = [];
    list.replaceChildren();
    more.hidden = true;
    status.textContent = message;
  };

  const update = async (): Promise<void> => {
    const query = input.value;
    if (query.trim().length < MIN_QUERY_LENGTH) {
      clear("");
      return;
    }
    let stories: SearchStory[];
    try {
      stories = await index();
    } catch (error) {
      console.warn("Archive search index failed to load", error);
      clear("Search could not load. Type again to retry.");
      return;
    }
    // A later keystroke has its own update on the way.
    if (query !== input.value) return;

    matches = searchStories(stories, query);
    list.replaceChildren();
    status.textContent = matchText(matches.length, query);
    showMore();
  };

  input.addEventListener("focus", () => {
    // Warm the index; a failure is reported when the reader types.
    index().catch(() => undefined);
  });
  input.addEventListener("input", () => void update());
  more.addEventListener("click", () => {
    const firstNew = list.children.length;
    showMore();
    // The button that held focus hides with the last batch.
    if (more.hidden) list.children[firstNew]?.querySelector("a")?.focus();
  });
  root.removeAttribute("hidden");
}
