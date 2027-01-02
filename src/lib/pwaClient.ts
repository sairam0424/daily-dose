// The in-page half of install and offline support. The other half is
// public/sw.js, which uses the same page cache name (tests/sw.test.ts checks).

export const PAGE_CACHE_NAME = "dd-pages-v1";

export interface IosHintContext {
  userAgent: string;
  maxTouchPoints: number;
  standalone: boolean;
  dismissed: boolean;
}

/** iOS has no install prompt, so an iPhone or iPad tab gets a one-line hint. */
export function shouldShowIosHint({
  userAgent,
  maxTouchPoints,
  standalone,
  dismissed,
}: IosHintContext): boolean {
  if (standalone || dismissed) return false;
  // Browsers built into other apps have no "Add to Home Screen" to point at.
  if (!userAgent.includes("Safari/")) return false;
  if (/FBAN|FBAV|Instagram|LinkedInApp|Line\//.test(userAgent)) return false;
  // iPadOS reports a Mac user agent; touch support tells the two apart.
  const isIpadAsMac = userAgent.includes("Macintosh") && maxTouchPoints > 1;
  return /iPhone|iPad|iPod/.test(userAgent) || isIpadAsMac;
}

/** True when /edition.json describes something other than what is on screen. */
export function isNewEdition(
  shownRevision: string | undefined,
  live: unknown,
): boolean {
  if (!shownRevision || typeof live !== "object" || live === null) return false;
  const { rev } = live as { rev?: unknown };
  return typeof rev === "string" && rev !== shownRevision;
}

export interface RefreshDeps {
  origin: string;
  fetch: (input: string, init: RequestInit) => Promise<Response>;
  caches: {
    has(name: string): Promise<boolean>;
    open(
      name: string,
    ): Promise<{ put(key: string, response: Response): Promise<void> }>;
  };
}

/**
 * Saves a fresh home page before a reload, so that a slow connection cannot
 * bring the old saved copy straight back.
 */
export async function refreshHomeCopy({
  origin,
  fetch,
  caches,
}: RefreshDeps): Promise<void> {
  try {
    // No cache means nothing old to replace, and the worker may have been switched off.
    if (!(await caches.has(PAGE_CACHE_NAME))) return;
    const response = await fetch("/", { cache: "reload" });
    if (!response.ok || response.redirected) return;
    const cache = await caches.open(PAGE_CACHE_NAME);
    await cache.put(`${origin}/`, response);
  } catch {
    // Offline or out of space: the reload still happens and the worker answers it.
  }
}
