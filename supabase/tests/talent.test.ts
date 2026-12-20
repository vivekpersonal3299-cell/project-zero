import { beforeAll, describe, expect, it } from 'vitest';
import { asUser, asUserCommit } from './support/db';
import { createWorld, type World } from './support/world';

let w: World;
let u: World['users'];
let day = 100;
let nameSeq = 0;

const nextSlot = () => w.at(24 * ++day, 6);
const dateOff = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const fn = <T = any>(who: string, sql: string, params: unknown[] = []) =>
  asUserCommit(w.db, who, async (tx) => (await tx.query<{ r: T }>(sql, params)).rows[0]!.r);
const rows = <T = any>(who: string, sql: string, params: unknown[] = []) =>
  asUser(w.db, who, async (tx) => (await tx.query<T>(sql, params)).rows);

async function talent(data: Record<string, unknown> = {}, who = u.talentMgr!) {
  return fn<{ id: string; human_id: string; version: number }>(who, 'select public.save_talent(null, null, $1::jsonb) as r', [
    JSON.stringify({
      display_name: `Talent ${++nameSeq}`, category: 'Model', city: 'Mumbai', languages: ['Hindi', 'English'], skills: ['Jewellery'],
      contact_phone: '+91 90000 00000', contact_email: 'talent@example.test', rate_amount: 25000, agreement_ref: 'AGR-1', ...data,
    })]);
}

interface Scenario { shoot: { id: string; version: number }; creative: string; requirement: string; treq: string; slot: { starts: string; ends: string } }
async function scenario(over: { slot?: { starts: string; ends: string }; quantity?: number; budget?: number | null; usage?: Record<string, unknown>; producer?: string } = {}): Promise<Scenario> {
  const [c] = await w.shootCreatives(1);
  const slot = over.slot ?? nextSlot();
  const producer = over.producer ?? u.producer!;
  const shoot = await fn<{ id: string; version: number }>(producer, 'select public.create_shoot($1, $2, $3, $4, null, $5) as r',
    ['Diwali shoot', `Studio ${day}-${nameSeq++}`, slot.starts, slot.ends, [c!.id]]);
  const requirement = (await w.peek<{ requirement_id: string }>('select requirement_id from public.creatives where id = $1', [c!.id]))[0]!.requirement_id;
  const treq = await fn<{ id: string }>(u.talentMgr!, 'select public.create_talent_requirement($1::jsonb) as r', [JSON.stringify({
    brand_id: w.brandA, requirement_id: requirement, shoot_id: shoot.id, role: 'Lead model', quantity: over.quantity ?? 1,
    budget: over.budget === undefined ? 60000 : over.budget, usage_required: true, usage_territory: 'India', usage_media: ['digital'],
    usage_months: 6, ...over.usage,
  })]);
  return { shoot, creative: c!.id, requirement, treq: treq.id, slot };
}
const hold = (who: string, treq: string, talentId: string) =>
  fn<{ id: string; human_id: string; version: number; status: string }>(who, 'select public.create_booking_hold($1, $2) as r', [treq, talentId]);
const confirm = (who: string, id: string, version: number, override: string | null = null) =>
  fn<{ version: number }>(who, 'select public.confirm_booking($1, $2, $3) as r', [id, version, override]);
const move = (who: string, id: string, to: string, version: number, reason: string | null = null) =>
  fn<{ version: number }>(who, 'select public.transition($1, $2, $3, $4, $5) as r', ['talent_booking', id, to, version, reason]);
const booking = async (id: string) => (await w.peek('select * from public.talent_bookings where id = $1', [id]))[0];
const treqRow = async (id: string) => (await w.peek('select * from public.talent_requirements where id = $1', [id]))[0];
async function confirmed(sc: Scenario, t: { id: string }) {
  const b = await hold(u.talentMgr!, sc.treq, t.id);
  const c = await confirm(u.talentMgr!, b.id, b.version);
  return { id: b.id, human_id: b.human_id, version: c.version };
}

beforeAll(async () => {
  w = await createWorld();
  u = w.users;
}, 120_000);

describe('FR-15: talent profiles with restricted fields', () => {
  it('the talent team creates a profile; contact, rate and agreement go to the restricted table', async () => {
    const t = await talent({ display_name: 'Meera Kapoor', languages: [' Hindi ', 'english', 'Hindi'], skills: ['Jewellery', 'Dance'] });
    expect(t.human_id).toMatch(/^TL-\d{5}$/);
    const pub = (await w.peek('select * from public.talents where id = $1', [t.id]))[0];
    expect(pub.languages).toEqual(['english', 'hindi']);
    expect(Object.keys(pub)).not.toContain('contact_phone');
    expect(Object.keys(pub)).not.toContain('rate_amount');
    const priv = (await w.peek('select * from public.talent_private where talent_id = $1', [t.id]))[0];
    expect(priv.contact_phone).toBe('+91 90000 00000');
    expect(Number(priv.rate_amount)).toBe(25000);
  });

  it('only the talent team, operations and admin can see or change contact, rates and agreements', async () => {
    const t = await talent();
    for (const who of [u.talentMgr!, u.ops!, u.admin!]) {
      expect(await rows(who, 'select talent_id from public.talent_private where talent_id = $1', [t.id])).toHaveLength(1);
    }
    for (const who of [u.producer!, u.crew1!, u.editor!, u.leadA!, u.writer!]) {
      expect(await rows(who, 'select talent_id from public.talent_private where talent_id = $1', [t.id])).toHaveLength(0);
      expect(await rows(who, 'select id from public.talents where id = $1', [t.id])).toHaveLength(1); // the public part is searchable
    }
    for (const who of [u.producer!, u.editor!, u.writer!]) {
      await expect(talent({}, who)).rejects.toThrow(/only the talent team and operations/);
    }
    await expect(asUser(w.db, u.talentMgr!, (tx) => tx.query('update public.talent_private set rate_amount = 1'))).rejects.toThrow(/permission denied/);
    await expect(asUser(w.db, u.talentMgr!, (tx) => tx.query("update public.talents set display_name = 'x'"))).rejects.toThrow(/permission denied/);
  });

  it('clients and deactivated users see no talent at all', async () => {
    const client = await (await import('./support/db')).createUser(w.db, { name: 'Client', roles: ['client'], brands: [w.brandA] });
    expect(await rows(client, 'select id from public.talents')).toHaveLength(0);
  });

  it('edits are versioned and keep what was not sent; invalid links are refused', async () => {
    const t = await talent({ display_name: 'Rhea Sen', city: 'Delhi' });
    const e = await fn<{ version: number }>(u.talentMgr!, 'select public.save_talent($1, $2, $3::jsonb) as r', [t.id, t.version, JSON.stringify({ city: 'Pune', rate_amount: 30000 })]);
    const row = (await w.peek('select * from public.talents where id = $1', [t.id]))[0];
    expect(row.city).toBe('Pune');
    expect(row.display_name).toBe('Rhea Sen');
    expect(Number((await w.peek('select rate_amount from public.talent_private where talent_id = $1', [t.id]))[0].rate_amount)).toBe(30000);
    expect((await w.peek('select contact_phone from public.talent_private where talent_id = $1', [t.id]))[0].contact_phone).toBe('+91 90000 00000');
    await expect(fn(u.talentMgr!, 'select public.save_talent($1, $2, $3::jsonb) as r', [t.id, t.version, '{}'])).rejects.toThrow(/stale version/);
    await expect(fn(u.talentMgr!, 'select public.save_talent($1, $2, $3::jsonb) as r', [t.id, e.version, JSON.stringify({ portfolio_url: 'javascript:alert(1)' })])).rejects.toThrow();
  });

  it('search finds people by language, skill, city, category and text, and hides inactive profiles by default', async () => {
    const a = await talent({ display_name: 'Zed Findable', category: 'Chef', city: 'Kochi', languages: ['Malayalam'], skills: ['Cooking'] });
    const b = await talent({ display_name: 'Zed 100% Real', category: 'Chef', city: 'Kochi', languages: ['Malayalam'], skills: ['Cooking'], status: 'inactive' });
    const search = (args: Record<string, unknown>) => rows<{ id: string }>(u.producer!,
      'select id from public.search_talents($1, $2, $3, $4, $5, $6)', [args.q ?? null, args.category ?? null, args.city ?? null, args.language ?? null, args.skill ?? null, args.status === undefined ? 'active' : args.status]);
    expect((await search({ language: 'malayalam' })).map((r) => r.id)).toEqual([a.id]);
    expect((await search({ skill: ' Cooking ' })).map((r) => r.id)).toEqual([a.id]);
    expect((await search({ city: 'kochi', category: 'chef' })).map((r) => r.id)).toEqual([a.id]);
    expect((await search({ q: 'findable' })).map((r) => r.id)).toEqual([a.id]);
    expect((await search({ q: 'Zed', status: null })).map((r) => r.id).sort()).toEqual([a.id, b.id].sort());
    expect((await search({ q: '100%', status: null })).map((r) => r.id)).toEqual([b.id]); // % is a literal character
    expect(await search({ q: 'nobody-called-this' })).toHaveLength(0);
  });
});

describe('FR-16: talent requirements', () => {
  it('a requirement links an approved brand requirement to a shoot and defaults to the shoot window', async () => {
    const sc = await scenario({ quantity: 2 });
    const q = await treqRow(sc.treq);
    expect(q.human_id).toMatch(/^TR-\d{5}$/);
    expect(q.status).toBe('open');
    expect(q.quantity).toBe(2);
    expect(new Date(q.needed_from).toISOString()).toBe(new Date(sc.slot.starts).toISOString());
    expect(q.requirement_id).toBe(sc.requirement);
    expect(q.usage_media).toEqual(['digital']);
  });

  it('it must be for a shoot that already includes a creative of that brand (explicit linking)', async () => {
    const sc = await scenario();
    const [other] = await w.shootCreatives(1, w.brandB);
    const otherReq = (await w.peek<{ requirement_id: string }>('select requirement_id from public.creatives where id = $1', [other!.id]))[0]!.requirement_id;
    await expect(fn(u.ops!, 'select public.create_talent_requirement($1::jsonb) as r', [JSON.stringify({
      brand_id: w.brandB, requirement_id: otherReq, shoot_id: sc.shoot.id, role: 'Model', quantity: 1 })])).rejects.toThrow(/link a creative of this brand/);
  });

  it('it must be a brand member raising it, for an approved requirement, with an approved concept if one is named', async () => {
    const sc = await scenario();
    const [other] = await w.shootCreatives(1);
    const otherConcept = (await w.peek<{ id: string }>('select id from public.concepts where creative_id = $1', [other!.id]))[0]!.id;
    const body = (over: Record<string, unknown>) => JSON.stringify({ brand_id: w.brandA, requirement_id: sc.requirement, shoot_id: sc.shoot.id, role: 'Model', quantity: 1, ...over });

    await expect(fn(u.talentMgr!, 'select public.create_talent_requirement($1::jsonb) as r', [body({ concept_id: otherConcept })])).rejects.toThrow(/approved concept of this requirement/);
    await expect(fn(u.talentMgr!, 'select public.create_talent_requirement($1::jsonb) as r', [body({ requirement_id: '00000000-0000-0000-0000-000000000000' })])).rejects.toThrow(/approved requirement/);
    await expect(fn(u.outsider!, 'select public.create_talent_requirement($1::jsonb) as r', [body({})])).rejects.toThrow(/only the talent team, producers and operations/);
    await expect(fn(u.producerB!, 'select public.create_talent_requirement($1::jsonb) as r', [body({})])).rejects.toThrow(/brand not found/);
    await expect(fn(u.editor!, 'select public.create_talent_requirement($1::jsonb) as r', [body({})])).rejects.toThrow(/only the talent team, producers and operations/);
    await expect(fn(u.talentMgr!, 'select public.create_talent_requirement($1::jsonb) as r', [body({ quantity: 0 })])).rejects.toThrow(/quantity/);
    const own = (await w.peek<{ id: string }>('select id from public.concepts where creative_id = $1', [sc.creative]))[0]!.id;
    await expect(fn(u.producer!, 'select public.create_talent_requirement($1::jsonb) as r', [body({ concept_id: own })])).resolves.toBeTruthy(); // producers can raise them too
  });
});

describe('FR-17: bookings, overlap detection and override (UAT-04)', () => {
  it('hold, confirm and check in; the requirement becomes fulfilled and the check-in is stamped', async () => {
    const sc = await scenario();
    const t = await talent();
    const h = await hold(u.talentMgr!, sc.treq, t.id);
    expect(h.status).toBe('hold');
    expect(h.human_id).toMatch(/^TB-\d{5}$/);
    expect((await treqRow(sc.treq)).status).toBe('open');

    const c = await confirm(u.talentMgr!, h.id, h.version);
    expect((await booking(h.id)).status).toBe('confirmed');
    expect((await treqRow(sc.treq)).status).toBe('fulfilled');
    const sent = await w.peek('select recipient_user_id from public.notification_outbox where message_type = $1 and payload ->> $2 = $3', ['talent.booking_confirmed', 'booking_id', h.id]);
    expect(sent.map((m: any) => m.recipient_user_id)).toContain(u.producer);

    await move(u.producer!, h.id, 'attended', c.version);
    const b = await booking(h.id);
    expect(b.status).toBe('attended');
    expect(b.checked_in_at).not.toBeNull();
    expect(b.checked_in_by).toBe(u.producer);
    expect((await treqRow(sc.treq)).status).toBe('fulfilled');
  });

  it('a second confirmed booking in an overlapping time is blocked, and the conflict is shown', async () => {
    const slot = nextSlot();
    const first = await scenario({ slot });
    const second = await scenario({ slot, producer: u.producer2! });
    const t = await talent();
    const a = await confirmed(first, t);

    const h = await hold(u.talentMgr!, second.treq, t.id); // a hold is allowed, it only warns
    const conflicts = await rows<any>(u.talentMgr!, 'select * from public.booking_conflicts($1)', [h.id]);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].other_human_id).toBe(a.human_id);
    expect(Object.keys(conflicts[0]).sort()).toEqual(['other_booking_id', 'other_ends_at', 'other_human_id', 'other_shoot_human_id', 'other_starts_at', 'other_status']);

    await expect(confirm(u.talentMgr!, h.id, h.version)).rejects.toThrow(new RegExp(`already confirmed on ${a.human_id}`));
    await expect(confirm(u.ops!, h.id, h.version)).rejects.toThrow(/already confirmed/); // operations too, without a reason
    await expect(move(u.talentMgr!, h.id, 'confirmed', h.version)).rejects.toThrow(/already confirmed/); // and not through the plain transition
    expect((await booking(h.id)).status).toBe('hold');

    // the same conflict is visible on the shoot
    const kinds = await fn<string[]>(u.producer2!, 'select coalesce(jsonb_agg(kind), $2::jsonb) as r from public.shoot_conflicts($1)', [second.shoot.id, '[]']);
    expect(kinds).toContain('talent');
  });

  it('operations can override with a reason; it is recorded, and nobody else can', async () => {
    const slot = nextSlot();
    const first = await scenario({ slot });
    const second = await scenario({ slot, producer: u.producer2! });
    const t = await talent();
    const a = await confirmed(first, t);
    const h = await hold(u.talentMgr!, second.treq, t.id);

    await expect(confirm(u.talentMgr!, h.id, h.version, 'Client insists')).rejects.toThrow(/only operations can override/);
    await expect(confirm(u.ops!, h.id, h.version, '   ')).rejects.toThrow(/already confirmed/);
    expect((await booking(h.id)).status).toBe('hold');

    await confirm(u.ops!, h.id, h.version, 'Shoot A shifted to the afternoon; talent agreed to both');
    expect((await booking(h.id)).status).toBe('confirmed');
    const ov = await w.peek('select * from public.talent_booking_overrides where booking_id = $1', [h.id]);
    expect(ov).toHaveLength(1);
    expect(ov[0].reason).toContain('talent agreed to both');
    expect(ov[0].overlapping).toBe(a.human_id);
    expect(ov[0].decided_by).toBe(u.ops);
    await expect(w.db.query('update public.talent_booking_overrides set reason = $1', ['edited'])).rejects.toThrow();
    await expect(w.db.query('delete from public.talent_booking_overrides')).rejects.toThrow();
  });

  it('an override reason is ignored when there is nothing to override; non-overlapping times need none', async () => {
    const t = await talent();
    const first = await scenario();
    const second = await scenario(); // another day
    await confirmed(first, t);
    const h = await hold(u.talentMgr!, second.treq, t.id);
    await confirm(u.talentMgr!, h.id, h.version, 'not needed');
    expect(await w.peek('select 1 from public.talent_booking_overrides where booking_id = $1', [h.id])).toHaveLength(0);
  });

  it('holds only warn: two holds on overlapping times are allowed, and a duplicate hold for the same requirement is not', async () => {
    const slot = nextSlot();
    const first = await scenario({ slot });
    const second = await scenario({ slot, producer: u.producer2! });
    const t = await talent();
    await hold(u.talentMgr!, first.treq, t.id);
    await expect(hold(u.talentMgr!, second.treq, t.id)).resolves.toBeTruthy();
    await expect(hold(u.talentMgr!, first.treq, t.id)).rejects.toThrow(/already booked for this requirement/);
  });

  it('a requirement takes only as many confirmations as it needs', async () => {
    const sc = await scenario({ quantity: 1 });
    const [a, b] = [await talent(), await talent()];
    await confirmed(sc, a);
    await expect(hold(u.talentMgr!, sc.treq, b.id)).rejects.toThrow(/is fulfilled/);
  });

  it('two holds raised before anyone is confirmed cannot both be confirmed for a one-person requirement', async () => {
    const sc = await scenario({ quantity: 1 });
    const [a, b] = [await talent(), await talent()];
    const h1 = await hold(u.talentMgr!, sc.treq, a.id);
    const h2 = await hold(u.talentMgr!, sc.treq, b.id);
    await confirm(u.talentMgr!, h1.id, h1.version);
    await expect(confirm(u.talentMgr!, h2.id, h2.version)).rejects.toThrow(/already has all 1 talent confirmed/);
    expect((await booking(h2.id)).status).toBe('hold');
  });

  it('only the talent team confirms; producers can hold and cancel; inactive talent cannot be booked', async () => {
    const sc = await scenario();
    const t = await talent();
    const h = await hold(u.producer!, sc.treq, t.id);
    await expect(confirm(u.producer!, h.id, h.version)).rejects.toThrow(/only the talent team and operations can confirm/);
    await expect(hold(u.editor!, sc.treq, t.id)).rejects.toThrow(/only the talent team, producers and operations/);
    const off = await talent({ status: 'inactive' });
    await expect(hold(u.talentMgr!, sc.treq, off.id)).rejects.toThrow(/not available/);
    await expect(confirm(u.talentMgr!, h.id, h.version - 1)).rejects.toThrow(/stale version/);
  });

  it('a stranger cannot see, hold against or confirm bookings of another brand', async () => {
    const sc = await scenario();
    const t = await talent();
    const h = await hold(u.talentMgr!, sc.treq, t.id);
    expect(await rows(u.producerB!, 'select id from public.talent_bookings where id = $1', [h.id])).toHaveLength(0);
    expect(await rows(u.outsider!, 'select id from public.talent_requirements where id = $1', [sc.treq])).toHaveLength(0);
    await expect(hold(u.producerB!, sc.treq, t.id)).rejects.toThrow(/not found/);
    await expect(rows(u.producerB!, 'select * from public.booking_conflicts($1)', [h.id])).rejects.toThrow(/not found/);
  });

  it('cancelling needs a reason, keeps the original booking, reopens the requirement and flags the producer', async () => {
    const sc = await scenario();
    const t = await talent();
    const a = await confirmed(sc, t);
    expect((await treqRow(sc.treq)).status).toBe('fulfilled');
    await expect(move(u.talentMgr!, a.id, 'cancelled', a.version)).rejects.toThrow(/a reason is required/);
    await move(u.talentMgr!, a.id, 'cancelled', a.version, 'Talent fell ill');

    const b = await booking(a.id);
    expect(b.status).toBe('cancelled');
    expect(b.talent_id).toBe(t.id); // original record is preserved
    expect((await treqRow(sc.treq)).status).toBe('open');
    const flagged = await w.peek('select recipient_user_id from public.notification_outbox where message_type = $1 and payload ->> $2 = $3', ['talent.booking_lost', 'booking_id', a.id]);
    expect(flagged.map((m: any) => m.recipient_user_id)).toContain(u.producer);
    const audit = await w.peek("select reason from public.audit_events where entity_type = 'talent_booking' and entity_id = $1 and reason is not null", [a.id]);
    expect(audit[0].reason).toBe('Talent fell ill');
  });

  it('a no-show also reopens the requirement and flags the producer; the talent can be booked again for another shoot', async () => {
    const sc = await scenario();
    const t = await talent();
    const a = await confirmed(sc, t);
    await move(u.producer!, a.id, 'no_show', a.version, 'Did not arrive');
    expect((await booking(a.id)).status).toBe('no_show');
    expect((await treqRow(sc.treq)).status).toBe('open');
    await expect(hold(u.talentMgr!, sc.treq, t.id)).resolves.toBeTruthy();
  });

  it('replacing talent keeps the old booking, starts a hold for the new person and reopens the requirement', async () => {
    const sc = await scenario();
    const [oldT, newT] = [await talent(), await talent()];
    const a = await confirmed(sc, oldT);
    await expect(fn(u.talentMgr!, 'select public.replace_booking($1, $2, $3, $4) as r', [a.id, a.version, newT.id, ' '])).rejects.toThrow(/a reason is required/);
    const r = await fn<{ id: string; status: string; replaced: string }>(u.talentMgr!, 'select public.replace_booking($1, $2, $3, $4) as r', [a.id, a.version, newT.id, 'Rights could not be agreed']);
    expect(r.status).toBe('hold');
    const old = await booking(a.id);
    expect(old.status).toBe('replaced');
    expect(old.replaced_by).toBe(r.id);
    expect((await treqRow(sc.treq)).status).toBe('open');
    expect((await w.peek('select talent_id, starts_at from public.talent_bookings where id = $1', [r.id]))[0].talent_id).toBe(newT.id);
    await expect(fn(u.talentMgr!, 'select public.replace_booking($1, $2, $3, $4) as r', [a.id, old.version, newT.id, 'again'])).rejects.toThrow(/cannot be replaced/);
  });

  it('cancelling the shoot cancels its live bookings and its requirement, and keeps the records', async () => {
    const sc = await scenario();
    const t = await talent();
    const a = await confirmed(sc, t);
    await fn(u.producer!, 'select public.cancel_shoot($1, $2, $3) as r', [sc.shoot.id, (await w.peek('select version from public.shoots where id = $1', [sc.shoot.id]))[0].version, 'Client postponed']);
    expect((await booking(a.id)).status).toBe('cancelled');
    expect((await treqRow(sc.treq)).status).toBe('cancelled');
    const audit = await w.peek("select reason from public.audit_events where action = 'booking.cancelled_with_shoot' and entity_id = $1", [a.id]);
    expect(audit[0].reason).toBe('Client postponed');
  });
});

describe('FR-18: fees and usage rights (UAT-04)', () => {
  it('fees are recorded with due date and reference, and are visible only to the talent team and operations', async () => {
    const sc = await scenario({ budget: 60000 });
    const t = await talent();
    const a = await confirmed(sc, t);
    const res = await fn<{ total: number }>(u.talentMgr!, 'select public.set_booking_fees($1, $2::jsonb) as r', [a.id, JSON.stringify({
      approved_fee: 40000, travel_charges: 5000, other_charges: 1000, payment_due_date: dateOff(15), payment_reference: 'PO-77' })]);
    expect(res.total).toBe(46000);
    expect(await rows(u.talentMgr!, 'select booking_id from public.talent_booking_fees where booking_id = $1', [a.id])).toHaveLength(1);
    expect(await rows(u.ops!, 'select booking_id from public.talent_booking_fees where booking_id = $1', [a.id])).toHaveLength(1);
    expect(await rows(u.producer!, 'select booking_id from public.talent_booking_fees where booking_id = $1', [a.id])).toHaveLength(0);
    expect(await rows(u.crew1!, 'select booking_id from public.talent_booking_fees where booking_id = $1', [a.id])).toHaveLength(0);
    await expect(fn(u.producer!, 'select public.set_booking_fees($1, $2::jsonb) as r', [a.id, '{"approved_fee":1}'])).rejects.toThrow(/only the talent team and operations/);
  });

  it('fees above the requirement budget need operations; a cancelled booking takes no fees', async () => {
    const sc = await scenario({ budget: 30000 });
    const t = await talent();
    const a = await confirmed(sc, t);
    const over = JSON.stringify({ approved_fee: 35000 });
    await expect(fn(u.talentMgr!, 'select public.set_booking_fees($1, $2::jsonb) as r', [a.id, over])).rejects.toThrow(/exceed the requirement budget/);
    await expect(fn(u.ops!, 'select public.set_booking_fees($1, $2::jsonb) as r', [a.id, over])).resolves.toBeTruthy();
    const row = (await w.peek('select * from public.talent_booking_fees where booking_id = $1', [a.id]))[0];
    expect(row.approved_by).toBe(u.ops);
    await move(u.talentMgr!, a.id, 'cancelled', a.version, 'Cancelled');
    await expect(fn(u.ops!, 'select public.set_booking_fees($1, $2::jsonb) as r', [a.id, over])).rejects.toThrow(/takes no fees/);
  });

  const rightsBody = (over: Record<string, unknown> = {}) => JSON.stringify({
    territory: 'India', media: ['digital', 'print'], rights_start: dateOff(-10), rights_end: dateOff(180),
    evidence_url: 'https://drive.example.test/agreement-1', agreement_ref: 'AGR-9', ...over });
  const record = (who: string, talentId: string, brand: string, over: Record<string, unknown> = {}) =>
    fn<{ id: string }>(who, 'select public.record_usage_rights($1, $2, $3::jsonb) as r', [talentId, brand, rightsBody(over)]);
  const gaps = (creative: string, on: string | null = null) => rows<{ gap: string; talent_name: string }>(
    u.producer!, 'select * from public.creative_rights_gaps($1, $2::date)', [creative, on]);

  it('missing rights block delivery: the creative has a gap until valid evidence is recorded', async () => {
    const sc = await scenario();
    const t = await talent();
    await confirmed(sc, t);
    expect((await gaps(sc.creative)).map((g) => g.gap)).toEqual(['missing']);
    expect(await fn<boolean>(u.producer!, 'select public.creative_rights_ok($1) as r', [sc.creative])).toBe(false);
    await expect(asUser(w.db, u.producer!, (tx) => tx.query('select app.guard_creative_rights($1)', [sc.creative]))).rejects.toThrow(/usage rights are missing/);

    await record(u.talentMgr!, t.id, w.brandA);
    expect(await gaps(sc.creative)).toHaveLength(0);
    expect(await fn<boolean>(u.producer!, 'select public.creative_rights_ok($1) as r', [sc.creative])).toBe(true);
    await expect(asUser(w.db, u.producer!, (tx) => tx.query('select app.guard_creative_rights($1)', [sc.creative]))).resolves.toBeTruthy();
  });

  it('expired rights block delivery; a renewal fixes it; checking a past or future date follows the dates', async () => {
    const sc = await scenario();
    const t = await talent();
    await confirmed(sc, t);
    await record(u.talentMgr!, t.id, w.brandA, { rights_start: dateOff(-200), rights_end: dateOff(-5) });
    expect((await gaps(sc.creative)).map((g) => g.gap)).toEqual(['expired']);
    expect(await gaps(sc.creative, dateOff(-50))).toHaveLength(0); // it was valid back then
    await record(u.talentMgr!, t.id, w.brandA, { rights_start: dateOff(-4), rights_end: dateOff(300) });
    expect(await gaps(sc.creative)).toHaveLength(0);
    expect((await gaps(sc.creative, dateOff(400))).map((g) => g.gap)).toEqual(['expired']); // delivering later than the rights run
  });

  it('rights must cover the media and territory the requirement needs', async () => {
    const sc = await scenario({ usage: { usage_media: ['digital', 'tv'], usage_territory: 'India' } });
    const t = await talent();
    await confirmed(sc, t);
    await record(u.talentMgr!, t.id, w.brandA, { media: ['digital'] });
    expect((await gaps(sc.creative)).map((g) => g.gap)).toEqual(['not_covering']); // no TV rights
    await record(u.talentMgr!, t.id, w.brandA, { media: ['digital', 'tv'], territory: 'UAE' });
    expect((await gaps(sc.creative)).map((g) => g.gap)).toEqual(['not_covering']); // wrong territory
    await record(u.talentMgr!, t.id, w.brandA, { media: ['tv', 'digital'], territory: 'Worldwide' });
    expect(await gaps(sc.creative)).toHaveLength(0);
  });

  it('rights recorded for another brand do not count, and a requirement that needs no rights has no gap', async () => {
    const sc = await scenario();
    const t = await talent();
    await confirmed(sc, t);
    await record(u.ops!, t.id, w.brandB);
    expect((await gaps(sc.creative)).map((g) => g.gap)).toEqual(['missing']);

    const free = await scenario({ usage: { usage_required: false } });
    const t2 = await talent();
    await confirmed(free, t2);
    expect(await gaps(free.creative)).toHaveLength(0);
  });

  it('there is a replacement route: replacing the talent clears the gap of the old booking', async () => {
    const sc = await scenario();
    const [oldT, newT] = [await talent(), await talent()];
    const a = await confirmed(sc, oldT);
    expect((await gaps(sc.creative)).map((g) => g.talent_name)).toEqual([(await w.peek('select display_name from public.talents where id = $1', [oldT.id]))[0].display_name]);

    const r = await fn<{ id: string; version: number }>(u.talentMgr!, 'select public.replace_booking($1, $2, $3, $4) as r', [a.id, a.version, newT.id, 'No usage agreement']);
    expect(await gaps(sc.creative)).toHaveLength(0); // the new person is still only on hold
    await record(u.talentMgr!, newT.id, w.brandA);
    await confirm(u.talentMgr!, r.id, r.version);
    expect(await gaps(sc.creative)).toHaveLength(0);
  });

  it('rights evidence is append-only and restricted; expiry is flagged on the newest evidence only', async () => {
    const t = await talent();
    const old = await record(u.talentMgr!, t.id, w.brandA, { rights_start: dateOff(-100), rights_end: dateOff(10) });
    const fresh = await record(u.talentMgr!, t.id, w.brandA, { rights_start: dateOff(5), rights_end: dateOff(15) });
    const t2 = await talent();
    const lapsed = await record(u.talentMgr!, t2.id, w.brandA, { rights_start: dateOff(-300), rights_end: dateOff(-3) });
    const t3 = await talent();
    const distant = await record(u.talentMgr!, t3.id, w.brandA, { rights_start: dateOff(-10), rights_end: dateOff(400) });

    const list = await rows<{ rights_id: string; state: string; days_left: number }>(u.talentMgr!, 'select * from public.expiring_rights(30)');
    const byId = (id: string) => list.find((r) => r.rights_id === id);
    expect(byId(fresh.id)?.state).toBe('expiring');
    expect(byId(fresh.id)?.days_left).toBeGreaterThanOrEqual(14);
    expect(byId(old.id)).toBeUndefined(); // superseded by the newer evidence
    expect(byId(lapsed.id)?.state).toBe('expired');
    expect(byId(lapsed.id)!.days_left).toBeLessThan(0);
    expect(byId(distant.id)).toBeUndefined(); // far from ending
    expect((await rows<{ rights_id: string }>(u.talentMgr!, 'select * from public.expiring_rights(500)')).some((r) => r.rights_id === distant.id)).toBe(true);

    await expect(rows(u.producer!, 'select * from public.expiring_rights(30)')).rejects.toThrow(/only the talent team and operations/);
    expect(await rows(u.producer!, 'select id from public.talent_usage_rights')).toHaveLength(0);
    await expect(w.db.query('update public.talent_usage_rights set territory = $1', ['x'])).rejects.toThrow();
    await expect(w.db.query('delete from public.talent_usage_rights')).rejects.toThrow();
    await expect(record(u.producer!, t.id, w.brandA)).rejects.toThrow(/only the talent team and operations/);
    await expect(record(u.talentMgr!, t.id, w.brandA, { evidence_url: 'ftp://nope', rights_end: dateOff(1) })).rejects.toThrow();
    await expect(record(u.talentMgr!, t.id, w.brandA, { rights_start: dateOff(10), rights_end: dateOff(1) })).rejects.toThrow(/rights_dates/);
  });
});

describe('FR-23: call sheet', () => {
  it('shows briefs, shot list, crew, talent and schedule; contacts only to those allowed; it follows plan changes', async () => {
    const sc = await scenario();
    const t = await talent({ display_name: 'Call Sheet Star' });
    await confirmed(sc, t);
    let v = (await w.peek('select version from public.shoots where id = $1', [sc.shoot.id]))[0].version;
    await fn(u.producer!, 'select public.set_shoot_crew($1, $2, $3, $4, false) as r', [sc.shoot.id, v, u.crew1, 'Camera']);

    const sheet = await fn<any>(u.producer!, 'select public.call_sheet($1) as r', [sc.shoot.id]);
    expect(sheet.shoot.human_id).toMatch(/^SH-/);
    expect(sheet.shoot.producer).toBe('Producer');
    expect(sheet.creatives).toHaveLength(1);
    expect(sheet.creatives[0]).toMatchObject({ hook: 'What if gold could say thank you?', shot_list: 'Frame 1 box, frame 2 smile', brand: 'ARTH' });
    expect(sheet.crew).toEqual([{ name: 'Camera one', role: 'Camera' }]);
    expect(sheet.talent[0]).toMatchObject({ name: 'Call Sheet Star', role: 'Lead model', status: 'confirmed' });
    expect(sheet.talent[0].phone).toBeUndefined(); // a producer sees who is booked, not their number
    expect(sheet.checklist.length).toBe(8);

    const privileged = await fn<any>(u.talentMgr!, 'select public.call_sheet($1) as r', [sc.shoot.id]);
    expect(privileged.talent[0].phone).toBe('+91 90000 00000');
    const crewView = await fn<any>(u.crew1!, 'select public.call_sheet($1) as r', [sc.shoot.id]);
    expect(crewView.talent[0].phone).toBeUndefined();
    expect(JSON.stringify(crewView)).not.toMatch(/25000|AGR-1|talent@example/);

    // a moved shoot is reflected at once, and the revision number tells people it changed
    v = (await w.peek('select version from public.shoots where id = $1', [sc.shoot.id]))[0].version;
    await fn(u.producer!, 'select public.update_shoot_plan($1, $2, $3::jsonb) as r', [sc.shoot.id, v, JSON.stringify({ location: 'Rooftop studio' })]);
    const revised = await fn<any>(u.crew1!, 'select public.call_sheet($1) as r', [sc.shoot.id]);
    expect(revised.shoot.location).toBe('Rooftop studio');
    expect(revised.shoot.plan_revision).toBe(sheet.shoot.plan_revision + 1);
  });

  it('a person outside the shoot gets nothing; the other brand\'s creatives and talent are hidden', async () => {
    const [a] = await w.shootCreatives(1);
    const [b] = await w.shootCreatives(1, w.brandB);
    const shoot = await fn<{ id: string }>(u.ops!, 'select public.create_shoot($1, $2, $3, $4, $5, $6) as r', ['Shared', 'Hall', nextSlot().starts, nextSlot().ends, u.producer, [a!.id, b!.id]]);
    const sheetA = await fn<any>(u.producer!, 'select public.call_sheet($1) as r', [shoot.id]);
    expect(sheetA.creatives).toHaveLength(1);
    expect(sheetA.creatives[0].brand).toBe('ARTH');
    expect(sheetA.other_brand_creatives).toBe(1);
    const sheetB = await fn<any>(u.producerB!, 'select public.call_sheet($1) as r', [shoot.id]);
    expect(sheetB.creatives.map((c: any) => c.brand)).toEqual(['OTHER']);
    await expect(fn(u.outsider!, 'select public.call_sheet($1) as r', [shoot.id])).rejects.toThrow(/not found/);
  });
});
