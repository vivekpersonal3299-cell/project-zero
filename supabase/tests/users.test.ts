import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { randomUUID } from 'node:crypto';
import { asUser, asUserCommit, createBrand, createTestDb, createUser } from './support/db';

let db: PGlite;
let brandA: string;
let admin: string;
let ops: string;
let editor: string;

beforeAll(async () => {
  db = await createTestDb();
  brandA = await createBrand(db, 'ARTH');
  admin = await createUser(db, { name: 'Admin', roles: ['admin'] });
  ops = await createUser(db, { name: 'Ops', roles: ['ops_manager'] });
  editor = await createUser(db, { name: 'Editor', roles: ['editor'], brands: [brandA], department: 'EDIT' });
}, 60_000);

async function myAccess(userId: string) {
  return asUser(db, userId, async (tx) => (await tx.query<{ a: any }>('select public.my_access() as a')).rows[0]!.a);
}

describe('FR-02: invite → accept → active', () => {
  it('an admin invites by email; the person claims it with a verified login and gets exactly the invited access', async () => {
    const dept = (await db.query<{ id: string }>("select id from public.departments where code = 'EDIT'")).rows[0]!.id;
    const invId = await asUserCommit(db, admin, async (tx) =>
      (await tx.query<{ id: string }>(
        'select public.admin_invite_user($1, $2, $3, $4::public.app_role[], $5::uuid[]) as id',
        ['New.Person@Test.Local', ' New Person ', dept, '{editor}', `{${brandA}}`],
      )).rows[0]!.id);
    const stored = (await db.query<{ email: string; full_name: string }>('select email, full_name from public.invitations where id = $1', [invId])).rows[0]!;
    expect(stored).toMatchObject({ email: 'new.person@test.local', full_name: 'New Person' });

    const newUser = randomUUID();
    // A login with no profile has no access at all.
    expect(await myAccess(newUser)).toBeNull();
    // Unverified email cannot claim.
    const unverified = await asUserCommit(db, newUser, async (tx) =>
      (await tx.query<{ ok: boolean }>('select public.claim_invitation() as ok')).rows[0]!.ok,
      { email: 'new.person@test.local', email_verified: false });
    expect(unverified).toBe(false);
    // A different verified email cannot claim.
    const other = await asUserCommit(db, newUser, async (tx) =>
      (await tx.query<{ ok: boolean }>('select public.claim_invitation() as ok')).rows[0]!.ok,
      { email: 'someone.else@test.local', email_verified: true });
    expect(other).toBe(false);
    // The invited, verified email claims it.
    const claimed = await asUserCommit(db, newUser, async (tx) =>
      (await tx.query<{ ok: boolean }>('select public.claim_invitation() as ok')).rows[0]!.ok,
      { email: 'New.Person@test.local', email_verified: true });
    expect(claimed).toBe(true);
    expect(await myAccess(newUser)).toMatchObject({
      status: 'active', full_name: 'New Person', roles: ['editor'], brand_ids: [brandA], department_id: dept,
    });
    const p = (await db.query<{ human_id: string }>('select human_id from public.profiles where user_id = $1', [newUser])).rows[0]!;
    expect(p.human_id).toMatch(/^U-\d{4}$/);
    // One-time: a second claim (or second login) does nothing, and the invitation is spent.
    const again = await asUserCommit(db, randomUUID(), async (tx) =>
      (await tx.query<{ ok: boolean }>('select public.claim_invitation() as ok')).rows[0]!.ok,
      { email: 'new.person@test.local', email_verified: true });
    expect(again).toBe(false);
    expect((await db.query<{ status: string }>('select status from public.invitations where id = $1', [invId])).rows[0]!.status).toBe('claimed');
  });

  it('only an admin can invite or revoke; duplicates and bad input are rejected', async () => {
    const call = (who: string, email: string, roles = '{editor}') =>
      asUser(db, who, (tx) => tx.query(
        'select public.admin_invite_user($1, $2, null, $3::public.app_role[], $4::uuid[])',
        [email, 'Someone', roles, '{}']));
    await expect(call(ops, 'x@test.local')).rejects.toThrow(/only an admin/);
    await expect(call(admin, 'not-an-email')).rejects.toThrow(/valid email/);
    await expect(call(admin, 'x@test.local', '{}')).rejects.toThrow(/at least one role/);
    const id = await asUserCommit(db, admin, async (tx) =>
      (await tx.query<{ id: string }>("select public.admin_invite_user('dup@test.local', 'Dup', null, '{editor}', '{}') as id")).rows[0]!.id);
    await expect(call(admin, 'DUP@test.local')).rejects.toThrow(/already pending/);
    await expect(asUser(db, ops, (tx) => tx.query('select public.admin_revoke_invitation($1)', [id]))).rejects.toThrow(/only an admin/);
    const revoked = await asUserCommit(db, admin, async (tx) =>
      (await tx.query<{ ok: boolean }>('select public.admin_revoke_invitation($1) as ok', [id])).rows[0]!.ok);
    expect(revoked).toBe(true);
    // A revoked invitation cannot be claimed.
    const claimed = await asUserCommit(db, randomUUID(), async (tx) =>
      (await tx.query<{ ok: boolean }>('select public.claim_invitation() as ok')).rows[0]!.ok,
      { email: 'dup@test.local', email_verified: true });
    expect(claimed).toBe(false);
    // Non-admins cannot read invitations.
    const seen = await asUser(db, ops, (tx) => tx.query('select id from public.invitations'));
    expect(seen.rows).toHaveLength(0);
  });

  it('an invited user with roles and brands still gets no access until they accept', async () => {
    const invited = await createUser(db, { name: 'Invitee', roles: ['editor'], brands: [brandA], status: 'invited' });
    const before = await myAccess(invited);
    expect(before).toMatchObject({ status: 'invited', roles: [], brand_ids: [] });
    const brands = await asUser(db, invited, (tx) => tx.query('select id from public.brands'));
    expect(brands.rows).toHaveLength(0);

    const accepted = await asUserCommit(db, invited, async (tx) =>
      (await tx.query<{ ok: boolean }>('select public.accept_invite() as ok')).rows[0]!.ok);
    expect(accepted).toBe(true);
    const after = await myAccess(invited);
    expect(after).toMatchObject({ status: 'active', roles: ['editor'], brand_ids: [brandA] });
  });
});

describe('FR-02: deactivation', () => {
  it('admin deactivates with a reason: access stops at once, audit + session revocation queued', async () => {
    const target = await createUser(db, { name: 'Leaver', roles: ['editor'], brands: [brandA] });
    const seeBefore = await asUser(db, target, (tx) => tx.query('select id from public.brands'));
    expect(seeBefore.rows).toHaveLength(1);

    await asUserCommit(db, admin, (tx) =>
      tx.query("select public.admin_set_user_status($1, 'deactivated', 'Left the company')", [target]));

    const seeAfter = await asUser(db, target, (tx) => tx.query('select id from public.brands'));
    expect(seeAfter.rows).toHaveLength(0);

    const audit = await db.query<{ reason: string; actor_id: string }>(
      "select reason, actor_id from public.audit_events where action = 'user.status_changed' and entity_id = $1", [target]);
    expect(audit.rows).toEqual([{ reason: 'Left the company', actor_id: admin }]);

    const outbox = await db.query<{ message_type: string }>(
      "select message_type from public.notification_outbox where payload->>'user_id' = $1", [target]);
    expect(outbox.rows).toEqual([{ message_type: 'auth.revoke_sessions' }]);

    // Cannot reactivate themselves through accept_invite
    const self = await asUser(db, target, async (tx) =>
      (await tx.query<{ ok: boolean }>('select public.accept_invite() as ok')).rows[0]!.ok);
    expect(self).toBe(false);
  });

  it('requires a reason', async () => {
    await expect(asUser(db, admin, (tx) =>
      tx.query("select public.admin_set_user_status($1, 'deactivated', '')", [editor]))).rejects.toThrow(/reason is required/);
  });

  it('only admins can change account status', async () => {
    await expect(asUser(db, ops, (tx) =>
      tx.query("select public.admin_set_user_status($1, 'deactivated', 'x')", [editor]))).rejects.toThrow(/only an admin/);
  });

  it('an admin cannot deactivate themselves', async () => {
    await expect(asUser(db, admin, (tx) =>
      tx.query("select public.admin_set_user_status($1, 'deactivated', 'x')", [admin]))).rejects.toThrow(/your own account/);
  });

  it('nobody can set profile status directly, not even an admin', async () => {
    await expect(asUser(db, admin, (tx) =>
      tx.query("update public.profiles set status = 'deactivated' where user_id = $1", [editor]))).rejects.toThrow(/permission denied/);
  });

  it('profiles cannot be deleted, so past ownership is preserved', async () => {
    await expect(asUser(db, admin, (tx) =>
      tx.query('delete from public.profiles where user_id = $1', [editor]))).rejects.toThrow(/permission denied/);
  });
});

describe('Roles', () => {
  it('admin grants a role and the change is audited with the actor', async () => {
    const u = await createUser(db, { name: 'Promoted', roles: ['editor'] });
    await asUserCommit(db, admin, (tx) =>
      tx.query("insert into public.user_roles (user_id, role) values ($1, 'qc_reviewer')", [u]));
    const audit = await db.query<{ actor_id: string; after: { role: string } }>(
      "select actor_id, after from public.audit_events where action = 'user_roles.insert' and entity_id = $1 and after->>'role' = 'qc_reviewer'", [u]);
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]!.actor_id).toBe(admin);
  });

  it('non-admins cannot grant roles', async () => {
    await expect(asUser(db, ops, (tx) =>
      tx.query("insert into public.user_roles (user_id, role) values ($1, 'admin')", [ops]))).rejects.toThrow(/row-level security/);
  });

  it('the last active admin role cannot be removed', async () => {
    await expect(asUser(db, admin, (tx) =>
      tx.query("delete from public.user_roles where user_id = $1 and role = 'admin'", [admin]))).rejects.toThrow(/last active admin/);
  });

  it('with a second admin, one admin role can be removed', async () => {
    const second = await createUser(db, { name: 'Admin 2', roles: ['admin'] });
    const res = await asUser(db, admin, (tx) =>
      tx.query("delete from public.user_roles where user_id = $1 and role = 'admin'", [second]));
    expect(res.affectedRows).toBe(1);
  });
});

describe('Optimistic concurrency on content edits', () => {
  it('an edit with a stale version matches no rows', async () => {
    const res = await asUser(db, ops, async (tx) => {
      const b = await tx.query<{ id: string; version: number }>(
        "insert into public.brands (code, name) values ('CONC', 'Concurrency') returning id, version");
      const { id, version } = b.rows[0]!;
      await tx.query("update public.brands set name = 'First edit' where id = $1 and version = $2", [id, version]);
      return tx.query("update public.brands set name = 'Stale edit' where id = $1 and version = $2", [id, version]);
    });
    expect(res.affectedRows).toBe(0);
  });
});
