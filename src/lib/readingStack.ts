// "Pick days": choose days on the calendar (or the last seven, or a date range)
// and read them as one stack. The picks live in memory and, when shared, in the
// address fragment; nothing is stored or sent.

import { formatLongDate } from "./archiveCalendar.js";
import {
  headlineLabels,
  storyHref,
  storyKey,
  type GistDay,
  type Headline,
} from "./gist.js";

export const MAX_STACK_DAYS = 31;
const LAST_DIGESTS = 7;
const HASH_PREFIX = "#days=";

export interface StackOptions {
  hash: string;
  pageUrl: string;
  loadMonth: (key: string) => Promise<GistDay[]>;
  copy: (text: string) => Promise<void>;
}

const newestFirst = (dates: readonly string[]): string[] =>
  [...dates].sort().reverse();

const dayCount = (count: number): string =>
  `${count} ${count === 1 ? "day" : "days"}`;

/** The days a shared link names, limited to days that really have a digest. */
export function parseDaysHash(
  hash: string,
  available: readonly string[],
): string[] {
  if (!hash.startsWith(HASH_PREFIX)) return [];
  const named = new Set(hash.slice(HASH_PREFIX.length).split(","));
  return newestFirst(available.filter((date) => named.has(date))).slice(
    0,
    MAX_STACK_DAYS,
  );
}

/** Each story once, under the newest day that has it. A day whose first
 * headline goes also loses the note that described it. */
export function dedupeHeadlines(days: readonly GistDay[]): GistDay[] {
  const keys = days.map((day) => day.headlines.map((h) => storyKey(h.id)));

  return days.map((day, index) => {
    const shownAbove = new Set(keys.slice(0, index).flat());
    const headlines = day.headlines.filter(
      (h) => !shownAbove.has(storyKey(h.id)),
    );
    const keptLead = headlines[0]?.id === day.headlines[0]?.id;
    return { ...day, headlines, note: keptLead ? day.note : "" };
  });
}

function element(
  doc: Document,
  tag: string,
  className: string,
  text = "",
): HTMLElement {
  const node = doc.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function link(doc: Document, href: string, text: string): HTMLElement {
  const node = element(doc, "a", "", text);
  node.setAttribute("href", href);
  return node;
}

function headlineItem(doc: Document, date: string, headline: Headline): Node {
  const item = element(doc, "li", "");
  item.append(
    link(doc, storyHref(date, headline.id), headline.title),
    element(doc, "span", "stack-meta", headlineLabels(headline)),
  );
  return item;
}

function dayArticle(doc: Document, day: GistDay): Node {
  const article = element(doc, "article", "stack-day");
  const heading = element(doc, "h3", "");
  heading.append(link(doc, `/archive/${day.date}/`, formatLongDate(day.date)));

  const list = element(doc, "ol", "");
  list.append(
    ...day.headlines.map((headline) => headlineItem(doc, day.date, headline)),
  );
  article.append(heading, list);
  if (day.note) {
    article.append(element(doc, "p", "stack-note", day.note));
  }
  return article;
}

export function initReadingStack(doc: Document, options: StackOptions): void {
  const root = doc.querySelector("[data-stack]");
  if (!root) return;
  // Looked up from the document: the tray is rendered after the calendar, so
  // that keyboard order follows the order a reader works in.
  const find = <T extends HTMLElement>(selector: string): T | null =>
    doc.querySelector<T>(selector);
  const pick = find("[data-pick]");
  const status = find("[data-stack-status]");
  const tray = find("[data-stack-tray]");
  const count = find("[data-stack-count]");
  const sheet = find("[data-stack-sheet]");
  const title = find("[data-sheet-title]");
  const sheetDays = find("[data-sheet-days]");
  const rangeButton = doc.querySelector<HTMLElement>("[data-range-read]");
  if (!pick || !status || !tray || !count || !sheet || !title || !sheetDays) {
    return;
  }

  const dayLinks = [...doc.querySelectorAll<HTMLElement>("a[data-day]")];
  const dateOf = (node: Element): string => node.getAttribute("data-day") ?? "";
  const available = newestFirst(dayLinks.map(dateOf));
  const months = new Map<string, Promise<GistDay[]>>();

  let picked: string[] = [];
  let picking = false;
  let range: string[] = [];
  /** Only the newest request may draw the sheet. */
  let latestRequest = 0;

  const say = (message: string): void => {
    status.textContent = message;
  };

  const paint = (): void => {
    for (const node of dayLinks) {
      const chosen = picked.includes(dateOf(node));
      node.classList.toggle("picked", chosen);
      if (picking) {
        node.setAttribute("role", "button");
        node.setAttribute("aria-pressed", String(chosen));
      } else {
        node.removeAttribute("role");
        node.removeAttribute("aria-pressed");
      }
    }
    // The name says the state, so no aria-pressed that could contradict it.
    pick.classList.toggle("picking", picking);
    pick.textContent = picking ? "Done picking" : "Pick days";
    tray.hidden = picked.length === 0;
    count.textContent = `${dayCount(picked.length)} picked`;
  };

  const setPicked = (dates: readonly string[]): void => {
    picked = newestFirst(dates).slice(0, MAX_STACK_DAYS);
    paint();
  };

  const toggle = (date: string): void => {
    if (picked.includes(date)) {
      setPicked(picked.filter((other) => other !== date));
    } else if (picked.length >= MAX_STACK_DAYS) {
      say(`${MAX_STACK_DAYS} days is the most at once.`);
      return;
    } else {
      setPicked([...picked, date]);
    }
    say("");
  };

  const loadMonth = (key: string): Promise<GistDay[]> => {
    const cached = months.get(key);
    if (cached) return cached;
    const loading = options.loadMonth(key).catch((error: unknown) => {
      months.delete(key);
      throw error;
    });
    months.set(key, loading);
    return loading;
  };

  const closeSheet = (): void => {
    latestRequest += 1;
    sheet.hidden = true;
    sheetDays.replaceChildren();
  };

  const show = async (dates: readonly string[]): Promise<void> => {
    const keys = [...new Set(dates.map((date) => date.slice(0, 7)))];
    const request = ++latestRequest;
    let loaded: GistDay[];
    try {
      loaded = (await Promise.all(keys.map(loadMonth))).flat();
    } catch (error) {
      if (request !== latestRequest) return;
      console.warn("Reading stack failed to load", error);
      closeSheet();
      say("Could not load those days. Try again.");
      return;
    }
    // Cleared, closed or superseded while loading.
    if (request !== latestRequest) return;
    const days = dates.flatMap((date) =>
      loaded.filter((day) => day.date === date),
    );
    sheetDays.replaceChildren(
      ...dedupeHeadlines(days).map((day) => dayArticle(doc, day)),
    );
    sheet.hidden = false;
    say(`Showing ${dayCount(days.length)}.`);
    title.focus();
  };

  const pickAndShow = (dates: readonly string[]): void => {
    setPicked(dates);
    void show(picked);
  };

  pick.addEventListener("click", () => {
    picking = !picking;
    paint();
    say(picking ? "Choose days in the calendar, then Read them." : "");
  });
  find("[data-last]")?.addEventListener("click", () => {
    pickAndShow(available.slice(0, LAST_DIGESTS));
  });
  find("[data-read]")?.addEventListener("click", () => void show(picked));
  find("[data-copy]")?.addEventListener("click", () => {
    const url = `${options.pageUrl}${HASH_PREFIX}${picked.join(",")}`;
    options.copy(url).then(
      () => say("Link copied."),
      () => say(`Copy this link: ${url}`),
    );
  });
  find("[data-clear]")?.addEventListener("click", () => {
    setPicked([]);
    closeSheet();
    const view = doc.defaultView;
    if (view?.location.hash.startsWith(HASH_PREFIX)) {
      const { pathname, search } = view.location;
      view.history.replaceState(null, "", pathname + search);
    }
    // The tray that held focus is gone.
    pick.focus();
    say("Picks cleared.");
  });
  find("[data-close]")?.addEventListener("click", () => {
    closeSheet();
    pick.focus();
  });

  // While picking, a day is a toggle button: a plain click or Space chooses it.
  // Modified clicks still follow the link.
  doc.addEventListener("click", (event) => {
    const { target, button, metaKey, ctrlKey, shiftKey } = event as MouseEvent;
    const day = (target as Element).closest?.("a[data-day]");
    if (!picking || !day) return;
    if (button !== 0 || metaKey || ctrlKey || shiftKey) return;
    event.preventDefault();
    toggle(dateOf(day));
  });
  doc.addEventListener("keydown", (event) => {
    const { key, target } = event as KeyboardEvent;
    const day = (target as Element).closest?.("a[data-day]");
    if (!picking || key !== " " || !day) return;
    event.preventDefault();
    toggle(dateOf(day));
  });

  // The date finder announces a range result.
  doc.addEventListener("digest-range", (event) => {
    range = (event as CustomEvent<{ dates: string[] }>).detail.dates;
    if (!rangeButton) return;
    rangeButton.hidden = range.length === 0;
    if (range.length > MAX_STACK_DAYS) {
      rangeButton.textContent = `Read the newest ${MAX_STACK_DAYS} of ${range.length} days`;
    } else {
      rangeButton.textContent =
        range.length === 1 ? "Read this day" : `Read these ${range.length} days`;
    }
  });
  rangeButton?.addEventListener("click", () => pickAndShow(range));

  root.removeAttribute("hidden");

  const openShared = (hash: string): void => {
    const shared = parseDaysHash(hash, available);
    if (shared.length > 0) pickAndShow(shared);
  };
  // A link pasted into the page already open changes only the fragment.
  doc.defaultView?.addEventListener("hashchange", () => {
    openShared(doc.defaultView?.location.hash ?? "");
  });
  openShared(options.hash);
}
