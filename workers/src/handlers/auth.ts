/**
 * Outbox handlers for account status changes (FR-02).
 * The database already blocks a deactivated user at once (every RLS helper requires an
 * active profile). These handlers also cut off their Supabase Auth sessions so the
 * person is signed out everywhere, and restore sign-in on reactivation.
 */
import type { Handler } from '../outbox';

/** The subset of supabase-js `auth.admin` we need (injected, so it can be faked in tests). */
export interface AuthAdmin {
  updateUserById(id: string, attrs: { ban_duration: string }): Promise<{ error: { message: string } | null }>;
}

// About 100 years: Supabase treats a ban as "cannot sign in or refresh a session".
export const BAN_FOREVER = '876000h';

function userIdOf(payload: Record<string, unknown>): string {
  const id = payload.user_id;
  if (typeof id !== 'string' || id.length === 0) throw new Error('payload.user_id missing');
  return id;
}

export function authHandlers(admin: AuthAdmin): Record<string, Handler> {
  return {
    'auth.revoke_sessions': async (msg) => {
      const { error } = await admin.updateUserById(userIdOf(msg.payload), { ban_duration: BAN_FOREVER });
      if (error) throw new Error(error.message);
    },
    'auth.restore_access': async (msg) => {
      const { error } = await admin.updateUserById(userIdOf(msg.payload), { ban_duration: 'none' });
      if (error) throw new Error(error.message);
    },
  };
}
