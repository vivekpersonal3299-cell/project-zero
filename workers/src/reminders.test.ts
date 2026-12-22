import { describe, expect, it } from 'vitest';
import { REMINDERS_SQL, REMINDER_INTERVAL_MS, runRemindersOnce } from './reminders';

describe('reminder runner', () => {
  it('calls the database function and returns its counts', async () => {
    let seen = '';
    const out = await runRemindersOnce(async (sql) => { seen = sql; return { rows: [{ result: { reminders: 2, escalations: 1, skipped: null } }] }; });
    expect(seen).toBe(REMINDERS_SQL);
    expect(out).toEqual({ ok: true, result: { reminders: 2, escalations: 1, skipped: null } });
  });

  it('reports a failure instead of throwing, so the next tick can retry', async () => {
    expect(await runRemindersOnce(async () => { throw new Error('connection reset'); })).toEqual({ ok: false, error: 'connection reset' });
    expect(await runRemindersOnce(async () => ({ rows: [] }))).toMatchObject({ ok: false });
  });

  it('runs every fifteen minutes', () => expect(REMINDER_INTERVAL_MS).toBe(900_000));
});
