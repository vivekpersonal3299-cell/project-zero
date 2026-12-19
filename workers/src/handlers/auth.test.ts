import { describe, expect, it } from 'vitest';
import { authHandlers, BAN_FOREVER, type AuthAdmin } from './auth';
import { processMessage, type OutboxMessage } from '../outbox';

function fakeAdmin(fail = false) {
  const calls: Array<[string, string]> = [];
  const admin: AuthAdmin = {
    async updateUserById(id, attrs) {
      calls.push([id, attrs.ban_duration]);
      return { error: fail ? { message: 'auth service unavailable' } : null };
    },
  };
  return { admin, calls };
}

const msg = (type: string, payload: Record<string, unknown> = { user_id: 'u1' }): OutboxMessage => ({
  id: 'm', message_type: type, payload, idempotency_key: 'k', attempts: 1,
});

describe('auth outbox handlers', () => {
  it('deactivation bans the user in Supabase Auth', async () => {
    const { admin, calls } = fakeAdmin();
    expect(await processMessage(msg('auth.revoke_sessions'), authHandlers(admin))).toEqual({ status: 'sent' });
    expect(calls).toEqual([['u1', BAN_FOREVER]]);
  });

  it('reactivation lifts the ban', async () => {
    const { admin, calls } = fakeAdmin();
    await processMessage(msg('auth.restore_access'), authHandlers(admin));
    expect(calls).toEqual([['u1', 'none']]);
  });

  it('an auth outage is retried, not lost', async () => {
    const { admin } = fakeAdmin(true);
    expect(await processMessage(msg('auth.revoke_sessions'), authHandlers(admin))).toMatchObject({
      status: 'failed', error: 'auth service unavailable',
    });
  });

  it('a malformed payload fails loudly', async () => {
    const { admin } = fakeAdmin();
    expect(await processMessage(msg('auth.revoke_sessions', {}), authHandlers(admin))).toMatchObject({
      status: 'failed', error: 'payload.user_id missing',
    });
  });
});
