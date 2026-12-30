# Technical notes

For developers. How the app is put together, and why.

## Overview

A static site with no backend. Everything, the optimizer included, runs in the
browser.

```
app/src/
  components/      Screens. Start, ConvertSignups, review/, Solving, results/
    ui.tsx         Buttons, notices, dialogs, tabs, fields
  store/           Zustand store, saved to localStorage
  lib/
    parser/        Reading the workbook; turning form answers into one
    solver/        The model, its worker, settings detection, diagnosis
    exports/       Excel, PDF, calendar and zip
    dataModel.ts   Rules shared by everything: who can work what, overlaps, blocks
    dates.ts       Reading and showing dates and times
    metrics.ts     Every figure shown about a schedule
    scheduleValidation.ts   Checks a schedule, whoever made it
    inputChecks.ts          Checks the data before a run
    placement.ts, swaps.ts  Help with editing by hand
  types/
stress-test/       Runs the shipped optimizer over generated events
```

| Choice | Why |
|---|---|
| React, TypeScript, Vite, Tailwind, Zustand | Widely known and well supported |
| HiGHS (`highs`) | A strong open-source MILP solver with a WebAssembly build. The original used OR-Tools CP-SAT, which has none |
| SheetJS from its own registry | The npm copy is abandoned with open advisories. `npm audit` cannot see the pinned tarball, so check cdn.sheetjs.com for updates by hand |
| jsPDF, loaded on demand | Large, and only needed for PDFs |
| fflate | Zips calendars. SheetJS has a zip writer, but it hangs on this use |
| Self-hosted fonts and `.wasm` | No third-party requests, so the privacy claim holds and the app works offline once loaded |

`vite.config.ts` moves Vite's cache to the temp folder because synced folders
such as Dropbox lock files inside `node_modules`.

## Data

Internally the unit of work is `points`; everything a user sees says "hours".
Renaming it inside would touch the whole model for no user benefit. It is a
**weight, not a duration**: a 15-minute job nobody wants may count for 2.

- **Names of sheets and columns** ignore case, spaces and punctuation. Older
  names (`Points`, `PreAssignedPoints`, `Jotform Label`) still load.
- **A shift is its date, time and role.** Two rows that share all three are an
  error (`checkSameShift`). Form options are worded the same way
  (`formOptions`), and an answer that fits several shifts is handed back to the
  person converting, never applied to all of them.
- **A saved event** (`eventFile.ts`) is an input workbook plus a Settings and a
  Saved schedule sheet, in plain cells. `openFile.ts` opens it, alone or inside
  the zip of everything. A check value covers all that shapes a schedule, so one
  changed in Excel opens as out of date. A new field on `Shift`, `Volunteer` or
  `Settings` must be added there too, or it is lost on saving.
- **Times** are absolute. An end before the start falls on the next day, so
  overlaps and rest are plain comparisons, midnight included.
- **Dates** that are not dates ("Friday", "Day 2") get stand-in days in sheet
  order, with `hasRealDate: false`. Those schedules offer no calendar files.
  A date with a weekday but no year takes the nearest year in which they agree.
- **Unreadable** capacity, hours or times are errors naming the shift. They used
  to be warnings that dropped it.
- **Who can work what** is one function, `canWork`, covering X marks, arrival,
  departure and skills. The solver, detection, checks and editing all use it.
- **People with no preferences** work their share but are left out of every
  score. Included, each would pin the fairness floor at zero.

### Blocks

Shifts sharing a `Block` name are a group with one of two rules:

- `full-camp`: everyone takes at least one. At least, not exactly, since every
  slot must be filled and a block may have more slots than people. A block with
  fewer slots than people cannot bind, so it fills like any other shifts.
- `limit`: nobody takes more than `max`.

Only the Block column groups shifts. Guessing groups from the role was tried and
dropped, as it invented groups nobody meant.

## The model

Binary `x[person, shift]`, with these always enforced: every shift filled
exactly, no overlaps, nobody on a shift they cannot work, block rules, no
back-to-backs when those are forbidden, pins kept.

Rules that can give way: hours within `[min, min + maxOver]` less hours already
worked, shifts per person, and one of the top N. Someone who cannot reach the minimum in the time they
are there is only asked for what they can reach.

`shiftSolver.ts` works in three steps:

1. **Fill.** Find any valid schedule with the rules as set. If there is none,
   loosen in order: up to 3 more hours, then a shallower top N, then half the
   minimum, then no minimum. The loosest is tried second, which settles quickly
   whether any schedule exists, and then the search closes in on the tightest
   that works. Whatever changed is reported in `autoAdjustments`; it must never
   be silent.
2. **Fair.** Raise the lowest average score anyone gets, as high as it will go.
3. **Polish.** Hold that floor, and maximise top choices less a penalty for each
   back-to-back, and for each shift someone has outside the typical number
   (slots over people, rounded down and up). That last part is `evenShifts`, on
   by default. It is a linear stand-in for squared deviation, which HiGHS cannot
   combine with whole-number variables. Being in this step only, it can never
   cost a filled slot or the floor. People with hours already worked may fall
   below the typical number for free.

A first choice scores 5, a fifth 1, and lower ranks `1 / (rank - 4)`: little, but
better than a shift nobody asked for. Fairness uses each person's **average per
shift**, so working more does not look like being happier.

### What made it fast

- **Only simple fractions are tried as fairness floors.** An average over three
  shifts is a multiple of 1/3, so a floor of 1.78 means nothing extra, and it
  puts awkward coefficients in the model. Trying only fractions, with the row
  scaled to whole numbers, took one contested event from hitting its time limit
  at 39 s to finishing in 17 s.
- **Steeper weights while only looking for a valid schedule.** With 500 to 50 in
  place of 5 to 1, the hardest event tested reached its best floor in 9 s, not 26.
- **Overlaps as groups.** One row for each largest set of shifts running at the
  same time, not one per pair.

Contention costs more than size: everyone chasing the same shifts is what makes a
run slow. Limits are 40 s to fill, 25 s per fairness step, 40 s to polish and
240 s overall. Hitting one gives a valid schedule flagged `timeLimited`.

### Outcomes

`highsTypes.classifyStatus` keeps four apart, and the differences matter:

| Outcome | Meaning |
|---|---|
| `solved` | There is an answer |
| `infeasible` | Proven that none exists |
| `timeout` | Nothing found in time. Proves nothing, so the search tries something easier |
| `error` | The solver failed. The run stops and says so |

`diagnose.ts` turns "none exists" into causes and suggestions.

### Running it

`solverClient` starts a new worker for each run and ends it afterwards. The page
stays responsive, Stop works (ending the worker is the only way to interrupt
HiGHS), and every run gets clean memory, as long-lived instances used to crash.
The model takes a HiGHS instance as an argument, so tests and `stress-test/` run
the code that ships.

### Suggested settings

`feasibilityChecker.ts` works them out from the data. Hours are centred on the
fair share, total hours divided by people, because every slot is filled and the
average person ends up with exactly that. Editing a shift updates the
suggestions, except any setting changed by hand.

`checkSettingsFeasibility` does not count hours already worked, so it can pass
settings that a run then has to loosen. This is a known and accepted limit.

## State

The store is saved to `localStorage` with tags for `Map`, `Set` and `Date`
(`persistence.ts`). A run cannot survive a reload, so that returns to Review.

`manualAssignments` holds changes made by hand, or null. Every table, figure and
download reads `getAssignments()`, so none can miss an edit. Edits may break
rules on purpose; `validateSchedule` names each one that does.

Pins (`locked`) survive redoing the schedule and override every rule. Redoing it
with nothing changed uses new tie-breaks, so the result can differ. Changing data or
settings after a run sets `resultStale`.

`useBrowserHistory` ties pages to the browser's Back button.

`help` opens the help page over whatever page is open, which stays mounted but
hidden. A half-finished conversion or a run in progress is therefore not lost.
The figures quoted on that page (`Help.tsx`) come from the benchmark and the
constants in `shiftSolver.ts`, so change them together. The front page example
is checked against the real optimizer by `example.test.ts`.

## Interface

Colours are named in `index.css` with a light and a dark value each, through
`light-dark()`. Components only use the names, so there are no separate dark
styles. This needs browsers from 2024 on.

Conventions: status never rests on colour alone, touch targets are 44px, dialogs
are native `<dialog>`, and motion stops under `prefers-reduced-motion`. Tooltips
(`tip` on `Field`) follow ASD-STE100 Simplified Technical English, loosely: short
sentences, active voice, one idea each.

Spacing comes from two values in `index.css`: `gutter` (screen edge to content)
and `section` (between sections), both wider on bigger screens. Every page uses
the `page` utility, so all of them start on the same line. Inside a section, use
steps of 8 px. Page titles, section titles and sub-titles each have one size.

## Testing

`npm run check` in `app/` covers types, lint and tests. `randomBattery.test.ts`
generates events mixing blocks, blank forms and hours already worked, and checks
every promise against the result.

Over whole generated events:

```bash
npm run bench --prefix stress-test             # A representative few
npm run bench --prefix stress-test -- --all    # All 51
```

The three steps against the two-phase optimizer they replaced, over all 51:

| | Before | Now |
|---|---|---|
| Solved, with every slot filled | 51 | 51 |
| Lowest average score anyone gets, mean over events | 2.23 | 2.23 |
| Events where that score rose / fell | | 6 / 0 |
| People who got their first choice, mean | 85.8% | 83.6% |
| People who got one of their top three | 100% | 100% |
| Time, median / longest | 5.2 s / 83 s | 6.3 s / 59 s |

The few points of first choices pay for avoiding back-to-back shifts, which the
old second phase ignored. Three events hit a time limit. Results are in
`benchmark-results/rebuild-full.md`; the times now were measured with four runs
in parallel.

Evening out shift counts, off and on, over the same 51 events with one fixed
seed and ten runs in parallel:

| | Off | On |
|---|---|---|
| People outside the typical number of shifts, of 2,463 | 164 | 90 |
| Events where everyone is within one shift of each other | 9 | 21 |
| Events where the lowest score fell | | 0 |
| People who got their first choice, mean | 83.6% | 83.7% |
| Time, median / longest | 7 s / 100 s | 7 s / 100 s |

The longest run is the same event both ways. It is 59 s above and 100 s here
because the tie-breaks differ, so expect that much spread.

## Security and deployment

Cloudflare Pages builds `main`. `public/_headers` sets a content policy that
blocks every outside request except the bot check below. It allows `wasm-unsafe-eval` for HiGHS, and inline
styles, which React uses for a few computed sizes.

GitHub Actions runs the checks, the build and an audit of the packages that ship
on every pull request.

### Feedback form

`functions/api/feedback.ts` is a Pages Function and the only code that runs on a
server. It checks the request, verifies the Cloudflare Turnstile token, and
emails the message through the Cloudflare Email Sending API, which is free for
an address confirmed in the account. The Turnstile script loads only when the
form is opened. On `localhost` the page uses Cloudflare's always-pass test key.

These are set in the Pages project, for both Production and Preview:
`FEEDBACK_TO`, `FEEDBACK_FROM` (on the domain set up for sending),
`EMAIL_API_TOKEN` (permission: Email Sending, Edit), `TURNSTILE_SECRET` and
`CLOUDFLARE_ACCOUNT_ID`. If one is missing, the form says the message could not
be sent, and the function's reply and log name it. Someone running their own copy also
has to change `SITE_KEY` in `BotCheck.tsx`.

A failed send shows a code: `setup` (a setting is missing), `check-secret`
(`TURNSTILE_SECRET` is wrong), or `email-` and Cloudflare's own number, listed
under "Error responses" in its Email Sending REST API documentation. The common
ones are 10101 (token not valid), 10102 (token lacks permission), 10204 (sender
domain not set up) and 10208 (inbox not confirmed).
