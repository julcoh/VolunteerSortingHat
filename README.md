# Shift Sorting Hat

A fair shift scheduling optimizer for volunteer-run events. Upload your shifts and volunteer preferences, and the tool assigns everyone fairly while filling all slots.

## What It Does

Given:
- A list of shifts (dates, times, capacity, workload hours)
- Volunteer preferences (each person ranks their top 5 preferred shifts)
- Fairness constraints (min/max hours per person)

It produces:
- Optimal assignments that maximize overall satisfaction
- Guaranteed preference fulfillment (everyone gets at least one of their top choices)
- Fair workload distribution (everyone works similar amounts)
- No scheduling conflicts or unwanted back-to-back shifts

## How It Works

The tool uses a two-phase MILP (Mixed Integer Linear Programming) optimization:

1. **Phase 1 (Egalitarian)**: Maximizes the *minimum* satisfaction across all volunteers using binary search. This ensures the least-happy person is as happy as possible.

2. **Phase 2 (Hard Fill)**: If Phase 1 leaves some shifts understaffed, this phase fills the remaining slots while holding on to as much of Phase 1's fairness as it can. If some has to be given up, the results say so.

If every shift still cannot be staffed within your settings, the tool widens the
workload range - and if necessary the preference guarantee - rather than giving
you nothing, and tells you exactly what it changed.

The solver runs entirely in your browser using [HiGHS](https://highs.dev/) compiled to WebAssembly. The solver binary ships with the app rather than being fetched from a CDN, so there is no server, no third-party request, and your data never leaves the page. Solving happens in a Web Worker, so the interface stays responsive while it runs.

## Running Locally

```bash
git clone https://github.com/julcoh/VolunteerSortingHat.git
```

```bash
cd VolunteerSortingHat/app && npm install && npm run dev
```

Open http://localhost:5173 in your browser.

## Development

```bash
npm run check --prefix app
```

Runs the type checker, linter and test suite. The tests exercise the real HiGHS
build, so they cover the solver that actually ships.

## Input Format

Upload an Excel file (.xlsx) with two sheets:

**Shifts sheet:**
| ShiftID | Date | Role | StartTime | EndTime | Capacity | Hours |
|---------|------|------|-----------|---------|----------|--------|
| 1 | 2025-08-25 | Gate | 10:00 AM | 2:00 PM | 2 | 2 |

**Prefs sheet:**
| Volunteer | PreAssignedHours | 1 | 2 | 3 | ... |
|-----------|-------------------|---|---|---|-----|
| Alice | 0 | 1 | 3 | 2 | ... |

Column headers after `PreAssignedHours` are ShiftIDs. Values are preference ranks (1 = first choice, 5 = fifth choice). Empty cells mean no preference.

## Key Settings

- **Min/Max Hours**: Workload bounds per volunteer (auto-detected from your data)
- **Preference Guarantee**: Everyone gets at least one shift from their top N choices
- **Back-to-Back Shifts**: Minimize or forbid consecutive shifts
- **Allow Relaxation**: If disabled, solver fails rather than assign unfair workloads

## License

[MIT](LICENSE)
