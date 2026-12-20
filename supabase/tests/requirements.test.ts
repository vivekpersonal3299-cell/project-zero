import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite, Transaction } from '@electric-sql/pglite';
import { asUser, asUserCommit, createBrand, createTestDb, createUser, futureDate } from './support/db';

let db: PGlite;
let brandA: string;
let brandB: string;
let archived: string;
let ops: string;      // operations manager (cross-brand)
let leadA: string;    // department lead, member of brand A only
let editorA: string;  // editor, member of brand A
let deactivated: string;

type Tx = Transaction | PGlite;

/** Offer + product per brand, so requirements can pass the approval gate. */
const fixtures: Record<string, { offer: string; product: string }> = {};

async function addFixtures(brand: string) {
  const offer = await db.query<{ id: string }>(
    "insert into public.brand_assets (brand_id, kind, name) values ($1, 'offer', 'Festive 20% off') returning id", [brand]);
  const product = await db.query<{ id: string }>(
    "insert into public.brand_assets (brand_id, kind, name) values ($1, 'product', 'Gold chain') returning id", [brand]);
  fixtures[brand] = { offer: offer.rows[0]!.id, product: product.rows[0]!.id };
}

async function createRequirement(tx: Tx, brand: string, lines: Record<string, number>, due: string | null = futureDate()) {
  const fx = fixtures[brand];
  const req = await tx.query<{ id: string; human_id: string; version: number }>(
    `insert into public.requirements (brand_id, title, due_date, objective, brief, offer_asset_id)
     values ($1, $2, $3, 'Drive gifting sales', 'Show three gifting ideas', $4) returning id, human_id, version`,
    [brand, 'Diwali gifting push', due, fx?.offer ?? null],
  );
  const row = req.rows[0]!;
  for (const [format, quantity] of Object.entries(lines)) {
    await tx.query('insert into public.requirement_lines (requirement_id, format, quantity) values ($1, $2, $3)', [
      row.id, format, quantity,
    ]);
  }
  if (fx) {
    await tx.query('insert into public.requirement_products (requirement_id, asset_id) values ($1, $2)', [row.id, fx.product]);
  }
  return row;
}

async function transition(tx: Tx, entity: string, id: string, to: string, version: number, reason?: string) {
  const res = await tx.query<{ transition: { version: number; from: string; to: string } }>(
    'select public.transition($1, $2, $3, $4, $5)',
    [entity, id, to, version, reason ?? null],
  );
  return res.rows[0]!.transition;
}

beforeAll(async () => {
  db = await createTestDb();
  brandA = await createBrand(db, 'ARTH');
  brandB = await createBrand(db, 'OTHER');
  archived = await createBrand(db, 'OLD', 'archived');
  await addFixtures(brandA);
  await addFixtures(brandB);
  ops = await createUser(db, { name: 'Ops', roles: ['ops_manager'] });
  leadA = await createUser(db, { name: 'Lead A', roles: ['dept_lead'], brands: [brandA] });
  editorA = await createUser(db, { name: 'Editor A', roles: ['editor'], brands: [brandA] });
  deactivated = await createUser(db, { name: 'Gone', roles: ['ops_manager'], status: 'deactivated' });
}, 60_000);

describe('UAT-02 / FR-05–06: requirement intake and expansion', () => {
  it('approving 10 videos + 5 statics creates exactly 15 creatives', async () => {
    const req = await asUserCommit(db, leadA, async (tx) => {
      const r = await createRequirement(tx, brandA, { video: 10, static: 5 });
      await transition(tx, 'requirement', r.id, 'submitted', 1);
      return r;
    });
    const result = await asUserCommit(db, ops, (tx) => transition(tx, 'requirement', req.id, 'approved', 2));
    expect(result.version).toBe(3);

    const counts = await db.query<{ type: string; n: number }>(
      'select type, count(*)::int as n from public.creatives where requirement_id = $1 group by type order by type',
      [req.id],
    );
    expect(counts.rows).toEqual([
      { type: 'static', n: 5 },
      { type: 'video', n: 10 },
    ]);
    const statuses = await db.query<{ status: string }>(
      'select distinct status from public.creatives where requirement_id = $1', [req.id]);
    expect(statuses.rows).toEqual([{ status: 'ideation' }]);
    const tasks = await db.query<{ n: number }>(
      "select count(*)::int as n from public.tasks where requirement_id = $1 and status = 'not_started'", [req.id]);
    expect(tasks.rows[0]!.n).toBe(15);
  });

  it('missing due date blocks submission', async () => {
    await expect(
      asUser(db, leadA, async (tx) => {
        const r = await createRequirement(tx, brandA, { video: 1 }, null);
        await transition(tx, 'requirement', r.id, 'submitted', 1);
      }),
    ).rejects.toThrow(/due date is required/);
  });

  it('missing quantity blocks submission', async () => {
    await expect(
      asUser(db, leadA, async (tx) => {
        const r = await createRequirement(tx, brandA, {});
        await transition(tx, 'requirement', r.id, 'submitted', 1);
      }),
    ).rejects.toThrow(/format and quantity is required/);
  });

  it('archived brand cannot receive new requirements (FR-03)', async () => {
    await expect(asUser(db, ops, (tx) => createRequirement(tx, archived, { video: 1 }))).rejects.toThrow(/archived/);
  });
});

describe('Transition engine safeguards (§12)', () => {
  it('rejects a stale version', async () => {
    await expect(
      asUser(db, leadA, async (tx) => {
        const r = await createRequirement(tx, brandA, { static: 2 });
        await transition(tx, 'requirement', r.id, 'submitted', 1);
        await transition(tx, 'requirement', r.id, 'approved', 1); // stale: now version 2
      }),
    ).rejects.toThrow(/stale version/);
  });

  it('rejects a transition the role does not allow (lead cannot approve)', async () => {
    await expect(
      asUser(db, leadA, async (tx) => {
        const r = await createRequirement(tx, brandA, { static: 2 });
        await transition(tx, 'requirement', r.id, 'submitted', 1);
        await transition(tx, 'requirement', r.id, 'approved', 2);
      }),
    ).rejects.toThrow(/role cannot move/);
  });

  it('rejects an undefined transition (draft → approved)', async () => {
    await expect(
      asUser(db, ops, async (tx) => {
        const r = await createRequirement(tx, brandA, { static: 1 });
        await transition(tx, 'requirement', r.id, 'approved', 1);
      }),
    ).rejects.toThrow(/not allowed/);
  });

  it('requires a reason to request revision', async () => {
    await expect(
      asUser(db, ops, async (tx) => {
        const r = await createRequirement(tx, brandA, { static: 1 });
        await transition(tx, 'requirement', r.id, 'submitted', 1);
        await transition(tx, 'requirement', r.id, 'revision_requested', 2, '  ');
      }),
    ).rejects.toThrow(/reason is required/);
  });

  it('writes an audit event and one outbox message per transition', async () => {
    const req = await asUserCommit(db, ops, async (tx) => {
      const r = await createRequirement(tx, brandA, { static: 1 });
      await transition(tx, 'requirement', r.id, 'submitted', 1);
      return r;
    });
    const audit = await db.query<{ action: string; before: { status: string }; after: { status: string } }>(
      "select action, before, after from public.audit_events where entity_id = $1 and action = 'transition'",
      [req.id],
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]!.before.status).toBe('draft');
    expect(audit.rows[0]!.after.status).toBe('submitted');
    const outbox = await db.query('select idempotency_key from public.notification_outbox where payload->>\'id\' = $1', [req.id]);
    expect(outbox.rows).toEqual([{ idempotency_key: `requirement:${req.id}:v2` }]);
  });

  it('deactivated users cannot transition (FR-02)', async () => {
    const req = await asUserCommit(db, ops, (tx) => createRequirement(tx, brandA, { static: 1 }));
    await expect(
      asUser(db, deactivated, (tx) => transition(tx, 'requirement', req.id, 'submitted', 1)),
    ).rejects.toThrow(/not authenticated/);
  });
});

describe('UAT-01 / FR-01: access control', () => {
  it('a brand-A member cannot see brand-B requirements', async () => {
    await asUserCommit(db, ops, (tx) => createRequirement(tx, brandB, { video: 1 }));
    const visible = await asUser(db, leadA, (tx) =>
      tx.query<{ brand_id: string }>('select distinct brand_id from public.requirements'),
    );
    expect(visible.rows.map((r) => r.brand_id)).toEqual([brandA]);
  });

  it('a brand-A member cannot transition a brand-B requirement even with its ID', async () => {
    const reqB = await asUserCommit(db, ops, (tx) => createRequirement(tx, brandB, { video: 1 }));
    await expect(
      asUser(db, leadA, (tx) => transition(tx, 'requirement', reqB.id, 'submitted', 1)),
    ).rejects.toThrow(/not found/);
  });

  it('a brand-A member cannot create work for brand B', async () => {
    await expect(asUser(db, leadA, (tx) => createRequirement(tx, brandB, { video: 1 }))).rejects.toThrow(
      /row-level security/,
    );
  });

  it('the browser cannot set status directly', async () => {
    const req = await asUserCommit(db, leadA, (tx) => createRequirement(tx, brandA, { static: 1 }));
    await expect(
      asUser(db, leadA, (tx) => tx.query("update public.requirements set status = 'approved' where id = $1", [req.id])),
    ).rejects.toThrow(/permission denied/);
  });

  it('an editor cannot create requirements', async () => {
    await expect(asUser(db, editorA, (tx) => createRequirement(tx, brandA, { video: 1 }))).rejects.toThrow(
      /row-level security/,
    );
  });

  it('creatives cannot be inserted directly', async () => {
    await expect(
      asUser(db, ops, (tx) =>
        tx.query(
          "insert into public.creatives (human_id, requirement_id, brand_id, type, seq) select 'X', id, brand_id, 'video', 99 from public.requirements limit 1",
        ),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('anonymous users see nothing', async () => {
    await expect(
      db.transaction(async (tx) => {
        await tx.query('set local role anon');
        await tx.query('select * from public.brands');
      }),
    ).rejects.toThrow(/permission denied/);
  });
});

describe('Append-only history (§15)', () => {
  it('audit events cannot be edited or deleted, even by the database owner', async () => {
    await expect(db.query('delete from public.audit_events')).rejects.toThrow(/append-only/);
    await expect(db.query("update public.audit_events set reason = 'x'")).rejects.toThrow(/append-only/);
  });
});
