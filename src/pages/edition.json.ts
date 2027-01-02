import type { APIContext } from "astro";
import { getCollection } from "astro:content";
import { groupEntriesByDate } from "../lib/digestGrouping.js";
import { editionRevision } from "../lib/editionRevision.js";

// What the installed app asks for when it comes back to the foreground. Kept
// tiny on purpose: latest.json carries every story and is far larger.
export async function GET(_context: APIContext): Promise<Response> {
  const latest = groupEntriesByDate(await getCollection("digest"))[0];
  const body = latest
    ? {
        date: latest.date,
        rev: editionRevision(latest.entries),
        count: latest.entries.length,
      }
    : { date: null, rev: null, count: 0 };

  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}
