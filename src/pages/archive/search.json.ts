// The headline index /archive/ fetches when a reader starts to search.
import type { APIRoute } from "astro";
import { getCollection } from "astro:content";
import { buildSearchIndex } from "../../lib/archiveSearch.js";
import { groupEntriesByDate } from "../../lib/digestGrouping.js";

export const GET: APIRoute = async () => {
  const groups = groupEntriesByDate(await getCollection("digest"));
  return new Response(JSON.stringify(buildSearchIndex(groups)), {
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
};
