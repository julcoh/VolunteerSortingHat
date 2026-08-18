import { describe, it, expect } from 'vitest';
import { validateSchedule, sameAssignments } from '../scheduleValidation';
import { makeShift, makeVolunteer, makeSettings } from '../solver/testFixtures';
import type { Assignment } from '../../types';

/**
 * Hand edits on the results page can break anything the optimizer guaranteed.
 * That is allowed - the person editing usually knows something the sheet does
 * not - but nothing may break silently. These pin what gets reported.
 */

const shifts = [
  makeShift('1', '2026-08-01', 8, 12, { capacity: 2, points: 2 }),
  makeShift('2', '2026-08-01', 10, 14, { capacity: 1, points: 2 }),  // overlaps 1
  makeShift('3', '2026-08-02', 8, 12, { capacity: 1, points: 2 })
];

const volunteers = [
  makeVolunteer('Ana', { '1': 1, '3': 2 }),
  makeVolunteer('Ben', { '2': 1, '3': 2 }),
  makeVolunteer('Cleo', { '1': 1 })
];

const settings = makeSettings({ minPoints: 2, maxOver: 2, maxShifts: 3, guaranteeLevel: 0 });

function run(assignments: Assignment[], overrides = {}) {
  return validateSchedule({
    shifts,
    volunteers,
    settings: { ...settings, ...overrides },
    assignments
  });
}

const a = (volunteerName: string, shiftId: string): Assignment => ({ volunteerName, shiftId });

describe('validateSchedule', () => {
  it('passes a schedule that satisfies everything', () => {
    const issues = run([a('Ana', '1'), a('Cleo', '1'), a('Ben', '2'), a('Ana', '3')]);
    expect(issues).toEqual([]);
  });

  it('reports a shift left short', () => {
    const issues = run([a('Ana', '1'), a('Ben', '2'), a('Cleo', '3')]);
    const short = issues.find(i => i.category === 'Understaffed shift');
    expect(short?.severity).toBe('error');
    expect(short?.message).toMatch(/1 of 2/);
    expect(short?.shiftId).toBe('1');
  });

  it('reports a shift with more people than slots', () => {
    const issues = run([a('Ana', '1'), a('Cleo', '1'), a('Ben', '1'), a('Ben', '2'), a('Ana', '3')]);
    const over = issues.find(i => i.category === 'Overstaffed shift');
    expect(over?.severity).toBe('error');
    expect(over?.message).toMatch(/3 people in 2/);
  });

  it('catches somebody put on two shifts at once', () => {
    const issues = run([a('Ana', '1'), a('Cleo', '1'), a('Ana', '2'), a('Ben', '3')]);
    const clash = issues.find(i => i.category === 'Double-booked');
    expect(clash?.severity).toBe('error');
    expect(clash?.volunteer).toBe('Ana');
    expect(clash?.message).toMatch(/at the same time/);
  });

  it('catches the same person listed twice on one shift', () => {
    const issues = run([a('Ana', '1'), a('Ana', '1'), a('Ben', '2'), a('Cleo', '3')]);
    expect(issues.find(i => i.category === 'Duplicate assignment')?.volunteer).toBe('Ana');
  });

  it('reports somebody left with nothing', () => {
    const issues = run([a('Ana', '1'), a('Ben', '1'), a('Ben', '2'), a('Ana', '3')]);
    const none = issues.find(i => i.category === 'No shifts');
    expect(none?.volunteer).toBe('Cleo');
    expect(none?.severity).toBe('error');
  });

  it('warns when an edit pushes someone outside their hours', () => {
    // Ana on 1, 2 and 3 would be 6 hours against a 2-4 band (and double-booked).
    const issues = run([a('Ana', '1'), a('Cleo', '1'), a('Ana', '2'), a('Ana', '3'), a('Ben', '3')]);
    const over = issues.find(i => i.category === 'Above maximum hours' && i.volunteer === 'Ana');
    expect(over?.severity).toBe('warning');
    expect(over?.message).toMatch(/6 hours/);
  });

  it('measures the hours band against pre-assigned hours', () => {
    const withCredit = [
      makeVolunteer('Ana', { '1': 1 }),
      makeVolunteer('Ben', { '2': 1 }),
      makeVolunteer('Cleo', { '1': 1 }, 2)  // 2 hours already worked
    ];
    const issues = validateSchedule({
      shifts,
      volunteers: withCredit,
      settings: { ...settings, minPoints: 4, maxOver: 0 },
      assignments: [a('Ana', '1'), a('Cleo', '1'), a('Ben', '2'), a('Ana', '3')]
    });
    // Cleo's band is 2-2 because of the credit, and she has exactly 2.
    expect(issues.some(i => i.volunteer === 'Cleo' && i.category.includes('hours'))).toBe(false);
    // Ana has 4 assigned against a 4-4 band - fine too.
    expect(issues.some(i => i.volunteer === 'Ana' && i.category.includes('hours'))).toBe(false);
  });

  it('warns when an edit takes away someone\'s guaranteed preference', () => {
    // Cleo only ranked shift 1; moving her off it loses the guarantee.
    const issues = run(
      [a('Ana', '1'), a('Ben', '1'), a('Ben', '2'), a('Cleo', '3')],
      { guaranteeLevel: 2 }
    );
    const lost = issues.find(i => i.category === 'Lost their preference guarantee');
    expect(lost?.volunteer).toBe('Cleo');
    expect(lost?.severity).toBe('warning');
  });

  it('does not hold the guarantee against someone who ranked nothing', () => {
    const withBlank = [...volunteers.slice(0, 2), makeVolunteer('Dev', {})];
    const issues = validateSchedule({
      shifts,
      volunteers: withBlank,
      settings: { ...settings, guaranteeLevel: 2 },
      assignments: [a('Ana', '1'), a('Dev', '1'), a('Ben', '2'), a('Ana', '3')]
    });
    expect(issues.some(i => i.category === 'Lost their preference guarantee')).toBe(false);
  });

  it('warns when an edit drops someone out of a full-camp block', () => {
    const blockShifts = [
      makeShift('b1', '2026-08-01', 8, 9, { block: 'Cleanup', capacity: 3, points: 1 }),
      makeShift('k1', '2026-08-02', 8, 10, { capacity: 3, points: 2 })
    ];
    const three = [
      makeVolunteer('Ana', { k1: 1 }),
      makeVolunteer('Ben', { k1: 1 }),
      makeVolunteer('Cleo', { k1: 1 })
    ];
    const issues = validateSchedule({
      shifts: blockShifts,
      volunteers: three,
      settings: makeSettings({ minPoints: 2, maxOver: 2, maxShifts: 3, guaranteeLevel: 0 }),
      // Ana takes two block slots, Cleo none - the block is still full.
      assignments: [
        a('Ana', 'b1'), a('Ben', 'b1'), a('Ana', 'b1'),
        a('Ana', 'k1'), a('Ben', 'k1'), a('Cleo', 'k1')
      ]
    });
    const missing = issues.find(i => i.category === 'Missing a full-camp block');
    expect(missing?.volunteer).toBe('Cleo');
  });

  it('reports an assignment naming a shift or person that does not exist', () => {
    const issues = run([
      a('Ana', '1'), a('Cleo', '1'), a('Ben', '2'), a('Ana', '3'), a('Nobody', '99')
    ]);
    expect(issues.some(i => i.category === 'Unknown shift')).toBe(true);
    expect(issues.some(i => i.category === 'Unknown volunteer')).toBe(true);
  });
});

describe('sameAssignments', () => {
  it('ignores ordering', () => {
    expect(sameAssignments(
      [a('Ana', '1'), a('Ben', '2')],
      [a('Ben', '2'), a('Ana', '1')]
    )).toBe(true);
  });

  it('spots an actual difference', () => {
    expect(sameAssignments([a('Ana', '1')], [a('Ana', '2')])).toBe(false);
    expect(sameAssignments([a('Ana', '1')], [a('Ana', '1'), a('Ben', '1')])).toBe(false);
  });
});
