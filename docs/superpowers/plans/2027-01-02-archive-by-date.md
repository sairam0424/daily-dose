# All digests: browse and pick by date

**Goal:** replace the flat list at `/archive/` with a page where a reader sees every digest and picks the ones they want by date.

**Why now:** the history now spans 2026 and 2027. The page is one list of 106 cards, 18,117 px tall at 1280 wide, with no month grouping and no way to jump to a date.

**Baseline** (`ed1e5f4`, before any edit): build OK, axe gate OK, 457/457 tests, typecheck 0 errors. `npm audit --audit-level=high` already fails (2 critical, 4 high); this change does not touch dependencies.

## Design

Calendar first. Three designs (calendar, editorial index, smallest) were scored by three judges; calendar won two of three, with ideas taken from the other two.

```
All digests
106 digests, 6 September 2026 to 1 January 2027.
==========================================================
Find by date   From [____]  To (optional) [____]  [Show digests]      <- needs JS
Jump to        2027 January   2026 December November October September
Boxed days have a digest. Dots count must-read stories. The filled day is the latest.

[ Latest digest card ]   January 2027          December 2026
                         Mo Tu We Th Fr Sa Su  Mo Tu We Th Fr Sa Su
                                     [1]  2  3     [1] [2] [3] ...
                         > List 1 digest       > List 30 digests
```

| Decision | Choice | Rejected |
|---|---|---|
| Layout | One newest-first month grid that crosses years | Year tabs: on 2 January they would hide 105 of 106 digests |
| Folding | Newest 12 months visible, older months in one `<details>` per year | Fold by calendar year: same problem every January |
| Headlines | Per month, behind "List N digests" | Always-visible rows: the page stays thousands of pixels tall |
| Calendar markup | Plain `<table>` of links | `role="grid"`: needs scripted arrow keys |
| Picking a set | From/To range, optional | Month lists only: cannot pick a week that crosses months |
| Without JS | Calendar and lists are complete; finder stays `hidden` | Any date reachable only by script |

Rules:
- Dates are formatted in UTC from our own name tables, so output does not depend on the build machine's locale.
- New small text uses `--ink-soft`, never `--ink-faint` (4.26:1 in the dev skin).
- A digest day is marked by border, underline and weight, so it survives forced colours.
- The finder is a `<form novalidate>` with no `action`, used only for native Enter handling; the script cancels every submit (CSP is `form-action 'none'`). A hand-written Enter handler blocked the date picker button, so it was dropped.
- The finder navigates only on submit, never on `change`, and never while either field holds an incomplete or impossible date.
- No `innerHTML`, no new dependency.
- `<main id="main-content" tabindex="-1">` on this page, so the skip link works without JS.
- Rely on the global `:focus-visible`; a second identical rule could be merged by the minifier and break an existing test.

## Files

| File | Change |
|---|---|
| `src/lib/archiveCalendar.ts` | new: date formatting, month/week building, recent/older split |
| `src/lib/dateFinder.ts` | new: range lookup and DOM wiring |
| `src/components/MonthCalendar.astro` | new: one month, table plus list |
| `src/components/DateFinder.astro` | new: From/To controls |
| `src/pages/archive/index.astro` | compose the new page; JSON-LD and flags unchanged |
| `src/components/DigestPreviewCard.astro` | readable date; count colour |
| `scripts/a11yCheck.ts` | also check `/archive/` |
| `tests/archiveCalendar.test.ts`, `tests/dateFinder.test.ts`, `tests/archive-calendar-page.test.ts` | new |

Not a publish-path change: no pipeline, schema, LLM or cost code is touched. No existing test is edited.

## Steps
1. Write `tests/archiveCalendar.test.ts`, see it fail, write `archiveCalendar.ts`, see it pass.
2. Same for `dateFinder.ts`, using real DOM events in jsdom.
3. Write the build-output test, see it fail against the old page, then build the components and page.
4. Add `/archive/` to the axe gate.
5. Run the checks below, then look at the page at 1280 px and 360 px, light and dark.

## Verification
```
npm ci
npm run build
npx tsx scripts/a11yCheck.ts
npx vitest run
npm run typecheck
```
Each must exit 0. Then serve `dist/client` locally and check: no sideways scroll at 360 px, every digest date has a link, the finder opens a single day, lists a range, and names the nearest days for a gap.

## Out of scope
Headline search, per-month pages, feed pagination, the date-drift and repeat-story bugs, and the red audit step.
