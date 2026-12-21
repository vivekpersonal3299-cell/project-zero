import type { PGlite, Transaction } from '@electric-sql/pglite';
import { asUserCommit, createBrand, createTestDb, createUser, futureDate } from './db';

type Tx = Transaction | PGlite;

/**
 * A ready-made world for production-side tests: two brands, the people who work on them, and helpers that
 * push creatives through requirement approval and concept approval so they are waiting for a shoot.
 */
export interface World {
  db: PGlite;
  brandA: string;
  brandB: string;
  users: Record<string, string>;
  assetsA: { offer: string; product: string };
  assetsB: { offer: string; product: string };
  peek: <T = any>(sql: string, params?: unknown[]) => Promise<T[]>;
  /** n video creatives with approved "shoot" concepts, ready to be put on a shoot. */
  shootCreatives: (n: number, brand?: string) => Promise<Array<{ id: string; human_id: string }>>;
  /** Same, but the approved concepts use existing footage (no shoot). */
  existingFootageCreatives: (n: number, brand?: string) => Promise<Array<{ id: string; human_id: string }>>;
  /** n static creatives with approved design-route concepts (a DESIGN task exists, not started). */
  designCreatives: (n: number, brand?: string) => Promise<Array<{ id: string; human_id: string }>>;
  /** n video creatives whose requirement is approved but which have no concept yet. */
  unconceptedCreatives: (n: number, brand?: string) => Promise<Array<{ id: string; human_id: string }>>;
  at: (hoursFromNow: number, lengthHours?: number) => { starts: string; ends: string };
}

export async function createWorld(): Promise<World> {
  const db = await createTestDb();
  const peek = async <T = any>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;

  const brandA = await createBrand(db, 'ARTH');
  const brandB = await createBrand(db, 'OTHER');
  const users: Record<string, string> = {};
  const add = async (key: string, opts: Parameters<typeof createUser>[1]) => { users[key] = await createUser(db, opts); };
  await add('admin', { name: 'Admin', roles: ['admin'] });
  await add('ops', { name: 'Ops', roles: ['ops_manager'], department: 'OPS' });
  await add('opsB', { name: 'Ops two', roles: ['ops_manager'], department: 'OPS' });
  await add('leadA', { name: 'Lead A', roles: ['dept_lead'], brands: [brandA], department: 'OPS' });
  await add('leadB', { name: 'Lead B', roles: ['dept_lead'], brands: [brandB], department: 'OPS' });
  await add('ideaLead', { name: 'Ideation lead', roles: ['dept_lead'], brands: [brandA, brandB], department: 'IDEATION' });
  await add('writer', { name: 'Writer', roles: ['ideation'], brands: [brandA, brandB], department: 'IDEATION' });
  await add('producer', { name: 'Producer', roles: ['producer'], brands: [brandA], department: 'PROD' });
  await add('producer2', { name: 'Producer two', roles: ['producer'], brands: [brandA], department: 'PROD' });
  await add('producerB', { name: 'Producer B', roles: ['producer'], brands: [brandB], department: 'PROD' });
  await add('prodLead', { name: 'Production lead', roles: ['dept_lead'], brands: [brandA], department: 'PROD' });
  await add('talentMgr', { name: 'Talent manager', roles: ['talent_manager'], brands: [brandA, brandB], department: 'TALENT' });
  await add('crew1', { name: 'Camera one', roles: ['editor'], brands: [brandA], department: 'PROD' });
  await add('crew2', { name: 'Camera two', roles: ['editor'], brands: [brandA], department: 'PROD' });
  await add('editorLead', { name: 'Edit lead', roles: ['dept_lead'], brands: [brandA, brandB], department: 'EDIT' });
  await add('editor', { name: 'Editor', roles: ['editor'], brands: [brandA, brandB], department: 'EDIT' });
  await add('outsider', { name: 'Outsider', roles: ['designer'], department: 'DESIGN' });
  await add('designer', { name: 'Designer', roles: ['designer'], brands: [brandA, brandB], department: 'DESIGN' });
  await add('designer2', { name: 'Designer two', roles: ['designer'], brands: [brandA], department: 'DESIGN' });
  await add('designLead', { name: 'Design lead', roles: ['dept_lead'], brands: [brandA, brandB], department: 'DESIGN' });
  await add('qcLead', { name: 'QC lead', roles: ['dept_lead'], brands: [brandA, brandB], department: 'QC' });
  await add('qc', { name: 'QC reviewer', roles: ['qc_reviewer'], brands: [brandA, brandB], department: 'QC' });
  await add('qc2', { name: 'QC reviewer two', roles: ['qc_reviewer'], brands: [brandA], department: 'QC' });
  await add('client', { name: 'Client', roles: ['client'], brands: [brandA] });

  const asset = async (brand: string, kind: string, name: string) =>
    (await db.query<{ id: string }>(
      `insert into public.brand_assets (brand_id, kind, name, effective_from)
       values ($1, $2, $3, (now() at time zone 'Asia/Kolkata')::date - 1) returning id`, [brand, kind, name])).rows[0]!.id;
  const assetsA = { offer: await asset(brandA, 'offer', 'Festive offer'), product: await asset(brandA, 'product', 'Gold chain') };
  const assetsB = { offer: await asset(brandB, 'offer', 'Welcome offer'), product: await asset(brandB, 'product', 'Tea box') };

  const transitionEntity = async (tx: Tx, entity: string, id: string, to: string, version: number) =>
    (await tx.query<{ t: { version: number } }>('select public.transition($1, $2, $3, $4, null) as t', [entity, id, to, version])).rows[0]!.t;

  async function approvedRequirement(brand: string, count: number, format: 'video' | 'static' = 'video') {
    const a = brand === brandA ? assetsA : assetsB;
    const creator = brand === brandA ? users.leadA! : users.leadB!;
    const body = {
      brand_id: brand, title: 'Diwali gifting push', campaign: 'Diwali', objective: 'Drive gifting sales',
      brief: 'Show gifting ideas', due_date: futureDate(20), priority: 'normal', offer_asset_id: a.offer,
      product_ids: [a.product], lines: [{ format, quantity: count }],
    };
    const draft = await asUserCommit(db, creator, async (tx) => {
      const r = await tx.query<{ r: { id: string; version: number } }>('select public.save_requirement($1, $2, $3::jsonb) as r', [null, null, JSON.stringify(body)]);
      const t = await transitionEntity(tx, 'requirement', r.rows[0]!.r.id, 'submitted', r.rows[0]!.r.version);
      return { id: r.rows[0]!.r.id, version: t.version };
    });
    await asUserCommit(db, users.ops!, (tx) => tx.query('select public.approve_requirement($1, $2)', [draft.id, draft.version]));
    return draft.id;
  }

  async function approvedCreatives(n: number, brand: string, route: 'shoot' | 'existing_footage' | 'design') {
    const type = route === 'design' ? 'static' : 'video';
    const req = await approvedRequirement(brand, n, type);
    const rows = await peek<{ id: string; human_id: string }>(
      'select id, human_id from public.creatives where requirement_id = $1 and type = $2 order by seq', [req, type]);
    for (const cr of rows) {
      const c = await asUserCommit(db, users.writer!, async (tx) => {
        const s = await tx.query<{ r: { concept_id: string; version: number } }>(
          'select public.save_concept($1, null, $2::jsonb) as r',
          [cr.id, JSON.stringify(route === 'design'
            ? { angle: 'Festive offer', hook: 'Gold, gifted.', static_brief: 'Festive banner with the offer in the top third', production_route: 'design', source_verified: true }
            : { angle: 'Gifting for her', hook: 'What if gold could say thank you?', script: 'A mother opens a small red box.',
                storyboard: 'Frame 1 box, frame 2 smile', production_route: route, source_verified: true })]);
        const t = await transitionEntity(tx, 'concept', s.rows[0]!.r.concept_id, 'submitted', s.rows[0]!.r.version);
        return { id: s.rows[0]!.r.concept_id, version: t.version };
      });
      await asUserCommit(db, users.ideaLead!, (tx) =>
        tx.query("select public.review_concept($1, $2, 'approved', null)", [c.id, c.version]));
    }
    return rows;
  }

  const at = (hoursFromNow: number, lengthHours = 8) => {
    const start = new Date(Date.now() + hoursFromNow * 3_600_000);
    return { starts: start.toISOString(), ends: new Date(start.getTime() + lengthHours * 3_600_000).toISOString() };
  };

  return {
    db, brandA, brandB, users, assetsA, assetsB, peek,
    shootCreatives: (n, brand = brandA) => approvedCreatives(n, brand, 'shoot'),
    existingFootageCreatives: (n, brand = brandA) => approvedCreatives(n, brand, 'existing_footage'),
    designCreatives: (n, brand = brandA) => approvedCreatives(n, brand, 'design'),
    unconceptedCreatives: async (n, brand = brandA) => {
      const req = await approvedRequirement(brand, n);
      return peek("select id, human_id from public.creatives where requirement_id = $1 and type = 'video' order by seq", [req]);
    },
    at,
  };
}
