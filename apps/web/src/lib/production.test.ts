import { describe, expect, it } from 'vitest';
import {
  bookingActions, captureProblem, emptyCapture, expenseNote, formatInr, formatWindow, isoToIstInput, istInputToIso,
  needsDecision, parseAmount, readyBlockers, toCaptureItem, willHandOver,
} from './production';
import type { ChecklistItemRow, ShootCreativeRow } from './types';

const item = (label: string, mandatory: boolean, done: boolean): ChecklistItemRow =>
  ({ id: label, shoot_id: 's', code: label, label, mandatory, done, note: null });
const creative = (status: ShootCreativeRow['status']): ShootCreativeRow => ({
  id: 'x', shoot_id: 's', creative_id: 'c', brand_id: 'b', status, captured_takes: null, usable_takes: null,
  footage_url: null, missing_shots: null, notes: null, reshoot_of_id: null, reshoot_reason: null,
});

describe('India time handling', () => {
  it('converts a typed India time to the instant the server stores, and back', () => {
    expect(istInputToIso('2026-12-24T10:30')).toBe('2026-12-24T05:00:00.000Z');
    expect(isoToIstInput('2026-12-24T05:00:00.000Z')).toBe('2026-12-24T10:30');
    expect(isoToIstInput(istInputToIso('2026-01-01T00:15'))).toBe('2026-01-01T00:15');
    expect(istInputToIso('')).toBe('');
    expect(istInputToIso('tomorrow')).toBe('');
  });

  it('shows a window in India time, on one line when it is the same day', () => {
    expect(formatWindow('2026-12-24T05:00:00.000Z', '2026-12-24T11:00:00.000Z')).toBe('24 Dec 2026, 10:30–16:30');
    expect(formatWindow('2026-12-24T17:00:00.000Z', '2026-12-25T04:00:00.000Z')).toMatch(/24 Dec 2026 22:30 – 25 Dec 2026 09:30/);
  });

  it('shows rupees the Indian way', () => {
    expect(formatInr(1250000)).toContain('12,50,000');
    expect(formatInr(null)).toBe('—');
  });
});

describe('readyBlockers', () => {
  it('names the open mandatory checks and a missing creative, and ignores optional checks', () => {
    const items = [item('Products ready', true, true), item('Budget approved', true, false), item('Props ready', false, false)];
    expect(readyBlockers({ status: 'planned' }, items, [creative('planned')])).toEqual(['Open checks: Budget approved.']);
    expect(readyBlockers({ status: 'planned' }, items, [])).toEqual(['Link at least one creative.', 'Open checks: Budget approved.']);
    expect(readyBlockers({ status: 'planned' }, [item('A', true, true)], [creative('planned')])).toEqual([]);
  });
  it('a removed creative does not count, and only a planned shoot has blockers', () => {
    expect(readyBlockers({ status: 'planned' }, [], [creative('removed')])).toEqual(['Link at least one creative.']);
    expect(readyBlockers({ status: 'ready' }, [item('X', true, false)], [])).toEqual([]);
  });
});

describe('capture entries', () => {
  const entry = (over: Partial<ReturnType<typeof emptyCapture>>) => ({ ...emptyCapture(), ...over });
  it('usable takes need a link, cannot exceed captured, and must be whole numbers', () => {
    expect(captureProblem(entry({}))).toBeNull(); // nothing shot is a valid entry
    expect(captureProblem(entry({ captured: '6', usable: '4', url: 'https://drive.example.test/a' }))).toBeNull();
    expect(captureProblem(entry({ captured: '2', usable: '3', url: 'https://x.test' }))).toMatch(/more than captured/);
    expect(captureProblem(entry({ captured: '6', usable: '4' }))).toMatch(/footage link/);
    expect(captureProblem(entry({ captured: '6', usable: '4', url: 'drive/a' }))).toMatch(/footage link/);
    expect(captureProblem(entry({ captured: '1.5' }))).toMatch(/whole numbers/);
    expect(captureProblem(entry({ captured: '-1' }))).toMatch(/whole numbers/);
  });

  it('shows who will be handed to editing: usable takes and a link and no reshoot', () => {
    expect(willHandOver(entry({ captured: '6', usable: '4', url: 'https://x.test' }))).toBe(true);
    expect(willHandOver(entry({ captured: '6', usable: '0', url: 'https://x.test' }))).toBe(false);
    expect(willHandOver(entry({ captured: '6', usable: '4' }))).toBe(false);
    expect(willHandOver(entry({ captured: '6', usable: '4', url: 'https://x.test', reshoot: 'Out of focus' }))).toBe(false);
  });

  it('builds the payload with empty text as null', () => {
    expect(toCaptureItem('c1', entry({ captured: '6', usable: '4', url: ' https://x.test ', missing: ' ' }))).toEqual({
      creative_id: 'c1', captured_takes: 6, usable_takes: 4, footage_url: 'https://x.test', missing_shots: null, reshoot_reason: null });
    expect(toCaptureItem('c2', entry({}))).toMatchObject({ captured_takes: 0, usable_takes: 0, footage_url: null });
  });
});

describe('bookingActions', () => {
  it('the talent team confirms and replaces; producers can hold, cancel and check in but not confirm', () => {
    expect(bookingActions('hold', ['talent_manager'])).toEqual(['confirm', 'replace', 'cancel']);
    expect(bookingActions('hold', ['producer'])).toEqual(['cancel']);
    expect(bookingActions('confirmed', ['producer'])).toEqual(['attended', 'no_show', 'cancel']);
    expect(bookingActions('confirmed', ['ops_manager'])).toEqual(['attended', 'no_show', 'cancel', 'replace']);
    expect(bookingActions('confirmed', ['editor'])).toEqual([]);
  });
  it('finished bookings have no actions', () => {
    for (const s of ['cancelled', 'replaced', 'attended', 'no_show'] as const) {
      expect(bookingActions(s, ['admin'])).toEqual([]);
    }
  });
});

describe('expenses', () => {
  it('describes each state and says which need a decision', () => {
    expect(expenseNote('within_budget')).toMatch(/Within/);
    expect(expenseNote('escalated')).toMatch(/escalated to admin/);
    expect(needsDecision('pending_approval')).toBe(true);
    expect(needsDecision('escalated')).toBe(true);
    expect(needsDecision('approved_overspend')).toBe(false);
    expect(needsDecision('within_budget')).toBe(false);
  });
  it('parses amounts typed with commas, and flags nonsense', () => {
    expect(parseAmount('12,500')).toBe(12500);
    expect(parseAmount(' 0 ')).toBe(0);
    expect(parseAmount('')).toBeNull();
    expect(parseAmount('abc')).toBeNaN();
    expect(parseAmount('-5')).toBeNaN();
  });
});
