import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite, Transaction } from '@electric-sql/pglite';
import { asUser, asUserCommit, createBrand, createTestDb, createUser, futureDate } from './support/db';

type Tx = Transaction | PGlite;

let db: PGlite;
let brandA: string;
let brandB: string;
let admin: string;
let ops: string;
let leadA: string; // department lead, brand A
let leadB: string; // department lead, brand B
let ideaLead: string; // ideation department lead, brand A
let writer: string; // ideation staff, brand A
let editorA: string;
let assetsA: { offer: string; product: string; product2: string };
let assetsB: { offer: string; product: string };

async function asset(brand: string, kind: string, name: string, opts: { from?: string; to?: string | null } = {}) {
  const res = await db.query<{ id: string }>(
    `insert into public.brand_assets (brand_id, kind, name, effective_from, effective_to)
     values ($1, $2, $3, coalesce($4::date, (now() at time zone 'Asia/Kolkata')::date), $5::date) returning id`,
    [brand, kind, name, opts.from ?? null, opts.to ?? null],
  );
  return res.rows[0]!.id;
}

function payload(brand: string, assets: { offer: string; product: string }, over: Record<string, unknown> = {}) {
  return {
    brand_id: brand,
    title: 'Diwali gifting push',
    campaign: 'Diwali',
    objective: 'Drive gifting sales',
    brief: 'Show three gifting ideas',
    due_date: futureDate(10),
    priority: 'normal',
    offer_asset_id: assets.offer,
    product_ids: [assets.product],
    lines: [{ format: 'video', quantity: 2 }, { format: 'static', quantity: 1 }],
    ...over,
  };
}

async function save(tx: Tx, id: string | null, version: number | null, data: object) {
  const res = await tx.query<{ r: { id: string; version: number; human_id: string } }>(
    'select public.save_requirement($1, $2, $3::jsonb) as r', [id, version, JSON.stringify(data)]);
  return res.rows[0]!.r;
}

async function transition(tx: Tx, id: string, to: string, version: number, reason?: string) {
  const res = await tx.query<{ t: { version: number } }>(
    "select public.transition('requirement', $1, $2, $3, $4) as t", [id, to, version, reason ?? null]);
  return res.rows[0]!.t;
}

async function approve(tx: Tx, id: string, version: number) {
  const res = await tx.query<{ r: { approved: boolean; version: number; query_id?: string; gaps?: string[] } }>(
    'select public.approve_requirement($1, $2) as r', [id, version]);
  return res.rows[0]!.r;
}

async function revise(tx: Tx, id: string, version: number, reason: string, changes: object) {
  const res = await tx.query<{ r: { revision_no: number; version: number; before: any; after: any } }>(
    'select public.revise_requirement($1, $2, $3, $4::jsonb) as r', [id, version, reason, JSON.stringify(changes)]);
  return res.rows[0]!.r;
}

/** Draft → submitted (by `creator`) → approved (by ops). Returns the requirement id and its version. */
async function approvedRequirement(brand = brandA, assets: { offer: string; product: string } = assetsA, over: Record<string, unknown> = {}) {
  const creator = brand === brandA ? leadA : leadB;
  const draft = await asUserCommit(db, creator, async (tx) => {
    const r = await save(tx, null, null, payload(brand, assets, over));
    const t = await transition(tx, r.id, 'submitted', r.version);
    return { id: r.id, version: t.version };
  });
  const res = await asUserCommit(db, ops, (tx) => approve(tx, draft.id, draft.version));
  expect(res.approved).toBe(true);
  return { id: draft.id, version: res.version };
}

const peekRows = async <T = any>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;

beforeAll(async () => {
  db = await createTestDb();
  brandA = await createBrand(db, 'ARTH');
  brandB = await createBrand(db, 'OTHER');
  admin = await createUser(db, { name: 'Admin', roles: ['admin'] });
  ops = await createUser(db, { name: 'Ops', roles: ['ops_manager'], department: 'OPS' });
  leadA = await createUser(db, { name: 'Lead A', roles: ['dept_lead'], brands: [brandA], department: 'OPS' });
  leadB = await createUser(db, { name: 'Lead B', roles: ['dept_lead'], brands: [brandB], department: 'OPS' });
  ideaLead = await createUser(db, { name: 'Ideation lead', roles: ['dept_lead'], brands: [brandA], department: 'IDEATION' });
  writer = await createUser(db, { name: 'Writer', roles: ['ideation'], brands: [brandA], department: 'IDEATION' });
  editorA = await createUser(db, { name: 'Editor', roles: ['editor'], brands: [brandA], department: 'EDIT' });
  assetsA = {
    offer: await asset(brandA, 'offer', 'Festive 20% off'),
    product: await asset(brandA, 'product', 'Gold chain'),
    product2: await asset(brandA, 'product', 'Silver ring'),
  };
  assetsB = { offer: await asset(brandB, 'offer', 'Welcome 10% off'), product: await asset(brandB, 'product', 'Tea box') };
}, 60_000);

// ---------------------------------------------------------------------------
describe('FR-03: brand assets with effective dates', () => {
  it('brand members can read assets but not write; other brands see nothing', async () => {
    const seen = await asUser(db, editorA, (tx) => tx.query('select id from public.brand_assets'));
    expect(seen.rows.length).toBeGreaterThanOrEqual(3);
    await expect(asUser(db, editorA, (tx) =>
      tx.query("insert into public.brand_assets (brand_id, kind, name) values ($1, 'logo', 'x')", [brandA]),
    )).rejects.toThrow(/row-level security/);
    const other = await asUser(db, leadB, (tx) => tx.query('select brand_id from public.brand_assets'));
    expect(new Set(other.rows.map((r: any) => r.brand_id))).toEqual(new Set([brandB]));
  });

  it('operations can add assets', async () => {
    const res = await asUser(db, ops, (tx) =>
      tx.query("insert into public.brand_assets (brand_id, kind, name, url) values ($1, 'logo', 'Primary logo', 'https://drive.example.com/logo') returning id", [brandA]));
    expect(res.rows).toHaveLength(1);
  });

  it('only one open-ended version per name: end-date the old one, then add the new one', async () => {
    await expect(asUser(db, ops, (tx) =>
      tx.query("insert into public.brand_assets (brand_id, kind, name) values ($1, 'offer', 'festive 20% OFF')", [brandA]),
    )).rejects.toThrow(/brand_assets_one_current/);

    await asUser(db, ops, async (tx) => {
      await tx.query("update public.brand_assets set effective_to = current_date where id = $1", [assetsA.offer]);
      const res = await tx.query("insert into public.brand_assets (brand_id, kind, name) values ($1, 'offer', 'Festive 20% off') returning id", [brandA]);
      expect(res.rows).toHaveLength(1);
    });
  });

  it('rejects an end date before the start date and non-web links', async () => {
    await expect(asUser(db, ops, (tx) =>
      tx.query("insert into public.brand_assets (brand_id, kind, name, effective_from, effective_to) values ($1, 'offer', 'Bad dates', '2027-02-01', '2027-01-01')", [brandA]),
    )).rejects.toThrow(/brand_assets_dates/);
    await expect(asUser(db, ops, (tx) =>
      tx.query("insert into public.brand_assets (brand_id, kind, name, url) values ($1, 'reference', 'Bad link', 'javascript:alert(1)')", [brandA]),
    )).rejects.toThrow(/brand_assets_url_check/);
  });

  it('an archived brand cannot receive new assets or plans, but its history stays readable', async () => {
    const old = await createBrand(db, 'OLDBR');
    await asset(old, 'guideline', 'Old guideline');
    await db.query("update public.brands set status = 'archived' where id = $1", [old]);
    await expect(asUser(db, ops, (tx) =>
      tx.query("insert into public.brand_assets (brand_id, kind, name) values ($1, 'logo', 'New')", [old]),
    )).rejects.toThrow(/archived/);
    await expect(asUser(db, ops, (tx) =>
      tx.query("insert into public.deliverable_plans (brand_id, month, format, planned_qty) values ($1, '2027-01-01', 'video', 5)", [old]),
    )).rejects.toThrow(/archived/);
    const history = await asUser(db, ops, (tx) => tx.query('select name from public.brand_assets where brand_id = $1', [old]));
    expect(history.rows).toEqual([{ name: 'Old guideline' }]);
  });

  it('asset changes are audited', async () => {
    const rows = await peekRows("select count(*)::int as n from public.audit_events where action = 'brand_assets.insert'");
    expect(rows[0].n).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
describe('FR-04: monthly plan progress', () => {
  let planBrand: string;
  let planReq: string;

  beforeAll(async () => {
    planBrand = await createBrand(db, 'PLAN');
    await db.query(
      `insert into public.deliverable_plans (brand_id, month, format, planned_qty)
       values ($1, '2027-01-01', 'video', 10), ($1, '2027-02-01', 'video', 10)`, [planBrand]);
    planReq = (await db.query<{ id: string }>(
      "insert into public.requirements (brand_id, title, due_date, requester_id) values ($1, 'Jan batch', '2027-01-30', $2) returning id",
      [planBrand, ops])).rows[0]!.id;
    await db.query("insert into public.requirement_lines (requirement_id, format, quantity) values ($1, 'video', 10)", [planReq]);
    await db.query("update public.requirements set status = 'approved' where id = $1", [planReq]); // expands to 10 creatives
    await db.query("update public.requirements set approved_at = '2027-01-10T06:00:00Z' where id = $1", [planReq]);
    await db.query(
      `update public.creatives set delivered_at = '2027-01-20T06:00:00Z'
        where id in (select id from public.creatives where requirement_id = $1 order by seq limit 6)`, [planReq]);
  }, 30_000);

  const progress = (user: string, month: string) =>
    asUser(db, user, (tx) => tx.query<any>(
      `select format, plan_month::text as plan_month, planned, carried_in, target, approved, delivered, remaining
         from public.plan_progress($1, $2)`, [planBrand, month]));

  it('distinguishes planned, carried-over, approved, delivered and remaining', async () => {
    expect((await progress(ops, '2027-01-15')).rows).toEqual([
      { format: 'video', plan_month: '2027-01-01', planned: 10, carried_in: 0, target: 10, approved: 10, delivered: 6, remaining: 4 },
    ]);
    expect((await progress(ops, '2027-02-01')).rows).toEqual([
      { format: 'video', plan_month: '2027-02-01', planned: 10, carried_in: 4, target: 14, approved: 0, delivered: 0, remaining: 14 },
    ]);
  });

  it('cancelled creatives are not counted as approved', async () => {
    await db.query(
      `update public.creatives set status = 'cancelled'
        where id = (select id from public.creatives where requirement_id = $1 and delivered_at is null order by seq desc limit 1)`, [planReq]);
    const jan = (await progress(ops, '2027-01-01')).rows[0];
    expect(jan).toMatchObject({ approved: 9, delivered: 6 });
  });

  it('a delivery is counted once and its date can never be changed', async () => {
    await expect(db.query(
      "update public.creatives set delivered_at = '2027-02-02T06:00:00Z' where requirement_id = $1 and delivered_at is not null", [planReq],
    )).rejects.toThrow(/already recorded/);
    const jan = (await progress(ops, '2027-01-01')).rows[0];
    expect(jan.delivered).toBe(6);
  });

  it('users of another brand get no rows', async () => {
    expect((await progress(leadB, '2027-01-01')).rows).toEqual([]);
  });

  it('plans: only operations write; the month must start on the 1st; one row per brand, month and format', async () => {
    await expect(asUser(db, editorA, (tx) =>
      tx.query("insert into public.deliverable_plans (brand_id, month, format, planned_qty) values ($1, '2027-03-01', 'static', 4)", [brandA]),
    )).rejects.toThrow(/row-level security/);
    await expect(asUser(db, ops, (tx) =>
      tx.query("insert into public.deliverable_plans (brand_id, month, format, planned_qty) values ($1, '2027-03-15', 'static', 4)", [brandA]),
    )).rejects.toThrow(/deliverable_plans_month_check/);
    await expect(asUser(db, ops, (tx) =>
      tx.query("insert into public.deliverable_plans (brand_id, month, format, planned_qty) values ($1, '2027-01-01', 'video', 3)", [planBrand]),
    )).rejects.toThrow(/duplicate key/);
    const res = await asUser(db, ops, async (tx) => {
      const p = await tx.query<{ id: string; version: number }>("insert into public.deliverable_plans (brand_id, month, format, planned_qty) values ($1, '2027-03-01', 'static', 4) returning id, version", [brandA]);
      return tx.query('update public.deliverable_plans set planned_qty = 6 where id = $1 and version = $2', [p.rows[0]!.id, p.rows[0]!.version]);
    });
    expect(res.affectedRows).toBe(1);
  });
});

// ---------------------------------------------------------------------------
describe('FR-05: requirement intake', () => {
  it('saves requirement, lines and products together and returns an ID and version', async () => {
    const r = await asUserCommit(db, leadA, (tx) => save(tx, null, null, payload(brandA, assetsA)));
    expect(r.human_id).toMatch(/^REQ-\d{5}$/);
    expect(r.version).toBe(1);
    const lines = await peekRows('select format, quantity from public.requirement_lines where requirement_id = $1 order by format', [r.id]);
    expect(lines).toEqual([{ format: 'static', quantity: 1 }, { format: 'video', quantity: 2 }]);
    const prods = await peekRows('select asset_id from public.requirement_products where requirement_id = $1', [r.id]);
    expect(prods).toEqual([{ asset_id: assetsA.product }]);
  });

  it('a bad product leaves nothing half-saved', async () => {
    await asUser(db, leadA, async (tx) => {
      await tx.query('savepoint before_save');
      await expect(save(tx, null, null, payload(brandA, assetsA, { title: 'Atomic test', product_ids: [assetsB.product] })))
        .rejects.toThrow(/product of the same brand/);
      await tx.query('rollback to savepoint before_save');
      const left = await tx.query("select id from public.requirements where title = 'Atomic test'");
      expect(left.rows).toHaveLength(0);
    });
  });

  it('editing replaces lines and products; a stale version is refused', async () => {
    const r = await asUserCommit(db, leadA, (tx) => save(tx, null, null, payload(brandA, assetsA)));
    const edited = await asUserCommit(db, leadA, (tx) =>
      save(tx, r.id, r.version, payload(brandA, assetsA, { lines: [{ format: 'static', quantity: 7 }], product_ids: [assetsA.product, assetsA.product2] })));
    expect(edited.version).toBe(2);
    expect(await peekRows('select format, quantity from public.requirement_lines where requirement_id = $1', [r.id]))
      .toEqual([{ format: 'static', quantity: 7 }]);
    expect(await peekRows('select count(*)::int as n from public.requirement_products where requirement_id = $1', [r.id])).toEqual([{ n: 2 }]);
    await expect(asUser(db, leadA, (tx) => save(tx, r.id, r.version, payload(brandA, assetsA)))).rejects.toThrow(/stale version/);
  });

  it('an editor cannot create or edit requirements', async () => {
    await expect(asUser(db, editorA, (tx) => save(tx, null, null, payload(brandA, assetsA)))).rejects.toThrow(/your role cannot/);
  });

  it('a lead cannot create work for another brand', async () => {
    await expect(asUser(db, leadA, (tx) => save(tx, null, null, payload(brandB, assetsB)))).rejects.toThrow(/row-level security/);
  });

  it.each([
    [{ due_date: null }, /due date is required/],
    [{ due_date: '2020-01-01' }, /in the past/],
    [{ lines: [] }, /format and quantity is required/],
    [{ objective: '  ' }, /objective is required/],
    [{ brief: '' }, /brief is required/],
  ])('submission is blocked when %j', async (over, message) => {
    await expect(asUser(db, leadA, async (tx) => {
      const r = await save(tx, null, null, payload(brandA, assetsA, over));
      await transition(tx, r.id, 'submitted', r.version);
    })).rejects.toThrow(message);
  });

  it('submission needs an active accountable owner', async () => {
    await expect(asUser(db, leadA, async (tx) => {
      const r = await save(tx, null, null, payload(brandA, assetsA));
      await tx.query('update public.requirements set owner_id = null where id = $1', [r.id]);
      await transition(tx, r.id, 'submitted', r.version + 1);
    })).rejects.toThrow(/accountable owner/);
  });

  it('the offer and products must belong to the same brand', async () => {
    await expect(asUser(db, leadA, (tx) => save(tx, null, null, payload(brandA, assetsA, { offer_asset_id: assetsB.offer }))))
      .rejects.toThrow(/offer of the same brand/);
    await expect(asUser(db, leadA, (tx) => save(tx, null, null, payload(brandA, assetsA, { offer_asset_id: assetsA.product }))))
      .rejects.toThrow(/offer of the same brand/);
  });

  it('warns about similar open work for the same brand only', async () => {
    const first = await asUserCommit(db, leadA, (tx) => save(tx, null, null, payload(brandA, assetsA, { title: 'Valentine reels', campaign: 'Love' })));
    const other = await asUserCommit(db, leadB, (tx) => save(tx, null, null, payload(brandB, assetsB, { title: 'Valentine reels' })));
    const dup = (user: string, brand: string, title: string, campaign: string | null, offer: string | null, exclude: string | null = null) =>
      asUser(db, user, async (tx) => (await tx.query<any>('select * from public.requirement_duplicates($1, $2, $3, $4, $5)', [brand, title, campaign, offer, exclude])).rows);

    expect((await dup(leadA, brandA, '  valentine REELS ', null, null)).map((r) => r.id)).toEqual([first.id]);
    expect(await dup(leadA, brandA, 'Valentine reels', null, null, first.id)).toEqual([]);
    expect((await dup(leadA, brandA, 'Another title', 'love', assetsA.offer)).map((r) => r.id)).toEqual([first.id]);
    expect(await dup(leadA, brandA, 'Another title', 'Love', null)).toEqual([]);
    expect(other.id).not.toBe(first.id);

    await db.query("update public.requirements set status = 'cancelled' where id = $1", [first.id]);
    expect(await dup(leadA, brandA, 'Valentine reels', null, null)).toEqual([]);
  });

  it('creates a draft from a template, with its default lines', async () => {
    const tpl = (await db.query<{ id: string }>(
      `insert into public.requirement_templates (brand_id, name, defaults)
       values ($1, 'Monthly reels pack', $2::jsonb) returning id`,
      [brandA, JSON.stringify({ objective: 'Reach', brief: 'Standard monthly pack', priority: 'high', lines: [{ format: 'video', quantity: 8 }, { format: 'static', quantity: 4 }] })])).rows[0]!.id;
    const created = await asUserCommit(db, leadA, async (tx) =>
      (await tx.query<{ r: { id: string } }>('select public.create_requirement_from_template($1, $2, $3, $4) as r', [tpl, brandA, 'January pack', futureDate(20)])).rows[0]!.r);
    const row = (await peekRows('select title, status, priority, objective from public.requirements where id = $1', [created.id]))[0];
    expect(row).toEqual({ title: 'January pack', status: 'draft', priority: 'high', objective: 'Reach' });
    expect(await peekRows('select format, quantity from public.requirement_lines where requirement_id = $1 order by format', [created.id]))
      .toEqual([{ format: 'static', quantity: 4 }, { format: 'video', quantity: 8 }]);

    await expect(asUser(db, leadB, (tx) => tx.query('select public.create_requirement_from_template($1, $2, $3, $4)', [tpl, brandB, 'x', futureDate(5)])))
      .rejects.toThrow(/template not found/);
    await expect(asUser(db, editorA, (tx) => tx.query('select public.create_requirement_from_template($1, $2, $3, $4)', [tpl, brandA, 'x', futureDate(5)])))
      .rejects.toThrow(/your role cannot/);
  });

  it('only drafts can be edited; an approved requirement needs a scope change', async () => {
    const approved = await approvedRequirement();
    await expect(asUser(db, leadA, (tx) => save(tx, approved.id, approved.version, payload(brandA, assetsA))))
      .rejects.toThrow(/approved requirement cannot be edited here/);
    const direct = await asUser(db, leadA, (tx) => tx.query("update public.requirements set title = 'sneaky' where id = $1", [approved.id]));
    expect(direct.affectedRows).toBe(0);
  });
});

// ---------------------------------------------------------------------------
describe('§3 exception: missing offer or product blocks approval and raises a query', () => {
  it('approve_requirement sends it back with a query for the requester; resubmitting resolves it', async () => {
    const draft = await asUserCommit(db, leadA, async (tx) => {
      const r = await save(tx, null, null, payload(brandA, assetsA, { offer_asset_id: null, product_ids: [] }));
      const t = await transition(tx, r.id, 'submitted', r.version);
      return { id: r.id, version: t.version };
    });

    const res = await asUserCommit(db, ops, (tx) => approve(tx, draft.id, draft.version));
    expect(res.approved).toBe(false);
    expect(res.gaps).toEqual(['an approved offer must be selected', 'at least one product must be selected']);

    const state = (await peekRows('select status from public.requirements where id = $1', [draft.id]))[0];
    expect(state.status).toBe('revision_requested');
    expect(await peekRows('select count(*)::int as n from public.creatives where requirement_id = $1', [draft.id])).toEqual([{ n: 0 }]);

    const q = await peekRows('select status, assigned_to, raised_by from public.requirement_queries where requirement_id = $1', [draft.id]);
    expect(q).toEqual([{ status: 'open', assigned_to: leadA, raised_by: ops }]);
    const notice = await peekRows("select recipient_user_id from public.notification_outbox where message_type = 'requirement.query_raised' and payload->>'requirement_id' = $1", [draft.id]);
    expect(notice).toEqual([{ recipient_user_id: leadA }]);

    // Requester fixes it and resubmits
    const fixed = await asUserCommit(db, leadA, async (tx) => {
      const saved = await save(tx, draft.id, res.version, payload(brandA, assetsA));
      return transition(tx, draft.id, 'submitted', saved.version);
    });
    expect((await peekRows('select status from public.requirement_queries where requirement_id = $1', [draft.id]))[0].status).toBe('resolved');
    const done = await asUserCommit(db, ops, (tx) => approve(tx, draft.id, fixed.version));
    expect(done.approved).toBe(true);
  });

  it('the plain transition cannot bypass the check', async () => {
    await expect(asUser(db, ops, async (tx) => {
      const r = await save(tx, null, null, payload(brandA, assetsA, { offer_asset_id: null }));
      const t = await transition(tx, r.id, 'submitted', r.version);
      await transition(tx, r.id, 'approved', t.version);
    })).rejects.toThrow(/cannot approve: an approved offer must be selected/);
  });

  it('an expired offer counts as missing', async () => {
    const expired = await asset(brandA, 'offer', 'Old sale', { from: '2026-01-01', to: '2026-06-30' });
    const draft = await asUserCommit(db, leadA, async (tx) => {
      const r = await save(tx, null, null, payload(brandA, assetsA, { offer_asset_id: expired }));
      const t = await transition(tx, r.id, 'submitted', r.version);
      return { id: r.id, version: t.version };
    });
    const res = await asUserCommit(db, ops, (tx) => approve(tx, draft.id, draft.version));
    expect(res.approved).toBe(false);
    expect(res.gaps![0]).toMatch(/offer "Old sale" expired on 2026-06-30/);
  });

  it('only operations can approve; stale versions and wrong states are refused', async () => {
    const draft = await asUserCommit(db, leadA, async (tx) => {
      const r = await save(tx, null, null, payload(brandA, assetsA));
      return { id: r.id, version: r.version };
    });
    await expect(asUser(db, ops, (tx) => approve(tx, draft.id, draft.version))).rejects.toThrow(/only a submitted requirement/);
    const sub = await asUserCommit(db, leadA, (tx) => transition(tx, draft.id, 'submitted', draft.version));
    await expect(asUser(db, leadA, (tx) => approve(tx, draft.id, sub.version))).rejects.toThrow(/only operations can approve/);
    await expect(asUser(db, ops, (tx) => approve(tx, draft.id, 1))).rejects.toThrow(/stale version/);
    await expect(asUser(db, leadB, (tx) => approve(tx, draft.id, sub.version))).rejects.toThrow(/only operations can approve/);
  });
});

// ---------------------------------------------------------------------------
describe('FR-06: approval expands into creatives with a first task each', () => {
  it('creates uniquely identified creatives in ideation, each with one unowned ideation task', async () => {
    const req = await approvedRequirement(brandA, assetsA, { lines: [{ format: 'video', quantity: 3 }, { format: 'static', quantity: 2 }] });

    const creatives = await peekRows('select human_id, type, status from public.creatives where requirement_id = $1 order by type, seq', [req.id]);
    expect(creatives).toHaveLength(5);
    expect(new Set(creatives.map((c) => c.human_id)).size).toBe(5);
    expect(creatives.map((c) => c.status)).toEqual(Array(5).fill('ideation'));
    expect(creatives.filter((c) => c.type === 'static').map((c) => c.human_id.slice(-4))).toEqual(['S001', 'S002']);

    const tasks = await peekRows(
      `select t.status, t.owner_id, d.code, t.priority from public.tasks t
         join public.departments d on d.id = t.department_id where t.requirement_id = $1`, [req.id]);
    expect(tasks).toHaveLength(5);
    expect(tasks.every((t) => t.status === 'not_started' && t.owner_id === null && t.code === 'IDEATION')).toBe(true);
    const perCreative = await peekRows('select count(*)::int as n from public.tasks where requirement_id = $1 group by creative_id', [req.id]);
    expect(perCreative.every((r) => r.n === 1)).toBe(true);
  });

  it('is idempotent: running the expansion again creates nothing', async () => {
    const req = await approvedRequirement();
    const again = await peekRows('select app.expand_requirement_creatives($1) as n', [req.id]);
    expect(again[0].n).toBe(0);
    expect(await peekRows('select count(*)::int as n from public.creatives where requirement_id = $1', [req.id])).toEqual([{ n: 3 }]);
  });

  it('tells the accountable owner and the ideation lead, once each', async () => {
    const req = await approvedRequirement();
    const to = await peekRows("select recipient_user_id from public.notification_outbox where message_type = 'requirement.approved' and payload->>'requirement_id' = $1 order by recipient_user_id", [req.id]);
    expect(to.map((r) => r.recipient_user_id).sort()).toEqual([leadA, ideaLead].sort());
  });

  it('the ideation lead sees the new tasks; an editor does not', async () => {
    const req = await approvedRequirement();
    const lead = await asUser(db, ideaLead, (tx) => tx.query('select id from public.tasks where requirement_id = $1', [req.id]));
    expect(lead.rows).toHaveLength(3);
    const editor = await asUser(db, editorA, (tx) => tx.query('select id from public.tasks where requirement_id = $1', [req.id]));
    expect(editor.rows).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
describe('FR-08: scope changes with reason, history and notifications', () => {
  it('a deadline change records the previous value, moves open task dates and notifies owners', async () => {
    const req = await approvedRequirement();
    const old = (await peekRows('select due_date::text as d from public.requirements where id = $1', [req.id]))[0].d;
    const newDue = futureDate(30);
    const aTask = (await peekRows('select id from public.tasks where requirement_id = $1 limit 1', [req.id]))[0].id;
    await db.query('update public.tasks set owner_id = $1 where id = $2', [writer, aTask]);

    const res = await asUserCommit(db, ops, (tx) => revise(tx, req.id, req.version, 'Client moved the launch', { due_date: newDue }));
    expect(res.revision_no).toBe(1);
    expect(res.before.due_date).toBe(old);
    expect(res.after.due_date).toBe(newDue);

    const rev = (await peekRows('select reason, changed_by, before->>\'due_date\' as b, after->>\'due_date\' as a from public.requirement_revisions where requirement_id = $1', [req.id]))[0];
    expect(rev).toEqual({ reason: 'Client moved the launch', changed_by: ops, b: old, a: newDue });

    const dues = await peekRows('select distinct due_date::text as d from public.tasks where requirement_id = $1', [req.id]);
    expect(dues).toEqual([{ d: newDue }]);

    const to = await peekRows("select recipient_user_id from public.notification_outbox where message_type = 'requirement.revised' and payload->>'requirement_id' = $1", [req.id]);
    expect(to.map((r) => r.recipient_user_id).sort()).toEqual([leadA, writer].sort());
  });

  it('keeps every revision in order; a second change gets number 2', async () => {
    const req = await approvedRequirement();
    const first = await asUserCommit(db, ops, (tx) => revise(tx, req.id, req.version, 'Raise priority', { priority: 'urgent' }));
    const second = await asUserCommit(db, ops, (tx) => revise(tx, req.id, first.version, 'Sharper brief', { brief: 'Only gifting for him' }));
    expect(second.revision_no).toBe(2);
    const rows = await peekRows('select revision_no, reason from public.requirement_revisions where requirement_id = $1 order by revision_no', [req.id]);
    expect(rows).toEqual([{ revision_no: 1, reason: 'Raise priority' }, { revision_no: 2, reason: 'Sharper brief' }]);
    await expect(db.query("update public.requirement_revisions set reason = 'edited'")).rejects.toThrow(/append-only/);
  });

  it('adding quantity creates only the extra creatives and tasks', async () => {
    const req = await approvedRequirement();
    await asUserCommit(db, ops, (tx) => revise(tx, req.id, req.version, 'Client wants more reels', { lines: [{ format: 'video', quantity: 5 }] }));
    const videos = await peekRows("select human_id from public.creatives where requirement_id = $1 and type = 'video' order by seq", [req.id]);
    expect(videos.map((c) => c.human_id.slice(-4))).toEqual(['V001', 'V002', 'V003', 'V004', 'V005']);
    expect(await peekRows('select count(*)::int as n from public.tasks where requirement_id = $1', [req.id])).toEqual([{ n: 6 }]);
  });

  it('reducing quantity cancels only unstarted creatives and their tasks; extra later gets new numbers', async () => {
    const req = await approvedRequirement(brandA, assetsA, { lines: [{ format: 'video', quantity: 4 }] });
    const step1 = await asUserCommit(db, ops, (tx) => revise(tx, req.id, req.version, 'Budget cut', { lines: [{ format: 'video', quantity: 1 }] }));
    const status = await peekRows("select human_id, status from public.creatives where requirement_id = $1 order by seq", [req.id]);
    expect(status.map((c) => c.status)).toEqual(['ideation', 'cancelled', 'cancelled', 'cancelled']);
    const openTasks = await peekRows("select count(*)::int as n from public.tasks where requirement_id = $1 and status <> 'cancelled'", [req.id]);
    expect(openTasks).toEqual([{ n: 1 }]);

    await asUserCommit(db, ops, (tx) => revise(tx, req.id, step1.version, 'Budget restored', { lines: [{ format: 'video', quantity: 2 }] }));
    const live = await peekRows("select human_id from public.creatives where requirement_id = $1 and status <> 'cancelled' order by seq", [req.id]);
    expect(live.map((c) => c.human_id.slice(-4))).toEqual(['V001', 'V005']);
  });

  it('work in progress or delivered cannot be cancelled by a reduction', async () => {
    const req = await approvedRequirement(brandA, assetsA, { lines: [{ format: 'video', quantity: 3 }] });
    const vids = await peekRows("select id from public.creatives where requirement_id = $1 order by seq", [req.id]);
    await db.query("update public.tasks set status = 'in_progress' where creative_id = $1", [vids[2].id]);
    await db.query("update public.creatives set status = 'delivered', delivered_at = now() where id = $1", [vids[1].id]);
    await expect(asUser(db, ops, (tx) => revise(tx, req.id, req.version, 'Cut', { lines: [{ format: 'video', quantity: 0 }] })))
      .rejects.toThrow(/only 1 creative\(s\) are still unstarted/);
    expect((await peekRows("select count(*)::int as n from public.creatives where requirement_id = $1 and status = 'cancelled'", [req.id]))[0].n).toBe(0);
  });

  it('needs a reason, a real change, a valid date, a current version and an approved requirement', async () => {
    const req = await approvedRequirement();
    await expect(asUser(db, ops, (tx) => revise(tx, req.id, req.version, '  ', { priority: 'high' }))).rejects.toThrow(/reason is required/);
    await expect(asUser(db, ops, (tx) => revise(tx, req.id, req.version, 'x', { priority: 'normal' }))).rejects.toThrow(/nothing was changed/);
    await expect(asUser(db, ops, (tx) => revise(tx, req.id, req.version, 'x', { due_date: '2020-01-01' }))).rejects.toThrow(/in the past/);
    await expect(asUser(db, ops, (tx) => revise(tx, req.id, req.version + 5, 'x', { priority: 'high' }))).rejects.toThrow(/stale version/);
    await expect(asUser(db, ops, (tx) => revise(tx, req.id, req.version, 'x', { offer_asset_id: assetsA.offer }))).rejects.toThrow(/cannot change "offer_asset_id"/);
    const draft = await asUserCommit(db, leadA, (tx) => save(tx, null, null, payload(brandA, assetsA)));
    await expect(asUser(db, ops, (tx) => revise(tx, draft.id, draft.version, 'x', { priority: 'high' }))).rejects.toThrow(/only an approved requirement/);
  });

  it('only operations can change scope', async () => {
    const req = await approvedRequirement();
    await expect(asUser(db, leadA, (tx) => revise(tx, req.id, req.version, 'x', { priority: 'high' }))).rejects.toThrow(/only operations/);
    await expect(asUser(db, editorA, (tx) => revise(tx, req.id, req.version, 'x', { priority: 'high' }))).rejects.toThrow(/only operations/);
    await expect(asUser(db, admin, (tx) => revise(tx, req.id, req.version, 'Admin override', { priority: 'high' }))).resolves.toMatchObject({ revision_no: 1 });
  });
});
