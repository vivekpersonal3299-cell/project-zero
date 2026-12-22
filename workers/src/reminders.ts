/**
 * Reminder and escalation runner (FR-47, Phase 7).
 *
 * The rules live in the database: run_task_reminders() decides who is reminded or escalated, respects the
 * working calendar and writes one outbox message per task per due date, so running it often is safe.
 * This runner only calls it on a timer. Delivery of the messages is the outbox worker's job.
 */

export const REMINDERS_SQL = 'select public.run_task_reminders() as result';
export const REMINDER_INTERVAL_MS = 15 * 60 * 1000;

export interface ReminderResult { reminders: number; escalations: number; skipped: string | null }
export type Query = (sql: string) => Promise<{ rows: Array<{ result: ReminderResult }> }>;

/** One pass. Never throws: a failed pass is reported and the next tick simply tries again. */
export async function runRemindersOnce(query: Query): Promise<{ ok: true; result: ReminderResult } | { ok: false; error: string }> {
  try {
    const { rows } = await query(REMINDERS_SQL);
    const result = rows[0]?.result;
    if (!result) return { ok: false, error: 'run_task_reminders returned nothing' };
    return { ok: true, result };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
