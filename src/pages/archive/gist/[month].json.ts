// One month of day gists, fetched by the reading stack when a reader picks days.
import type { APIRoute } from "astro";
import { getCollection } from "astro:content";
import { groupEntriesByDate } from "../../../lib/digestGrouping.js";
import { buildDayGists, type GistDay } from "../../../lib/gist.js";

export async function getStaticPaths() {
  const gists = buildDayGists(
    groupEntriesByDate(await getCollection("digest")),
  );
  const months = [...new Set(gists.map((day) => day.date.slice(0, 7)))];

  return months.map((month) => ({
    params: { month },
    props: { days: gists.filter((day) => day.date.startsWith(month)) },
  }));
}

export const GET: APIRoute<{ days: GistDay[] }> = ({ props }) =>
  new Response(JSON.stringify(props.days), {
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
