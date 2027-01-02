// The "Find by date" controls on /archive/: a pure range lookup plus the DOM
// wiring. Everything it lists is already in the server-rendered page, so it
// only clones nodes; nothing is fetched and no markup is built from strings.

import { formatLongDate } from "./archiveCalendar.js";

export type FindResult =
  | { kind: "missing-input" }
  | { kind: "open"; date: string }
  | { kind: "list"; from: string; to: string; dates: string[] }
  | {
      kind: "none";
      from: string;
      to: string;
      earlier: string | null;
      later: string | null;
    };

export function findDigests(
  available: readonly string[],
  from: string,
  to: string,
): FindResult {
  if (!from && !to) return { kind: "missing-input" };

  // One filled field means that single day; a reversed range is swapped.
  const [start, end] = [from || to, to || from].sort();
  const sorted = [...available].sort();
  const dates = sorted.filter((date) => date >= start && date <= end);

  if (dates.length === 0) {
    return {
      kind: "none",
      from: start,
      to: end,
      earlier: sorted.filter((date) => date < start).at(-1) ?? null,
      later: sorted.find((date) => date > end) ?? null,
    };
  }
  if (start === end) return { kind: "open", date: start };
  return { kind: "list", from: start, to: end, dates: [...dates].reverse() };
}

type ShownResult = Exclude<FindResult, { kind: "open" }>;

function statusText(result: ShownResult): string {
  if (result.kind === "missing-input") return "Choose a date first.";

  const from = formatLongDate(result.from);
  const to = formatLongDate(result.to);
  if (result.kind === "list") {
    const noun = result.dates.length === 1 ? "digest" : "digests";
    return `${result.dates.length} ${noun} from ${from} to ${to}.`;
  }
  const missing =
    result.from === result.to
      ? `No digest on ${from}.`
      : `No digests from ${from} to ${to}.`;
  return `${missing} The nearest ones are below.`;
}

function neighbourItem(doc: Document, label: string, date: string): Node {
  const item = doc.createElement("li");
  const link = doc.createElement("a");
  link.setAttribute("href", `/archive/${date}/`);
  link.textContent = `${label}: ${formatLongDate(date)}`;
  item.append(link);
  return item;
}

function resultItems(doc: Document, result: ShownResult): Node[] {
  if (result.kind === "list") {
    return result.dates.flatMap((date) => {
      const row = doc.querySelector(`li[data-row-date="${date}"]`);
      return row ? [row.cloneNode(true)] : [];
    });
  }
  if (result.kind === "none") {
    return [
      ...(result.earlier
        ? [neighbourItem(doc, "Previous digest", result.earlier)]
        : []),
      ...(result.later
        ? [neighbourItem(doc, "Next digest", result.later)]
        : []),
    ];
  }
  return [];
}

/** A browser reports an incomplete or impossible date (31 November) as an
 * empty value, so it has to be asked for separately. */
function badDateText(
  from: HTMLInputElement,
  to: HTMLInputElement,
): string | null {
  const bad = [
    ...(from.validity.badInput ? ["From"] : []),
    ...(to.validity.badInput ? ["To"] : []),
  ];
  if (bad.length === 0) return null;
  if (bad.length === 1) {
    return `The ${bad[0]} date is incomplete or does not exist.`;
  }
  return "The From and To dates are incomplete or do not exist.";
}

export function initDateFinder(
  doc: Document,
  navigate: (path: string) => void,
): void {
  const finder = doc.querySelector("[data-date-finder]");
  const form = finder?.querySelector("form");
  const from = finder?.querySelector<HTMLInputElement>("[data-from]");
  const to = finder?.querySelector<HTMLInputElement>("[data-to]");
  const status = finder?.querySelector("[data-find-status]");
  const results = finder?.querySelector("[data-find-results]");
  if (!finder || !form || !from || !to || !status || !results) return;

  const available = [...doc.querySelectorAll("a[data-day]")].map(
    (link) => link.getAttribute("data-day") ?? "",
  );

  // Lets the reading stack offer to read a range result. Any other outcome
  // announces an empty range, which withdraws the offer.
  const announce = (dates: string[]): void => {
    const ViewEvent = doc.defaultView?.CustomEvent;
    if (!ViewEvent) return;
    finder.dispatchEvent(
      new ViewEvent("digest-range", { bubbles: true, detail: { dates } }),
    );
  };

  const show = (): void => {
    // Cleared first, so the row lookup below never finds an earlier clone.
    results.replaceChildren();
    announce([]);

    const badDate = badDateText(from, to);
    if (badDate) {
      status.textContent = badDate;
      return;
    }

    const result = findDigests(available, from.value, to.value);
    if (result.kind === "open") {
      status.textContent = "";
      navigate(`/archive/${result.date}/`);
      return;
    }
    status.textContent = statusText(result);
    results.append(...resultItems(doc, result));
    if (result.kind === "list") announce(result.dates);
  };

  // "submit" covers the button and Enter in a date field, never "change".
  // Nothing is sent: the CSP sets form-action 'none'.
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    show();
  });

  finder.removeAttribute("hidden");
}
