import { describe, expect, it } from 'vitest';
import { backoffSeconds, MAX_ATTEMPTS, processMessage, type OutboxMessage } from './outbox';

const msg = (attempts: number, type = 'requirement.transitioned'): OutboxMessage => ({
  id: 'm1', message_type: type, payload: {}, idempotency_key: 'k1', attempts,
});

describe('outbox worker', () => {
  it('backs off exponentially and caps at one hour', () => {
    expect([1, 2, 3, 10].map(backoffSeconds)).toEqual([60, 120, 240, 3600]);
  });

  it('marks success as sent', async () => {
    expect(await processMessage(msg(1), { 'requirement.transitioned': async () => {} })).toEqual({ status: 'sent' });
  });

  it('retries a failure, then dead-letters it after the last attempt', async () => {
    const boom = { 'requirement.transitioned': async () => { throw new Error('channel down'); } };
    expect(await processMessage(msg(1), boom)).toMatchObject({ status: 'failed', retryInSeconds: 60 });
    expect(await processMessage(msg(MAX_ATTEMPTS), boom)).toMatchObject({ status: 'dead', error: 'channel down' });
  });

  it('acknowledges unknown message types without blocking', async () => {
    expect(await processMessage(msg(1, 'unknown.type'), {})).toEqual({ status: 'sent' });
  });
});
