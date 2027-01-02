// Pure date and month logic behind /archive/. No Astro imports, so the page,
// the browser script (via dateFinder.ts) and Vitest can all use it.
//
// Dates are read as UTC and named from the tables below, so the output never
// depends on the build machine's timezone or locale data.

export interface DaySummary {
  date: string;
  storyCount: number;
  mustReadCount: number;
  leadTitle: string;
}

export interface CalendarDay {
  dayOfMonth: number;
  date: string;
  digest: DaySummary | null;
}

export interface CalendarMonth {
  key: string;
  year: number;
  name: string;
  /** Monday first. `null` is a padding cell outside the month. */
  weeks: (CalendarDay | null)[][];
  /** Newest first. */
  digests: DaySummary[];
}

export interface OlderYear {
  year: number;
  months: CalendarMonth[];
}

/** How many months stay visible before older ones fold away by year. */
export const RECENT_MONTHS_SHOWN = 12;

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

const DAYS_PER_WEEK = 7;
const MONTHS_PER_YEAR = 12;

function toUtcDate(isoDate: string): Date {
  return new Date(`${isoDate}T00:00:00Z`);
}

export function formatLongDate(isoDate: string): string {
  const date = toUtcDate(isoDate);
  return `${WEEKDAY_NAMES[date.getUTCDay()]} ${date.getUTCDate()} ${MONTH_NAMES[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

export function formatShortDate(isoDate: string): string {
  const date = toUtcDate(isoDate);
  return `${WEEKDAY_NAMES[date.getUTCDay()].slice(0, 3)} ${date.getUTCDate()} ${MONTH_NAMES[date.getUTCMonth()].slice(0, 3)}`;
}

/** Months counted from year 0, so neighbouring months are neighbouring numbers. */
function monthIndex(isoDate: string): number {
  const date = toUtcDate(isoDate);
  return date.getUTCFullYear() * MONTHS_PER_YEAR + date.getUTCMonth();
}

function buildMonth(
  index: number,
  digestsByDate: ReadonlyMap<string, DaySummary>,
): CalendarMonth {
  const year = Math.floor(index / MONTHS_PER_YEAR);
  const month = index % MONTHS_PER_YEAR;
  const key = `${year}-${String(month + 1).padStart(2, "0")}`;
  const dayCount = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  // getUTCDay() counts from Sunday; shift so that Monday is column 0.
  const leading =
    (new Date(Date.UTC(year, month, 1)).getUTCDay() + DAYS_PER_WEEK - 1) %
    DAYS_PER_WEEK;

  const days: CalendarDay[] = Array.from({ length: dayCount }, (_, offset) => {
    const date = `${key}-${String(offset + 1).padStart(2, "0")}`;
    return {
      dayOfMonth: offset + 1,
      date,
      digest: digestsByDate.get(date) ?? null,
    };
  });
  const cells = [...Array<null>(leading).fill(null), ...days];
  const weeks = Array.from(
    { length: Math.ceil(cells.length / DAYS_PER_WEEK) },
    (_, week) =>
      Array.from(
        { length: DAYS_PER_WEEK },
        (_, column) => cells[week * DAYS_PER_WEEK + column] ?? null,
      ),
  );

  return {
    key,
    year,
    name: MONTH_NAMES[month],
    weeks,
    digests: days.flatMap((day) => (day.digest ? [day.digest] : [])).reverse(),
  };
}

/** Every month from the first digest to the latest, newest first. */
export function buildCalendarMonths(
  days: readonly DaySummary[],
): CalendarMonth[] {
  if (days.length === 0) return [];

  const digestsByDate = new Map(days.map((day) => [day.date, day]));
  const indexes = days.map((day) => monthIndex(day.date));
  const first = Math.min(...indexes);
  const last = Math.max(...indexes);

  return Array.from({ length: last - first + 1 }, (_, offset) =>
    buildMonth(last - offset, digestsByDate),
  );
}

export function splitByRecency(
  months: readonly CalendarMonth[],
  shown: number = RECENT_MONTHS_SHOWN,
): { recent: CalendarMonth[]; olderByYear: OlderYear[] } {
  const older = months.slice(shown);
  const years = [...new Set(older.map((month) => month.year))];

  return {
    recent: months.slice(0, shown),
    olderByYear: years.map((year) => ({
      year,
      months: older.filter((month) => month.year === year),
    })),
  };
}
