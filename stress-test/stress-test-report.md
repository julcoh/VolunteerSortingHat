# Shift Sorting Hat - Stress Test Report
Generated: 2026-08-11T02:56:51.693Z
Total scenarios: 10
Runs per scenario: 25

## Overall Summary
- **Total runs:** 250
- **Total successful:** 200
- **Overall success rate:** 80.0%

## Scenario Results

| Scenario | Success Rate | Avg Time (ms) | Max Time (ms) | Avg Min Sat | % Got Top 1 | % Got Top 3 |
|----------|-------------|---------------|---------------|-------------|-------------|-------------|
| baseline | 100.0% | 2335 | 20966 | 1.74 | 95.2% | 99.7% |
| small_easy | 100.0% | 246 | 361 | 1.95 | 98.8% | 99.8% |
| large_scale | 100.0% | 4042 | 8243 | 1.89 | 92.5% | 99.8% |
| tight_capacity | 100.0% | 1098 | 4184 | 2.16 | 95.0% | 99.8% |
| sparse_preferences | 100.0% | 2623 | 21983 | 1.74 | 95.2% | 99.7% |
| heavy_preassigned | 100.0% | 1059 | 1552 | 2.05 | 96.2% | 99.8% |
| popular_shifts | 0.0% | 801 | 924 | N/A | N/A | N/A |
| avoid_morning | 0.0% | 782 | 864 | N/A | N/A | N/A |
| forbid_backtoback | 100.0% | 1853 | 20523 | 1.64 | 95.4% | 99.6% |
| impossible | 100.0% | 654 | 778 | 2.09 | 96.2% | 100.0% |

## Scenario Details

### baseline
*Typical medium camp, balanced capacity*

- Days: 9, Volunteers: 50
- Event shifts/day: 3, Capacity ratio: 1.2
- Preferences/volunteer: 10
- Pre-assigned %: 10%
- Preference correlation: random
- Forbid back-to-back: false
- Allow relaxation: true

**Results:**
- Success: 25/25 (100.0%)
- Solve time: avg 2335ms, max 20966ms
- Avg min satisfaction: 1.74/shift
- Volunteers getting top choice: 95.2%
- Volunteers getting top 3: 99.7%

### small_easy
*Small camp with ample capacity*

- Days: 6, Volunteers: 20
- Event shifts/day: 2, Capacity ratio: 1.5
- Preferences/volunteer: 10
- Pre-assigned %: 5%
- Preference correlation: random
- Forbid back-to-back: false
- Allow relaxation: true

**Results:**
- Success: 25/25 (100.0%)
- Solve time: avg 246ms, max 361ms
- Avg min satisfaction: 1.95/shift
- Volunteers getting top choice: 98.8%
- Volunteers getting top 3: 99.8%

### large_scale
*Large camp, many shifts*

- Days: 12, Volunteers: 100
- Event shifts/day: 4, Capacity ratio: 1.2
- Preferences/volunteer: 15
- Pre-assigned %: 15%
- Preference correlation: random
- Forbid back-to-back: false
- Allow relaxation: true

**Results:**
- Success: 25/25 (100.0%)
- Solve time: avg 4042ms, max 8243ms
- Avg min satisfaction: 1.89/shift
- Volunteers getting top choice: 92.5%
- Volunteers getting top 3: 99.8%

### tight_capacity
*Capacity barely meets requirements*

- Days: 9, Volunteers: 50
- Event shifts/day: 3, Capacity ratio: 0.95
- Preferences/volunteer: 10
- Pre-assigned %: 10%
- Preference correlation: random
- Forbid back-to-back: false
- Allow relaxation: true

**Results:**
- Success: 25/25 (100.0%)
- Solve time: avg 1098ms, max 4184ms
- Avg min satisfaction: 2.16/shift
- Volunteers getting top choice: 95.0%
- Volunteers getting top 3: 99.8%

### sparse_preferences
*Volunteers only rank 5 shifts*

- Days: 9, Volunteers: 50
- Event shifts/day: 3, Capacity ratio: 1.2
- Preferences/volunteer: 5
- Pre-assigned %: 10%
- Preference correlation: random
- Forbid back-to-back: false
- Allow relaxation: true

**Results:**
- Success: 25/25 (100.0%)
- Solve time: avg 2623ms, max 21983ms
- Avg min satisfaction: 1.74/shift
- Volunteers getting top choice: 95.2%
- Volunteers getting top 3: 99.7%

### heavy_preassigned
*Half of volunteers have pre-assigned points*

- Days: 9, Volunteers: 50
- Event shifts/day: 3, Capacity ratio: 1.2
- Preferences/volunteer: 10
- Pre-assigned %: 50%
- Preference correlation: random
- Forbid back-to-back: false
- Allow relaxation: true

**Results:**
- Success: 25/25 (100.0%)
- Solve time: avg 1059ms, max 1552ms
- Avg min satisfaction: 2.05/shift
- Volunteers getting top choice: 96.2%
- Volunteers getting top 3: 99.8%

### popular_shifts
*Everyone wants the same 20% of shifts*

- Days: 9, Volunteers: 50
- Event shifts/day: 3, Capacity ratio: 1.2
- Preferences/volunteer: 10
- Pre-assigned %: 10%
- Preference correlation: popular_shifts
- Forbid back-to-back: false
- Allow relaxation: true

**Results:**
- Success: 0/25 (0.0%)
- Solve time: avg 801ms, max 924ms

**Failures by type:**
- infeasible: 25

**Common failure patterns:**
- Unable to find a valid assignment. The combination of constraints may be too restrictive. Try enabling constraint relaxation or adjusting settings. (25x)

### avoid_morning
*Breakfast shifts are unpopular*

- Days: 9, Volunteers: 50
- Event shifts/day: 3, Capacity ratio: 1.2
- Preferences/volunteer: 10
- Pre-assigned %: 10%
- Preference correlation: avoid_morning
- Forbid back-to-back: false
- Allow relaxation: true

**Results:**
- Success: 0/25 (0.0%)
- Solve time: avg 782ms, max 864ms

**Failures by type:**
- infeasible: 25

**Common failure patterns:**
- Unable to find a valid assignment. The combination of constraints may be too restrictive. Try enabling constraint relaxation or adjusting settings. (25x)

### forbid_backtoback
*Back-to-back shifts strictly forbidden*

- Days: 9, Volunteers: 50
- Event shifts/day: 3, Capacity ratio: 1.3
- Preferences/volunteer: 10
- Pre-assigned %: 10%
- Preference correlation: random
- Forbid back-to-back: true
- Allow relaxation: true

**Results:**
- Success: 25/25 (100.0%)
- Solve time: avg 1853ms, max 20523ms
- Avg min satisfaction: 1.64/shift
- Volunteers getting top choice: 95.4%
- Volunteers getting top 3: 99.6%

### impossible
*Deliberately unsolvable - tests error handling*

- Days: 9, Volunteers: 50
- Event shifts/day: 3, Capacity ratio: 0.7
- Preferences/volunteer: 10
- Pre-assigned %: 10%
- Preference correlation: random
- Forbid back-to-back: false
- Allow relaxation: true

**Results:**
- Success: 25/25 (100.0%)
- Solve time: avg 654ms, max 778ms
- Avg min satisfaction: 2.09/shift
- Volunteers getting top choice: 96.2%
- Volunteers getting top 3: 100.0%

## Analysis & Recommendations

### Low Success Rate Scenarios
- **popular_shifts**: 0.0% success
  - Primary failure mode: infeasible (25 occurrences)
- **avoid_morning**: 0.0% success
  - Primary failure mode: infeasible (25 occurrences)

### "Impossible" Scenario Validation
⚠️ Unexpectedly succeeded in 100.0% of cases - may need investigation

### Summary
⚠️ Solver has moderate issues - review failing scenarios