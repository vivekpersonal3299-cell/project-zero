/**
 * Outbox worker (Phase 0 skeleton).
 *
 * Contract (ADR-003):
 *  - Claim due messages with FOR UPDATE SKIP LOCKED, so several workers never take the same row.
 *  - Handlers must be idempotent: the message's idempotency_key is passed to every external call.
 *  - Failures retry with exponential backoff; after MAX_ATTEMPTS the row becomes 'dead' and alerts.
 *  - External sends stay disabled unless the external_sends feature flag is on (NFR-09).
 */

export const MAX_ATTEMPTS = 5;

export const CLAIM_SQL = `
  update public.notification_outbox o
     set status = 'processing', attempts = o.attempts + 1, updated_at = now()
   where o.id in (
     select id from public.notification_outbox
      where status in ('pending', 'failed') and scheduled_at <= now()
      order by scheduled_at
      limit $1
      for update skip locked)
  returning o.id, o.message_type, o.payload, o.idempotency_key, o.attempts`;

export interface OutboxMessage {
  id: string;
  message_type: string;
  payload: Record<string, unknown>;
  idempotency_key: string;
  attempts: number;
}

export type Handler = (msg: OutboxMessage) => Promise<void>;

/** Delay before the next attempt: 1m, 2m, 4m, 8m … capped at 1h. */
export function backoffSeconds(attempts: number): number {
  return Math.min(60 * 2 ** Math.max(0, attempts - 1), 3600);
}

export type Outcome =
  | { status: 'sent' }
  | { status: 'failed'; retryInSeconds: number; error: string }
  | { status: 'dead'; error: string };

export async function processMessage(msg: OutboxMessage, handlers: Record<string, Handler>): Promise<Outcome> {
  const handler = handlers[msg.message_type];
  if (!handler) {
    // Unknown types are acknowledged (no-op) so they never block the queue.
    return { status: 'sent' };
  }
  try {
    await handler(msg);
    return { status: 'sent' };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    if (msg.attempts >= MAX_ATTEMPTS) return { status: 'dead', error };
    return { status: 'failed', retryInSeconds: backoffSeconds(msg.attempts), error };
  }
}
