import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite, Transaction } from '@electric-sql/pglite';
import { asUser, asUserCommit, createBrand, createTestDb, createUser, futureDate } from './support/db';

type Tx = Transaction | PGlite;
type Saved = { concept_id: string; human_id: string; version: number; version_id: string; version_no: number; status: string };

let db: PGlite;
let brandA: string;
let brandB: string;
let admin: string;
let ops: string;
let leadA: string; // requirement owner / requester, operations department
let leadB: string;
let ideaLead: string; // ideation department lead, brand A
let writer: string; // ideation staff, brand A
let writer2: string; // second ideation writer, brand A
let writerB: string;
let editorA: string;
let prodLead: string;
let designLead: string;
let assetsA: { offer: string; product: string; product2: string };
let assetsB: { offer: string; product: string };

const peek = async <T = any>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;

async function asset(brand: string, kind: string, name: string, opts: { from?: string; to?: string | null } = {}) {
  const res = await db.query<{ id: string }>(
    `insert into public.brand_assets (brand_id, kind, name, effective_from, effective_to)
     values ($1, $2, $3, coalesce($4::date, (now() at time zone 'Asia/Kolkata')::date - 1), $5::date) returning id`,
    [brand, kind, name, opts.from ?? null, opts.to ?? null],
  );
  return res.rows[0]!.id;
}

let offerSeq = 0;
const ownOffer = (opts: { from?: string; to?: string | null } = {}, brand = brandA) =>
  asset(brand, 'offer', `Offer ${++offerSeq}`, opts);

// ---- requirement plumbing (Phase 2 functions) ------------------------------
async function transitionEntity(tx: Tx, entity: string, id: string, to: string, version: number, reason?: string) {
  const res = await tx.query<{ t: { version: number } }>(
    'select public.transition($1, $2, $3, $4, $5) as t', [entity, id, to, version, reason ?? null]);
  return res.rows[0]!.t;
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

async function approvedRequirement(brand = brandA, assets: { offer: string; product: string } = assetsA, over: Record<string, unknown> = {}) {
  const creator = brand === brandA ? leadA : leadB;
  const draft = await asUserCommit(db, creator, async (tx) => {
    const r = await tx.query<{ r: { id: string; version: number } }>(
      'select public.save_requirement($1, $2, $3::jsonb) as r', [null, null, JSON.stringify(payload(brand, assets, over))]);
    const t = await transitionEntity(tx, 'requirement', r.rows[0]!.r.id, 'submitted', r.rows[0]!.r.version);
    return { id: r.rows[0]!.r.id, version: t.version };
  });
  const res = await asUserCommit(db, ops, (tx) => tx.query<{ r: { approved: boolean; version: number } }>(
    'select public.approve_requirement($1, $2) as r', [draft.id, draft.version]));
  expect(res.rows[0]!.r.approved).toBe(true);
  return { id: draft.id, version: res.rows[0]!.r.version };
}

type Creative = { id: string; type: string; human_id: string };
async function fresh(over: Record<string, unknown> = {}, brand = brandA, assets: { offer: string; product: string } = assetsA) {
  const req = await approvedRequirement(brand, assets, over);
  const rows = await peek<Creative>(
    'select id, type, human_id from public.creatives where requirement_id = $1 order by type desc, seq', [req.id]);
  return { req, videos: rows.filter((r) => r.type === 'video'), statics: rows.filter((r) => r.type === 'static') };
}

// ---- concept plumbing ------------------------------------------------------
const videoData = (over: Record<string, unknown> = {}) => ({
  angle: 'Gifting for her',
  tags: ['Diwali', 'gifting'],
  hook: 'What if gold could say thank you?',
  script: 'Scene one: a mother opens a small red box.',
  storyboard: 'Frame 1 box, frame 2 smile',
  production_route: 'shoot',
  source_verified: true,
  source_note: 'Offer sheet v3',
  ...over,
});
const staticData = (over: Record<string, unknown> = {}) => ({
  angle: 'Offer card',
  static_brief: 'Festive banner with the offer in the top third',
  source_verified: true,
  ...over,
});

async function saveConcept(tx: Tx, creative: string, version: number | null, data: object): Promise<Saved> {
  const res = await tx.query<{ r: Saved }>('select public.save_concept($1, $2, $3::jsonb) as r', [creative, version, JSON.stringify(data)]);
  return res.rows[0]!.r;
}
const submit = (tx: Tx, s: { concept_id: string; version: number }) =>
  transitionEntity(tx, 'concept', s.concept_id, 'submitted', s.version);
async function review(tx: Tx, id: string, version: number, decision: string, feedback: string | null = null) {
  const res = await tx.query<{ r: { version: number; route?: string; task_id?: string; version_no?: number } }>(
    'select public.review_concept($1, $2, $3, $4) as r', [id, version, decision, feedback]);
  return res.rows[0]!.r;
}
async function reviseConcept(tx: Tx, id: string, version: number) {
  const res = await tx.query<{ r: Saved }>('select public.revise_concept($1, $2) as r', [id, version]);
  return res.rows[0]!.r;
}
async function withdraw(tx: Tx, id: string, version: number, reason: string) {
  const res = await tx.query<{ r: { status: string; version: number } }>(
    'select public.withdraw_concept_approval($1, $2, $3) as r', [id, version, reason]);
  return res.rows[0]!.r;
}

async function submittedConcept(creative: string, data: object = videoData(), author = writer) {
  return asUserCommit(db, author, async (tx) => {
    const s = await saveConcept(tx, creative, null, data);
    const t = await submit(tx, s);
    return { id: s.concept_id, version: t.version };
  });
}
async function approvedConcept(creative: string, data: object = videoData(), author = writer, reviewer = ideaLead) {
  const c = await submittedConcept(creative, data, author);
  const r = await asUserCommit(db, reviewer, (tx) => review(tx, c.id, c.version, 'approved'));
  return { id: c.id, version: r.version, result: r };
}

const concept = async (id: string) => (await peek('select * from public.concepts where id = $1', [id]))[0];
const creativeStatus = async (id: string) => (await peek<{ status: string }>('select status from public.creatives where id = $1', [id]))[0]!.status;
const tasksFor = (creative: string) => peek<{ id: string; status: string; code: string; title: string }>(
  `select t.id, t.status, d.code, t.title from public.tasks t join public.departments d on d.id = t.department_id
   where t.creative_id = $1 order by t.created_at, t.title`, [creative]);
const downstream = async (creative: string, open = false) =>
  (await tasksFor(creative)).filter((t) => ['TALENT', 'PROD', 'EDIT', 'DESIGN'].includes(t.code)
    && (!open || !['completed', 'cancelled'].includes(t.status)));
const istToday = async () => (await peek<{ d: string }>("select ((now() at time zone 'Asia/Kolkata')::date)::text as d"))[0]!.d;
const outbox = (type: string, conceptId: string) => peek<{ recipient_user_id: string; payload: any }>(
  "select recipient_user_id, payload from public.notification_outbox where message_type = $1 and payload ->> 'concept_id' = $2",
  [type, conceptId]);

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
  writer2 = await createUser(db, { name: 'Writer two', roles: ['ideation'], brands: [brandA], department: 'IDEATION' });
  writerB = await createUser(db, { name: 'Writer B', roles: ['ideation'], brands: [brandB], department: 'IDEATION' });
  editorA = await createUser(db, { name: 'Editor', roles: ['editor'], brands: [brandA], department: 'EDIT' });
  prodLead = await createUser(db, { name: 'Production lead', roles: ['dept_lead'], brands: [brandA], department: 'PROD' });
  designLead = await createUser(db, { name: 'Design lead', roles: ['dept_lead'], brands: [brandA], department: 'DESIGN' });
  assetsA = {
    offer: await asset(brandA, 'offer', 'Festive offer'),
    product: await asset(brandA, 'product', 'Gold chain'),
    product2: await asset(brandA, 'product', 'Silver ring'),
  };
  assetsB = { offer: await asset(brandB, 'offer', 'Welcome offer'), product: await asset(brandB, 'product', 'Tea box') };
}, 60_000);

// ---------------------------------------------------------------------------
describe('FR-10: drafting concepts and versions', () => {
  it('an ideation writer starts a concept; product and offer default from the requirement; tags are tidied', async () => {
    const { videos } = await fresh();
    const s = await asUserCommit(db, writer, (tx) =>
      saveConcept(tx, videos[0]!.id, null, videoData({ tags: [' Diwali ', 'diwali', 'Gifting', ''] })));
    expect(s.status).toBe('draft');
    expect(s.version_no).toBe(1);
    expect(s.human_id).toMatch(/^C-\d{5}$/);

    const c = await concept(s.concept_id);
    expect(c.product_asset_id).toBe(assetsA.product);
    expect(c.tags).toEqual(['diwali', 'gifting']);
    expect(c.created_by).toBe(writer);
    const v = (await peek('select * from public.concept_versions where concept_id = $1', [s.concept_id]))[0];
    expect(v.offer_asset_id).toBe(assetsA.offer);
    expect(v.source_verified_by).toBe(writer);
    expect(v.source_verified_at).not.toBeNull();
    expect(v.submitted_at).toBeNull();
  });

  it('editing the draft updates the same version; a stale edit is refused', async () => {
    const { videos } = await fresh();
    const s = await asUserCommit(db, writer, (tx) => saveConcept(tx, videos[0]!.id, null, videoData()));
    const e = await asUserCommit(db, writer, (tx) => saveConcept(tx, videos[0]!.id, s.version, { hook: 'A sharper hook' }));
    expect(e.version_no).toBe(1);
    expect(e.version).toBeGreaterThan(s.version);
    const rows = await peek('select hook from public.concept_versions where concept_id = $1', [s.concept_id]);
    expect(rows).toEqual([{ hook: 'A sharper hook' }]);

    await expect(asUser(db, writer, (tx) => saveConcept(tx, videos[0]!.id, s.version, { hook: 'Old tab' })))
      .rejects.toThrow(/stale version/);
  });

  it('only ideation staff and operations can write; other brands cannot see the creative', async () => {
    const { videos } = await fresh();
    await expect(asUser(db, editorA, (tx) => saveConcept(tx, videos[0]!.id, null, videoData())))
      .rejects.toThrow(/cannot write concepts/);
    await expect(asUser(db, leadA, (tx) => saveConcept(tx, videos[0]!.id, null, videoData())))
      .rejects.toThrow(/cannot write concepts/);
    await expect(asUser(db, writerB, (tx) => saveConcept(tx, videos[0]!.id, null, videoData())))
      .rejects.toThrow(/not found/);
    const ok = await asUser(db, ops, (tx) => saveConcept(tx, videos[0]!.id, null, videoData()));
    expect(ok.status).toBe('draft');
  });

  it('a concept can only start while the creative is in ideation', async () => {
    const { videos } = await fresh();
    await db.query("update public.creatives set status = 'planned' where id = $1", [videos[0]!.id]);
    await expect(asUser(db, writer, (tx) => saveConcept(tx, videos[0]!.id, null, videoData())))
      .rejects.toThrow(/in ideation/);
  });

  it('one concept per creative: only the author or an ideation lead edits the draft', async () => {
    const { videos } = await fresh();
    const s = await asUserCommit(db, writer, (tx) => saveConcept(tx, videos[0]!.id, null, videoData()));
    await expect(asUser(db, writer2, (tx) => saveConcept(tx, videos[0]!.id, s.version, { hook: 'Hijack' })))
      .rejects.toThrow(/only the author or an ideation lead/);
    const byLead = await asUser(db, ideaLead, (tx) => saveConcept(tx, videos[0]!.id, s.version, { hook: 'Lead polish' }));
    expect(byLead.concept_id).toBe(s.concept_id);
  });

  it('a static brief always routes to design and cannot be given a shoot route; a video cannot be design', async () => {
    const { videos, statics } = await fresh();
    await expect(asUser(db, writer, (tx) => saveConcept(tx, statics[0]!.id, null, staticData({ production_route: 'shoot' }))))
      .rejects.toThrow(/static brief goes to design/);
    const s = await asUserCommit(db, writer, (tx) => saveConcept(tx, statics[0]!.id, null, staticData()));
    const v = (await peek('select production_route from public.concept_versions where id = $1', [s.version_id]))[0];
    expect(v.production_route).toBe('design');

    await expect(asUser(db, writer, (tx) => saveConcept(tx, videos[0]!.id, null, videoData({ production_route: 'design' }))))
      .rejects.toThrow(/needs a shoot or existing-footage route/);
  });

  it('offer and product must belong to the concept\'s brand', async () => {
    const { videos } = await fresh();
    await expect(asUser(db, writer, (tx) => saveConcept(tx, videos[0]!.id, null, videoData({ offer_asset_id: assetsB.offer }))))
      .rejects.toThrow(/offer asset of this brand/);
    await expect(asUser(db, writer, (tx) => saveConcept(tx, videos[0]!.id, null, videoData({ product_asset_id: assetsB.product }))))
      .rejects.toThrow(/product asset of this brand/);
  });

  it('at most ten short tags', async () => {
    const { videos } = await fresh();
    const eleven = Array.from({ length: 11 }, (_, i) => `tag${i}`);
    await expect(asUser(db, writer, (tx) => saveConcept(tx, videos[0]!.id, null, videoData({ tags: eleven }))))
      .rejects.toThrow(/tags_check/);
    await expect(asUser(db, writer, (tx) => saveConcept(tx, videos[0]!.id, null, videoData({ tags: ['x'.repeat(41)] }))))
      .rejects.toThrow(/tags_check/);
  });

  it('the browser cannot write concept tables directly', async () => {
    const { videos } = await fresh();
    const s = await asUserCommit(db, writer, (tx) => saveConcept(tx, videos[0]!.id, null, videoData()));
    await expect(asUser(db, writer, (tx) => tx.query("update public.concepts set status = 'approved' where id = $1", [s.concept_id])))
      .rejects.toThrow(/permission denied/);
    await expect(asUser(db, writer, (tx) => tx.query("update public.concept_versions set hook = 'x' where id = $1", [s.version_id])))
      .rejects.toThrow(/permission denied/);
    await expect(asUser(db, ideaLead, (tx) =>
      tx.query("insert into public.concept_reviews (concept_id, version_id, decision) values ($1, $2, 'approved')", [s.concept_id, s.version_id])))
      .rejects.toThrow(/permission denied/);
  });
});

// ---------------------------------------------------------------------------
describe('FR-10: offer and source verification before submission', () => {
  it('lists everything missing', async () => {
    const { videos } = await fresh();
    await expect(asUser(db, writer, async (tx) => {
      const s = await saveConcept(tx, videos[0]!.id, null, { angle: 'Just an idea' });
      await submit(tx, s);
    })).rejects.toThrow(/cannot submit: add the hook; add the script; choose shoot or existing footage; confirm the offer and source/);
  });

  it('an unverified source blocks submission', async () => {
    const { videos } = await fresh();
    await expect(asUser(db, writer, async (tx) => {
      const s = await saveConcept(tx, videos[0]!.id, null, videoData({ source_verified: false }));
      await submit(tx, s);
    })).rejects.toThrow(/confirm the offer and source have been verified/);
  });

  it('a missing or expired offer blocks submission', async () => {
    const expired = await ownOffer({ from: futureDate(-60), to: futureDate(-30) });
    const { videos } = await fresh();
    await expect(asUser(db, writer, async (tx) => {
      const s = await saveConcept(tx, videos[0]!.id, null, videoData({ offer_asset_id: expired }));
      await submit(tx, s);
    })).rejects.toThrow(/not in effect today/);
    await expect(asUser(db, writer, async (tx) => {
      const s = await saveConcept(tx, videos[0]!.id, null, videoData({ offer_asset_id: null }));
      await submit(tx, s);
    })).rejects.toThrow(/select the offer this concept promotes/);
  });

  it('a static brief needs its brief text, not a hook or script', async () => {
    const { statics } = await fresh();
    await expect(asUser(db, writer, async (tx) => {
      const s = await saveConcept(tx, statics[0]!.id, null, staticData({ static_brief: null }));
      await submit(tx, s);
    })).rejects.toThrow(/add the static design brief/);
    const ok = await submittedConcept(statics[0]!.id, staticData());
    expect((await concept(ok.id)).status).toBe('submitted');
  });

  it('only the author or an ideation lead can submit', async () => {
    const { videos } = await fresh();
    const s = await asUserCommit(db, writer, (tx) => saveConcept(tx, videos[0]!.id, null, videoData()));
    await expect(asUser(db, writer2, (tx) => submit(tx, s))).rejects.toThrow(/only the author or an ideation lead/);
    const t = await asUser(db, ideaLead, (tx) => submit(tx, s));
    expect(t.version).toBeGreaterThan(s.version);
  });

  it('a submitted version is frozen: it cannot be edited, replaced or deleted', async () => {
    const { videos } = await fresh();
    const c = await submittedConcept(videos[0]!.id);
    await expect(db.query("update public.concept_versions set hook = 'sneaky' where concept_id = $1", [c.id]))
      .rejects.toThrow(/submitted and is locked/);
    await expect(db.query('delete from public.concept_versions where concept_id = $1', [c.id]))
      .rejects.toThrow(/append-only/);
    await expect(asUser(db, writer, (tx) => saveConcept(tx, videos[0]!.id, c.version, { hook: 'Too late' })))
      .rejects.toThrow(/waiting for review/);
    const v = (await peek('select submitted_at, offer_snapshot from public.concept_versions where concept_id = $1', [c.id]))[0];
    expect(v.submitted_at).not.toBeNull();
    expect(v.offer_snapshot.name).toBe('Festive offer');
  });
});

// ---------------------------------------------------------------------------
describe('FR-11: review, feedback, revision and locking', () => {
  it('who sees a concept: ideation side while it is work in progress, everyone on the brand once approved', async () => {
    const { videos } = await fresh();
    const c = await submittedConcept(videos[0]!.id);
    const count = async (user: string) =>
      (await asUser(db, user, (tx) => tx.query('select id from public.concepts where id = $1', [c.id]))).rows.length;
    for (const u of [writer, writer2, ideaLead, ops, admin]) expect(await count(u)).toBe(1);
    for (const u of [editorA, leadA, leadB, writerB]) expect(await count(u)).toBe(0);

    await asUserCommit(db, ideaLead, (tx) => review(tx, c.id, c.version, 'approved'));
    for (const u of [writer, editorA, leadA, prodLead]) expect(await count(u)).toBe(1);
    for (const u of [leadB, writerB]) expect(await count(u)).toBe(0);
  });

  it('approval locks the exact version and records the decision', async () => {
    const { videos } = await fresh();
    const c = await submittedConcept(videos[0]!.id);
    const v1 = (await peek('select id from public.concept_versions where concept_id = $1', [c.id]))[0].id;
    const r = await asUserCommit(db, ideaLead, (tx) => review(tx, c.id, c.version, 'approved'));
    expect(r.version).toBeGreaterThan(c.version);

    const con = await concept(c.id);
    expect(con.status).toBe('approved');
    expect(con.approved_version_id).toBe(v1);
    expect(con.approved_at).not.toBeNull();
    const rv = (await peek('select * from public.concept_reviews where concept_id = $1', [c.id]))[0];
    expect(rv.decision).toBe('approved');
    expect(rv.decided_by).toBe(ideaLead);
    expect(rv.version_id).toBe(v1);
    await expect(db.query("update public.concept_versions set script = 'rewritten' where id = $1", [v1])).rejects.toThrow(/locked/);
    await expect(db.query("update public.concept_reviews set decision = 'rejected' where concept_id = $1", [c.id]))
      .rejects.toThrow(/cannot be edited/);
  });

  it('rejection needs feedback; the concept stays in ideation and the author sees the feedback', async () => {
    const { videos } = await fresh();
    const c = await submittedConcept(videos[0]!.id);
    await expect(asUser(db, ideaLead, (tx) => review(tx, c.id, c.version, 'rejected', '   ')))
      .rejects.toThrow(/feedback is required/);
    await expect(asUser(db, ideaLead, (tx) => review(tx, c.id, c.version, 'rejected', null)))
      .rejects.toThrow(/feedback is required/);

    const r = await asUserCommit(db, ideaLead, (tx) => review(tx, c.id, c.version, 'rejected', 'Hook is too generic'));
    expect((await concept(c.id)).status).toBe('rejected');
    expect(await creativeStatus(videos[0]!.id)).toBe('ideation');
    expect(await downstream(videos[0]!.id)).toHaveLength(0);

    const fb = await asUser(db, writer, (tx) =>
      tx.query('select decision, feedback from public.concept_reviews where concept_id = $1', [c.id]));
    expect(fb.rows).toEqual([{ decision: 'rejected', feedback: 'Hook is too generic' }]);
    const audit = await peek("select reason from public.audit_events where entity_type = 'concept' and entity_id = $1 and action = 'transition' order by occurred_at desc limit 1", [c.id]);
    expect(audit[0].reason).toBe('Hook is too generic');
    expect(r.version).toBeGreaterThan(c.version);

    const note = await outbox('concept.rejected', c.id);
    expect(note.map((n) => n.recipient_user_id)).toEqual([writer]);
    expect(note[0]!.payload.feedback).toBe('Hook is too generic');
  });

  it('the plain status change cannot approve or reject without a review record', async () => {
    const { videos } = await fresh();
    const c = await submittedConcept(videos[0]!.id);
    await expect(asUser(db, ideaLead, (tx) => transitionEntity(tx, 'concept', c.id, 'approved', c.version)))
      .rejects.toThrow(/through review_concept/);
    await expect(asUser(db, ideaLead, (tx) => transitionEntity(tx, 'concept', c.id, 'rejected', c.version, 'no thanks')))
      .rejects.toThrow(/through review_concept/);
    expect((await concept(c.id)).status).toBe('submitted');
  });

  it('only ideation leads and operations review, and never their own concept', async () => {
    const { videos } = await fresh();
    const mine = await submittedConcept(videos[0]!.id, videoData(), ideaLead);
    await expect(asUser(db, ideaLead, (tx) => review(tx, mine.id, mine.version, 'approved')))
      .rejects.toThrow(/cannot approve your own concept/);

    const c = await submittedConcept(videos[1]!.id);
    await expect(asUser(db, writer2, (tx) => review(tx, c.id, c.version, 'approved'))).rejects.toThrow(/role cannot move concept/);
    await expect(asUser(db, leadA, (tx) => review(tx, c.id, c.version, 'approved'))).rejects.toThrow(/not found/);
    await expect(asUser(db, editorA, (tx) => review(tx, c.id, c.version, 'approved'))).rejects.toThrow(/not found/);

    const byOps = await asUserCommit(db, ops, (tx) => review(tx, mine.id, mine.version, 'approved'));
    expect(byOps.route).toBe('shoot');
  });

  it('review is refused on a stale version, a draft, or an already decided concept', async () => {
    const { videos } = await fresh();
    const c = await submittedConcept(videos[0]!.id);
    await expect(asUser(db, ideaLead, (tx) => review(tx, c.id, c.version - 1, 'approved'))).rejects.toThrow(/stale version/);
    const r = await asUserCommit(db, ideaLead, (tx) => review(tx, c.id, c.version, 'rejected', 'Not yet'));
    await expect(asUser(db, ideaLead, (tx) => review(tx, c.id, r.version, 'approved'))).rejects.toThrow(/only a submitted concept/);

    const draft = await asUserCommit(db, writer, (tx) => saveConcept(tx, videos[1]!.id, null, videoData()));
    await expect(asUser(db, ideaLead, (tx) => review(tx, draft.concept_id, draft.version, 'approved')))
      .rejects.toThrow(/only a submitted concept/);
    await expect(asUser(db, ideaLead, (tx) => review(tx, c.id, r.version, 'maybe'))).rejects.toThrow(/approved or rejected/);
  });

  it('a rejected concept is revised into a new version; the original stays; the revision is approved', async () => {
    const { videos } = await fresh();
    const c = await submittedConcept(videos[0]!.id);
    const originalHook = videoData().hook;
    const rej = await asUserCommit(db, ideaLead, (tx) => review(tx, c.id, c.version, 'rejected', 'Hook is too generic'));

    await expect(asUser(db, writer, (tx) => saveConcept(tx, videos[0]!.id, rej.version, { hook: 'Edit in place' })))
      .rejects.toThrow(/revise it to start a new version/);
    await expect(asUser(db, writer2, (tx) => reviseConcept(tx, c.id, rej.version))).rejects.toThrow(/only the author or an ideation lead/);

    const rv = await asUserCommit(db, writer, (tx) => reviseConcept(tx, c.id, rej.version));
    expect(rv.version_no).toBe(2);
    expect(rv.status).toBe('draft');

    // The new version starts as a copy and has to be re-verified and explained before it can be submitted.
    await expect(asUser(db, writer, (tx) => submit(tx, { concept_id: c.id, version: rv.version })))
      .rejects.toThrow(/describe what changed.*verified/s);

    const edited = await asUserCommit(db, writer, (tx) =>
      saveConcept(tx, videos[0]!.id, rv.version, { hook: 'Sharper hook', change_note: 'Rewrote the hook', source_verified: true }));
    const sub = await asUserCommit(db, writer, (tx) => submit(tx, { concept_id: c.id, version: edited.version }));
    await asUserCommit(db, ideaLead, (tx) => review(tx, c.id, sub.version, 'approved'));

    const versions = await peek('select version_no, hook, change_note, submitted_at from public.concept_versions where concept_id = $1 order by version_no', [c.id]);
    expect(versions.map((v) => v.version_no)).toEqual([1, 2]);
    expect(versions[0].hook).toBe(originalHook);
    expect(versions[1].hook).toBe('Sharper hook');
    expect(versions[1].change_note).toBe('Rewrote the hook');
    expect(versions.every((v) => v.submitted_at !== null)).toBe(true);

    const con = await concept(c.id);
    const v2 = (await peek('select id from public.concept_versions where concept_id = $1 and version_no = 2', [c.id]))[0].id;
    expect(con.status).toBe('approved');
    expect(con.approved_version_id).toBe(v2);
    const decisions = await peek('select v.version_no, r.decision from public.concept_reviews r join public.concept_versions v on v.id = r.version_id where r.concept_id = $1 order by v.version_no', [c.id]);
    expect(decisions).toEqual([{ version_no: 1, decision: 'rejected' }, { version_no: 2, decision: 'approved' }]);
  });

  it('submission and approval notify the right people, never the actor', async () => {
    const { videos } = await fresh();
    const c = await submittedConcept(videos[0]!.id);
    const submitted = await outbox('concept.submitted', c.id);
    expect(new Set(submitted.map((n) => n.recipient_user_id))).toEqual(new Set([ideaLead, leadA]));

    await asUserCommit(db, ideaLead, (tx) => review(tx, c.id, c.version, 'approved'));
    const approved = await outbox('concept.approved', c.id);
    expect(new Set(approved.map((n) => n.recipient_user_id))).toEqual(new Set([writer, leadA, prodLead]));
    expect(approved[0]!.payload.route).toBe('shoot');
  });
});

// ---------------------------------------------------------------------------
describe('FR-12: routing on approval creates exactly one downstream task', () => {
  it('a video that needs a shoot goes to production', async () => {
    const { videos } = await fresh();
    const a = await approvedConcept(videos[0]!.id, videoData({ production_route: 'shoot' }));
    expect(a.result.route).toBe('shoot');

    const tasks = await tasksFor(videos[0]!.id);
    expect(tasks.filter((t) => t.code !== 'IDEATION')).toHaveLength(1);
    const prod = tasks.find((t) => t.code === 'PROD')!;
    expect(prod.status).toBe('not_started');
    expect(prod.title).toBe(`Plan shoot for ${videos[0]!.human_id}`);
    expect(tasks.find((t) => t.code === 'IDEATION')!.status).toBe('completed');
    expect(await creativeStatus(videos[0]!.id)).toBe('talent_shoot');

    const rv = (await peek('select route, task_id from public.concept_reviews where concept_id = $1', [a.id]))[0];
    expect(rv).toEqual({ route: 'shoot', task_id: prod.id });
    const audit = await peek("select after from public.audit_events where action = 'creative.routed' and entity_id = $1", [videos[0]!.id]);
    expect(audit[0].after.route).toBe('shoot');
  });

  it('a video with footage already shot goes straight to editing, with no shoot task', async () => {
    const { videos } = await fresh();
    await approvedConcept(videos[0]!.id, videoData({ production_route: 'existing_footage' }));
    const tasks = await tasksFor(videos[0]!.id);
    expect(tasks.filter((t) => t.code !== 'IDEATION').map((t) => t.code)).toEqual(['EDIT']);
    expect(await creativeStatus(videos[0]!.id)).toBe('editing');
  });

  it('a static brief goes to design and creates no shoot task', async () => {
    const { statics } = await fresh();
    await approvedConcept(statics[0]!.id, staticData());
    const tasks = await tasksFor(statics[0]!.id);
    expect(tasks.filter((t) => t.code !== 'IDEATION').map((t) => t.code)).toEqual(['DESIGN']);
    expect(tasks.some((t) => ['PROD', 'TALENT', 'EDIT'].includes(t.code))).toBe(false);
    expect(await creativeStatus(statics[0]!.id)).toBe('design');
  });

  it('the downstream task inherits the requirement\'s priority and due date', async () => {
    const due = futureDate(21);
    const { videos } = await fresh({ priority: 'urgent', due_date: due });
    await approvedConcept(videos[0]!.id);
    const t = (await peek("select t.priority, t.due_date::text as due, t.owner_id from public.tasks t join public.departments d on d.id = t.department_id where t.creative_id = $1 and d.code = 'PROD'", [videos[0]!.id]))[0];
    expect(t).toEqual({ priority: 'urgent', due, owner_id: null });
  });

  it('a second approval attempt creates nothing more', async () => {
    const { videos } = await fresh();
    const a = await approvedConcept(videos[0]!.id);
    await expect(asUser(db, ops, (tx) => review(tx, a.id, a.version, 'approved'))).rejects.toThrow(/only a submitted concept/);
    await expect(asUser(db, ops, (tx) => transitionEntity(tx, 'concept', a.id, 'approved', a.version))).rejects.toThrow(/not allowed/);
    expect(await downstream(videos[0]!.id)).toHaveLength(1);
  });

  it('a rejected concept routes nothing until it is revised and approved', async () => {
    const { videos } = await fresh();
    const c = await submittedConcept(videos[0]!.id);
    await asUserCommit(db, ideaLead, (tx) => review(tx, c.id, c.version, 'rejected', 'Try a different angle'));
    expect(await downstream(videos[0]!.id)).toHaveLength(0);
    expect(await creativeStatus(videos[0]!.id)).toBe('ideation');
    const open = (await tasksFor(videos[0]!.id)).find((t) => t.code === 'IDEATION')!;
    expect(open.status).not.toBe('completed');
  });

  it('once routed the creative no longer counts as unstarted for quantity cuts', async () => {
    const { req, videos } = await fresh({ lines: [{ format: 'video', quantity: 1 }] });
    await approvedConcept(videos[0]!.id);
    await expect(asUser(db, ops, (tx) => tx.query(
      'select public.revise_requirement($1, $2, $3, $4::jsonb)',
      [req.id, req.version, 'Cut the budget', JSON.stringify({ lines: [{ format: 'video', quantity: 0 }] })],
    ))).rejects.toThrow();
  });
});

// ---------------------------------------------------------------------------
describe('Withdrawing approvals', () => {
  it('operations or an ideation lead can withdraw an approval with a reason; unstarted work is cancelled', async () => {
    const { videos } = await fresh();
    const a = await approvedConcept(videos[0]!.id);
    await expect(asUser(db, writer, (tx) => withdraw(tx, a.id, a.version, 'Brief changed'))).rejects.toThrow(/only an ideation lead or operations/);
    await expect(asUser(db, ops, (tx) => withdraw(tx, a.id, a.version, '  '))).rejects.toThrow(/reason is required/);
    await expect(asUser(db, ops, (tx) => withdraw(tx, a.id, a.version - 1, 'Brief changed'))).rejects.toThrow(/stale version/);

    const w = await asUserCommit(db, ops, (tx) => withdraw(tx, a.id, a.version, 'Brief changed'));
    expect(w.status).toBe('change_requested');

    const rv = (await peek('select invalidated_at, invalidated_reason from public.concept_reviews where concept_id = $1', [a.id]))[0];
    expect(rv.invalidated_at).not.toBeNull();
    expect(rv.invalidated_reason).toBe('Brief changed');
    const tasks = await tasksFor(videos[0]!.id);
    expect(tasks.find((t) => t.code === 'PROD')!.status).toBe('cancelled');
    expect(tasks.some((t) => t.code === 'IDEATION' && t.title.startsWith('Revise concept') && t.status === 'not_started')).toBe(true);
    expect(await creativeStatus(videos[0]!.id)).toBe('ideation');
    expect((await peek("select 1 from public.audit_events where action = 'creative.reopened' and entity_id = $1", [videos[0]!.id]))).toHaveLength(1);

    const note = await outbox('concept.approval_withdrawn', a.id);
    expect(new Set(note.map((n) => n.recipient_user_id))).toEqual(new Set([writer, leadA, ideaLead]));
    await expect(asUser(db, ops, (tx) => withdraw(tx, a.id, w.version, 'Again'))).rejects.toThrow(/only an approved concept/);
  });

  it('work already under way is left alone, and re-approval attaches to it instead of creating a second task', async () => {
    const { videos } = await fresh();
    const a = await approvedConcept(videos[0]!.id);
    const prod = (await downstream(videos[0]!.id))[0]!;
    await db.query("update public.tasks set status = 'in_progress' where id = $1", [prod.id]);

    const w = await asUserCommit(db, ops, (tx) => withdraw(tx, a.id, a.version, 'Offer wording changed'));
    expect((await downstream(videos[0]!.id))[0]!.status).toBe('in_progress');
    expect(await creativeStatus(videos[0]!.id)).toBe('talent_shoot');

    const rv = await asUserCommit(db, writer, (tx) => reviseConcept(tx, a.id, w.version));
    const ed = await asUserCommit(db, writer, (tx) =>
      saveConcept(tx, videos[0]!.id, rv.version, { change_note: 'New offer wording', source_verified: true }));
    const sub = await asUserCommit(db, writer, (tx) => submit(tx, { concept_id: a.id, version: ed.version }));
    const r = await asUserCommit(db, ideaLead, (tx) => review(tx, a.id, sub.version, 'approved'));

    expect(r.task_id).toBe(prod.id);
    expect(await downstream(videos[0]!.id, true)).toHaveLength(1);
    const reviews = await peek('select task_id, invalidated_at from public.concept_reviews where concept_id = $1 order by decided_at', [a.id]);
    expect(reviews.map((x) => x.task_id)).toEqual([prod.id, prod.id]);
    expect(reviews[0].invalidated_at).not.toBeNull();
    expect(reviews[1].invalidated_at).toBeNull();
  });

  it('after unstarted work is withdrawn, the revised approval creates one fresh task', async () => {
    const { videos } = await fresh();
    const a = await approvedConcept(videos[0]!.id);
    const w = await asUserCommit(db, ops, (tx) => withdraw(tx, a.id, a.version, 'Switch to existing footage'));
    const rv = await asUserCommit(db, writer, (tx) => reviseConcept(tx, a.id, w.version));
    const ed = await asUserCommit(db, writer, (tx) =>
      saveConcept(tx, videos[0]!.id, rv.version, { change_note: 'Use library footage', production_route: 'existing_footage', source_verified: true }));
    const sub = await asUserCommit(db, writer, (tx) => submit(tx, { concept_id: a.id, version: ed.version }));
    await asUserCommit(db, ideaLead, (tx) => review(tx, a.id, sub.version, 'approved'));

    const open = await downstream(videos[0]!.id, true);
    expect(open.map((t) => t.code)).toEqual(['EDIT']);
    expect((await downstream(videos[0]!.id)).map((t) => `${t.code}:${t.status}`).sort()).toEqual(['EDIT:not_started', 'PROD:cancelled']);
    expect(await creativeStatus(videos[0]!.id)).toBe('editing');
  });
});

// ---------------------------------------------------------------------------
describe('Offer changes invalidate approvals', () => {
  async function approvedOn(offer: string) {
    const { videos } = await fresh({ offer_asset_id: offer }, brandA, { offer, product: assetsA.product });
    const a = await approvedConcept(videos[0]!.id, videoData({ offer_asset_id: offer }));
    return { videos, a };
  }

  it('renaming the offer sends the approved concept back and withdraws unstarted work', async () => {
    const offer = await ownOffer();
    const { videos, a } = await approvedOn(offer);
    await asUserCommit(db, ops, (tx) => tx.query("update public.brand_assets set name = 'Festive twenty five' where id = $1", [offer]));

    const con = await concept(a.id);
    expect(con.status).toBe('change_requested');
    const rv = (await peek('select invalidated_reason from public.concept_reviews where concept_id = $1', [a.id]))[0];
    expect(rv.invalidated_reason).toContain('was changed');
    expect((await downstream(videos[0]!.id))[0]!.status).toBe('cancelled');
    expect(await creativeStatus(videos[0]!.id)).toBe('ideation');
    expect(await outbox('concept.approval_withdrawn', a.id)).not.toHaveLength(0);
  });

  it('shortening the end date counts as a change; extending it does not', async () => {
    const open = await ownOffer();
    const first = await approvedOn(open);
    await asUserCommit(db, ops, (tx) => tx.query('update public.brand_assets set effective_to = $2 where id = $1', [open, futureDate(30)]));
    expect((await concept(first.a.id)).status).toBe('change_requested');

    const dated = await ownOffer({ to: futureDate(30) });
    const second = await approvedOn(dated);
    await asUserCommit(db, ops, (tx) => tx.query('update public.brand_assets set effective_to = $2 where id = $1', [dated, futureDate(90)]));
    expect((await concept(second.a.id)).status).toBe('approved');
    await asUserCommit(db, ops, (tx) => tx.query('update public.brand_assets set effective_to = $2 where id = $1', [dated, futureDate(45)]));
    expect((await concept(second.a.id)).status).toBe('change_requested');
  });

  it('only concepts that use that offer are affected', async () => {
    const offerX = await ownOffer();
    const offerY = await ownOffer();
    const x = await approvedOn(offerX);
    const y = await approvedOn(offerY);
    await asUserCommit(db, ops, (tx) => tx.query("update public.brand_assets set description = 'New small print' where id = $1", [offerX]));
    expect((await concept(x.a.id)).status).toBe('change_requested');
    expect((await concept(y.a.id)).status).toBe('approved');
    expect(await downstream(y.videos[0]!.id, true)).toHaveLength(1);
  });

  it('a concept waiting for review is sent back too, without touching any production work', async () => {
    const offer = await ownOffer();
    const { videos } = await fresh({ offer_asset_id: offer }, brandA, { offer, product: assetsA.product });
    const c = await submittedConcept(videos[0]!.id, videoData({ offer_asset_id: offer }));
    await asUserCommit(db, ops, (tx) => tx.query("update public.brand_assets set name = 'Renamed while waiting' where id = $1", [offer]));
    expect((await concept(c.id)).status).toBe('change_requested');
    expect(await downstream(videos[0]!.id)).toHaveLength(0);
    expect(await creativeStatus(videos[0]!.id)).toBe('ideation');
  });

  it('a concept that is still a draft is left alone', async () => {
    const offer = await ownOffer();
    const { videos } = await fresh({ offer_asset_id: offer }, brandA, { offer, product: assetsA.product });
    const s = await asUserCommit(db, writer, (tx) => saveConcept(tx, videos[0]!.id, null, videoData({ offer_asset_id: offer })));
    await asUserCommit(db, ops, (tx) => tx.query("update public.brand_assets set name = 'Renamed under a draft' where id = $1", [offer]));
    expect((await concept(s.concept_id)).status).toBe('draft');
  });

  it('safety net: an approval cannot go through on an offer that changed after submission', async () => {
    const offer = await ownOffer();
    const { videos } = await fresh({ offer_asset_id: offer }, brandA, { offer, product: assetsA.product });
    const c = await submittedConcept(videos[0]!.id, videoData({ offer_asset_id: offer }));
    await db.exec('alter table public.brand_assets disable trigger brand_assets_offer_changed');
    try {
      await db.query("update public.brand_assets set description = 'Slipped in quietly' where id = $1", [offer]);
      await expect(asUser(db, ideaLead, (tx) => review(tx, c.id, c.version, 'approved'))).rejects.toThrow(/offer changed after submission/);
    } finally {
      await db.exec('alter table public.brand_assets enable trigger brand_assets_offer_changed');
    }
  });

  it('a revised version can be approved again once the author re-verifies the offer', async () => {
    const offer = await ownOffer();
    const { videos, a } = await approvedOn(offer);
    await asUserCommit(db, ops, (tx) => tx.query("update public.brand_assets set name = 'Festive thirty' where id = $1", [offer]));
    const con = await concept(a.id);
    const rv = await asUserCommit(db, writer, (tx) => reviseConcept(tx, a.id, con.version));
    await expect(asUser(db, writer, (tx) => submit(tx, { concept_id: a.id, version: rv.version }))).rejects.toThrow(/verified/);
    const ed = await asUserCommit(db, writer, (tx) =>
      saveConcept(tx, videos[0]!.id, rv.version, { change_note: 'Updated for the renamed offer', source_verified: true }));
    const sub = await asUserCommit(db, writer, (tx) => submit(tx, { concept_id: a.id, version: ed.version }));
    await asUserCommit(db, ideaLead, (tx) => review(tx, a.id, sub.version, 'approved'));
    expect((await concept(a.id)).status).toBe('approved');
    expect(await downstream(videos[0]!.id, true)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
describe('Cancelled creatives', () => {
  it('cutting a quantity cancels the unstarted creative and its unfinished concept', async () => {
    const { req, videos } = await fresh({ lines: [{ format: 'video', quantity: 2 }] });
    const s1 = await asUserCommit(db, writer, (tx) => saveConcept(tx, videos[0]!.id, null, videoData()));
    const s2 = await asUserCommit(db, writer, (tx) => saveConcept(tx, videos[1]!.id, null, videoData()));
    await asUserCommit(db, ops, (tx) => tx.query(
      'select public.revise_requirement($1, $2, $3, $4::jsonb)',
      [req.id, req.version, 'Budget cut', JSON.stringify({ lines: [{ format: 'video', quantity: 1 }] })]));

    const rows = await peek<{ id: string; concept_status: string; creative_status: string }>(
      `select c.id, c.status as concept_status, cr.status as creative_status
       from public.concepts c join public.creatives cr on cr.id = c.creative_id where c.id = any($1::uuid[])`,
      [[s1.concept_id, s2.concept_id]]);
    expect(rows.filter((r) => r.creative_status === 'cancelled').map((r) => r.concept_status)).toEqual(['cancelled']);
    expect(rows.filter((r) => r.creative_status !== 'cancelled').map((r) => r.concept_status)).toEqual(['draft']);
  });
});

// ---------------------------------------------------------------------------
describe('FR-09: concept library', () => {
  const token = 'zebra';
  let her: { id: string };
  let draftHim: { id: string };
  let staticCard: { id: string };
  let otherBrand: { id: string };

  beforeAll(async () => {
    const a = await fresh({ lines: [{ format: 'video', quantity: 2 }, { format: 'static', quantity: 1 }] });
    her = await approvedConcept(a.videos[0]!.id, videoData({
      angle: `${token} gifting for her`, tags: ['Diwali', 'gifting'], hook: 'Golden thank you moment',
    }));
    staticCard = await approvedConcept(a.statics[0]!.id, staticData({ angle: `${token} offer card`, tags: ['offer'] }));
    const him = await asUserCommit(db, writer, (tx) =>
      saveConcept(tx, a.videos[1]!.id, null, videoData({ angle: `${token} gifting for him`, tags: ['gifting'], product_asset_id: assetsA.product2 })));
    draftHim = { id: him.concept_id };

    const b = await fresh({ lines: [{ format: 'video', quantity: 1 }] }, brandB, { offer: assetsB.offer, product: assetsB.product });
    otherBrand = await approvedConcept(b.videos[0]!.id, videoData({ angle: `${token} for the other brand` }), writerB, ops);
  }, 60_000);

  async function search(user: string, args: Record<string, unknown> = {}) {
    const p = { p_q: token, ...args } as Record<string, unknown>;
    const keys = Object.keys(p);
    const res = await asUser(db, user, (tx) => tx.query<{ concept_id: string; approved: boolean; status: string; headline: string; format: string }>(
      `select * from public.search_concepts(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')})`,
      keys.map((k) => p[k])));
    return res.rows;
  }
  const ids = (rows: { concept_id: string }[]) => new Set(rows.map((r) => r.concept_id));

  it('returns only the concepts the caller may see, and marks approved versus draft', async () => {
    const rows = await search(writer);
    expect(ids(rows)).toEqual(new Set([her.id, staticCard.id, draftHim.id]));
    expect(rows.find((r) => r.concept_id === her.id)!.approved).toBe(true);
    expect(rows.find((r) => r.concept_id === draftHim.id)!.approved).toBe(false);
    expect(rows.find((r) => r.concept_id === draftHim.id)!.status).toBe('draft');
    expect(rows[0]!.approved).toBe(true);
  });

  it('colleagues outside ideation see approved concepts only; other brands see nothing of this brand', async () => {
    expect(ids(await search(editorA))).toEqual(new Set([her.id, staticCard.id]));
    expect(ids(await search(leadB))).toEqual(new Set([otherBrand.id]));
    expect(ids(await search(leadB, { p_approved: false }))).toEqual(new Set());
    expect(ids(await search(ops))).toEqual(new Set([her.id, staticCard.id, draftHim.id, otherBrand.id]));
  });

  it('filters by brand, format, approval state, product, tag, angle and text', async () => {
    expect(ids(await search(ops, { p_brand: brandB }))).toEqual(new Set([otherBrand.id]));
    expect(ids(await search(writer, { p_format: 'static' }))).toEqual(new Set([staticCard.id]));
    expect(ids(await search(writer, { p_approved: true }))).toEqual(new Set([her.id, staticCard.id]));
    expect(ids(await search(writer, { p_approved: false }))).toEqual(new Set([draftHim.id]));
    expect(ids(await search(writer, { p_product: assetsA.product2 }))).toEqual(new Set([draftHim.id]));
    expect(ids(await search(writer, { p_tag: ' GIFTING ' }))).toEqual(new Set([her.id, draftHim.id]));
    expect(ids(await search(writer, { p_angle: 'for HIM' }))).toEqual(new Set([draftHim.id]));
    expect(ids(await search(writer, { p_q: 'golden thank you' }))).toEqual(new Set([her.id]));
    expect(ids(await search(writer, { p_q: 'festive banner', p_angle: token }))).toEqual(new Set([staticCard.id]));
    expect(ids(await search(writer, { p_q: 'Gold chain', p_angle: token, p_format: 'video' }))).toEqual(new Set([her.id]));
  });

  it('treats search text literally, not as wildcards', async () => {
    expect(await search(writer, { p_q: '%' })).toHaveLength(0);
    expect(await search(writer, { p_q: '_' })).toHaveLength(0);
  });

  it('filters by date (approval date for approved concepts, creation date otherwise)', async () => {
    const today = await istToday();
    const tomorrow = futureDate(2);
    expect(ids(await search(writer, { p_from: today, p_to: today }))).toEqual(new Set([her.id, staticCard.id, draftHim.id]));
    expect(await search(writer, { p_from: tomorrow })).toHaveLength(0);
    expect(await search(writer, { p_to: futureDate(-2) })).toHaveLength(0);
  });

  it('pages and caps results', async () => {
    expect(await search(writer, { p_limit: 1 })).toHaveLength(1);
    expect(await search(writer, { p_limit: 2, p_offset: 2 })).toHaveLength(1);
    expect(await search(writer, { p_limit: 0 })).toHaveLength(1);
  });

  it('shows the approved version\'s headline even while a later version is being drafted', async () => {
    const rows = await search(writer, { p_q: 'golden thank you' });
    expect(rows[0]!.headline).toBe('Golden thank you moment');
  });
});

// ---------------------------------------------------------------------------
describe('FR-09: tags and approved reference links', () => {
  async function linkedConcept() {
    const { videos } = await fresh();
    const s = await asUserCommit(db, writer, (tx) => saveConcept(tx, videos[0]!.id, null, videoData()));
    return s.concept_id;
  }

  it('writers add web links that start unapproved; non-web links are refused', async () => {
    const id = await linkedConcept();
    const res = await asUserCommit(db, writer, (tx) => tx.query(
      "insert into public.concept_links (concept_id, url, label) values ($1, 'https://example.com/ref', 'Similar ad') returning approved, added_by", [id]));
    expect(res.rows[0]).toEqual({ approved: false, added_by: writer });
    await expect(asUser(db, writer, (tx) =>
      tx.query("insert into public.concept_links (concept_id, url) values ($1, 'javascript:alert(1)')", [id]))).rejects.toThrow(/url_check/);
    await expect(asUser(db, editorA, (tx) =>
      tx.query("insert into public.concept_links (concept_id, url) values ($1, 'https://example.com/x')", [id]))).rejects.toThrow(/row-level security|permission denied/);
  });

  it('only a reviewer can approve a link; the approver is recorded', async () => {
    const id = await linkedConcept();
    const link = (await asUserCommit(db, writer, (tx) => tx.query<{ id: string }>(
      "insert into public.concept_links (concept_id, url) values ($1, 'https://example.com/ref') returning id", [id]))).rows[0]!.id;

    const byWriter = await asUser(db, writer, (tx) => tx.query('update public.concept_links set approved = true where id = $1', [link]));
    expect(byWriter.affectedRows).toBe(0);
    await asUserCommit(db, ideaLead, (tx) => tx.query('update public.concept_links set approved = true where id = $1', [link]));
    const row = (await peek('select approved, approved_by, approved_at from public.concept_links where id = $1', [link]))[0];
    expect(row.approved).toBe(true);
    expect(row.approved_by).toBe(ideaLead);
    expect(row.approved_at).not.toBeNull();

    const gone = await asUser(db, writer, (tx) => tx.query('delete from public.concept_links where id = $1', [link]));
    expect(gone.affectedRows).toBe(0);
  });

  it('a writer can remove their own unapproved link', async () => {
    const id = await linkedConcept();
    const link = (await asUserCommit(db, writer, (tx) => tx.query<{ id: string }>(
      "insert into public.concept_links (concept_id, url) values ($1, 'https://example.com/ref') returning id", [id]))).rows[0]!.id;
    const other = await asUser(db, writer2, (tx) => tx.query('delete from public.concept_links where id = $1', [link]));
    expect(other.affectedRows).toBe(0);
    const own = await asUser(db, writer, (tx) => tx.query('delete from public.concept_links where id = $1', [link]));
    expect(own.affectedRows).toBe(1);
  });

  it('links on a concept you cannot see are invisible', async () => {
    const id = await linkedConcept();
    await asUserCommit(db, writer, (tx) => tx.query("insert into public.concept_links (concept_id, url) values ($1, 'https://example.com/ref')", [id]));
    const seen = await asUser(db, editorA, (tx) => tx.query('select id from public.concept_links where concept_id = $1', [id]));
    expect(seen.rows).toHaveLength(0);
  });

  it('tags can be changed while the concept is a draft', async () => {
    const { videos } = await fresh();
    const s = await asUserCommit(db, writer, (tx) => saveConcept(tx, videos[0]!.id, null, videoData({ tags: ['a'] })));
    await asUserCommit(db, writer, (tx) => saveConcept(tx, videos[0]!.id, s.version, { tags: ['Reels', 'festive', 'reels'] }));
    expect((await concept(s.concept_id)).tags).toEqual(['festive', 'reels']);
  });
});

// ---------------------------------------------------------------------------
describe('Phase 3 hygiene', () => {
  it('archived brands cannot start new concepts', async () => {
    const archived = await createBrand(db, 'OLD');
    const w = await createUser(db, { name: 'Writer old', roles: ['ideation'], brands: [archived], department: 'IDEATION' });
    const lead = await createUser(db, { name: 'Lead old', roles: ['dept_lead'], brands: [archived], department: 'OPS' });
    const offer = await asset(archived, 'offer', 'Old offer');
    const product = await asset(archived, 'product', 'Old product');
    const req = await asUserCommit(db, lead, async (tx) => {
      const r = await tx.query<{ r: { id: string; version: number } }>(
        'select public.save_requirement($1, $2, $3::jsonb) as r', [null, null, JSON.stringify(payload(archived, { offer, product }))]);
      const t = await transitionEntity(tx, 'requirement', r.rows[0]!.r.id, 'submitted', r.rows[0]!.r.version);
      return { id: r.rows[0]!.r.id, version: t.version };
    });
    await asUserCommit(db, ops, (tx) => tx.query('select public.approve_requirement($1, $2)', [req.id, req.version]));
    const creative = (await peek<{ id: string }>("select id from public.creatives where requirement_id = $1 and type = 'video' order by seq limit 1", [req.id]))[0]!.id;
    await db.query("update public.brands set status = 'archived' where id = $1", [archived]);
    await expect(asUser(db, w, (tx) => saveConcept(tx, creative, null, videoData({ offer_asset_id: offer })))).rejects.toThrow(/archived/);
  });

  it('concept changes are audited', async () => {
    const { videos } = await fresh();
    const c = await submittedConcept(videos[0]!.id);
    await asUserCommit(db, ideaLead, (tx) => review(tx, c.id, c.version, 'approved'));
    const actions = await peek<{ action: string }>(
      "select action from public.audit_events where entity_type in ('concept', 'concepts') and entity_id = $1", [c.id]);
    expect(actions.map((a) => a.action)).toContain('transition');
    expect(actions.map((a) => a.action)).toContain('concepts.insert');
  });
});
