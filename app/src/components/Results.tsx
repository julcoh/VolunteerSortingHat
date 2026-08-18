import { useState, useMemo } from 'react';
import { useAppStore } from '../store/appStore';
import { hasSubmittedPreferences } from '../lib/dataModel';
import { validateSchedule, type ScheduleIssue } from '../lib/scheduleValidation';
import * as XLSX from 'xlsx';
import type { jsPDF } from 'jspdf';

type Tab = 'shifts' | 'roster' | 'audit' | 'summary';

interface VolunteerWarning {
  name: string;
  totalPoints: number;
  totalCommitment: number;
  numShifts: number;
  belowMinPoints: boolean;
  aboveMaxPoints: boolean;
  aboveMaxShifts: boolean;
  missedGuarantee: boolean;
  bestRank: number | null;
  expectedMinPoints: number;
  expectedMaxPoints: number;
  expectedMaxShifts: number;
}

export function Results() {
  const [activeTab, setActiveTab] = useState<Tab>('summary');
  const {
    shifts,
    volunteers,
    settings,
    solverResult,
    getShiftAssignments,
    getVolunteerRosters,
    getAuditData,
    getAssignments,
    moveAssignment,
    removeAssignment,
    addAssignment,
    resetAssignments,
    hasManualEdits,
    clearData
  } = useAppStore();

  // Hand edits made on this page. Everything below - tables, metrics, exports -
  // already reads through the store, so it all follows automatically.
  const [editing, setEditing] = useState(false);
  const [addingTo, setAddingTo] = useState<string | null>(null);
  const assignments = getAssignments();
  const edited = hasManualEdits();

  const scheduleIssues = useMemo<ScheduleIssue[]>(() => {
    if (!solverResult || assignments.length === 0) return [];
    return validateSchedule({ shifts, volunteers, settings, assignments });
  }, [shifts, volunteers, settings, assignments, solverResult]);

  const issuesByShift = useMemo(() => {
    const map = new Map<string, ScheduleIssue[]>();
    for (const issue of scheduleIssues) {
      if (!issue.shiftId) continue;
      map.set(issue.shiftId, [...(map.get(issue.shiftId) ?? []), issue]);
    }
    return map;
  }, [scheduleIssues]);

  const shiftAssignments = getShiftAssignments();
  const volunteerRosters = getVolunteerRosters();
  const auditData = getAuditData();

  const hasBlocks = shifts.some(s => s.block);
  // Pre-assigned hours only need their own columns when somebody has some.
  // Otherwise assigned hours and total commitment are the same number and a
  // second column of identical figures is just noise.
  const hasPreAssigned = volunteers.some(v => v.preAssignedPoints > 0);
  const volByName = useMemo(() => new Map(volunteers.map(v => [v.name, v])), [volunteers]);

  // Calculate summary stats
  const totalAssignments = solverResult?.assignments.length ?? 0;
  const shiftsFullyStaffed = shiftAssignments.filter(s => s.volunteers.length >= s.capacity).length;

  // Who ended up outside the rules the user asked for - whether that came from
  // relaxation they enabled, or from the solver loosening things automatically
  // to avoid failing outright. Both paths have to name names: a banner saying
  // "some people are working extra hours" is not transparency on its own.
  const volunteerWarnings = useMemo((): VolunteerWarning[] => {
    if (!settings) return [];
    if (!solverResult?.relaxation && !solverResult?.autoAdjustments) return [];

    const warnings: VolunteerWarning[] = [];
    const guaranteeLowered = solverResult.autoAdjustments?.guaranteeLoweredTo !== undefined;

    for (const roster of volunteerRosters) {
      const vol = volByName.get(roster.name);
      if (!vol) continue;

      // Calculate what this volunteer's effective band was
      const effectiveMin = Math.max(0, settings.minPoints - vol.preAssignedPoints);
      const effectiveMax = effectiveMin + settings.maxOver;

      const belowMinPoints = roster.totalPoints < effectiveMin - 0.001;
      const aboveMaxPoints = roster.totalPoints > effectiveMax + 0.001;
      const aboveMaxShifts = roster.shifts.length > settings.maxShifts;

      // Did they get the shift quality they were promised?
      const ranks = roster.shifts
        .map(id => vol.preferences.get(id))
        .filter((r): r is number => r !== undefined);
      const bestRank = ranks.length > 0 ? Math.min(...ranks) : null;
      // Someone who submitted no preferences was never covered by the
      // guarantee, so they cannot have missed it.
      const missedGuarantee = hasSubmittedPreferences(vol) &&
        guaranteeLowered && settings.guaranteeLevel > 0 &&
        (bestRank === null || bestRank > settings.guaranteeLevel);

      if (belowMinPoints || aboveMaxPoints || aboveMaxShifts || missedGuarantee) {
        warnings.push({
          name: roster.name,
          totalPoints: roster.totalPoints,
          totalCommitment: roster.totalCommitment,
          numShifts: roster.shifts.length,
          belowMinPoints,
          aboveMaxPoints,
          aboveMaxShifts,
          missedGuarantee,
          bestRank,
          expectedMinPoints: effectiveMin,
          expectedMaxPoints: effectiveMax,
          expectedMaxShifts: settings.maxShifts
        });
      }
    }

    return warnings;
  }, [solverResult, settings, volByName, volunteerRosters]);

  // Helper to get warning details for a volunteer
  const getWarningFor = (name: string): VolunteerWarning | undefined => {
    return volunteerWarnings.find(w => w.name === name);
  };

  // Plain-language list of everything that went outside the rules for someone.
  const describeWarning = (w: VolunteerWarning): string => {
    const issues: string[] = [];
    if (w.belowMinPoints) issues.push(`below minimum hours (${w.expectedMinPoints})`);
    if (w.aboveMaxPoints) issues.push(`above maximum hours (${w.expectedMaxPoints})`);
    if (w.aboveMaxShifts) issues.push(`above maximum shifts (${w.expectedMaxShifts})`);
    if (w.missedGuarantee) {
      issues.push(
        w.bestRank === null
          ? 'got no shift they ranked'
          : `best shift was their #${w.bestRank}, outside the top ${settings.guaranteeLevel} guarantee`
      );
    }
    if (issues.length === 0) return '';
    return issues[0].charAt(0).toUpperCase() + issues[0].slice(1) +
      (issues.length > 1 ? '; ' + issues.slice(1).join('; ') : '');
  };

  // Calculate comprehensive metrics
  const metrics = useMemo(() => {
    if (!solverResult || volunteerRosters.length === 0) return null;


    // Per-volunteer satisfaction scores
    // Satisfaction = sum of (6 - rank) for each assigned shift where rank is 1-5
    // Unranked shifts contribute 0
    const volunteerMetrics: Map<string, {
      satisfaction: number;
      avgSatisfaction: number;
      shiftsFromPrefs: number;
      shiftsOutsidePrefs: number;
      totalShifts: number;
      pctFromPrefs: number;
    }> = new Map();

    let totalSatisfaction = 0;
    let totalShiftsFromPrefs = 0;
    let totalShiftsOutsidePrefs = 0;
    const satisfactionScores: number[] = [];
    const avgSatisfactionScores: number[] = [];

    for (const audit of auditData) {
      const vol = volByName.get(audit.volunteer);
      if (!vol) continue;

      let satisfaction = 0;
      let shiftsFromPrefs = 0;
      let shiftsOutsidePrefs = 0;

      for (const shiftId of audit.assignedShifts) {
        const rank = vol.preferences.get(shiftId);
        if (rank !== undefined && rank >= 1 && rank <= 5) {
          satisfaction += 6 - rank; // rank 1 = 5 pts, rank 5 = 1 pt
          shiftsFromPrefs++;
        } else {
          shiftsOutsidePrefs++;
        }
      }

      const totalShifts = audit.numShifts;
      const avgSat = totalShifts > 0 ? satisfaction / totalShifts : 0;
      const pctFromPrefs = totalShifts > 0 ? (shiftsFromPrefs / totalShifts) * 100 : 0;

      volunteerMetrics.set(audit.volunteer, {
        satisfaction,
        avgSatisfaction: avgSat,
        shiftsFromPrefs,
        shiftsOutsidePrefs,
        totalShifts,
        pctFromPrefs
      });

      // Everything below measures how good a deal someone got against what
      // they asked for. Someone who asked for nothing has no such measure -
      // scoring them zero would drag every camp-wide average and the fairness
      // index down for a result nobody is unhappy about.
      if (!hasSubmittedPreferences(vol)) continue;

      totalSatisfaction += satisfaction;
      totalShiftsFromPrefs += shiftsFromPrefs;
      totalShiftsOutsidePrefs += shiftsOutsidePrefs;
      satisfactionScores.push(satisfaction);
      avgSatisfactionScores.push(avgSat);
    }

    const volunteersWithoutPrefs = volunteers.filter(v => !hasSubmittedPreferences(v)).length;

    // Calculate overall stats
    const n = satisfactionScores.length;
    const avgSatisfaction = n > 0 ? totalSatisfaction / n : 0;
    const minSatisfaction = n > 0 ? Math.min(...satisfactionScores) : 0;
    const maxSatisfaction = n > 0 ? Math.max(...satisfactionScores) : 0;

    // Standard deviation of satisfaction
    const variance = n > 0
      ? satisfactionScores.reduce((sum, s) => sum + Math.pow(s - avgSatisfaction, 2), 0) / n
      : 0;
    const stdDevSatisfaction = Math.sqrt(variance);

    // Average satisfaction per shift
    const overallAvgSatPerShift = avgSatisfactionScores.length > 0
      ? avgSatisfactionScores.reduce((a, b) => a + b, 0) / avgSatisfactionScores.length
      : 0;
    const minAvgSatPerShift = avgSatisfactionScores.length > 0 ? Math.min(...avgSatisfactionScores) : 0;
    const maxAvgSatPerShift = avgSatisfactionScores.length > 0 ? Math.max(...avgSatisfactionScores) : 0;

    // Fairness index (1 - normalized std dev, higher = more fair)
    // Normalized by max possible std dev (if one person got all, others got none)
    const maxPossibleStdDev = maxSatisfaction > 0 ? maxSatisfaction : 1;
    const fairnessIndex = Math.max(0, 1 - (stdDevSatisfaction / maxPossibleStdDev));

    // Count volunteers with fallback assignments
    const volunteersWithFallback = [...volunteerMetrics.values()].filter(m => m.shiftsOutsidePrefs > 0).length;
    const volunteersAllFromPrefs = [...volunteerMetrics.values()].filter(m => m.shiftsOutsidePrefs === 0).length;

    // Pct of total assignments from preferences
    const totalAssignmentsCount = totalShiftsFromPrefs + totalShiftsOutsidePrefs;
    const pctAssignmentsFromPrefs = totalAssignmentsCount > 0
      ? (totalShiftsFromPrefs / totalAssignmentsCount) * 100
      : 0;

    // Hours distribution. Assigned hours are what this run handed out; total
    // commitment adds what people had already worked, and is the figure the
    // workload guarantee actually bounds - so both are reported.
    const pointsArray = volunteerRosters.map(r => r.totalPoints);
    const avgPoints = pointsArray.length > 0 ? pointsArray.reduce((a, b) => a + b, 0) / pointsArray.length : 0;
    const minPoints = pointsArray.length > 0 ? Math.min(...pointsArray) : 0;
    const maxPoints = pointsArray.length > 0 ? Math.max(...pointsArray) : 0;

    const commitmentArray = volunteerRosters.map(r => r.totalCommitment);
    const avgCommitment = commitmentArray.length > 0 ? commitmentArray.reduce((a, b) => a + b, 0) / commitmentArray.length : 0;
    const minCommitment = commitmentArray.length > 0 ? Math.min(...commitmentArray) : 0;
    const maxCommitment = commitmentArray.length > 0 ? Math.max(...commitmentArray) : 0;

    // Volunteers meeting minimum (considering preAssignedPoints)
    let volunteersMetMinimum = 0;
    if (settings) {
      for (const roster of volunteerRosters) {
        const vol = volByName.get(roster.name);
        if (!vol) continue;
        const effectiveMin = Math.max(0, settings.minPoints - vol.preAssignedPoints);
        if (roster.totalPoints >= effectiveMin) {
          volunteersMetMinimum++;
        }
      }
    }

    return {
      volunteerMetrics,
      // Satisfaction metrics
      totalSatisfaction,
      avgSatisfaction,
      minSatisfaction,
      maxSatisfaction,
      stdDevSatisfaction,
      overallAvgSatPerShift,
      minAvgSatPerShift,
      maxAvgSatPerShift,
      fairnessIndex,
      // Assignment source metrics
      totalShiftsFromPrefs,
      totalShiftsOutsidePrefs,
      pctAssignmentsFromPrefs,
      volunteersWithFallback,
      volunteersAllFromPrefs,
      // Hours metrics
      avgPoints,
      minPoints,
      maxPoints,
      avgCommitment,
      minCommitment,
      maxCommitment,
      volunteersMetMinimum,
      // People left out of the satisfaction figures above
      volunteersWithoutPrefs,
      volunteersScored: n
    };
  }, [solverResult, volunteerRosters, auditData, volunteers, volByName, settings]);

  const rankCounts = [0, 0, 0, 0, 0];
  let volunteersWithTop3 = 0;
  for (const roster of volunteerRosters) {
    let gotTop3 = false;
    for (let i = 0; i < 5; i++) {
      if (roster.rankHits[i] > 0) {
        rankCounts[i]++;
        if (i < 3) gotTop3 = true;
      }
    }
    if (gotTop3) volunteersWithTop3++;
  }

  // Calculate preference distribution histogram data
  // Shows how many assignments came from each rank (total across all volunteers)
  const preferenceHistogram = useMemo(() => {
    const histogram = {
      rank1: 0,
      rank2: 0,
      rank3: 0,
      rank4: 0,
      rank5: 0,
      unranked: 0
    };

    for (const roster of volunteerRosters) {
      histogram.rank1 += roster.rankHits[0];
      histogram.rank2 += roster.rankHits[1];
      histogram.rank3 += roster.rankHits[2];
      histogram.rank4 += roster.rankHits[3];
      histogram.rank5 += roster.rankHits[4];
    }

    // Calculate unranked assignments
    const totalFromRanks = histogram.rank1 + histogram.rank2 + histogram.rank3 + histogram.rank4 + histogram.rank5;
    histogram.unranked = totalAssignments - totalFromRanks;

    return histogram;
  }, [volunteerRosters, totalAssignments]);

  // Calculate satisfaction distribution (how many volunteers at each satisfaction level)
  const satisfactionDistribution = useMemo(() => {
    if (!metrics) return null;

    const buckets: { range: string; count: number; volunteers: string[] }[] = [];
    const volMetrics = Array.from(metrics.volunteerMetrics.entries());

    // Create buckets based on avg satisfaction per shift
    // 4-5: Excellent, 3-4: Good, 2-3: Fair, 1-2: Poor, 0-1: Very Poor
    const excellent: string[] = [];
    const good: string[] = [];
    const fair: string[] = [];
    const poor: string[] = [];
    const veryPoor: string[] = [];

    for (const [name, m] of volMetrics) {
      if (m.avgSatisfaction >= 4) excellent.push(name);
      else if (m.avgSatisfaction >= 3) good.push(name);
      else if (m.avgSatisfaction >= 2) fair.push(name);
      else if (m.avgSatisfaction >= 1) poor.push(name);
      else veryPoor.push(name);
    }

    buckets.push({ range: 'Excellent (4-5)', count: excellent.length, volunteers: excellent });
    buckets.push({ range: 'Good (3-4)', count: good.length, volunteers: good });
    buckets.push({ range: 'Fair (2-3)', count: fair.length, volunteers: fair });
    buckets.push({ range: 'Poor (1-2)', count: poor.length, volunteers: poor });
    buckets.push({ range: 'Very Poor (0-1)', count: veryPoor.length, volunteers: veryPoor });

    return buckets;
  }, [metrics]);

  const exportToExcel = () => {
    const wb = XLSX.utils.book_new();
    const shiftById = new Map(shifts.map(s => [s.id, s]));

    // ===== REPORT SHEET - Algorithm Transparency (#006/#007) =====
    const reportData: (string | number)[][] = [
      ['SHIFT SORTING HAT - ASSIGNMENT REPORT'],
      ['Generated: ' + new Date().toLocaleString()],
      [''],
      ['=== ALGORITHM OVERVIEW ==='],
      ['This report was generated using a two-phase optimization algorithm:'],
      [''],
      ['Phase 1: Preference Optimization'],
      ['- Uses binary search to find the highest achievable minimum average satisfaction'],
      ['- Makes the least well-matched volunteer as well matched as possible'],
      ['- Satisfaction score: Rank 1 = 5 hours, Rank 2 = 4, ..., Rank 5 = 1 hour per shift'],
      ['- Choices beyond 5th score a small amount, so they still beat an unranked shift'],
      [''],
      ['Phase 2: Hard-Fill (if needed)'],
      ['- Ensures all shift slots are filled even if some volunteers must take unpreferred shifts'],
      ['- Carries Phase 1\'s fairness level forward, giving up as little of it as possible'],
      ['- If no schedule can staff every shift within the settings, the settings are'],
      ['  loosened automatically and the changes are recorded in this report'],
      [''],
      ['=== SETTINGS USED ==='],
      ['Minimum Hours per Volunteer:', settings.minPoints],
      ['Maximum Hours Over Minimum:', settings.maxOver],
      ['Maximum Shifts per Volunteer:', settings.maxShifts],
      ['Preference Guarantee Level:', settings.guaranteeLevel > 0 ? `Top ${settings.guaranteeLevel}` : 'None'],
      ['Back-to-Back Shifts:', settings.forbidBackToBack ? 'Forbidden' : 'Minimized'],
      ['Back-to-Back Gap (hours):', settings.backToBackGap],
      ['Constraint Relaxation:', settings.allowRelaxation ? 'Allowed' : 'Disabled'],
      ['Random Seed:', settings.seed],
      [''],
      ['=== RESULT SUMMARY ==='],
      ['Status:', solverResult?.phase === 1 ? 'Optimal (Phase 1)' : 'Feasible (Phase 2)'],
      ['Total Assignments:', totalAssignments],
      ['Shifts Fully Staffed:', `${shiftsFullyStaffed}/${shifts.length}`],
      ['Volunteers Assigned:', volunteers.length],
      [''],
    ];

    // Anything that differs from what the settings promised has to travel with
    // the file, not just appear on screen - this sheet is what gets shared.
    if (solverResult?.fairness && solverResult.fairness.achievedFloor > 0) {
      const { achievedFloor, usedFloor } = solverResult.fairness;
      reportData.push(['=== FAIRNESS CARRIED INTO THE FILL PHASE ===']);
      reportData.push(['Best achievable match level (per shift):', achievedFloor.toFixed(2)]);
      reportData.push(['Level actually delivered:', usedFloor.toFixed(2)]);
      reportData.push([
        'Interpretation:',
        usedFloor >= achievedFloor - 0.001
          ? 'Full fairness preserved while staffing every shift'
          : `Staffing every shift required giving up ${(achievedFloor - usedFloor).toFixed(2)} of the achievable level`
      ]);
      reportData.push(['']);
    }

    if (solverResult?.autoAdjustments) {
      reportData.push(['=== SETTINGS LOOSENED AUTOMATICALLY ===']);
      reportData.push(['No schedule could staff every shift within the settings above.']);
      reportData.push(['Rather than returning nothing, these were relaxed:']);
      if (solverResult.autoAdjustments.maxOverIncrease !== undefined) {
        reportData.push([
          'Extra hours allowed per person:',
          `+${solverResult.autoAdjustments.maxOverIncrease}`
        ]);
      }
      if (solverResult.autoAdjustments.guaranteeLoweredTo !== undefined) {
        reportData.push([
          'Preference guarantee delivered:',
          solverResult.autoAdjustments.guaranteeLoweredTo === 0
            ? 'None - not everyone received a shift they ranked'
            : `Top ${solverResult.autoAdjustments.guaranteeLoweredTo} (requested: top ${settings.guaranteeLevel})`
        ]);
      }
      reportData.push(['Volunteers affected:', volunteerWarnings.length]);
      reportData.push(['']);
    }

    if (solverResult?.relaxation) {
      reportData.push(['=== CONSTRAINT RELAXATION USED ===']);
      reportData.push(['Relaxation level:', solverResult.relaxation.level]);
      reportData.push([
        'Minimum hours applied:',
        `${Math.round(solverResult.relaxation.minPointsMultiplier * 100)}% of ${solverResult.relaxation.originalMinPoints}`
      ]);
      reportData.push([
        'Maximum shifts applied:',
        `${Math.round(solverResult.relaxation.maxShiftsMultiplier * 100)}% of ${solverResult.relaxation.originalMaxShifts}`
      ]);
      reportData.push(['Volunteers affected:', volunteerWarnings.length]);
      reportData.push(['']);
    }

    if (solverResult?.timeLimited) {
      reportData.push(['=== TIME LIMIT REACHED ===']);
      reportData.push(['The optimizer stopped searching for further improvements before it']);
      reportData.push(['had exhausted the possibilities. This schedule is valid and respects']);
      reportData.push(['the settings recorded above; a slightly better one may exist.']);
      reportData.push(['']);
    }

    reportData.push(['=== FAIRNESS METRICS ===']);

    if (metrics) {
      reportData.push(
        ['Fairness Index:', `${(metrics.fairnessIndex * 100).toFixed(1)}%`],
        ['Average Satisfaction per Shift:', metrics.overallAvgSatPerShift.toFixed(2)],
        ['Satisfaction Range:', `${metrics.minSatisfaction} - ${metrics.maxSatisfaction}`],
        ['Std Dev (lower = more fair):', metrics.stdDevSatisfaction.toFixed(2)],
        [''],
        ['=== WORKLOAD ==='],
        ['Assigned hours (this run) - range:', `${metrics.minPoints} - ${metrics.maxPoints}`],
        ['Assigned hours - average:', metrics.avgPoints.toFixed(1)],
        ['Total hours incl. pre-assigned - range:', `${metrics.minCommitment} - ${metrics.maxCommitment}`],
        ['Total hours incl. pre-assigned - average:', metrics.avgCommitment.toFixed(1)],
        ['Total commitment is the figure the workload fairness rule bounds.'],
        [''],
        ['=== PREFERENCE DISTRIBUTION ==='],
        ['#1 Choices Assigned:', preferenceHistogram.rank1],
        ['#2 Choices Assigned:', preferenceHistogram.rank2],
        ['#3 Choices Assigned:', preferenceHistogram.rank3],
        ['#4 Choices Assigned:', preferenceHistogram.rank4],
        ['#5 Choices Assigned:', preferenceHistogram.rank5],
        ['Unranked (Fallback):', preferenceHistogram.unranked],
        ['% From Preferences:', `${metrics.pctAssignmentsFromPrefs.toFixed(1)}%`],
        [''],
        ['Volunteers with #1 Choice:', rankCounts[0]],
        ['Volunteers with Top 3 Choice:', volunteersWithTop3]
      );
    }

    if (volunteerWarnings.length > 0) {
      reportData.push(
        [''],
        ['=== VOLUNTEERS OUTSIDE THE ORIGINAL SETTINGS ==='],
        ['Named so the effect of the loosening above is visible, not just its size.'],
        [''],
        ['Volunteer', 'Assigned Hours', 'Total Hours (incl. pre-assigned)', 'Shifts', 'What differs']
      );
      for (const w of volunteerWarnings) {
        reportData.push([w.name, w.totalPoints, w.totalCommitment, w.numShifts, describeWarning(w)]);
      }
    }

    const reportSheet = XLSX.utils.aoa_to_sheet(reportData);
    reportSheet['!cols'] = [{ wch: 38 }, { wch: 22 }, { wch: 30 }, { wch: 10 }, { wch: 60 }];
    XLSX.utils.book_append_sheet(wb, reportSheet, 'Report');

    // ===== SHIFT ASSIGNMENTS SHEET =====
    const shiftVolsData = shiftAssignments.map(s => {
      const row: Record<string, unknown> = {
        ShiftID: s.shiftId,
        Role: s.role,
        Block: s.block ?? '',
        Capacity: s.capacity,
        Hours: s.points
      };
      s.volunteers.forEach((v, i) => {
        row[`Volunteer${i + 1}`] = v;
      });
      return row;
    });
    const shiftVolsSheet = XLSX.utils.json_to_sheet(shiftVolsData);
    XLSX.utils.book_append_sheet(wb, shiftVolsSheet, 'ShiftAssignments');

    // ===== ROSTER SHEET =====
    const rosterData = volunteerRosters.map(r => {
      const row: Record<string, unknown> = {
        Volunteer: r.name,
        AssignedHours: r.totalPoints,
        PreAssignedHours: r.preAssignedPoints,
        TotalHours: r.totalCommitment,
        NumShifts: r.shifts.length
      };
      r.shifts.forEach((sId, i) => {
        row[`Shift${i + 1}`] = sId;
        const shift = shiftById.get(sId);
        row[`ShiftLabel${i + 1}`] = shift?.jotformLabel || shift?.role || '';
      });
      return row;
    });
    const rosterSheet = XLSX.utils.json_to_sheet(rosterData);
    XLSX.utils.book_append_sheet(wb, rosterSheet, 'VolunteerRosters');

    // ===== AUDIT SHEET =====
    const auditSheetData = auditData.map(a => {
      const volMetrics = metrics?.volunteerMetrics.get(a.volunteer);
      const vol = volByName.get(a.volunteer);
      const ranked = vol ? hasSubmittedPreferences(vol) : true;
      return {
        Volunteer: a.volunteer,
        AssignedHours: a.totalPoints,
        PreAssignedHours: a.preAssignedPoints,
        TotalHours: a.totalCommitment,
        NumShifts: a.numShifts,
        Satisfaction: ranked ? volMetrics?.satisfaction ?? 0 : 'n/a (no preferences submitted)',
        'Avg/Shift': ranked ? volMetrics?.avgSatisfaction.toFixed(2) ?? '-' : 'n/a',
        '% From Prefs': ranked ? (volMetrics ? `${volMetrics.pctFromPrefs.toFixed(0)}%` : '-') : 'n/a',
        '#1 hits': a.rankHits[1] || 0,
        '#2 hits': a.rankHits[2] || 0,
        '#3 hits': a.rankHits[3] || 0,
        '#4 hits': a.rankHits[4] || 0,
        '#5 hits': a.rankHits[5] || 0,
        AssignedShifts: a.assignedShifts.join('; ')
      };
    });
    const auditSheet = XLSX.utils.json_to_sheet(auditSheetData);
    XLSX.utils.book_append_sheet(wb, auditSheet, 'Audit');

    // Download
    XLSX.writeFile(wb, 'shift_assignments.xlsx');
  };

  const exportDailyShiftsPDF = async () => {
    // jsPDF and its html2canvas dependency are ~360 kB and are only needed
    // when someone actually asks for a PDF, so they load on demand rather
    // than sitting in the initial bundle.
    const [{ jsPDF }, { default: autoTable }] = await Promise.all([
      import('jspdf'),
      import('jspdf-autotable')
    ]);

    const doc = new jsPDF();

    // Get assignment map
    const assignmentMap = new Map<string, string[]>();
    if (solverResult) {
      for (const a of solverResult.assignments) {
        const vols = assignmentMap.get(a.shiftId) || [];
        vols.push(a.volunteerName);
        assignmentMap.set(a.shiftId, vols);
      }
    }

    // Group shifts by date
    const shiftsByDate = new Map<string, typeof shifts>();
    for (const shift of shifts) {
      const existing = shiftsByDate.get(shift.date) || [];
      existing.push(shift);
      shiftsByDate.set(shift.date, existing);
    }

    const sortedDates = Array.from(shiftsByDate.keys()).sort();
    let isFirstPage = true;

    for (const date of sortedDates) {
      if (!isFirstPage) {
        doc.addPage();
      }
      isFirstPage = false;

      const dayShifts = shiftsByDate.get(date)!;
      dayShifts.sort((a, b) => a.startTime.getTime() - b.startTime.getTime());

      // Page title
      doc.setFontSize(18);
      doc.setFont('helvetica', 'bold');
      doc.text(`Daily Shift Assignments`, 14, 20);

      doc.setFontSize(14);
      doc.setFont('helvetica', 'normal');
      doc.text(date, 14, 30);

      // Calculate max volunteers for column headers
      const maxVols = Math.max(...dayShifts.map(s => assignmentMap.get(s.id)?.length || 0), 1);

      // Build table data
      const tableHead = ['Time', 'Role', 'Hours'];
      for (let i = 1; i <= maxVols; i++) {
        tableHead.push(`Vol ${i}`);
      }

      const tableBody = dayShifts.map(s => {
        const assigned = assignmentMap.get(s.id) || [];
        const timeStr = `${s.startTime.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} - ${s.endTime.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
        const row: string[] = [timeStr, s.role, s.points.toString()];
        for (let i = 0; i < maxVols; i++) {
          row.push(assigned[i] || '');
        }
        return row;
      });

      autoTable(doc, {
        head: [tableHead],
        body: tableBody,
        startY: 38,
        theme: 'grid',
        headStyles: {
          fillColor: [59, 130, 246], // blue-500
          textColor: 255,
          fontStyle: 'bold',
          fontSize: 9
        },
        bodyStyles: {
          fontSize: 8
        },
        columnStyles: {
          0: { cellWidth: 35 }, // Time
          1: { cellWidth: 30 }, // Role
          2: { cellWidth: 16, halign: 'center' }, // Hours - wide enough for the header itself
        },
        styles: {
          cellPadding: 2,
          overflow: 'linebreak'
        },
        margin: { left: 14, right: 14 }
      });

      // Add summary at bottom
      const finalY = (doc as jsPDF & { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY || 150;
      doc.setFontSize(9);
      doc.setFont('helvetica', 'italic');
      doc.setTextColor(100);
      doc.text(`${dayShifts.length} shifts | ${dayShifts.reduce((sum, s) => sum + (assignmentMap.get(s.id)?.length || 0), 0)} assignments`, 14, finalY + 8);
    }

    // Add footer to all pages
    const pageCount = doc.getNumberOfPages();
    doc.setFontSize(8);
    doc.setTextColor(128);
    for (let i = 1; i <= pageCount; i++) {
      doc.setPage(i);
      doc.text(`Generated by Shift Sorting Hat | Page ${i} of ${pageCount}`, 14, doc.internal.pageSize.height - 10);
    }

    doc.save('daily_shifts.pdf');
  };

  const tabs: { id: Tab; label: string }[] = [
    { id: 'summary', label: 'Summary' },
    { id: 'shifts', label: 'Shift Assignments' },
    { id: 'roster', label: 'Volunteer Rosters' },
    { id: 'audit', label: 'Audit' }
  ];

  return (
    <div className="max-w-6xl mx-auto p-6">
      <div className="flex items-center justify-between mb-6">
        <h2 className="text-2xl font-bold text-gray-800 dark:text-gray-100">Results</h2>
        <div className="flex gap-3">
          <button
            onClick={exportToExcel}
            className="px-4 py-2 bg-green-600 hover:bg-green-700 text-white font-medium rounded-lg flex items-center gap-2"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
            </svg>
            <span>Download results .xlsx</span>
          </button>
          <button
            onClick={exportDailyShiftsPDF}
            className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white font-medium rounded-lg flex items-center gap-2"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
            </svg>
            <span>Download daily shifts PDF</span>
          </button>
          <button
            onClick={clearData}
            className="px-4 py-2 text-gray-600 dark:text-gray-300 hover:text-gray-800 dark:hover:text-gray-100 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg"
          >
            Start Over
          </button>
        </div>
      </div>

      {/* Hand edits change what every table and export says, so they are stated
          at the top rather than only on the tab where they were made. */}
      {edited && (
        <div className="mb-6 p-4 rounded-lg bg-blue-50 dark:bg-blue-900/30 border border-blue-200 dark:border-blue-800">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <p className="text-blue-900 dark:text-blue-200">
              <strong>You have edited this schedule by hand.</strong>{' '}
              {scheduleIssues.filter(i => i.severity === 'error').length > 0
                ? `${scheduleIssues.filter(i => i.severity === 'error').length} problem(s) need attention - see the Shift Assignments tab.`
                : 'Everything below, and every download, reflects your version.'}
            </p>
            <button
              onClick={resetAssignments}
              className="flex-shrink-0 px-3 py-2 text-sm border border-blue-300 dark:border-blue-700 text-blue-800 dark:text-blue-200 rounded-lg hover:bg-blue-100 dark:hover:bg-blue-900/50"
            >
              Undo all my changes
            </button>
          </div>
        </div>
      )}

      {/* Status Banner */}
      <div className={`mb-6 p-4 rounded-lg ${
        solverResult?.phase === 1 ? 'bg-green-50 dark:bg-green-900/30 border border-green-200 dark:border-green-800' :
        solverResult?.relaxation ? 'bg-orange-50 dark:bg-orange-900/30 border border-orange-200 dark:border-orange-800' : 'bg-yellow-50 dark:bg-yellow-900/30 border border-yellow-200 dark:border-yellow-800'
      }`}>
        <p className={solverResult?.phase === 1 ? 'text-green-800 dark:text-green-300' : solverResult?.relaxation ? 'text-orange-800 dark:text-orange-300' : 'text-yellow-800 dark:text-yellow-300'}>
          <strong>Status:</strong> {solverResult?.message}
          {solverResult?.phase === 2 && !solverResult?.relaxation && ' (Some shifts required fallback assignments outside of preferences)'}
        </p>
      </div>

      {/* Automatic adjustments - filling every shift needed the rules loosened */}
      {solverResult?.autoAdjustments && (
        <div className="mb-6 p-4 rounded-lg bg-amber-100 dark:bg-amber-900/40 border border-amber-300 dark:border-amber-700">
          <div className="flex items-start gap-3">
            <svg className="w-6 h-6 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
            <div>
              <h3 className="font-semibold text-amber-800 dark:text-amber-200">
                Your settings had to be loosened to fill every shift
              </h3>
              <p className="text-amber-700 dark:text-amber-300 mt-1">
                There was no way to staff every slot within the settings you chose, so rather
                than give you nothing, these were adjusted:
              </p>
              <ul className="text-amber-700 dark:text-amber-300 mt-2 list-disc list-inside space-y-1">
                {solverResult.autoAdjustments.maxOverIncrease !== undefined && (
                  <li>
                    Some people are working up to {solverResult.autoAdjustments.maxOverIncrease} extra
                    hour{solverResult.autoAdjustments.maxOverIncrease === 1 ? '' : 's'} above the normal maximum
                  </li>
                )}
                {solverResult.autoAdjustments.guaranteeLoweredTo !== undefined && (
                  <li>
                    {solverResult.autoAdjustments.guaranteeLoweredTo === 0
                      ? 'Not everyone could be given one of their ranked shifts'
                      : `The preference guarantee was widened to "one of your top ${solverResult.autoAdjustments.guaranteeLoweredTo}"`}
                  </li>
                )}
              </ul>
              <div className="mt-3 text-sm text-amber-600 dark:text-amber-400">
                To avoid this, add volunteers, reduce shift capacity, or ask people to spread
                their preferences more widely.
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Search stopped on the clock rather than on the answer */}
      {solverResult?.timeLimited && (
        <div className="mb-6 p-4 rounded-lg bg-gray-100 dark:bg-gray-800 border border-gray-300 dark:border-gray-600">
          <p className="text-gray-700 dark:text-gray-300">
            <strong>Note:</strong> this schedule took a while to work out, so the tool
            stopped looking for further improvements. Everything below is valid and
            respects your settings - there may just be a slightly better arrangement
            it did not have time to find.
          </p>
        </div>
      )}

      {/* Fairness carried over from the preference phase */}
      {solverResult?.fairness && solverResult.fairness.achievedFloor > 0 &&
        solverResult.fairness.usedFloor < solverResult.fairness.achievedFloor && (
        <div className="mb-6 p-4 rounded-lg bg-blue-50 dark:bg-blue-900/30 border border-blue-200 dark:border-blue-800">
          <p className="text-blue-800 dark:text-blue-300">
            <strong>Fairness note:</strong> the best achievable "everyone gets at least this
            good a match" level was {solverResult.fairness.achievedFloor.toFixed(2)} out of 5,
            but filling every shift meant settling for {solverResult.fairness.usedFloor.toFixed(2)}.
            A few people did worse than they strictly had to so that no slot was left empty.
          </p>
        </div>
      )}

      {/* Relaxation Warning Banner */}
      {solverResult?.relaxation && (
        <div className="mb-6 p-4 rounded-lg bg-orange-100 dark:bg-orange-900/40 border border-orange-300 dark:border-orange-700">
          <div className="flex items-start gap-3">
            <svg className="w-6 h-6 text-orange-600 dark:text-orange-400 flex-shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
            <div>
              <h3 className="font-semibold text-orange-800 dark:text-orange-200">Constraints Were Relaxed</h3>
              <p className="text-orange-700 dark:text-orange-300 mt-1">
                To fill all shifts, the solver had to relax some constraints:
              </p>
              <ul className="text-orange-700 dark:text-orange-300 mt-2 list-disc list-inside space-y-1">
                {solverResult.relaxation.minPointsMultiplier < 1 && (
                  <li>
                    Minimum hours reduced to {Math.round(solverResult.relaxation.minPointsMultiplier * 100)}% of target
                    {solverResult.relaxation.minPointsMultiplier === 0 && ' (no minimum enforced)'}
                  </li>
                )}
                {solverResult.relaxation.maxShiftsMultiplier > 1 && (
                  <li>
                    Maximum shifts per person increased to {Math.round(solverResult.relaxation.maxShiftsMultiplier * 100)}% of normal limit
                  </li>
                )}
              </ul>
              {volunteerWarnings.length > 0 && (
                <p className="text-orange-700 dark:text-orange-300 mt-2">
                  <strong>{volunteerWarnings.length} volunteer{volunteerWarnings.length !== 1 ? 's' : ''}</strong> affected - see Warnings section below.
                </p>
              )}
              <div className="mt-3 text-sm text-orange-600 dark:text-orange-400">
                <strong>Suggestions:</strong> Consider adding more volunteers, reducing minimum hours, or checking for too many overlapping shifts.
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Tabs */}
      <div className="border-b border-gray-200 dark:border-gray-700 mb-6">
        <nav className="flex gap-4">
          {tabs.map(tab => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`px-4 py-2 font-medium border-b-2 -mb-px transition-colors ${
                activeTab === tab.id
                  ? 'border-blue-500 text-blue-600 dark:text-blue-400'
                  : 'border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </nav>
      </div>

      {/* Tab Content */}
      {activeTab === 'summary' && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
          {/* Top row - key stats */}
          <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg p-5 shadow-sm">
            <div className="text-3xl font-bold text-blue-600 dark:text-blue-400">{totalAssignments}</div>
            <div className="text-gray-500 dark:text-gray-400">Total Assignments</div>
          </div>
          <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg p-5 shadow-sm">
            <div className="text-3xl font-bold text-green-600 dark:text-green-400">{shiftsFullyStaffed}/{shifts.length}</div>
            <div className="text-gray-500 dark:text-gray-400">Shifts Fully Staffed</div>
          </div>
          <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg p-5 shadow-sm">
            <div className="text-3xl font-bold text-purple-600 dark:text-purple-400">{volunteers.length}</div>
            <div className="text-gray-500 dark:text-gray-400">Volunteers Assigned</div>
          </div>
          <div className={`border rounded-lg p-5 shadow-sm ${
            solverResult?.phase === 1
              ? 'bg-green-50 dark:bg-green-900/30 border-green-200 dark:border-green-800'
              : 'bg-yellow-50 dark:bg-yellow-900/30 border-yellow-200 dark:border-yellow-800'
          }`}>
            <div className={`text-xl font-bold ${
              solverResult?.phase === 1 ? 'text-green-700 dark:text-green-300' : 'text-yellow-700 dark:text-yellow-300'
            }`}>
              {solverResult?.phase === 1 ? 'Optimal' : 'Fallback Used'}
            </div>
            <div className={`text-sm mt-1 ${
              solverResult?.phase === 1 ? 'text-green-600 dark:text-green-400' : 'text-yellow-600 dark:text-yellow-400'
            }`}>
              {solverResult?.phase === 1
                ? 'All shifts filled from preferences'
                : 'Some shifts needed non-preferred volunteers'}
            </div>
          </div>

          {/* Fairness Metrics */}
          {metrics && (
            <div className="col-span-full bg-gradient-to-r from-indigo-50 to-purple-50 dark:from-indigo-900/30 dark:to-purple-900/30 border border-indigo-200 dark:border-indigo-800 rounded-lg p-5 shadow-sm">
              <h3 className="text-lg font-semibold text-indigo-800 dark:text-indigo-200 mb-4">Fairness Metrics</h3>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div className="bg-white dark:bg-gray-800 rounded-lg p-4 text-center">
                  <div className="text-2xl font-bold text-indigo-600 dark:text-indigo-400">
                    {(metrics.fairnessIndex * 100).toFixed(0)}%
                  </div>
                  <div className="text-sm text-gray-600 dark:text-gray-400">Fairness Index</div>
                  <div className="text-xs text-gray-400 dark:text-gray-500 mt-1">Higher = more equal</div>
                </div>
                <div className="bg-white dark:bg-gray-800 rounded-lg p-4 text-center">
                  <div className="text-2xl font-bold text-indigo-600 dark:text-indigo-400">
                    {metrics.overallAvgSatPerShift.toFixed(2)}
                  </div>
                  <div className="text-sm text-gray-600 dark:text-gray-400">Avg Satisfaction/Shift</div>
                  <div className="text-xs text-gray-400 dark:text-gray-500 mt-1">Range: {metrics.minAvgSatPerShift.toFixed(1)} - {metrics.maxAvgSatPerShift.toFixed(1)}</div>
                </div>
                <div className="bg-white dark:bg-gray-800 rounded-lg p-4 text-center">
                  <div className="text-2xl font-bold text-indigo-600 dark:text-indigo-400">
                    {metrics.avgSatisfaction.toFixed(1)}
                  </div>
                  <div className="text-sm text-gray-600 dark:text-gray-400">Avg Total Satisfaction</div>
                  <div className="text-xs text-gray-400 dark:text-gray-500 mt-1">Range: {metrics.minSatisfaction} - {metrics.maxSatisfaction}</div>
                </div>
                <div className="bg-white dark:bg-gray-800 rounded-lg p-4 text-center">
                  <div className="text-2xl font-bold text-indigo-600 dark:text-indigo-400">
                    {metrics.stdDevSatisfaction.toFixed(2)}
                  </div>
                  <div className="text-sm text-gray-600 dark:text-gray-400">Std Dev (Satisfaction)</div>
                  <div className="text-xs text-gray-400 dark:text-gray-500 mt-1">Lower = more fair</div>
                </div>
              </div>
              {metrics.volunteersWithoutPrefs > 0 && (
                <p className="text-xs text-indigo-700 dark:text-indigo-300 mt-3">
                  Measured across the {metrics.volunteersScored} volunteer(s) who submitted preferences.
                  The {metrics.volunteersWithoutPrefs} who submitted none are excluded - they were
                  placed wherever they fit best, so there is no preference to score them against.
                </p>
              )}
            </div>
          )}

          {/* Assignment Sources */}
          {metrics && (
            <div className="col-span-full md:col-span-2 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg p-5 shadow-sm">
              <h3 className="text-lg font-semibold text-gray-700 dark:text-gray-200 mb-4">Assignment Sources</h3>
              <div className="space-y-3">
                <div>
                  <div className="flex justify-between text-sm mb-1">
                    <span className="text-gray-600 dark:text-gray-400">From Preferences (Rank 1-5)</span>
                    <span className="font-medium text-green-600 dark:text-green-400">{metrics.totalShiftsFromPrefs} ({metrics.pctAssignmentsFromPrefs.toFixed(1)}%)</span>
                  </div>
                  <div className="w-full bg-gray-200 dark:bg-gray-700 rounded-full h-2">
                    <div
                      className="bg-green-500 h-2 rounded-full"
                      style={{ width: `${metrics.pctAssignmentsFromPrefs}%` }}
                    />
                  </div>
                </div>
                <div>
                  <div className="flex justify-between text-sm mb-1">
                    <span className="text-gray-600 dark:text-gray-400">Fallback (Outside Preferences)</span>
                    <span className="font-medium text-yellow-600 dark:text-yellow-400">{metrics.totalShiftsOutsidePrefs} ({(100 - metrics.pctAssignmentsFromPrefs).toFixed(1)}%)</span>
                  </div>
                  <div className="w-full bg-gray-200 dark:bg-gray-700 rounded-full h-2">
                    <div
                      className="bg-yellow-500 h-2 rounded-full"
                      style={{ width: `${100 - metrics.pctAssignmentsFromPrefs}%` }}
                    />
                  </div>
                </div>
                <div className="pt-2 border-t border-gray-100 dark:border-gray-700 grid grid-cols-2 gap-4 text-sm">
                  <div>
                    <span className="text-gray-500 dark:text-gray-400">Volunteers with all shifts from prefs:</span>
                    <span className="ml-2 font-medium text-green-600 dark:text-green-400">{metrics.volunteersAllFromPrefs}</span>
                  </div>
                  <div>
                    <span className="text-gray-500 dark:text-gray-400">Volunteers with fallback shifts:</span>
                    <span className="ml-2 font-medium text-yellow-600 dark:text-yellow-400">{metrics.volunteersWithFallback}</span>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Hours Distribution */}
          {metrics && (
            <div className="col-span-full md:col-span-2 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg p-5 shadow-sm">
              <h3 className="text-lg font-semibold text-gray-700 dark:text-gray-200 mb-4">Hours Distribution</h3>
              <div className="grid grid-cols-3 gap-4 mb-4">
                <div className="text-center">
                  <div className="text-2xl font-bold text-gray-700 dark:text-gray-300">{metrics.minPoints}</div>
                  <div className="text-sm text-gray-500 dark:text-gray-400">Min Hours</div>
                </div>
                <div className="text-center">
                  <div className="text-2xl font-bold text-blue-600 dark:text-blue-400">{metrics.avgPoints.toFixed(1)}</div>
                  <div className="text-sm text-gray-500 dark:text-gray-400">Avg Hours</div>
                </div>
                <div className="text-center">
                  <div className="text-2xl font-bold text-gray-700 dark:text-gray-300">{metrics.maxPoints}</div>
                  <div className="text-sm text-gray-500 dark:text-gray-400">Max Hours</div>
                </div>
              </div>
              {hasPreAssigned && (
                <div className="pt-3 mb-3 border-t border-gray-100 dark:border-gray-700">
                  <p className="text-xs text-gray-500 dark:text-gray-400 mb-2">
                    Above is what this run assigned. Including hours people had already worked,
                    their <strong>total commitment</strong> runs:
                  </p>
                  <div className="grid grid-cols-3 gap-4">
                    <div className="text-center">
                      <div className="text-xl font-bold text-gray-700 dark:text-gray-300">{metrics.minCommitment}</div>
                      <div className="text-xs text-gray-500 dark:text-gray-400">Min Total</div>
                    </div>
                    <div className="text-center">
                      <div className="text-xl font-bold text-blue-600 dark:text-blue-400">{metrics.avgCommitment.toFixed(1)}</div>
                      <div className="text-xs text-gray-500 dark:text-gray-400">Avg Total</div>
                    </div>
                    <div className="text-center">
                      <div className="text-xl font-bold text-gray-700 dark:text-gray-300">{metrics.maxCommitment}</div>
                      <div className="text-xs text-gray-500 dark:text-gray-400">Max Total</div>
                    </div>
                  </div>
                  <p className="text-xs text-gray-500 dark:text-gray-400 mt-2">
                    Total commitment is what the workload fairness rule bounds - the spread here is
                    the one that should be even, not the assigned hours above.
                  </p>
                </div>
              )}
              <div className="pt-3 border-t border-gray-100 dark:border-gray-700">
                <div className="flex justify-between items-center">
                  <span className="text-sm text-gray-600 dark:text-gray-400">Volunteers meeting minimum target:</span>
                  <span className={`font-medium ${metrics.volunteersMetMinimum === volunteers.length ? 'text-green-600 dark:text-green-400' : 'text-yellow-600 dark:text-yellow-400'}`}>
                    {metrics.volunteersMetMinimum}/{volunteers.length}
                    {metrics.volunteersMetMinimum === volunteers.length && ' ✓'}
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* Overall Satisfaction */}
          {metrics && (
            <div className="col-span-full bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg p-5 shadow-sm">
              <h3 className="text-lg font-semibold text-gray-700 dark:text-gray-200 mb-4">Overall Satisfaction</h3>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                {/* Happiness Score */}
                <div className="text-center">
                  <div className="text-4xl font-bold text-green-600 dark:text-green-400">
                    {Math.round((metrics.overallAvgSatPerShift / 5) * 100)}%
                  </div>
                  <div className="text-sm text-gray-600 dark:text-gray-400 mt-1">Happiness Score</div>
                  <div className="text-xs text-gray-400 dark:text-gray-500 mt-1">
                    100% = everyone got only #1 picks, 0% = no one got any top-5 picks
                  </div>
                </div>

                {/* Top Choice Stats */}
                <div className="text-center border-l border-r border-gray-100 dark:border-gray-700 px-4">
                  <div className="text-4xl font-bold text-blue-600 dark:text-blue-400">
                    {volunteers.length > 0 ? Math.round((rankCounts[0] / volunteers.length) * 100) : 0}%
                  </div>
                  <div className="text-sm text-gray-600 dark:text-gray-400 mt-1">Got Their #1 Choice</div>
                  <div className="text-xs text-gray-400 dark:text-gray-500 mt-1">
                    {rankCounts[0]} of {volunteers.length} volunteers
                  </div>
                </div>

                {/* Top 3 Stats */}
                <div className="text-center">
                  <div className="text-4xl font-bold text-purple-600 dark:text-purple-400">
                    {volunteers.length > 0 ? Math.round((volunteersWithTop3 / volunteers.length) * 100) : 0}%
                  </div>
                  <div className="text-sm text-gray-600 dark:text-gray-400 mt-1">Got a Top-3 Choice</div>
                  <div className="text-xs text-gray-400 dark:text-gray-500 mt-1">
                    {volunteersWithTop3} of {volunteers.length} volunteers
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Preference Distribution Histogram (#001) */}
          {metrics && (
            <div className="col-span-full bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg p-5 shadow-sm">
              <h3 className="text-lg font-semibold text-gray-700 dark:text-gray-200 mb-4">Preference Distribution</h3>
              <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
                Distribution of all {totalAssignments} assignments by preference rank. Higher concentration in #1-#3 indicates better overall match quality.
              </p>
              <div className="space-y-3">
                {[
                  { label: '#1 Choice', value: preferenceHistogram.rank1, color: 'bg-emerald-500' },
                  { label: '#2 Choice', value: preferenceHistogram.rank2, color: 'bg-green-500' },
                  { label: '#3 Choice', value: preferenceHistogram.rank3, color: 'bg-lime-500' },
                  { label: '#4 Choice', value: preferenceHistogram.rank4, color: 'bg-yellow-500' },
                  { label: '#5 Choice', value: preferenceHistogram.rank5, color: 'bg-orange-500' },
                  { label: 'Unranked', value: preferenceHistogram.unranked, color: 'bg-gray-400' },
                ].map((item) => {
                  const pct = totalAssignments > 0 ? (item.value / totalAssignments) * 100 : 0;
                  return (
                    <div key={item.label} className="flex items-center gap-3">
                      <div className="w-24 text-sm font-medium text-gray-600 dark:text-gray-400">{item.label}</div>
                      <div className="flex-1 bg-gray-100 dark:bg-gray-700 rounded-full h-6 overflow-hidden">
                        <div
                          className={`${item.color} h-6 rounded-full flex items-center justify-end pr-2 transition-all duration-500`}
                          style={{ width: `${Math.max(pct, item.value > 0 ? 8 : 0)}%` }}
                        >
                          {pct >= 10 && (
                            <span className="text-xs font-medium text-white">{item.value}</span>
                          )}
                        </div>
                      </div>
                      <div className="w-20 text-right text-sm text-gray-600 dark:text-gray-400">
                        {item.value} ({pct.toFixed(1)}%)
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="mt-4 pt-4 border-t border-gray-100 dark:border-gray-700 grid grid-cols-3 gap-4 text-center">
                <div>
                  <div className="text-2xl font-bold text-green-600 dark:text-green-400">
                    {((preferenceHistogram.rank1 + preferenceHistogram.rank2 + preferenceHistogram.rank3) / totalAssignments * 100).toFixed(1)}%
                  </div>
                  <div className="text-sm text-gray-500 dark:text-gray-400">Top 3 Choices</div>
                </div>
                <div>
                  <div className="text-2xl font-bold text-blue-600 dark:text-blue-400">
                    {(((preferenceHistogram.rank1 + preferenceHistogram.rank2 + preferenceHistogram.rank3 + preferenceHistogram.rank4 + preferenceHistogram.rank5) / totalAssignments) * 100).toFixed(1)}%
                  </div>
                  <div className="text-sm text-gray-500 dark:text-gray-400">From Preferences</div>
                </div>
                <div>
                  <div className="text-2xl font-bold text-gray-600 dark:text-gray-400">
                    {(preferenceHistogram.unranked / totalAssignments * 100).toFixed(1)}%
                  </div>
                  <div className="text-sm text-gray-500 dark:text-gray-400">Fallback</div>
                </div>
              </div>
            </div>
          )}

          {/* Satisfaction Distribution Histogram (#001) */}
          {satisfactionDistribution && (
            <div className="col-span-full bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg p-5 shadow-sm">
              <h3 className="text-lg font-semibold text-gray-700 dark:text-gray-200 mb-4">Volunteer Satisfaction Distribution</h3>
              <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
                How volunteers are distributed by their average satisfaction per shift. Identifies if certain volunteers consistently get worse assignments.
              </p>
              <div className="grid grid-cols-5 gap-2">
                {satisfactionDistribution.map((bucket, idx) => {
                  const maxCount = Math.max(...satisfactionDistribution.map(b => b.count), 1);
                  const heightPct = (bucket.count / maxCount) * 100;
                  const colors = [
                    'bg-emerald-500 hover:bg-emerald-600',
                    'bg-green-500 hover:bg-green-600',
                    'bg-yellow-500 hover:bg-yellow-600',
                    'bg-orange-500 hover:bg-orange-600',
                    'bg-red-500 hover:bg-red-600'
                  ];
                  return (
                    <div key={idx} className="flex flex-col items-center">
                      <div className="h-32 w-full flex items-end justify-center">
                        <div
                          className={`w-full max-w-16 ${colors[idx]} rounded-t transition-all duration-500 cursor-pointer group relative`}
                          style={{ height: `${Math.max(heightPct, bucket.count > 0 ? 10 : 0)}%` }}
                          title={bucket.volunteers.length > 0 ? bucket.volunteers.join(', ') : 'No volunteers'}
                        >
                          <div className="absolute -top-6 left-1/2 -translate-x-1/2 text-sm font-bold text-gray-700 dark:text-gray-300">
                            {bucket.count}
                          </div>
                          {/* Tooltip with volunteer names */}
                          {bucket.volunteers.length > 0 && (
                            <div className="hidden group-hover:block absolute bottom-full left-1/2 -translate-x-1/2 mb-2 p-2 bg-gray-900 text-white text-xs rounded shadow-lg z-10 w-48 max-h-32 overflow-y-auto">
                              <div className="font-semibold mb-1">{bucket.range}</div>
                              {bucket.volunteers.map(v => (
                                <div key={v} className="text-gray-300">{v}</div>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                      <div className="mt-2 text-xs text-gray-600 dark:text-gray-400 text-center leading-tight">
                        {bucket.range.split(' ')[0]}
                      </div>
                      <div className="text-xs text-gray-400 dark:text-gray-500">
                        {bucket.range.match(/\([\d-]+\)/)?.[0]}
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="mt-4 pt-4 border-t border-gray-100 dark:border-gray-700 text-sm text-gray-500 dark:text-gray-400 text-center">
                Hover over bars to see volunteer names. Avg satisfaction: Rank 1 = 5pts, Rank 2 = 4pts, ..., Rank 5 = 1pt per shift.
              </div>
            </div>
          )}

          {/* Warnings Section */}
          {volunteerWarnings.length > 0 && (
            <div className="col-span-full bg-orange-50 dark:bg-orange-900/30 border border-orange-200 dark:border-orange-800 rounded-lg p-5 shadow-sm">
              <h3 className="text-lg font-semibold text-orange-800 dark:text-orange-200 mb-4 flex items-center gap-2">
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                </svg>
                Affected Volunteers ({volunteerWarnings.length})
              </h3>
              <p className="text-sm text-orange-700 dark:text-orange-300 mb-4">
                {solverResult?.autoAdjustments
                  ? 'Every shift could only be staffed by loosening your settings. These people are the ones it affected:'
                  : 'These volunteers have assignments outside the normal constraints due to relaxation:'}
              </p>
              <div className="overflow-x-auto">
                <table className="min-w-full text-sm">
                  <thead>
                    <tr className="border-b border-orange-200 dark:border-orange-700">
                      <th className="px-3 py-2 text-left text-orange-800 dark:text-orange-200">Volunteer</th>
                      <th className="px-3 py-2 text-center text-orange-800 dark:text-orange-200">
                        {hasPreAssigned ? 'Assigned' : 'Hours'}
                      </th>
                      {hasPreAssigned && (
                        <th className="px-3 py-2 text-center text-orange-800 dark:text-orange-200">Total</th>
                      )}
                      <th className="px-3 py-2 text-center text-orange-800 dark:text-orange-200">Shifts</th>
                      <th className="px-3 py-2 text-left text-orange-800 dark:text-orange-200">Issue</th>
                    </tr>
                  </thead>
                  <tbody>
                    {volunteerWarnings.map((w) => (
                      <tr key={w.name} className="border-b border-orange-100 dark:border-orange-800">
                        <td className="px-3 py-2 font-medium text-orange-900 dark:text-orange-100">{w.name}</td>
                        <td className={`px-3 py-2 text-center ${w.belowMinPoints || w.aboveMaxPoints ? 'text-red-600 dark:text-red-400 font-bold' : 'text-orange-700 dark:text-orange-300'}`}>
                          {w.totalPoints}
                          {w.belowMinPoints && <span className="text-xs ml-1">(min: {w.expectedMinPoints})</span>}
                          {w.aboveMaxPoints && <span className="text-xs ml-1">(max: {w.expectedMaxPoints})</span>}
                        </td>
                        {hasPreAssigned && (
                          <td className="px-3 py-2 text-center font-medium text-orange-900 dark:text-orange-100">
                            {w.totalCommitment}
                          </td>
                        )}
                        <td className={`px-3 py-2 text-center ${w.aboveMaxShifts ? 'text-red-600 dark:text-red-400 font-bold' : 'text-orange-700 dark:text-orange-300'}`}>
                          {w.numShifts}
                          {w.aboveMaxShifts && <span className="text-xs ml-1">(max: {w.expectedMaxShifts})</span>}
                        </td>
                        <td className="px-3 py-2 text-orange-700 dark:text-orange-300">
                          {describeWarning(w)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {activeTab === 'shifts' && (
        <div>
          <div className="mb-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 p-4 bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg">
            <div>
              <p className="font-medium text-gray-800 dark:text-gray-200">
                {editing ? 'Editing assignments' : 'Assignments'}
              </p>
              <p className="text-sm text-gray-500 dark:text-gray-400 mt-0.5">
                {editing
                  ? 'Use the arrow beside a name to move or remove them, or "+ Add" to put someone on a shift. Everything else on this page - and every export - follows your changes.'
                  : 'Need to rearrange something before you send this out? Switch on editing.'}
              </p>
            </div>
            <div className="flex items-center gap-2 flex-shrink-0">
              {edited && (
                <button
                  onClick={resetAssignments}
                  className="px-3 py-2 text-sm border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700"
                >
                  Undo all my changes
                </button>
              )}
              <button
                onClick={() => { setEditing(!editing); setAddingTo(null); }}
                className={`px-4 py-2 text-sm font-medium rounded-lg ${
                  editing
                    ? 'bg-blue-600 hover:bg-blue-700 text-white'
                    : 'border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700'
                }`}
              >
                {editing ? 'Done editing' : 'Edit assignments'}
              </button>
            </div>
          </div>

          {/* Everything the current schedule breaks, hand-made or not. Shown
              while editing so a consequence is never discovered at the event. */}
          {editing && scheduleIssues.length > 0 && (
            <div className="mb-4 p-4 bg-amber-50 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-800 rounded-lg">
              <p className="font-medium text-amber-900 dark:text-amber-200 mb-2">
                {scheduleIssues.filter(i => i.severity === 'error').length} problem(s) and{' '}
                {scheduleIssues.filter(i => i.severity === 'warning').length} thing(s) worth knowing
              </p>
              <ul className="text-sm space-y-1 max-h-56 overflow-y-auto">
                {scheduleIssues.map((issue, i) => (
                  <li
                    key={i}
                    className={issue.severity === 'error'
                      ? 'text-red-700 dark:text-red-300'
                      : 'text-amber-800 dark:text-amber-300'}
                  >
                    <span className="font-medium">{issue.category}:</span> {issue.message}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {editing && scheduleIssues.length === 0 && (
            <div className="mb-4 p-4 bg-green-50 dark:bg-green-900/30 border border-green-200 dark:border-green-800 rounded-lg">
              <p className="text-green-800 dark:text-green-200 text-sm">
                This schedule breaks none of your rules - every shift staffed, nobody double-booked,
                everyone inside their hours.
              </p>
            </div>
          )}

          <div className="overflow-x-auto">
          <table className="min-w-full border border-gray-200 dark:border-gray-700 text-sm">
            <thead className="bg-gray-50 dark:bg-gray-700">
              <tr>
                <th className="px-3 py-2 text-left border-b border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-300">Shift ID</th>
                <th className="px-3 py-2 text-left border-b border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-300">Role</th>
                {hasBlocks && (
                  <th className="px-3 py-2 text-left border-b border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-300">Block</th>
                )}
                <th className="px-3 py-2 text-center border-b border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-300">Capacity</th>
                <th className="px-3 py-2 text-center border-b border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-300">Filled</th>
                <th className="px-3 py-2 text-center border-b border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-300">Hours</th>
                <th className="px-3 py-2 text-left border-b border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-300">Assigned Volunteers</th>
              </tr>
            </thead>
            <tbody className="bg-white dark:bg-gray-800">
              {shiftAssignments.map((s) => (
                <tr key={s.shiftId} className={`hover:bg-gray-50 dark:hover:bg-gray-700 ${
                  s.volunteers.length < s.capacity ? 'bg-yellow-50 dark:bg-yellow-900/20' : ''
                }`}>
                  <td className="px-3 py-2 border-b border-gray-200 dark:border-gray-700 font-mono text-gray-800 dark:text-gray-200">{s.shiftId}</td>
                  <td className="px-3 py-2 border-b border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-300">{s.role}</td>
                  {hasBlocks && (
                    <td className="px-3 py-2 border-b border-gray-200 dark:border-gray-700">
                      {s.block
                        ? <span className="px-2 py-0.5 rounded text-xs bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300">{s.block}</span>
                        : <span className="text-gray-300 dark:text-gray-600">-</span>}
                    </td>
                  )}
                  <td className="px-3 py-2 border-b border-gray-200 dark:border-gray-700 text-center text-gray-700 dark:text-gray-300">{s.capacity}</td>
                  <td className="px-3 py-2 border-b border-gray-200 dark:border-gray-700 text-center">
                    <span className={
                      s.volunteers.length < s.capacity
                        ? 'text-yellow-600 dark:text-yellow-400 font-bold'
                        : s.volunteers.length > s.capacity
                          ? 'text-red-600 dark:text-red-400 font-bold'
                          : 'text-green-600 dark:text-green-400'
                    }>
                      {s.volunteers.length}
                    </span>
                  </td>
                  <td className="px-3 py-2 border-b border-gray-200 dark:border-gray-700 text-center text-gray-700 dark:text-gray-300">{s.points}</td>
                  <td className="px-3 py-2 border-b border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-300">
                    {!editing ? (
                      s.volunteers.join(', ')
                    ) : (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {s.volunteers.map((name) => (
                          <span
                            key={name}
                            className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded bg-blue-50 dark:bg-blue-900/40 border border-blue-200 dark:border-blue-700 text-blue-900 dark:text-blue-200"
                          >
                            {name}
                            <select
                              aria-label={`Move ${name} off ${s.shiftId}`}
                              value=""
                              onChange={(e) => {
                                const target = e.target.value;
                                if (!target) return;
                                if (target === '__remove') removeAssignment(name, s.shiftId);
                                else moveAssignment(name, s.shiftId, target);
                              }}
                              className="bg-transparent text-xs cursor-pointer border-0 focus:ring-0 text-blue-700 dark:text-blue-300"
                              title="Move or remove"
                            >
                              <option value="">&#9662;</option>
                              <option value="__remove">Remove from this shift</option>
                              {shifts
                                .filter(other => other.id !== s.shiftId)
                                .map(other => (
                                  <option key={other.id} value={other.id}>
                                    Move to {other.id} - {other.role}
                                  </option>
                                ))}
                            </select>
                          </span>
                        ))}

                        {addingTo === s.shiftId ? (
                          <select
                            autoFocus
                            aria-label={`Add someone to ${s.shiftId}`}
                            value=""
                            onChange={(e) => {
                              if (e.target.value) addAssignment(e.target.value, s.shiftId);
                              setAddingTo(null);
                            }}
                            onBlur={() => setAddingTo(null)}
                            className="text-xs px-2 py-1 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-800 dark:text-gray-200"
                          >
                            <option value="">Choose a volunteer...</option>
                            {volunteers
                              .filter(v => !s.volunteers.includes(v.name))
                              .map(v => <option key={v.name} value={v.name}>{v.name}</option>)}
                          </select>
                        ) : (
                          <button
                            onClick={() => setAddingTo(s.shiftId)}
                            className="px-2 py-0.5 rounded border border-dashed border-gray-400 dark:border-gray-500 text-gray-500 dark:text-gray-400 hover:border-blue-500 hover:text-blue-600 dark:hover:text-blue-400 text-xs"
                          >
                            + Add
                          </button>
                        )}
                      </div>
                    )}
                    {issuesByShift.has(s.shiftId) && (
                      <div className="mt-1 text-xs text-red-600 dark:text-red-400">
                        {issuesByShift.get(s.shiftId)!.map((i, idx) => (
                          <div key={idx}>{i.message}</div>
                        ))}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </div>
      )}

      {activeTab === 'roster' && (
        <div className="overflow-x-auto">
          <table className="min-w-full border border-gray-200 dark:border-gray-700 text-sm">
            <thead className="bg-gray-50 dark:bg-gray-700">
              <tr>
                <th className="px-3 py-2 text-left border-b border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-300">Volunteer</th>
                {hasPreAssigned && (
                  <>
                    <th className="px-3 py-2 text-center border-b border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-300" title="Hours from shifts assigned in this run">Assigned Hours</th>
                    <th className="px-3 py-2 text-center border-b border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-300" title="Hours already worked outside this tool">Pre-Assigned</th>
                  </>
                )}
                <th className="px-3 py-2 text-center border-b border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-300" title="Assigned plus pre-assigned - their whole commitment">Total Hours</th>
                <th className="px-3 py-2 text-center border-b border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-300"># Shifts</th>
                <th className="px-3 py-2 text-center border-b border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-300">Rank Hits (1-5)</th>
                <th className="px-3 py-2 text-left border-b border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-300">Assigned Shifts</th>
              </tr>
            </thead>
            <tbody className="bg-white dark:bg-gray-800">
              {volunteerRosters.map((r) => {
                const warning = getWarningFor(r.name);
                const hasWarning = !!warning;
                return (
                <tr key={r.name} className={`hover:bg-gray-50 dark:hover:bg-gray-700 ${hasWarning ? 'bg-orange-50 dark:bg-orange-900/20' : ''}`}>
                  <td className="px-3 py-2 border-b border-gray-200 dark:border-gray-700 font-medium text-gray-800 dark:text-gray-200">
                    {hasWarning && (
                      <span className="inline-block w-2 h-2 rounded-full bg-orange-500 mr-2" title="Assignment falls outside your original settings - see Affected Volunteers" />
                    )}
                    {r.name}
                  </td>
                  {hasPreAssigned && (
                    <>
                      <td className={`px-3 py-2 border-b border-gray-200 dark:border-gray-700 text-center ${warning?.belowMinPoints || warning?.aboveMaxPoints ? 'text-red-600 dark:text-red-400 font-bold' : 'text-gray-700 dark:text-gray-300'}`}>
                        {r.totalPoints}
                        {warning?.belowMinPoints && (
                          <span className="text-xs text-red-500 dark:text-red-400 ml-1">(min: {warning.expectedMinPoints})</span>
                        )}
                        {warning?.aboveMaxPoints && (
                          <span className="text-xs text-red-500 dark:text-red-400 ml-1">(max: {warning.expectedMaxPoints})</span>
                        )}
                      </td>
                      <td className="px-3 py-2 border-b border-gray-200 dark:border-gray-700 text-center text-gray-500 dark:text-gray-400">
                        {r.preAssignedPoints > 0 ? `+${r.preAssignedPoints}` : '-'}
                      </td>
                    </>
                  )}
                  <td className={`px-3 py-2 border-b border-gray-200 dark:border-gray-700 text-center font-medium ${!hasPreAssigned && (warning?.belowMinPoints || warning?.aboveMaxPoints) ? 'text-red-600 dark:text-red-400 font-bold' : 'text-gray-800 dark:text-gray-200'}`}>
                    {r.totalCommitment}
                    {!hasPreAssigned && warning?.belowMinPoints && (
                      <span className="text-xs text-red-500 dark:text-red-400 ml-1">(min: {warning.expectedMinPoints})</span>
                    )}
                    {!hasPreAssigned && warning?.aboveMaxPoints && (
                      <span className="text-xs text-red-500 dark:text-red-400 ml-1">(max: {warning.expectedMaxPoints})</span>
                    )}
                  </td>
                  <td className={`px-3 py-2 border-b border-gray-200 dark:border-gray-700 text-center ${warning?.aboveMaxShifts ? 'text-red-600 dark:text-red-400 font-bold' : 'text-gray-700 dark:text-gray-300'}`}>
                    {r.shifts.length}
                    {warning?.aboveMaxShifts && (
                      <span className="text-xs text-red-500 dark:text-red-400 ml-1">(max: {warning.expectedMaxShifts})</span>
                    )}
                  </td>
                  <td className="px-3 py-2 border-b border-gray-200 dark:border-gray-700 text-center font-mono text-xs text-gray-700 dark:text-gray-300">
                    {r.rankHits.join(' / ')}
                  </td>
                  <td className="px-3 py-2 border-b border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-400 font-mono text-xs">
                    {r.shifts.join(', ')}
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {activeTab === 'audit' && (
        <div className="overflow-x-auto">
          {/* Legend */}
          <div className="mb-4 p-3 bg-gray-50 dark:bg-gray-700 rounded-lg text-sm text-gray-600 dark:text-gray-300">
            <strong>Satisfaction Score:</strong> Sum of (6 - rank) for each shift from preferences. Rank 1 = 5pts, Rank 2 = 4pts, ..., Rank 5 = 1pt. Unranked = 0pts.
            <span className="ml-4"><strong>Avg/Shift:</strong> Satisfaction ÷ Number of shifts (higher = better quality assignments).</span>
          </div>
          <table className="min-w-full border border-gray-200 dark:border-gray-700 text-sm">
            <thead className="bg-gray-50 dark:bg-gray-700">
              <tr>
                <th className="px-3 py-2 text-left border-b border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-300">Volunteer</th>
                {hasPreAssigned && (
                  <>
                    <th className="px-3 py-2 text-center border-b border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-300" title="Hours from shifts assigned in this run">Assigned</th>
                    <th className="px-3 py-2 text-center border-b border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-300" title="Hours already worked outside this tool">Pre-Assigned</th>
                  </>
                )}
                <th className="px-3 py-2 text-center border-b border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-300" title="Assigned plus pre-assigned - their whole commitment">Total Hours</th>
                <th className="px-3 py-2 text-center border-b border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-300"># Shifts</th>
                <th className="px-3 py-2 text-center border-b border-gray-200 dark:border-gray-600 bg-indigo-50 dark:bg-indigo-900/30 border-l border-indigo-200 dark:border-indigo-700 text-gray-700 dark:text-gray-300" title="Total satisfaction score">Satisfaction</th>
                <th className="px-3 py-2 text-center border-b border-gray-200 dark:border-gray-600 bg-indigo-50 dark:bg-indigo-900/30 text-gray-700 dark:text-gray-300" title="Average satisfaction per shift">Avg/Shift</th>
                <th className="px-3 py-2 text-center border-b border-gray-200 dark:border-gray-600 bg-indigo-50 dark:bg-indigo-900/30 border-r border-indigo-200 dark:border-indigo-700 text-gray-700 dark:text-gray-300" title="Percentage of shifts from preferences">% From Prefs</th>
                <th className="px-3 py-2 text-center border-b border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-300">#1</th>
                <th className="px-3 py-2 text-center border-b border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-300">#2</th>
                <th className="px-3 py-2 text-center border-b border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-300">#3</th>
                <th className="px-3 py-2 text-center border-b border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-300">#4</th>
                <th className="px-3 py-2 text-center border-b border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-300">#5</th>
                <th className="px-3 py-2 text-left border-b border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-300">Shifts</th>
              </tr>
            </thead>
            <tbody className="bg-white dark:bg-gray-800">
              {auditData.map((a) => {
                const warning = getWarningFor(a.volunteer);
                const hasWarning = !!warning;
                const volMetrics = metrics?.volunteerMetrics.get(a.volunteer);
                // A blank form scores zero on every shift. Printing that as a
                // number reads as a terrible outcome; it is simply not a
                // measurement that applies to them.
                const ranked = volByName.get(a.volunteer)
                  ? hasSubmittedPreferences(volByName.get(a.volunteer)!)
                  : true;
                return (
                <tr key={a.volunteer} className={`hover:bg-gray-50 dark:hover:bg-gray-700 ${hasWarning ? 'bg-orange-50 dark:bg-orange-900/20' : ''}`}>
                  <td className="px-3 py-2 border-b border-gray-200 dark:border-gray-700 font-medium text-gray-800 dark:text-gray-200">
                    {hasWarning && (
                      <span className="inline-block w-2 h-2 rounded-full bg-orange-500 mr-2" title="Assignment falls outside your original settings - see Affected Volunteers" />
                    )}
                    {a.volunteer}
                  </td>
                  {hasPreAssigned && (
                    <>
                      <td className={`px-3 py-2 border-b border-gray-200 dark:border-gray-700 text-center ${warning?.belowMinPoints || warning?.aboveMaxPoints ? 'text-red-600 dark:text-red-400 font-bold' : 'text-gray-700 dark:text-gray-300'}`}>
                        {a.totalPoints}
                      </td>
                      <td className="px-3 py-2 border-b border-gray-200 dark:border-gray-700 text-center text-gray-500 dark:text-gray-400">
                        {a.preAssignedPoints > 0 ? `+${a.preAssignedPoints}` : '-'}
                      </td>
                    </>
                  )}
                  <td className={`px-3 py-2 border-b border-gray-200 dark:border-gray-700 text-center font-medium ${!hasPreAssigned && (warning?.belowMinPoints || warning?.aboveMaxPoints) ? 'text-red-600 dark:text-red-400 font-bold' : 'text-gray-800 dark:text-gray-200'}`}>
                    {a.totalCommitment}
                  </td>
                  <td className={`px-3 py-2 border-b border-gray-200 dark:border-gray-700 text-center ${warning?.aboveMaxShifts ? 'text-red-600 dark:text-red-400 font-bold' : 'text-gray-700 dark:text-gray-300'}`}>
                    {a.numShifts}
                  </td>
                  {/* Fairness metrics columns */}
                  <td className="px-3 py-2 border-b border-gray-200 dark:border-gray-700 text-center bg-indigo-50/50 dark:bg-indigo-900/20 border-l border-indigo-100 dark:border-indigo-800 font-medium text-gray-800 dark:text-gray-200">
                    {!ranked
                      ? <span className="text-gray-400 dark:text-gray-500" title="No preferences submitted">n/a</span>
                      : volMetrics?.satisfaction ?? '-'}
                  </td>
                  <td className={`px-3 py-2 border-b border-gray-200 dark:border-gray-700 text-center bg-indigo-50/50 dark:bg-indigo-900/20 font-medium ${
                    !ranked ? 'text-gray-400 dark:text-gray-500' :
                    volMetrics && volMetrics.avgSatisfaction >= 3 ? 'text-green-600 dark:text-green-400' :
                    volMetrics && volMetrics.avgSatisfaction >= 2 ? 'text-blue-600 dark:text-blue-400' :
                    volMetrics && volMetrics.avgSatisfaction >= 1 ? 'text-yellow-600 dark:text-yellow-400' : 'text-red-600 dark:text-red-400'
                  }`}>
                    {!ranked ? 'n/a' : volMetrics?.avgSatisfaction.toFixed(2) ?? '-'}
                  </td>
                  <td className={`px-3 py-2 border-b border-gray-200 dark:border-gray-700 text-center bg-indigo-50/50 dark:bg-indigo-900/20 border-r border-indigo-100 dark:border-indigo-800 ${
                    !ranked ? 'text-gray-400 dark:text-gray-500' :
                    volMetrics && volMetrics.pctFromPrefs === 100 ? 'text-green-600 dark:text-green-400' :
                    volMetrics && volMetrics.pctFromPrefs >= 75 ? 'text-blue-600 dark:text-blue-400' :
                    volMetrics && volMetrics.pctFromPrefs >= 50 ? 'text-yellow-600 dark:text-yellow-400' : 'text-red-600 dark:text-red-400'
                  }`}>
                    {!ranked ? 'n/a' : volMetrics ? `${volMetrics.pctFromPrefs.toFixed(0)}%` : '-'}
                  </td>
                  <td className="px-3 py-2 border-b border-gray-200 dark:border-gray-700 text-center text-gray-700 dark:text-gray-300">{a.rankHits[1] || 0}</td>
                  <td className="px-3 py-2 border-b border-gray-200 dark:border-gray-700 text-center text-gray-700 dark:text-gray-300">{a.rankHits[2] || 0}</td>
                  <td className="px-3 py-2 border-b border-gray-200 dark:border-gray-700 text-center text-gray-700 dark:text-gray-300">{a.rankHits[3] || 0}</td>
                  <td className="px-3 py-2 border-b border-gray-200 dark:border-gray-700 text-center text-gray-700 dark:text-gray-300">{a.rankHits[4] || 0}</td>
                  <td className="px-3 py-2 border-b border-gray-200 dark:border-gray-700 text-center text-gray-700 dark:text-gray-300">{a.rankHits[5] || 0}</td>
                  <td className="px-3 py-2 border-b border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-400 font-mono text-xs">
                    {a.assignedShifts.join('; ')}
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
