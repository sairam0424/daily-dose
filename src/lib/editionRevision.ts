import { createHash } from "node:crypto";
import type { CollectionEntry } from "astro:content";

/**
 * A short fingerprint of what an edition shows. The home page and
 * /edition.json both carry it, so an app left open can tell that it is out of
 * date, including when the same day is published twice.
 */
export function editionRevision(entries: CollectionEntry<"digest">[]): string {
  const lines = entries
    .map((entry) => JSON.stringify([entry.id, entry.data]))
    .sort();
  return createHash("sha256")
    .update(lines.join("\n"))
    .digest("hex")
    .slice(0, 12);
}
