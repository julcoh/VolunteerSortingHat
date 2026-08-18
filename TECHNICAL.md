# TECHNICAL.md - Shift Sorting Hat

> **Note:** This document is for developers. The project owner should not need to read this.

## Architecture Overview

### Tech Stack Decisions

**Frontend Framework: React + TypeScript**
- Reasoning: Wide ecosystem, good tooling, TypeScript catches errors early
- Alternative considered: Vue, Svelte - React chosen for broader support and hiring pool

**Build Tool: Vite**
- Fast development server, good defaults, simple configuration
- `cacheDir` is redirected to the OS temp directory: the repo lives in a Dropbox
  folder, and the sync client holds handles inside `node_modules/.vite` while
  Vite tries to swap that directory, producing EBUSY and stale-module errors.

**Styling: Tailwind CSS**
- Utility-first, fast to iterate, no context-switching to CSS files
- Dark mode uses a class strategy: `@custom-variant dark (&:where(.dark, .dark *))`

**Optimization Solver: HiGHS via the `highs` npm package (WebAssembly)**
- The original uses Google OR-Tools CP-SAT (Python); CP-SAT has no browser build
- HiGHS is a high-performance LP/MIP solver with a WASM build
- The `.wasm` is imported as a Vite asset (`highs/runtime?url`) and served from
  the app's own origin. It is never fetched from a CDN - the app works offline
  and no third-party script shares a page with volunteer data.

**File Parsing: SheetJS (`xlsx`), installed from the vendor's own registry**
- The npm-registry copy of `xlsx` is abandoned at 0.18.5 and carries two open
  advisories - prototype pollution (fixed in 0.19.3) and ReDoS (fixed in
  0.20.2) - which matter here because the library parses user-supplied files.
- SheetJS stopped publishing to npm; releases come from their own CDN, so the
  dependency is pinned to an exact tarball:
  `"xlsx": "https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz"`.
- Consequences: `npm install` needs to reach cdn.sheetjs.com, and `npm audit`
  cannot see this package - upgrades mean bumping the URL by hand after
  checking https://cdn.sheetjs.com/ for a newer release.
- Alternative considered: `exceljs` (on npm, actively maintained) - rejected for
  now because it would mean rewriting both the parser and the formatted
  multi-sheet export for no functional gain.

**State Management: Zustand**
- Lightweight, simple API, good TypeScript support

### Solver Execution Model

```
DataReview (UI)
  └─ solverClient.runSolver()      main thread: spawns a worker per solve
       └─ shiftSolver.worker.ts    worker: loads HiGHS, streams progress
            ├─ loadHighs.browser   bundled .wasm, fresh instance per solve
            └─ shiftSolver.ts      the model (shared with Node)
```

Three properties this buys:

1. **The UI never freezes.** `highs.solve()` is synchronous and can run for
   seconds; on the main thread it blocked rendering, which made the progress
   bar decorative. Measured in-browser: during a 605 ms solve the main thread
   stayed responsive (60 timer ticks, 12 ms max gap) and progress messages
   arrived spread across the run.
2. **A clean WASM heap per solve.** A long-lived HiGHS instance accumulates
   state; that is the most likely cause of the `table index is out of bounds`
   and `signature mismatch` crashes that stress testing used to hit.
3. **One solver, two runtimes.** `shiftSolver.ts` takes a `HighsLike` instance
   as an argument instead of loading one, so the browser worker and the Node
   test/stress harness drive identical code. `loadHighs.browser.ts` and
   `loadHighs.node.ts` are the only environment-specific files.

### Failure Classification

`highsTypes.classifyStatus()` maps every HiGHS status onto an outcome, and the
distinctions are load-bearing - conflating any two of them produces a wrong
answer:

| Outcome | Statuses | Meaning |
|---------|----------|---------|
| `solved` | `Optimal`, or a limit status with an incumbent | An answer is available |
| `infeasible` | `Infeasible`, `Primal infeasible or unbounded`, `Empty` | Proven: no assignment satisfies the constraints |
| `timeout` | a limit status with no incumbent | Nothing found in the time available - says nothing about whether a schedule exists |
| `error` | everything else, plus thrown exceptions | The solver itself failed; the run stops |

Previously WASM crashes were caught and returned as `infeasible`. Inside the
binary search that silently meant "search lower", so a crashed solve produced a
worse schedule with no indication anything went wrong.

Now a genuine solver fault stops the run and surfaces a retry message, while a
`timeout` is treated by search steps as "too ambitious, try something easier".
If a whole run times out the user is told exactly that, rather than being told
no schedule exists - which was never proven.

Time limits: 30 s per phase-1 binary search step, 60 s per hard-fill attempt,
each further capped by what remains of the overall budget (see Time Budget).

### Data Model

```typescript
interface Shift {
  id: string;
  date: string;          // raw date string from the sheet; overlap detection
  role: string;          // only compares shifts whose date strings match
  startTime: Date;
  endTime: Date;
  capacity: number;
  points: number;
  block?: string;        // full-camp block name; undefined = ordinary shift
}

interface Volunteer {
  name: string;
  preAssignedPoints: number;          // points already worked outside the tool
  preferences: Map<string, number>;   // shiftId -> rank (1 = first choice)
                                      // empty map = no form submitted
}
```

**Full-camp blocks.** Shifts sharing a `block` name form a group every
volunteer must take at least one shift from. Any number of blocks is
supported; `lib/dataModel.ts` derives the grouping and its summary statistics
in one place, used by the parser, the Review validation, `feasibilityChecker`
and the solver.

The constraint is `>= 1`, not `== 1`. Phase 2 fills every slot exactly, so a
block holding more slots than the camp holds people makes an exactly-one rule
arithmetically impossible; at-least-one still guarantees participation and lets
the spare slots go where they suit best. Block sizing is surfaced on the Review
page (too small = error, spare slots = warning) rather than left to the solver
to report as a bare infeasibility.

A block only binds if `capacity >= volunteers.length` (`bindingFullCampBlocks`
in `dataModel.ts`). A smaller one cannot give everyone a shift under any
assignment, so rather than reporting the model infeasible it constrains
nobody and its shifts fill by preference. Only binding blocks contribute to
`mandatoryBlockHours`, the shift-count floor, and the infeasibility diagnosis.

`lib/parser/signupConverter.ts` builds the two-tab input from a signup form
export, joining form answers to shifts on an explicit `Jotform Label` column
and/or a composed `"<Date>: <Role>"` key - form options are usually generated
from the shift list, so composition alone covers the common case with no extra
column (verified against the real 2026 sample camp export: 65/65 matched, zero
label column). Matching is one-to-many: one form option may cover several shift
rows, and the rank applies to all of them, since the volunteer could not
distinguish them on the form.
`normalizeLabel` folds case, repeated/non-breaking whitespace, curly quotes and
the en/em dash range - the differences that appear between a spreadsheet cell
and a form option - and nothing else. Unmatched answers are returned in full
rather than dropped, since a silent miss costs a volunteer a preference with no
trace. The Shifts sheet is passed through verbatim so Block/Capacity/Hours
survive; Prefs headers reuse the ShiftID exactly as written so "001" stays
"001" and normalizes to the same id on re-read.

**Blocks are the only grouping**, and each carries a `BlockRule`:
`{mode:'full-camp'}` (everyone takes at least one, `sum >= 1`) or
`{mode:'limit', max}` (`sum <= max`). Mirror images of each other, built by
`addFullCampBlockConstraints` and `addBlockLimitConstraints` in both phases.

Grouping by Role was tried in v0.2.017 and dropped: it invented groups out of
wording never meant as a group, and split a job whose rows were phrased
differently. `getBlocks` reads the Block column only, so nothing is grouped
implicitly.

Rules live in `Settings.blockRules` (name -> rule), seeded from an optional
`MaxPerPerson` column on a block's rows (strictest wins on disagreement; a
limit with no block name is ignored with a warning) and chosen per block on the
Review page. `blockRuleFor` defaults to full-camp, so pre-v0.2.018 files behave
unchanged. `activeBlockLimits` drops caps at or above the block's shift count -
they constrain nothing - and `bindingFullCampBlocks` drops full-camp blocks too
small to hold the camp. `scheduleValidation` reports hand edits exceeding a
cap.

Block-specific failure modes are caught at the right layer: the parser
rejects duplicate (normalized) shift ids outright and warns on block names
that differ only by case; `diagnoseInfeasibility` adds a `block_conflict`
issue when every shift of one block overlaps every shift of another. A
randomized battery (`randomBattery.test.ts`) generates seeded camps mixing
blocks, blank forms and pre-assigned hours, and asserts the full contract:
exact fill, no double-booking, block coverage, hours inside the reported band,
shift caps, and the guarantee at the reported level.

Blocks put a floor under both workload and shift count: everyone works at least
`sum over blocks of (cheapest shift in the block)` hours and at least
`number of blocks` shifts. `detectOptimalSettings` widens `maxOver` and
`maxShifts` to clear those floors, and `checkSettingsFeasibility` rejects
settings that do not - measured against the *tightest personal ceiling*, since
`preAssignedHours` lowers an individual's whole band.

**Volunteers with no submitted preferences** (`preferences.size === 0`) are
excluded from every preference-quality measure: the phase 1 average-
satisfaction constraint, the phase 2 fairness floor, `detectMinimumGuarantee`,
and the satisfaction statistics on the Results page. Their satisfaction weight
is zero on every shift, so including them in the egalitarian floor makes the
row read `0 >= targetAvg * shifts` - satisfiable only at `targetAvg = 0`. One
blank form would otherwise pin the camp-wide floor at zero and degenerate
phase 1 into plain total-satisfaction optimisation. Every other constraint
still applies to them, and the flat objective across their options lets the
solver place them wherever they help most.

Settings are auto-detected from the data (see `feasibilityChecker.ts`) and
adjustable in the Review UI; the original's Settings sheet is gone.

**The band is also the workload-fairness guarantee.** Constraints 2a/2b bound
each volunteer's assigned hours to `[effectiveMin, effectiveMin + maxOver]`,
where `effectiveMin = max(0, minPoints - preAssignedHours)`. Because every
volunteer shares the same `maxOver`, the maximum gap in **total commitment**
(assigned + pre-assigned) between any two volunteers is exactly `maxOver` -
1.5 hours by default. This is a hard linear constraint, not an objective: the
solver cannot trade it away, only report the model infeasible.

Note what is and is not equalised:

- **Total commitment** is bounded by `maxOver`. Measured across the benchmark:
  mean spread 1.38, worst 1.50, against an allowed band of 1.5.
- **Assigned hours alone** can spread wider, by up to the largest
  `preAssignedHours` in the data - by design, since someone who already worked
  4 hours elsewhere should be given correspondingly fewer. Benchmark mean 2.44.
  `benchmark.ts` reports both; `commitmentSpread` is the one that measures the
  guarantee. `VolunteerRoster` and `AuditData` carry `preAssignedPoints` and
  `totalCommitment` alongside `totalPoints` so the Results page and the Excel
  export can show the figure the guarantee actually bounds; the extra columns
  are hidden when no volunteer has pre-assigned hours.
- **Shift count** is capped by `maxShifts` but not equalised. Three 2-hour
  shifts and two 3-hour shifts both satisfy a 6-hour target.

The guarantee is widened only by the reported escape hatches: automatic
loosening (`autoAdjustments.maxOverIncrease`) and user-enabled relaxation.

**The workload band must straddle the fair share.** Every slot has to be
filled, so the points handed out always sum to the total available and the
average person ends up with exactly `totalPoints / volunteers`. If
`minPoints + maxOver` sits below that average, no assignment can exist. The
original rule (85% of fair share rounded down, plus a flat 1.5) put the ceiling
at `0.85F + 1.5`, which drops below `F` once it passes ~8.9 - so camps asking
for 7+ hours a head were infeasible by arithmetic. The band is now centred on
the fair share instead, which leaves already-working tight camps unchanged.

### Manual Edits

`appStore.manualAssignments` holds hand edits made on the results page; null
means untouched. `getAssignments()` returns it or the solver's list, and
`getShiftAssignments`/`getVolunteerRosters`/`getAuditData` all read through it,
so the tables, the metrics and all three exports follow an edit with no
per-consumer plumbing. `setSolverResult` clears it - edits belong to the
schedule they were made against.

`lib/scheduleValidation.ts` re-checks a schedule against the same rules the
solver enforces (exact fill, no overlap, hours band against pre-assigned
hours, shift cap, binding-block coverage, guarantee for people who ranked
something) and returns issues rather than blocking. Hand edits are allowed to
violate constraints deliberately; the requirement is only that nothing breaks
silently.

### Optimization Model

Binary variables `x[v,s]` = volunteer v works shift s.

**Phase 1 (egalitarian).** Binary search on `targetAvg`, the minimum average
satisfaction per shift any volunteer must reach. For each target, per volunteer:
`sum((weight(rank) - targetAvg) * x[v,s]) >= 0`. Plus capacity (`<=`), min/max
points, max shifts, at least one top-N preference, one shift from each
full-camp block, no overlaps, and back-to-back handling (hard constraint or
penalty variable). Objective: total satisfaction, as a tiebreaker.

Both phases build the block rows through `addFullCampBlockConstraints`, so the
rule cannot drift between them.

`weight(rank)` is `6 - rank` for ranks 1-5, and `1 / (rank - 4)` beyond that -
small but strictly positive. Scoring a 7th choice identically to a shift the
volunteer never ranked used to collapse the floor: it is a minimum across
everyone, so one volunteer whose reachable options were all rank 6+ pinned it
at zero for the whole camp and phase 1 degenerated into plain total
satisfaction. It also makes auto-detected guarantee levels above 5 coherent.

**Phase 2 (hard fill).** Runs only if phase 1 leaves shifts underfilled.
Capacity becomes an equality constraint and the objective becomes utilitarian
(rank weights 500/300/200/100/50 plus seeded jitter). It carries phase 1's
fairness floor as a constraint, and the ladder runs in this order:

1. Full constraints at phase 1's achieved floor. If that cannot fill every
   shift, binary search (4 steps) for the highest floor that can.
2. The user's `allowRelaxation` levels, if enabled.
3. Automatic loosenings rather than failing outright: a wider points band
   (+0.5 up to +3), then a shallower guarantee. Both are reported on
   `SolverResult.autoAdjustments` and shown on the Results page - they must
   never be silent.

`SolverResult.fairness` records `achievedFloor` vs `usedFloor` so the UI can
say when filling every shift cost some fairness.

### Time Budget

`TOTAL_TIME_BUDGET` (300s) is a backstop, not a target - every HiGHS call is
capped at whatever remains, and the ladders stop refining once it is spent.
Measured: a ~50-person camp at ~7 hours each solves in 10-15s; the worst case
tested (80 people, 9 hours, everyone chasing the same shifts) takes just over a
minute. Profiling showed the time goes into *finding* a feasible schedule, not
into closing the optimality gap - loosening `mip_rel_gap` from 0.01 to 0.05
moved a 67s solve by under 2s.

A `timeout` outcome is distinct from `infeasible`: running out of time proves
nothing about whether a schedule exists. Search steps treat it as "too
ambitious, try something easier"; if the whole run times out, the user is told
that rather than being told no schedule exists.

### File Structure

```
/
├── CLAUDE.md                  # Project context for AI assistant
├── TECHNICAL.md               # This file
├── PreviousData/              # Original Colab implementation (gitignored)
├── app/
│   └── src/
│       ├── components/        # FileUpload, DataReview, SolvingProgress, Results
│       ├── lib/
│       │   ├── parser/        # excelParser.ts
│       │   └── solver/        # shiftSolver + worker + HiGHS loaders + tests
│       ├── store/             # Zustand store
│       └── types/             # Shared type definitions
└── stress-test/               # Node harness driving the shipped solver
```

### Testing

```bash
npm run check --prefix app    # tsc + eslint + vitest
npm test --prefix app         # vitest only
```

- `shiftSolver.test.ts` - golden cases against the real HiGHS build: fills every
  shift, respects points bounds and the top-N guarantee, never double-books,
  reproducible for a given seed, and reports genuine infeasibility correctly.
- `solverFailures.test.ts` - fake HiGHS instances that throw or return failure
  statuses, pinning the error-vs-infeasible distinction.
- `feasibilityChecker.test.ts` - guarantee detection and settings auto-detection.

**Camp benchmark** (`stress-test/generated-inputs/`) - 48 realistic .xlsx camps
across a grid of 20/40/60/80 campers × 6/7/8/9 hours each × three preference
patterns (mixed, spread, polarized), modelled on the sample camp template. They
are real input files: upload one by hand, or drive the whole grid through the
app's parser, settings auto-detection and solver:

```bash
npm run generate --prefix stress-test        # rebuild the 48 files
npm run bench --prefix stress-test           # representative 6-file subset
npm run bench --prefix stress-test -- --all  # all 48
BENCH_FILES=a.xlsx,b.xlsx npm run bench --prefix stress-test
npx tsx src/diagnose.ts <file>               # which constraint is binding?
```

The benchmark reports fairness measures, not just pass/fail: worst-off
volunteer's average satisfaction, share with no top-5 shift, workload spread,
and how much of phase 1's fairness survived. It also mirrors the Review
screen's blocking validation, so it cannot silently solve input the app would
reject.

Stress testing (`stress-test/`) generates synthetic camps across 10 scenarios
and drives the same solver module:

```bash
npm test --prefix stress-test              # 100 runs/scenario, app defaults
RUNS=25 npm test --prefix stress-test      # fewer runs
RELAX=1 npm test --prefix stress-test      # force allowRelaxation on
```

Note when comparing against reports generated before 2026-08: the harness used
to carry its own copy of the solver that always applied relaxation, so its
success rates were measured under settings the app does not default to.

## Change Record: v0.2.003 → v0.2.006 (August 2026)

Nine changes, each with what it was, what it is now, and why. The measured
effects come from `stress-test/benchmark-results/`.

| # | Was | Is now |
|---|-----|--------|
| 1 | HiGHS fetched from a third-party CDN at runtime | Bundled `.wasm`, served from the app's own origin |
| 2 | Solver ran on the main thread; tab froze | Runs in a Web Worker; UI stays live |
| 3 | Two diverged copies of the solver, 644 lines apart | One module, driven by both browser and Node |
| 4 | WASM crashes reported as "no solution exists" | Crash, timeout and proven-infeasible are distinct |
| 5 | Workload band could sit below the fair share | Band centred on the fair share |
| 6 | Ranks past 5 scored zero | Ranks past 5 score a small positive amount |
| 7 | Phase 2 discarded phase 1's fairness | Phase 2 carries the fairness floor |
| 8 | Impossible schedule → dead end | Loosens settings and reports what it changed |
| 9 | `xlsx` 0.18.5 with open advisories | SheetJS 0.20.3 from the vendor's registry |

### 1. Self-hosted solver

The solver was injected at runtime via `<script src="https://lovasoa.github.io/highs-js/highs.js">`
- a personal GitHub Pages site, no integrity check, full access to the page and
therefore to volunteer data. It also made the README's "your data stays local"
claim untrue and offline use impossible.

Now the `highs` npm package is a dependency and its `.wasm` is emitted as a
hashed Vite asset. Verified: zero external requests during a full solve.

An earlier attempt at this (commit `e56f80e`) was reverted to the CDN because
the bundling failed. The obstacle is that the Emscripten glue contains
`require("node:fs")` and `require("node:crypto")` inside `ENVIRONMENT_IS_NODE`
branches. Vite externalises them with a warning; the branches never execute in
a browser, so it works. Import the wasm via the package's `exports` map
(`highs/runtime?url`) - a deep path like `highs/build/highs.wasm?url` is
blocked by that map.

### 2. Worker-based solving

`highs.solve()` is synchronous. On the main thread it blocked rendering, so the
progress indicator painted once at ~25% and then froze until the solve
finished - feature #014 was effectively inert.

Measured on the production build with the 50-shift/38-volunteer template:
during a 5.0s solve the main thread took 500 timer ticks with an 11ms worst
gap, and the progress bar advanced through 20→38→47→55→63→72→80%.

A fresh worker per solve also means a fresh WASM heap, which is the most likely
cause of the crash class in #4.

### 3. One solver

`stress-test/src/solver.ts` was a fork of the app's solver that had drifted 644
lines. It **omitted the top-N preference guarantee from its hard-fill phase**
entirely and always allowed 1.5x max points. So the stress suite's "99% success"
was measured against a weaker model than the one that shipped: on the two
scenarios modelling realistic correlated preferences it reported 100% success
while delivering schedules where only ~55% got a top-1 pick.

The fork is deleted. `shiftSolver.ts` takes a `HighsLike` instance as an
argument instead of loading one, so the browser worker and the Node harness
drive identical code; `loadHighs.browser.ts` and `loadHighs.node.ts` are the
only environment-specific files.

### 4. Honest failure reporting

Both `catch` blocks mapped `Aborted` / `table index` / `out of bounds` to
`status: 'infeasible'`. Inside the phase-1 binary search that silently meant
"search lower", so a crashed solve returned a worse schedule with no indication
anything had gone wrong. Stress testing showed these crashes were real: 8% of
100-volunteer runs.

There are now four outcomes - `solved`, `infeasible`, `timeout`, `error` - and
the distinctions are load-bearing. Running out of time proves nothing about
whether a schedule exists, so search steps treat it as "try something easier"
while a whole-run timeout tells the user exactly that rather than claiming
impossibility. A genuine solver fault stops the run.

After unification, at settings comparable to the old harness: zero exceptions
across 250 runs, with `large_scale` going from 92% to 100%.

### 5. The workload band (the big one)

Every slot must be filled, so the points handed out always sum to the total
available and the average person ends up with exactly `totalPoints / volunteers`.
The auto-detected band was `[0.85F rounded down, +1.5]`, whose ceiling drops
below `F` once `F` passes ~8.9 - and rounding down to the half point could push
it under even earlier. A camp with a fair share of 9.01 points got a band of
`[7.5, 9.0]`: the ceiling below the mean everyone had to average. Infeasible by
arithmetic, before preferences were even considered.

This is why 7h/8h/9h camps failed while 6h camps passed. Diagnosed with
`stress-test/src/diagnose.ts`, which loosens one setting at a time: the
guarantee made no difference, `maxOver +1` fixed it instantly.

The band is now centred on the fair share, which leaves already-working tight
camps unchanged (a 6.03 fair share still yields `[5.0, 6.5]`).

### 6. Scoring past rank 5

`weight(rank)` was `6 - rank` for 1-5 and **zero** for everything else - a 7th
choice scored identically to a shift the volunteer never ranked. Since the
fairness floor is a minimum across everyone, one volunteer whose reachable
options were all rank 6+ pinned it to zero for the entire camp, collapsing
phase 1 into plain total-satisfaction optimisation.

Now `1 / (rank - 4)` beyond rank 5: small, strictly positive, strictly below a
5th choice. It also makes auto-detected guarantee levels above 5 coherent - the
app could previously promise "one of your top 7" while scoring ranks 6-7 as
worthless.

### 7. Fairness survives the fill phase

Phase 2 re-solved from scratch with a utilitarian objective and no
minimum-satisfaction constraint, discarding phase 1's egalitarian result
whenever any shift was underfilled - which is most of the time when capacity
≈ demand. The README and the change summary both described the egalitarian
behaviour as the outcome, so the docs were describing something users often
did not get.

Phase 2 now carries the floor as a constraint and binary searches (4 steps) for
the highest level that still fills every shift. `SolverResult.fairness` records
`achievedFloor` vs `usedFloor`, and the Results page states plainly when
filling every shift cost fairness.

The 4th search step was kept deliberately: on an 80-person camp it lifted the
worst-off volunteer from 2.25 to 2.5 and pulled the workload spread from 3
points to 2.5, for about 7 seconds inside a background worker.

### 8. Loosening instead of failing

When no schedule could staff every shift within the user's settings, the run
ended in an error. It now widens the points band (+0.5 up to +3), then lowers
the guarantee, and reports both on `SolverResult.autoAdjustments`, shown in an
amber banner. It only ever triggers where the app would otherwise fail
outright, and it is never silent.

### 9. Dependencies

`xlsx` 0.18.5 - the library parsing user-supplied files - carried prototype
pollution and ReDoS advisories with no fix on npm. Now pinned to SheetJS
0.20.3 from the vendor's own registry (see Tech Stack Decisions). `npm audit
fix` cleared the rest. Both packages report zero vulnerabilities, down from 14
and 1.

### Measured effect

On the six-camp representative subset, before and after changes 5-8:

| | Before | After |
|---|--------|-------|
| Solved | 2 / 6 | **6 / 6** |
| Mean worst-off satisfaction | 1.00 / 5 | **2.05 / 5** |
| Volunteers with no top-5 shift | 0% | 0% |
| Slots filled | 100% (of those that solved) | 100% |

the sample camp as it actually stands - 21 campers, ~150 hours over 10 days -
solves in 2.3s (realistic preferences) to 15.4s (everyone chasing the same
shifts), every shift filled, everyone getting one of their top 5.

Across the full 51-camp grid (`benchmark-results/baseline-full-full.md`):

| | |
|---|---|
| Solved | 51 / 51 |
| Slots filled | 100% |
| Volunteers with no top-5 shift | 0, in every camp |
| Worst-off satisfaction | median 2.25 / 5 (min 1.67, max 2.67) |
| Workload spread | median 2.5 points |
| Solve time | median 5.1s; 50 of 51 under 60s |

Two things that grid makes clear:

**Phase 1 alone sufficed exactly once in 51 runs.** The fill phase runs
essentially always, so what it does with fairness (change 7) is not an edge
case - it decides the result almost every time. Fairness survived intact in
26 of 50 phase-2 runs; where it had to be reduced, the floor retained 87% of
its value on average (worst case 75%, mean drop 0.32 of 5).

**Contention costs far more than size.** Grouped by preference pattern:

| Pattern | Worst-off | Got their #1 | Mean time | Max time |
|---------|-----------|--------------|-----------|----------|
| Mixed (realistic) | 2.46 | 92% | 5.4s | 21s |
| Spread out | 2.35 | 86% | 6.3s | 23s |
| Polarized | 1.89 | 79% | 24.1s | 82s |

Camp size barely moves fairness (worst-off 2.11 at 20 people, 2.29 at 80) and
only mildly moves time (5.7s → 19.2s mean). Everyone chasing the same shifts is
what makes the search expensive. The single run over 60s - 82s - is 80 people,
8 hours each, polarized.

The automatic loosening (change 8) never fired across all 51 camps. It is a
safety net for cases the other fixes do not reach, not part of normal
operation.

## Follow-up Fixes (v0.2.007)

Found by re-reviewing the v0.2.006 work rather than by new failures.

**Transparency stopped at the browser window.** The on-screen banners for
reduced fairness, automatic loosening and time limits had no counterpart in the
exported Report sheet - the artifact that actually gets shared. All three now
appear there, followed by a named list of every volunteer whose assignment
falls outside the original settings. "Never silent" now holds for the file too,
not just the tab.

**The affected-volunteer list ignored automatic loosening.** `volunteerWarnings`
keyed off `solverResult.relaxation` only, so if the auto-loosening path ever
fired, the banner would report "up to N extra points" without naming anyone.
It now covers both paths and adds two cases the old logic could not express:
above the maximum points (the loosening pushes people up, not down) and missing
the preference guarantee. A solver test forces the path, since it fired 0 times
across the 51-camp benchmark and would otherwise be untested.

**Concurrency diagnosis collapsed every day onto one timeline.**
`maxConcurrentCapacity` swept all shift timestamps together. Sheets that store
times as Excel serial fractions resolve every shift against the 1899 epoch, so
a 10-day event was measured as if it happened in a single day - inflating the
"needs N volunteers simultaneously" figure quoted in the infeasibility
diagnosis, exactly when accuracy matters most. Now grouped by date, extracted
to a module-level export, and covered by a regression test using 1899-based
timestamps.

**The benchmark had begun re-drifting.** `benchmark.ts` carried its own copy of
the rank scoring curve, still on the pre-v0.2.006 "rank 6+ = 0" rule - the same
fork-drift that made the old stress numbers misleading, one week later. It now
imports `getSatisfactionWeight`.

**`checkSettingsFeasibility` was dead code.** Wired into the Review panel as a
live check, and taught the one rule that matters most: a band whose ceiling
sits below the fair share cannot work. Dragging Max Over too low now says so
immediately instead of after a failed solve.

**Cancel.** Terminating the worker is the only way to interrupt a synchronous
HiGHS call; the button does that and returns to Review with data untouched.
Verified stopping a 70-second solve in ~1s.

**Parser tests.** The messiest surface in the app had none. Nine cases now
cover the shipped template end to end, `"001"`/`1`/`"1.0"` id normalisation,
missing sheets, non-spreadsheet input, and preference-less volunteers.

**Bundle.** jsPDF and html2canvas load on click rather than at startup: main
chunk 1,215 kB → 800 kB (gzip 382 → 247 kB).

## Terminology: "Hours" vs `points` (v0.2.008)

Everything a user sees - UI copy, spreadsheet columns, exported sheets, docs -
calls the workload unit **hours**. Input columns are `Hours` (Shifts sheet) and
`PreAssignedHours` (Prefs sheet).

**Internal identifiers still say `points`** (`Shift.points`, `settings.minPoints`,
`SolverResult` fields, solver locals). This is deliberate: renaming them touches
the solver, store, types and both test suites for zero user benefit, and the
mechanical rename is exactly the kind of change that quietly breaks a model.
The boundary is the parser and the view layer.

`excelParser.ts` accepts both spellings via `HOURS_COLUMNS` and
`PRE_ASSIGNED_COLUMNS`, preferring the new name, so spreadsheets written for
earlier versions load unchanged. `MinPoints` (the original Colab column) is
still recognised too. Covered by tests in `excelParser.test.ts`.

Worth remembering when reading the model: the number in this column is a
**weight, not a duration**. The solver never looks at how long a shift runs when
balancing workload - only at this value. Real sample camp data leans on that: a
15-minute rubbish run carries 1-2 hours of credit because nobody wants it.

## Known Technical Challenges

1. **Overnight shifts are unsupported** (accepted limitation - no current event
   needs them). Overlap and back-to-back detection require identical `date`
   strings, and the validator rejects `endTime <= startTime`, so a 22:00-02:00
   shift cannot be expressed. Revisit only if an event actually schedules one.
2. **Excel time parsing has several fallback paths** with different results; a
   time-only cell resolves against a 1899 epoch while `shift.date` keeps the
   real date, which silently disables overlap detection.
3. **Max-min fairness collapses under correlated preferences.** One volunteer
   whose options are all rank 6+ (weight 0) drags the achievable minimum to 0
   for everyone, and phase 1 degenerates to plain total satisfaction.
4. **Bundle size:** main chunk ~1.1 MB (jspdf + html2canvas are eagerly
   imported but only needed on the Results page).

## Deployment

- Static site hosting; currently Cloudflare Pages
- No backend required, all computation client-side
- The 3.4 MB HiGHS `.wasm` is served as a hashed asset alongside the app

## Version History

| Date | Version | Notes |
|------|---------|-------|
| 2025-12 | 0.1.x | MVP: upload, solve, download |
| 2026-01 | 0.2.x | Dark mode, validation, equity dashboard, PDF export |
| 2026-08 | 0.2.004 | Self-hosted HiGHS, worker-based solving, unified solver + test suite |
| 2026-08 | 0.2.005 | Patched SheetJS (0.20.3 from vendor), dependency audit clean |
| 2026-08 | 0.2.006 | Workload band fix, fairness carried into phase 2, deeper ranks scored, automatic loosening, camp benchmark |
| 2026-08 | 0.2.007 | Transparency in the exported report, cancel button, live settings check, per-day concurrency fix, parser tests |
| 2026-08 | 0.2.008 | "Points" renamed to "Hours" throughout the UI, files and docs (old columns still accepted) |
| 2026-08 | 0.2.009 | Benchmark measures total-commitment spread (the actual guarantee); PDF header says Hours |
