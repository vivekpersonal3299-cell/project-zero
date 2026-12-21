import { describe, expect, it } from 'vitest';
import { authHandlers, type SessionControl } from './auth';
import { processMessage, type OutboxMessage } from '../outbox';

function fakeControl(fail = false) {
  const calls: Array<[string, string]> = [];
  const control: SessionControl = {
    async revoke(id) {
      calls.push(['revoke', id]);
      if (fail) throw new Error('auth service unavailable');
    },
    async restore(id) {
      calls.push(['restore', id]);
    },
  };
  return { control, calls };
}

const msg = (type: string, payload: Record<string, unknown> = { user_id: 'u1' }): OutboxMessage => ({
  id: 'm', message_type: type, payload, idempotency_key: 'k', attempts: 1,
});

describe('auth outbox handlers', () => {
  it('deactivation revokes sessions when the auth service supports it', async () => {
    const { control, calls } = fakeControl();
    expect(await processMessage(msg('auth.revoke_sessions'), authHandlers(control))).toEqual({ status: 'sent' });
    expect(calls).toEqual([['revoke', 'u1']]);
  });

  it('reactivation restores access', async () => {
    const { control, calls } = fakeControl();
    await processMessage(msg('auth.restore_access'), authHandlers(control));
    expect(calls).toEqual([['restore', 'u1']]);
  });

  it('without a revoke hook the message is still acknowledged (the database already blocks the user)', async () => {
    expect(await processMessage(msg('auth.revoke_sessions'), authHandlers())).toEqual({ status: 'sent' });
  });

  it('an auth outage is retried, not lost', async () => {
    const { control } = fakeControl(true);
    expect(await processMessage(msg('auth.revoke_sessions'), authHandlers(control))).toMatchObject({
      status: 'failed', error: 'auth service unavailable',
    });
  });

  it('a malformed payload fails loudly', async () => {
    expect(await processMessage(msg('auth.revoke_sessions', {}), authHandlers())).toMatchObject({
      status: 'failed', error: 'payload.user_id missing',
    });
  });
});
