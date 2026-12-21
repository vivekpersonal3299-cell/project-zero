/**
 * Outbox handlers for account status changes (FR-02).
 * The database already blocks a deactivated user at once: every RLS helper requires an active
 * profile, so an old token can read and change nothing. Neon Auth has no documented admin call to
 * ban a user, so session revocation is an optional extra: if a `revoke` hook is supplied (for
 * example a call to the auth service once one exists) it runs; otherwise the message is
 * acknowledged and the token simply expires (about 15 minutes).
 */
import type { Handler } from '../outbox';

export interface SessionControl {
  /** Cut the user's sessions in the auth service. Optional: the database check is what enforces access. */
  revoke?(userId: string): Promise<void>;
  /** Undo a revoke on reactivation. */
  restore?(userId: string): Promise<void>;
}

function userIdOf(payload: Record<string, unknown>): string {
  const id = payload.user_id;
  if (typeof id !== 'string' || id.length === 0) throw new Error('payload.user_id missing');
  return id;
}

export function authHandlers(control: SessionControl = {}): Record<string, Handler> {
  return {
    'auth.revoke_sessions': async (msg) => {
      const id = userIdOf(msg.payload);
      await control.revoke?.(id);
    },
    'auth.restore_access': async (msg) => {
      const id = userIdOf(msg.payload);
      await control.restore?.(id);
    },
  };
}
