import { describe, expect, it } from 'vitest';
import { validateInvite } from './validate';

const good = {
  email: '  New.Editor@Example.com ',
  full_name: 'New Editor',
  roles: ['editor'],
  brand_ids: ['0b7c1f4e-6a51-4f7e-9a3c-2d6f1e0a9b11'],
  department_id: null,
};

describe('admin-invite validation', () => {
  it('accepts a good invite and normalises the email', () => {
    const r = validateInvite(good);
    expect(r).toMatchObject({ ok: true, value: { email: 'new.editor@example.com', roles: ['editor'] } });
  });

  it.each([
    [{ ...good, email: 'nope' }, /valid email/],
    [{ ...good, full_name: 'x' }, /full_name/],
    [{ ...good, roles: [] }, /at least one role/],
    [{ ...good, roles: ['superuser'] }, /unknown role/],
    [{ ...good, roles: ['client', 'editor'] }, /client account/],
    [{ ...good, brand_ids: ['not-a-uuid'] }, /UUIDs/],
    [{ ...good, department_id: 42 }, /department_id/],
    [null, /JSON object/],
  ])('rejects %j', (input, message) => {
    const r = validateInvite(input);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(message);
  });
});
