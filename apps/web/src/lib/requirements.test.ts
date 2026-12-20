import { describe, expect, it } from 'vitest';
import {
  approvalHeadsUp, changedFields, emptyDraft, monthLabel, monthStart, shiftMonth, submissionProblems, toPayload, todayIST,
} from './requirements';

const ready = () => ({
  ...emptyDraft('owner-1'), brandId: 'b1', title: 'Diwali push', objective: 'Sales', brief: 'Three ideas',
  dueDate: '2027-01-20', lines: { video: '10', static: '5' },
});

describe('submissionProblems', () => {
  it('accepts a complete draft', () => {
    expect(submissionProblems(ready(), '2027-01-01')).toEqual([]);
  });
  it('lists everything that is missing', () => {
    expect(submissionProblems(emptyDraft(), '2027-01-01')).toEqual([
      'Choose a brand.', 'Add a title.', 'Add the objective.', 'Add the brief.', 'Set a due date.',
      'Enter a quantity for at least one format.', 'Choose an accountable owner.',
    ]);
  });
  it('rejects a past due date and a non-whole quantity', () => {
    expect(submissionProblems({ ...ready(), dueDate: '2026-12-31' }, '2027-01-01')).toEqual(['The due date is in the past.']);
    expect(submissionProblems({ ...ready(), lines: { video: '2.5', static: '' } }, '2027-01-01')).toEqual([
      'Enter a quantity for at least one format.',
    ]);
  });
});

describe('approvalHeadsUp', () => {
  it('warns about a missing offer and product', () => {
    expect(approvalHeadsUp(ready())).toHaveLength(2);
    expect(approvalHeadsUp({ ...ready(), offerId: 'o', productIds: ['p'] })).toEqual([]);
  });
});

describe('toPayload', () => {
  it('drops empty formats and blanks', () => {
    const p = toPayload({ ...ready(), lines: { video: '3', static: '' }, campaign: '  ', budget: '' });
    expect(p).toMatchObject({ campaign: null, budget: null, lines: [{ format: 'video', quantity: 3 }] });
  });
});

describe('months', () => {
  it('normalises to the first of the month and shifts across years', () => {
    expect(monthStart('2027-03-17')).toBe('2027-03-01');
    expect(shiftMonth('2027-01-01', -1)).toBe('2026-12-01');
    expect(shiftMonth('2026-12-01', 1)).toBe('2027-01-01');
    expect(shiftMonth('2027-03-01', 14)).toBe('2028-05-01');
    expect(monthLabel('2027-02-01')).toBe('Feb 2027');
  });
  it('works out today in India time, even when UTC is still the previous day', () => {
    expect(todayIST(new Date('2026-12-19T20:00:00Z'))).toBe('2026-12-20');
    expect(todayIST(new Date('2026-12-19T10:00:00Z'))).toBe('2026-12-19');
  });
});

describe('changedFields', () => {
  const current = { due_date: '2027-01-20', priority: 'normal', objective: 'Sales', brief: 'Three ideas', lines: { video: 10, static: 5 } as const };
  const same = { dueDate: '2027-01-20', priority: 'normal', objective: 'Sales', brief: 'Three ideas', lines: { video: '10', static: '5' } };
  it('sends nothing when nothing changed', () => {
    expect(changedFields({ ...current, lines: { ...current.lines } }, same)).toEqual({});
  });
  it('sends only what differs', () => {
    expect(changedFields({ ...current, lines: { ...current.lines } }, { ...same, dueDate: '2027-02-01', lines: { video: '12', static: '5' } }))
      .toEqual({ due_date: '2027-02-01', lines: [{ format: 'video', quantity: 12 }] });
  });
});
