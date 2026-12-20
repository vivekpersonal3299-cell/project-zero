import { beforeAll, describe, expect, it } from 'vitest';
import { asUser, asUserCommit } from './support/db';
import { createWorld, type World } from './support/world';

let w: World;
let u: World['users'];
let day = 1; // every shoot gets its own day unless a test wants an overlap

const nextSlot = () => w.at(24 * ++day, 6);

type Created = { id: string; human_id: string; version: number };
async function createShoot(
  who: string, creatives: string[] = [],
  over: { title?: string; location?: string; slot?: { starts: string; ends: string }; producer?: string | null } = {},
) {
  const slot = over.slot ?? nextSlot();
  return asUserCommit(w.db, who, async (tx) => {
    const r = await tx.query<{ r: Created }>('select public.create_shoot($1, $2, $3, $4, $5, $6) as r', [
      over.title ?? 'Diwali shoot', over.location ?? `Studio ${day}`, slot.starts, slot.ends, over.producer ?? null, creatives,
    ]);
    return r.rows[0]!.r;
  });
}
const fn = <T = any>(who: string, sql: string, params: unknown[]) =>
  asUserCommit(w.db, who, async (tx) => (await tx.query<{ r: T }>(sql, params)).rows[0]!.r);
const shootRow = async (id: string) => (await w.peek('select * from public.shoots where id = $1', [id]))[0];
const tickAll = async (who: string, id: string, except: string[] = []) => {
  const items = await w.peek<{ code: string }>('select code from public.shoot_checklist_items where shoot_id = $1 and mandatory', [id]);
  for (const it of items) {
    if (except.includes(it.code)) continue;
    await fn(who, 'select public.set_checklist_item($1, $2, true, null) as r', [id, it.code]);
  }
};
const ready = (who: string, id: string, version: number, reason: string | null = null) =>
  fn<{ status: string; version: number; override: boolean }>(who, 'select public.mark_shoot_ready($1, $2, $3) as r', [id, version, reason]);

beforeAll(async () => {
  w = await createWorld();
  u = w.users;
}, 120_000);

describe('FR-21: planning a shoot', () => {
  it('a producer schedules one shoot for 15 linked creatives, and a checklist is created', async () => {
    const creatives = await w.shootCreatives(15);
    const s = await createShoot(u.producer!, creatives.map((c) => c.id));
    expect(s.human_id).toMatch(/^SH-\d{5}$/);

    const linked = await w.peek('select * from public.shoot_creatives where shoot_id = $1 and status = $2', [s.id, 'planned']);
    expect(linked).toHaveLength(15);
    const row = await shootRow(s.id);
    expect(row.status).toBe('planned');
    expect(row.producer_id).toBe(u.producer);
    const items = await w.peek<{ code: string; mandatory: boolean }>('select code, mandatory from public.shoot_checklist_items where shoot_id = $1', [s.id]);
    expect(items.map((i) => i.code).sort()).toEqual(['budget', 'equipment', 'location', 'products', 'props', 'rights', 'scripts', 'talent']);
    expect(items.find((i) => i.code === 'props')!.mandatory).toBe(false);
  }, 120_000);

  it('only producers and operations can plan shoots', async () => {
    for (const who of [u.editor!, u.outsider!, u.writer!, u.talentMgr!]) {
      await expect(createShoot(who)).rejects.toThrow(/only producers and operations/);
    }
    await expect(createShoot(u.ops!)).resolves.toBeTruthy();
    await expect(createShoot(u.prodLead!)).resolves.toBeTruthy(); // production lead
    await expect(createShoot(u.leadA!)).rejects.toThrow(/only producers and operations/); // another department's lead
  });

  it('the producer must be an active user, and the end must be after the start', async () => {
    const slot = nextSlot();
    await expect(createShoot(u.producer!, [], { producer: '00000000-0000-0000-0000-000000000000' })).rejects.toThrow(/active user/);
    await expect(createShoot(u.producer!, [], { slot: { starts: slot.ends, ends: slot.starts } })).rejects.toThrow(/shoots_time_order/);
  });

  it('only video creatives with an approved shoot concept can be linked', async () => {
    const [shootable] = await w.shootCreatives(1);
    const [footage] = await w.existingFootageCreatives(1);
    const [fresh] = await w.unconceptedCreatives(1);
    const statics = await w.peek<{ id: string }>("select id from public.creatives where type = 'static' limit 1");

    await expect(createShoot(u.producer!, [footage!.id])).rejects.toThrow(/not waiting for a shoot|does not have an approved concept/);
    await expect(createShoot(u.producer!, [fresh!.id])).rejects.toThrow(/not waiting for a shoot/);
    if (statics[0]) await expect(createShoot(u.producer!, [statics[0].id])).rejects.toThrow(/not waiting for a shoot/);
    await expect(createShoot(u.producer!, [shootable!.id])).resolves.toBeTruthy();
  });

  it('a creative can only be on one live shoot; it is free again when that shoot is cancelled', async () => {
    const [c] = await w.shootCreatives(1);
    const first = await createShoot(u.producer!, [c!.id]);
    await expect(createShoot(u.producer!, [c!.id])).rejects.toThrow(/already on another shoot/);

    await fn(u.producer!, 'select public.cancel_shoot($1, $2, $3) as r', [first.id, first.version, 'Talent unavailable']);
    await expect(createShoot(u.producer!, [c!.id])).resolves.toBeTruthy();
  });

  it('creatives of a brand the producer does not belong to are refused, as if they did not exist', async () => {
    const [other] = await w.shootCreatives(1, w.brandB);
    await expect(createShoot(u.producer!, [other!.id])).rejects.toThrow(/not found/); // producer is brand A only
    await expect(createShoot(u.ops!, [other!.id])).resolves.toBeTruthy(); // operations work across brands
  });

  it('the plan can be changed with the right version; a stale change is refused', async () => {
    const s = await createShoot(u.producer!);
    const changed = await fn<{ version: number; plan_revision: number }>(
      u.producer!, 'select public.update_shoot_plan($1, $2, $3::jsonb) as r', [s.id, s.version, JSON.stringify({ title: 'New title' })]);
    expect((await shootRow(s.id)).title).toBe('New title');
    expect(changed.plan_revision).toBe(1); // a title alone does not revise the call sheet
    await expect(fn(u.producer!, 'select public.update_shoot_plan($1, $2, $3::jsonb) as r', [s.id, s.version, '{}']))
      .rejects.toThrow(/stale version/);
  });

  it('adding and removing a creative or crew member revises the plan and tells the crew', async () => {
    const [a, b] = await w.shootCreatives(2);
    const s = await createShoot(u.producer!, [a!.id]);
    const withCrew = await fn<{ version: number; plan_revision: number }>(
      u.producer!, 'select public.set_shoot_crew($1, $2, $3, $4, false) as r', [s.id, s.version, u.crew1, 'Camera']);
    expect(withCrew.plan_revision).toBe(2);
    const withB = await fn<{ version: number; plan_revision: number }>(
      u.producer!, 'select public.link_shoot_creative($1, $2, $3) as r', [s.id, withCrew.version, b!.id]);
    expect(withB.plan_revision).toBe(3);
    const without = await fn<{ version: number; plan_revision: number }>(
      u.producer!, 'select public.unlink_shoot_creative($1, $2, $3) as r', [s.id, withB.version, a!.id]);
    expect(without.plan_revision).toBe(4);
    expect(await w.peek("select 1 from public.shoot_creatives where shoot_id = $1 and creative_id = $2 and status = 'removed'", [s.id, a!.id])).toHaveLength(1);

    const sent = await w.peek<{ recipient_user_id: string }>(
      "select recipient_user_id from public.notification_outbox where message_type = 'shoot.plan_changed' and payload ->> 'shoot_id' = $1", [s.id]);
    expect(sent.map((m) => m.recipient_user_id)).toContain(u.crew1); // the crew member hears about later changes
    expect(sent.map((m) => m.recipient_user_id)).not.toContain(u.producer); // not the person who made them
  }, 60_000);
});

describe('FR-21: conflicts', () => {
  it('flags overlapping shoots by producer, crew member and location, and nothing else', async () => {
    const slot = nextSlot();
    const base = await createShoot(u.producer2!, [], { slot, location: 'Studio Z', producer: u.producer2! });
    await fn(u.producer2!, 'select public.set_shoot_crew($1, $2, $3, $4, false) as r', [base.id, base.version, u.crew1, 'Camera']);

    // overlaps by 2 hours with the first shoot
    const overlap = { starts: new Date(new Date(slot.ends).getTime() - 2 * 3_600_000).toISOString(), ends: new Date(new Date(slot.ends).getTime() + 4 * 3_600_000).toISOString() };
    const clash = await createShoot(u.producer2!, [], { slot: overlap, location: ' studio z ', producer: u.producer2! });
    const clashCrew = await fn<{ version: number }>(u.producer2!, 'select public.set_shoot_crew($1, $2, $3, $4, false) as r', [clash.id, clash.version, u.crew1, 'Camera']);

    const kinds = (await fn<any>(u.producer2!, 'select coalesce(jsonb_agg(kind order by kind), $2::jsonb) as r from public.shoot_conflicts($1)', [clash.id, '[]']));
    expect(kinds).toEqual(['crew', 'location', 'producer']);

    // different day: no conflict
    const later = await createShoot(u.producer2!, [], { slot: nextSlot(), location: 'Studio Z', producer: u.producer2! });
    expect(await fn<any>(u.producer2!, 'select coalesce(jsonb_agg(kind), $2::jsonb) as r from public.shoot_conflicts($1)', [later.id, '[]'])).toEqual([]);

    // a cancelled shoot no longer conflicts
    await fn(u.producer2!, 'select public.cancel_shoot($1, $2, $3) as r', [base.id, (await shootRow(base.id)).version, 'Postponed']);
    expect(await fn<any>(u.producer2!, 'select coalesce(jsonb_agg(kind), $2::jsonb) as r from public.shoot_conflicts($1)', [clash.id, '[]'])).toEqual([]);
    expect(clashCrew.version).toBeGreaterThan(clash.version);
  }, 60_000);

  it('conflicts show only the other shoot number and time, never brands', async () => {
    const res = await w.db.query(
      "select column_name from information_schema.columns where table_name = 'shoot_conflicts' or false");
    expect(res.rows).toHaveLength(0); // function output, not a table
    const slot = nextSlot();
    const a = await createShoot(u.producer!, [], { slot, location: 'Hall 1' });
    await createShoot(u.producer2!, [], { slot, location: 'Hall 1' });
    const rows = await asUserCommit(w.db, u.producer!, async (tx) => (await tx.query<any>('select * from public.shoot_conflicts($1)', [a.id])).rows);
    expect(Object.keys(rows[0]).sort()).toEqual(['detail', 'kind', 'other_ends_at', 'other_human_id', 'other_shoot_id', 'other_starts_at']);
  });
});

describe('brand isolation on shared shoots (gap G10)', () => {
  it('people outside every linked brand cannot see the shoot, its creatives or its checklist', async () => {
    const [a] = await w.shootCreatives(1);
    const s = await createShoot(u.producer!, [a!.id]);
    const count = (who: string, table: string, col = 'shoot_id') => asUser(w.db, who, async (tx) =>
      Number((await tx.query<{ n: string }>(`select count(*)::text as n from public.${table} where ${col} = $1`, [col === 'id' ? s.id : s.id])).rows[0]!.n));
    expect(await count(u.outsider!, 'shoots', 'id')).toBe(0);
    expect(await count(u.outsider!, 'shoot_creatives')).toBe(0);
    expect(await count(u.outsider!, 'shoot_checklist_items')).toBe(0);
    expect(await count(u.producerB!, 'shoot_creatives')).toBe(0); // brand B producer sees none of brand A's work
    expect(await count(u.producerB!, 'shoots', 'id')).toBe(0);
    await expect(asUser(w.db, u.outsider!, (tx) => tx.query('select * from public.shoot_conflicts($1)', [s.id]))).rejects.toThrow(/not found/);
  });

  it('on a shoot shared by two brands, each side sees only its own creatives', async () => {
    const [a] = await w.shootCreatives(1);
    const [b] = await w.shootCreatives(1, w.brandB);
    const s = await createShoot(u.ops!, [a!.id, b!.id]); // operations link both brands explicitly

    const seen = (who: string) => asUser(w.db, who, async (tx) =>
      (await tx.query<{ creative_id: string }>('select creative_id from public.shoot_creatives where shoot_id = $1', [s.id])).rows.map((r) => r.creative_id));
    expect(await seen(u.producer!)).toEqual([a!.id]); // brand A member: brand A's creative only
    expect(await seen(u.producerB!)).toEqual([b!.id]); // brand B member: brand B's creative only
    expect(await seen(u.outsider!)).toEqual([]);
    expect((await seen(u.ops!)).sort()).toEqual([a!.id, b!.id].sort());
    // both brands can see that the shoot exists (they are on it), but neither can see the other's side
    const shootVisible = (who: string) => asUser(w.db, who, async (tx) =>
      Number((await tx.query<{ n: string }>('select count(*)::text as n from public.shoots where id = $1', [s.id])).rows[0]!.n));
    expect(await shootVisible(u.producer!)).toBe(1);
    expect(await shootVisible(u.producerB!)).toBe(1);
  }, 120_000);
});

describe('FR-22: readiness checklist', () => {
  it('Ready is refused while a mandatory check is open, and the open checks are named', async () => {
    const [c] = await w.shootCreatives(1);
    const s = await createShoot(u.producer!, [c!.id]);
    await expect(ready(u.producer!, s.id, s.version)).rejects.toThrow(/mandatory checks are incomplete: .*Budget approved/);
    await tickAll(u.producer!, s.id, ['budget']);
    await expect(ready(u.producer!, s.id, (await shootRow(s.id)).version)).rejects.toThrow(/Budget approved/);
    expect((await shootRow(s.id)).status).toBe('planned');
  });

  it('with every mandatory check done (the optional one still open) the shoot becomes Ready', async () => {
    const [c] = await w.shootCreatives(1);
    const s = await createShoot(u.producer!, [c!.id]);
    await tickAll(u.producer!, s.id);
    const r = await ready(u.producer!, s.id, (await shootRow(s.id)).version);
    expect(r.status).toBe('ready');
    expect(r.override).toBe(false);
    const row = await shootRow(s.id);
    expect(row.ready_override_reason).toBeNull();
  });

  it('operations can override with a reason, which is recorded; nobody else can, and a reason is needed', async () => {
    const [c] = await w.shootCreatives(1);
    const s = await createShoot(u.producer!, [c!.id]);
    await expect(ready(u.producer!, s.id, s.version, 'We will tick it later')).rejects.toThrow(/only operations can override/);
    await expect(ready(u.ops!, s.id, s.version, '   ')).rejects.toThrow(/mandatory checks are incomplete/);

    const r = await ready(u.ops!, s.id, s.version, 'Client moved the date; equipment arrives on set');
    expect(r.status).toBe('ready');
    expect(r.override).toBe(true);
    const row = await shootRow(s.id);
    expect(row.ready_override_reason).toBe('Client moved the date; equipment arrives on set');
    expect(row.ready_override_by).toBe(u.ops);
    expect(row.ready_override_at).not.toBeNull();
    const audit = await w.peek("select reason, after from public.audit_events where action = 'shoot.ready' and entity_id = $1", [s.id]);
    expect(audit[0].reason).toContain('equipment arrives');
    expect(audit[0].after.override).toBe(true);
    expect(audit[0].after.open_checks).toContain('Budget approved');
  });

  it('a shoot with no creatives cannot be Ready, and only shoot staff can tick items', async () => {
    const empty = await createShoot(u.producer!);
    await tickAll(u.producer!, empty.id);
    await expect(ready(u.producer!, empty.id, (await shootRow(empty.id)).version)).rejects.toThrow(/link at least one creative/);
    await expect(fn(u.editor!, 'select public.set_checklist_item($1, $2, true, null) as r', [empty.id, 'products'])).rejects.toThrow(/only producers and operations/);
    await expect(fn(u.producer!, 'select public.set_checklist_item($1, $2, true, null) as r', [empty.id, 'nonsense'])).rejects.toThrow(/no checklist item/);
  });

  it('changing the plan of a Ready shoot sends it back to Planned; so does un-ticking a mandatory check', async () => {
    const [a, b] = await w.shootCreatives(2);
    const s = await createShoot(u.producer!, [a!.id]);
    await tickAll(u.producer!, s.id);
    await ready(u.producer!, s.id, (await shootRow(s.id)).version);
    expect((await shootRow(s.id)).status).toBe('ready');

    await fn(u.producer!, 'select public.link_shoot_creative($1, $2, $3) as r', [s.id, (await shootRow(s.id)).version, b!.id]);
    expect((await shootRow(s.id)).status).toBe('planned');

    await ready(u.producer!, s.id, (await shootRow(s.id)).version);
    expect((await shootRow(s.id)).status).toBe('ready');
    await fn(u.producer!, 'select public.set_checklist_item($1, $2, false, null) as r', [s.id, 'equipment']);
    expect((await shootRow(s.id)).status).toBe('planned');

    // un-ticking the optional item does not matter
    await tickAll(u.producer!, s.id);
    await ready(u.producer!, s.id, (await shootRow(s.id)).version);
    await fn(u.producer!, 'select public.set_checklist_item($1, $2, false, null) as r', [s.id, 'props']);
    expect((await shootRow(s.id)).status).toBe('ready');
  }, 60_000);

  it('a moved override is cleared when the shoot goes back to Planned', async () => {
    const [c] = await w.shootCreatives(1);
    const s = await createShoot(u.producer!, [c!.id]);
    await ready(u.ops!, s.id, s.version, 'Urgent');
    await fn(u.producer!, 'select public.update_shoot_plan($1, $2, $3::jsonb) as r',
      [s.id, (await shootRow(s.id)).version, JSON.stringify({ location: 'Another studio' })]);
    const row = await shootRow(s.id);
    expect(row.status).toBe('planned');
    expect(row.ready_override_reason).toBeNull();
    expect(row.ready_override_by).toBeNull();
  });

  it('cancelling needs a reason, closes the checklist and frees the creatives', async () => {
    const [c] = await w.shootCreatives(1);
    const s = await createShoot(u.producer!, [c!.id]);
    await expect(fn(u.producer!, 'select public.cancel_shoot($1, $2, $3) as r', [s.id, s.version, ' '])).rejects.toThrow(/reason is required/);
    await fn(u.producer!, 'select public.cancel_shoot($1, $2, $3) as r', [s.id, s.version, 'Location fell through']);
    expect((await shootRow(s.id)).status).toBe('cancelled');
    await expect(fn(u.producer!, 'select public.set_checklist_item($1, $2, true, null) as r', [s.id, 'products'])).rejects.toThrow(/checklist is closed/);
    await expect(ready(u.producer!, s.id, (await shootRow(s.id)).version)).rejects.toThrow(/this shoot is cancelled/);
  });
});

describe('Linking only for shoot-route concepts', () => {
  it('a creative that is waiting for a shoot but whose approved brief does not need one cannot be linked', async () => {
    const [c] = await w.existingFootageCreatives(1);
    // Force an inconsistent state: the creative looks like it is waiting for a shoot, but its approved brief says existing footage.
    await w.db.query("update public.creatives set status = 'talent_shoot' where id = $1", [c!.id]);
    const s = await createShoot(u.producer!, []);
    await expect(fn(u.producer!, 'select public.link_shoot_creative($1, $2, $3) as r', [s.id, s.version, c!.id]))
      .rejects.toThrow(/does not have an approved concept that needs a shoot/);
  });
});

describe('Shoot privileges', () => {
  it('another producer of the same brand can see a shoot but cannot change, tick, ready or cancel it', async () => {
    const [c] = await w.shootCreatives(1);
    const s = await createShoot(u.producer!, [c!.id]);
    const other = u.producer2!; // brand A producer: sees the shoot through the linked creative
    expect(await asUser(w.db, other, async (tx) => (await tx.query('select id from public.shoots where id = $1', [s.id])).rows)).toHaveLength(1);
    const denied = /only the shoot's producer or operations/;
    await expect(fn(other, 'select public.update_shoot_plan($1, $2, $3::jsonb) as r', [s.id, s.version, '{"title":"x"}'])).rejects.toThrow(denied);
    await expect(fn(other, 'select public.set_checklist_item($1, $2, true, null) as r', [s.id, 'products'])).rejects.toThrow(denied);
    await expect(fn(other, 'select public.set_shoot_crew($1, $2, $3, $4, false) as r', [s.id, s.version, u.crew1, 'Camera'])).rejects.toThrow(denied);
    await expect(fn(other, 'select public.cancel_shoot($1, $2, $3) as r', [s.id, s.version, 'mine now'])).rejects.toThrow(denied);
    await expect(ready(other, s.id, s.version, 'x')).rejects.toThrow(denied);
    // the production lead and operations can
    await expect(fn(u.prodLead!, 'select public.update_shoot_plan($1, $2, $3::jsonb) as r', [s.id, s.version, '{"title":"Lead edit"}'])).resolves.toBeTruthy();
    await expect(fn(u.ops!, 'select public.set_checklist_item($1, $2, true, null) as r', [s.id, 'products'])).resolves.toBeTruthy();
  });

  it('the browser cannot write shoots directly', async () => {
    const s = await createShoot(u.producer!);
    await expect(asUser(w.db, u.producer!, (tx) => tx.query("update public.shoots set status = 'ready' where id = $1", [s.id])))
      .rejects.toThrow(/permission denied/);
    await expect(asUser(w.db, u.ops!, (tx) => tx.query("insert into public.shoot_crew (shoot_id, user_id, crew_role) values ($1, $2, 'x')", [s.id, u.crew1])))
      .rejects.toThrow(/permission denied/);
    await expect(asUser(w.db, u.admin!, (tx) => tx.query('delete from public.shoots where id = $1', [s.id]))).rejects.toThrow(/permission denied/);
  });

  it('a shoot is only visible to its producer, crew, operations and brand members of linked creatives', async () => {
    const s = await createShoot(u.producer!, [], { producer: u.producer! });
    const visible = (who: string) => asUser(w.db, who, async (tx) =>
      Number((await tx.query<{ n: string }>('select count(*)::text as n from public.shoots where id = $1', [s.id])).rows[0]!.n));
    expect(await visible(u.producer!)).toBe(1);
    expect(await visible(u.ops!)).toBe(1);
    expect(await visible(u.admin!)).toBe(1);
    expect(await visible(u.producer2!)).toBe(0); // another producer, no link
    const v = (await shootRow(s.id)).version;
    await fn(u.producer!, 'select public.set_shoot_crew($1, $2, $3, $4, false) as r', [s.id, v, u.crew2, 'Sound']);
    expect(await visible(u.crew2!)).toBe(1); // crew can see the shoot they work on
  });
});
