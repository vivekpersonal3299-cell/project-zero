import { describe, expect, it } from 'vitest';
import { boardColumns, filtersToJson, overdueLabel, progressPercent, reassignProblem, type TaskFact } from './tasks';

const task = (status: string): TaskFact => ({ id: status, status } as TaskFact);

describe('filtersToJson', () => {
  it('keeps only filters that are set', () => {
    expect(filtersToJson({ brand: 'b1', department: '', mine: false, overdue: true, status: [] })).toEqual({ brand: 'b1', overdue: true });
  });
});

describe('boardColumns', () => {
  it('puts each task in its status column and keeps empty columns', () => {
    const cols = boardColumns([task('ready'), task('blocked'), task('ready')]);
    expect(cols.find((c) => c.status === 'ready')!.tasks).toHaveLength(2);
    expect(cols.find((c) => c.status === 'blocked')!.tasks).toHaveLength(1);
    expect(cols.find((c) => c.status === 'completed')!.tasks).toHaveLength(0);
  });
});

describe('reassignProblem', () => {
  const cur = { owner_id: 'a', due_date: '2026-12-30' };
  it('needs a reason', () => expect(reassignProblem({ newOwner: 'b', newDue: '', reason: '  ' }, cur, '2026-12-21')).toContain('Give a reason for the change.'));
  it('needs an owner or a date', () => expect(reassignProblem({ newOwner: '', newDue: '', reason: 'x' }, cur, '2026-12-21')[0]).toMatch(/new owner or a new due date/));
  it('rejects a no-op and a past date', () => {
    expect(reassignProblem({ newOwner: 'a', newDue: '', reason: 'x' }, cur, '2026-12-21')).toContain('Nothing would change.');
    expect(reassignProblem({ newOwner: '', newDue: '2026-12-01', reason: 'x' }, cur, '2026-12-21')).toContain('The new due date cannot be in the past.');
  });
  it('accepts a real change', () => expect(reassignProblem({ newOwner: 'b', newDue: '2027-01-02', reason: 'Leave' }, cur, '2026-12-21')).toEqual([]));
});

describe('progress and labels', () => {
  it('caps and guards the progress bar', () => {
    expect(progressPercent(5, 10)).toBe(50);
    expect(progressPercent(15, 10)).toBe(100);
    expect(progressPercent(3, 0)).toBe(0);
  });
  it('words lateness', () => {
    expect(overdueLabel(1)).toBe('1 day late');
    expect(overdueLabel(4)).toBe('4 days late');
    expect(overdueLabel(null)).toBe('');
  });
});
