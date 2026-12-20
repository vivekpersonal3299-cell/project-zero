import { beforeAll, describe, expect, it } from 'vitest';
import { asUser, asUserCommit } from './support/db';
import { createWorld, type World } from './support/world';

let w: World;
let u: World['users'];
let day = 300;

const nextSlot = () => w.at(24 * ++day, 6);
const fn = <T = any>(who: string, sql: string, params: unknown[] = []) =>
  asUserCommit(w.db, who, async (tx) => (await tx.query<{ r: T }>(sql, params)).rows[0]!.r);
const rows = <T = any>(who: string, sql: string, params: unknown[] = []) =>
  asUser(w.db, who, async (tx) => (await tx.query<T>(sql, params)).rows);
const shootRow = async (id: string) => (await w.peek('select * from public.shoots where id = $1', [id]))[0];
const outbox = (type: string, key: string, value: string) =>
  w.peek<{ recipient_user_id: string }>('select recipient_user_id from public.notification_outbox where message_type = $1 and payload ->> $2 = $3', [type, key, value]);

type Task = { id: string; status: string; code: string; owner_id: string | null; description: string | null };
const tasksFor = (creative: string) => w.peek<Task>(
  `select t.id, t.status, d.code, t.owner_id, t.description from public.tasks t join public.departments d on d.id = t.department_id
   where t.creative_id = $1 order by t.created_at`, [creative]);
const creativeStatus = async (id: string) => (await w.peek<{ status: string }>('select status from public.creatives where id = $1', [id]))[0]!.status;

/** A shoot with n approved video creatives, every mandatory check ticked, marked Ready. */
async function readyShoot(n: number, producer = u.producer!) {
  const creatives = await w.shootCreatives(n);
  const slot = nextSlot();
  const s = await fn<{ id: string; version: number }>(producer, 'select public.create_shoot($1, $2, $3, $4, null, $5) as r',
    ['Diwali shoot', `Studio ${day}`, slot.starts, slot.ends, creatives.map((c) => c.id)]);
  const items = await w.peek<{ code: string }>('select code from public.shoot_checklist_items where shoot_id = $1 and mandatory', [s.id]);
  for (const it of items) await fn(producer, 'select public.set_checklist_item($1, $2, true, null) as r', [s.id, it.code]);
  await fn(producer, 'select public.mark_shoot_ready($1, $2, null) as r', [s.id, (await shootRow(s.id)).version]);
  return { id: s.id, creatives };
}
const capture = (who: string, shoot: string, items: unknown[]) =>
  fn(who, 'select public.record_capture($1, $2, $3::jsonb) as r', [shoot, 0, JSON.stringify(items)]).catch((e) => { throw e; });
async function logCapture(who: string, shoot: string, items: unknown[]) {
  return fn(who, 'select public.record_capture($1, $2, $3::jsonb) as r', [shoot, (await shootRow(shoot)).version, JSON.stringify(items)]);
}
async function complete(who: string, shoot: string, notes: string | null = null) {
  return fn<{ captured: number; open: number; reshoot: number }>(who, 'select public.complete_shoot($1, $2, $3) as r', [shoot, (await shootRow(shoot)).version, notes]);
}
const good = (creative: string, over: Record<string, unknown> = {}) => ({
  creative_id: creative, captured_takes: 6, usable_takes: 4, footage_url: `https://drive.example.test/${creative}`, ...over });

beforeAll(async () => {
  w = await createWorld();
  u = w.users;
}, 120_000);

describe('FR-24 / UAT-05: plan, check, capture 8 of 10, hand over 8', () => {
  it('an incomplete checklist blocks Ready; once Ready, 8 of 10 captured means only eight are handed to editing', async () => {
    const creatives = await w.shootCreatives(10);
    const slot = nextSlot();
    const s = await fn<{ id: string }>(u.producer!, 'select public.create_shoot($1, $2, $3, $4, null, $5) as r',
      ['Big shoot', 'Warehouse', slot.starts, slot.ends, creatives.map((c) => c.id)]);
    expect((await w.peek('select 1 from public.shoot_creatives where shoot_id = $1 and status = $2', [s.id, 'planned']))).toHaveLength(10);

    await expect(fn(u.producer!, 'select public.mark_shoot_ready($1, $2, null) as r', [s.id, (await shootRow(s.id)).version])).rejects.toThrow(/mandatory checks are incomplete/);
    for (const it of await w.peek<{ code: string }>('select code from public.shoot_checklist_items where shoot_id = $1 and mandatory', [s.id])) {
      await fn(u.producer!, 'select public.set_checklist_item($1, $2, true, null) as r', [s.id, it.code]);
    }
    await fn(u.producer!, 'select public.mark_shoot_ready($1, $2, null) as r', [s.id, (await shootRow(s.id)).version]);

    const shot = creatives.slice(0, 8);
    const missed = creatives.slice(8);
    await logCapture(u.producer!, s.id, [
      ...shot.map((c) => good(c.id)),
      { creative_id: missed[0]!.id, captured_takes: 0, usable_takes: 0, missing_shots: 'Model never arrived' },
    ]);
    const res = await complete(u.producer!, s.id, 'Two creatives not shot');
    expect(res).toMatchObject({ captured: 8, open: 2, reshoot: 0 });

    expect((await shootRow(s.id)).status).toBe('completed');
    const releases = await w.peek('select * from public.edit_releases where creative_id = any($1)', [creatives.map((c) => c.id)]);
    expect(releases).toHaveLength(8);
    for (const c of shot) {
      const t = await tasksFor(c.id);
      expect(t.filter((x) => x.code === 'EDIT')).toHaveLength(1);
      expect(t.find((x) => x.code === 'PROD')!.status).toBe('completed');
      expect(await creativeStatus(c.id)).toBe('editing');
    }
    for (const c of missed) {
      const t = await tasksFor(c.id);
      expect(t.filter((x) => x.code === 'EDIT')).toHaveLength(0); // nothing handed over
      expect(t.find((x) => x.code === 'PROD')!.status).not.toBe('completed'); // production task stays open
      expect(await creativeStatus(c.id)).toBe('talent_shoot');
    }
    const states = await w.peek<{ status: string; n: string }>('select status, count(*)::text as n from public.shoot_creatives where shoot_id = $1 group by status', [s.id]);
    expect(Object.fromEntries(states.map((r) => [r.status, Number(r.n)]))).toEqual({ captured: 8, open: 2 });
  }, 180_000);

  it('capture can only be logged on a Ready shoot, and is checked: usable ≤ captured, a link for usable takes, planned creatives only', async () => {
    const creatives = await w.shootCreatives(1);
    const slot = nextSlot();
    const s = await fn<{ id: string; version: number }>(u.producer!, 'select public.create_shoot($1, $2, $3, $4, null, $5) as r', ['X', 'Y', slot.starts, slot.ends, creatives.map((c) => c.id)]);
    await expect(logCapture(u.producer!, s.id, [good(creatives[0]!.id)])).rejects.toThrow(/this shoot is planned/);

    const r = await readyShoot(2);
    const [a, b] = r.creatives;
    await expect(logCapture(u.producer!, r.id, [good(a!.id, { captured_takes: 2, usable_takes: 3 })])).rejects.toThrow(/usable takes cannot be more than captured/);
    await expect(logCapture(u.producer!, r.id, [good(a!.id, { footage_url: null })])).rejects.toThrow(/add the footage link/);
    await expect(logCapture(u.producer!, r.id, [good(a!.id, { footage_url: '   ' })])).rejects.toThrow(/add the footage link/);
    await expect(logCapture(u.producer!, r.id, [good('00000000-0000-0000-0000-000000000000')])).rejects.toThrow(/not planned on this shoot/);
    await expect(logCapture(u.editor!, r.id, [good(a!.id)])).rejects.toThrow(/only producers and operations/);
    await expect(logCapture(u.producer2!, r.id, [good(a!.id)])).rejects.toThrow(/only the shoot's producer or operations/); // can see it, cannot run it
    await expect(logCapture(u.producer!, r.id, [good(b!.id, { footage_url: 'ftp://nope' })])).rejects.toThrow();
  });

  it('a creative with captured takes but none usable, or a link but no usable takes, is not handed over', async () => {
    const r = await readyShoot(3);
    const [a, b, c] = r.creatives;
    await logCapture(u.producer!, r.id, [
      { creative_id: a!.id, captured_takes: 5, usable_takes: 0, footage_url: 'https://drive.example.test/a', missing_shots: 'Hero shot out of focus' },
      { creative_id: b!.id, captured_takes: 0, usable_takes: 0 },
      good(c!.id),
    ]);
    expect(await complete(u.producer!, r.id)).toMatchObject({ captured: 1, open: 2 });
    expect(await w.peek('select 1 from public.edit_releases where creative_id = any($1)', [[a!.id, b!.id]])).toHaveLength(0);
    const sc = (await w.peek('select * from public.shoot_creatives where shoot_id = $1 and creative_id = $2', [r.id, a!.id]))[0];
    expect(sc.status).toBe('open');
    expect(sc.missing_shots).toBe('Hero shot out of focus');
    expect(sc.captured_takes).toBe(5);
  });

  it('completing needs a Ready shoot and shoot staff; a completed shoot cannot be completed or changed again', async () => {
    const [c] = await w.shootCreatives(1);
    const slot = nextSlot();
    const s = await fn<{ id: string; version: number }>(u.producer!, 'select public.create_shoot($1, $2, $3, $4, null, $5) as r', ['X', 'Y', slot.starts, slot.ends, [c!.id]]);
    await expect(complete(u.producer!, s.id)).rejects.toThrow(/this shoot is planned/);

    const r = await readyShoot(1);
    await expect(complete(u.editor!, r.id)).rejects.toThrow(/only producers and operations/);
    await logCapture(u.producer!, r.id, [good(r.creatives[0]!.id)]);
    await complete(u.producer!, r.id);
    await expect(complete(u.producer!, r.id)).rejects.toThrow(/this shoot is completed/);
    await expect(fn(u.producer!, 'select public.cancel_shoot($1, $2, $3) as r', [r.id, (await shootRow(r.id)).version, 'too late'])).rejects.toThrow(/this shoot is completed/);
  });

  it('completion is audited with the counts', async () => {
    const r = await readyShoot(2);
    await logCapture(u.producer!, r.id, [good(r.creatives[0]!.id)]);
    await complete(u.producer!, r.id);
    const audit = (await w.peek("select after from public.audit_events where action = 'shoot.completed' and entity_id = $1", [r.id]))[0];
    expect(audit.after).toMatchObject({ captured: 1, open: 1, reshoot: 0 });
  });
});

describe('Reshoots and late footage', () => {
  it('a reshoot is the same creative on a new shoot, linked to the earlier attempt, and never counts twice', async () => {
    const r1 = await readyShoot(1);
    const c = r1.creatives[0]!;
    await logCapture(u.producer!, r1.id, [{ creative_id: c.id, captured_takes: 6, usable_takes: 0, footage_url: 'https://drive.example.test/bad', reshoot_reason: 'Out of focus throughout' }]);
    expect(await complete(u.producer!, r1.id)).toMatchObject({ captured: 0, reshoot: 1 });
    expect(await creativeStatus(c.id)).toBe('talent_shoot');
    expect(await w.peek('select 1 from public.edit_releases where creative_id = $1', [c.id])).toHaveLength(0);

    const slot = nextSlot();
    const s2 = await fn<{ id: string }>(u.producer!, 'select public.create_shoot($1, $2, $3, $4, null, $5) as r', ['Reshoot', 'Studio', slot.starts, slot.ends, [c.id]]);
    const link = (await w.peek('select * from public.shoot_creatives where shoot_id = $1', [s2.id]))[0];
    const earlier = (await w.peek("select id from public.shoot_creatives where shoot_id = $1 and creative_id = $2", [r1.id, c.id]))[0];
    expect(link.reshoot_of_id).toBe(earlier.id); // linked work item

    for (const it of await w.peek<{ code: string }>('select code from public.shoot_checklist_items where shoot_id = $1 and mandatory', [s2.id])) {
      await fn(u.producer!, 'select public.set_checklist_item($1, $2, true, null) as r', [s2.id, it.code]);
    }
    await fn(u.producer!, 'select public.mark_shoot_ready($1, $2, null) as r', [s2.id, (await shootRow(s2.id)).version]);
    await logCapture(u.producer!, s2.id, [good(c.id)]);
    expect(await complete(u.producer!, s2.id)).toMatchObject({ captured: 1 });

    expect(await w.peek('select 1 from public.edit_releases where creative_id = $1', [c.id])).toHaveLength(1);
    expect((await tasksFor(c.id)).filter((t) => t.code === 'EDIT')).toHaveLength(1); // one deliverable, one editing task
    expect(await w.peek("select 1 from public.shoot_creatives where creative_id = $1 and status = 'captured'", [c.id])).toHaveLength(1);
  }, 120_000);

  it('footage that arrives later is handed over only with usable takes AND a link', async () => {
    const r = await readyShoot(1);
    const c = r.creatives[0]!;
    await logCapture(u.producer!, r.id, [{ creative_id: c.id, captured_takes: 0, usable_takes: 0 }]);
    await complete(u.producer!, r.id);
    const sc = (await w.peek('select id from public.shoot_creatives where shoot_id = $1 and creative_id = $2', [r.id, c.id]))[0].id;

    await expect(fn(u.producer!, 'select public.submit_late_footage($1, $2, 0, null, null) as r', [sc, 'https://drive.example.test/late'])).rejects.toThrow(/both required/);
    await expect(fn(u.producer!, 'select public.submit_late_footage($1, $2, 3, null, null) as r', [sc, '  '])).rejects.toThrow(/both required/);
    await expect(fn(u.editor!, 'select public.submit_late_footage($1, $2, 3, null, null) as r', [sc, 'https://x.test/a'])).rejects.toThrow(/only producers and operations/);
    expect(await w.peek('select 1 from public.edit_releases where creative_id = $1', [c.id])).toHaveLength(0); // nothing was created by the failed attempts

    const res = await fn<{ task_id: string }>(u.producer!, 'select public.submit_late_footage($1, $2, 3, 5, $3) as r', [sc, 'https://drive.example.test/late', u.editor]);
    expect(await creativeStatus(c.id)).toBe('editing');
    const t = (await tasksFor(c.id)).find((x) => x.code === 'EDIT')!;
    expect(t.id).toBe(res.task_id);
    expect(t.status).toBe('ready');
    expect(t.owner_id).toBe(u.editor);
    await expect(fn(u.producer!, 'select public.submit_late_footage($1, $2, 3, 5, null) as r', [sc, 'https://drive.example.test/again'])).rejects.toThrow(/only be added to a creative left open/);
  });
});

describe('FR-26: the edit-task release gate', () => {
  it('a release logs the footage, the time and the assignee, and keeps the assignee current', async () => {
    const r = await readyShoot(1);
    const c = r.creatives[0]!;
    await logCapture(u.producer!, r.id, [good(c.id, { usable_takes: 3 })]);
    await complete(u.producer!, r.id);

    const rel = (await w.peek('select * from public.edit_releases where creative_id = $1', [c.id]))[0];
    expect(rel.source).toBe('shoot');
    expect(rel.usable_takes).toBe(3);
    expect(rel.footage_url).toContain(c.id);
    expect(rel.released_at).not.toBeNull();
    expect(rel.released_by).toBe(u.producer);
    expect(rel.assignee_id).toBeNull();

    const task = (await tasksFor(c.id)).find((t) => t.code === 'EDIT')!;
    expect(task.status).toBe('not_started');
    expect(task.description).toContain('3 usable takes');
    await asUserCommit(w.db, u.editorLead!, (tx) => tx.query('update public.tasks set owner_id = $2 where id = $1', [task.id, u.editor]));
    expect((await w.peek('select assignee_id from public.edit_releases where creative_id = $1', [c.id]))[0].assignee_id).toBe(u.editor);
  });

  it('the release itself refuses a creative with no usable takes or no footage link, whoever calls it', async () => {
    const r = await readyShoot(1);
    const sc = (await w.peek<{ id: string }>('select id from public.shoot_creatives where shoot_id = $1', [r.id]))[0]!.id;
    await expect(w.db.query('select app.release_edit_task($1, null)', [sc])).rejects.toThrow(/usable takes and the footage link are both required/);
    expect(await w.peek('select 1 from public.edit_releases where creative_id = $1', [r.creatives[0]!.id])).toHaveLength(0);
    expect((await tasksFor(r.creatives[0]!.id)).filter((t) => t.code === 'EDIT')).toHaveLength(0);
  });

  it('if the approval was withdrawn after the shoot was planned, completing does not hand over that creative', async () => {
    const r = await readyShoot(2);
    const [a, b] = r.creatives;
    await logCapture(u.producer!, r.id, [good(a!.id), good(b!.id)]);
    const con = (await w.peek<{ id: string; version: number }>('select id, version from public.concepts where creative_id = $1', [b!.id]))[0]!;
    await fn(u.ops!, 'select public.withdraw_concept_approval($1, $2, $3) as r', [con.id, con.version, 'Client changed the offer']);

    await expect(complete(u.producer!, r.id)).rejects.toThrow(/no approved brief/);
    // all or nothing: the shoot is still Ready and nobody was handed over
    expect((await shootRow(r.id)).status).toBe('ready');
    expect(await w.peek('select 1 from public.edit_releases where creative_id = any($1)', [[a!.id, b!.id]])).toHaveLength(0);
  });

  it('only people who can see the brand see its releases', async () => {
    const r = await readyShoot(1);
    await logCapture(u.producer!, r.id, [good(r.creatives[0]!.id)]);
    await complete(u.producer!, r.id);
    expect(await rows(u.editorLead!, 'select id from public.edit_releases where creative_id = $1', [r.creatives[0]!.id])).toHaveLength(1);
    expect(await rows(u.producerB!, 'select id from public.edit_releases where creative_id = $1', [r.creatives[0]!.id])).toHaveLength(0);
    await expect(asUser(w.db, u.admin!, (tx) => tx.query('insert into public.edit_releases (creative_id, brand_id, task_id, source, footage_url) values ($1, $2, $1, $3, $4)', [r.creatives[0]!.id, w.brandA, 'shoot', 'https://x.test']))).rejects.toThrow(/permission denied/);
  });

  it('an editing task for existing footage cannot become Ready until footage is linked', async () => {
    const [c] = await w.existingFootageCreatives(1);
    const task = (await tasksFor(c!.id)).find((t) => t.code === 'EDIT')!;
    expect(task.status).toBe('not_started');
    await asUserCommit(w.db, u.editorLead!, (tx) => tx.query('update public.tasks set owner_id = $2 where id = $1', [task.id, u.editor]));
    const ready = async () => fn(u.editorLead!, 'select public.transition($1, $2, $3, $4, null) as r',
      ['task', task.id, 'ready', (await w.peek('select version from public.tasks where id = $1', [task.id]))[0].version]);

    await expect(ready()).rejects.toThrow(/link usable footage and the approved brief/);

    await expect(fn(u.editor!, 'select public.attach_existing_footage($1, $2, null) as r', [c!.id, 'https://drive.example.test/lib'])).rejects.toThrow(/only operations, producers and production or editing leads/);
    await expect(fn(u.producer!, 'select public.attach_existing_footage($1, $2, null) as r', [c!.id, 'not-a-link'])).rejects.toThrow(/valid footage link/);
    await expect(ready()).rejects.toThrow(/link usable footage/);

    await fn(u.producer!, 'select public.attach_existing_footage($1, $2, null) as r', [c!.id, 'https://drive.example.test/library/clip-1']);
    await expect(fn(u.producer!, 'select public.attach_existing_footage($1, $2, null) as r', [c!.id, 'https://drive.example.test/other'])).rejects.toThrow(/already linked/);
    const rel = (await w.peek('select * from public.edit_releases where creative_id = $1', [c!.id]))[0];
    expect(rel.source).toBe('existing');
    expect(rel.task_id).toBe(task.id);
    expect(rel.assignee_id).toBe(u.editor);
    await ready();
    expect((await tasksFor(c!.id)).find((t) => t.code === 'EDIT')!.status).toBe('ready');
  });

  it('footage cannot be attached to a creative that needs a shoot, or one without an approved brief', async () => {
    const [shoot] = await w.shootCreatives(1);
    await expect(fn(u.producer!, 'select public.attach_existing_footage($1, $2, null) as r', [shoot!.id, 'https://x.test/a'])).rejects.toThrow(/does not use existing footage/);
    const [raw] = await w.unconceptedCreatives(1);
    await expect(fn(u.producer!, 'select public.attach_existing_footage($1, $2, null) as r', [raw!.id, 'https://x.test/a'])).rejects.toThrow(/no approved brief/);
    await expect(fn(u.producerB!, 'select public.attach_existing_footage($1, $2, null) as r', [shoot!.id, 'https://x.test/a'])).rejects.toThrow(/not found/);
  });

  it('an editing task created some other way for a creative with no footage cannot start either', async () => {
    const [c] = await w.shootCreatives(1);
    const editId = (await w.peek<{ id: string }>("select id from public.departments where code = 'EDIT'"))[0]!.id;
    const req = (await w.peek<{ requirement_id: string }>('select requirement_id from public.creatives where id = $1', [c!.id]))[0]!.requirement_id;
    const t = (await w.db.query<{ id: string; version: number }>(
      `insert into public.tasks (brand_id, requirement_id, creative_id, department_id, title, owner_id)
       values ($1, $2, $3, $4, 'Rogue edit task', $5) returning id, version`, [w.brandA, req, c!.id, editId, u.editor])).rows[0]!;
    await expect(fn(u.editorLead!, 'select public.transition($1, $2, $3, $4, null) as r', ['task', t.id, 'ready', t.version])).rejects.toThrow(/link usable footage and the approved brief/);
  });
});

describe('FR-25: expenses, variance and overspend', () => {
  const addLine = (who: string, shoot: string, over: Record<string, unknown> = {}) =>
    fn<{ id: string; status: string; variance: number; version: number }>(who, 'select public.record_expense($1, null, $2::jsonb) as r', [shoot, JSON.stringify({
      category: 'equipment', description: 'Camera rental', approved_amount: 10000, ...over })]);
  const update = (who: string, shoot: string, id: string, data: Record<string, unknown>) =>
    fn<{ status: string; variance: number }>(who, 'select public.record_expense($1, $2, $3::jsonb) as r', [shoot, id, JSON.stringify(data)]);
  const line = async (id: string) => (await w.peek('select * from public.shoot_expenses where id = $1', [id]))[0];

  it('operations approve the amount; the shoot producer records actuals; variance is visible and within budget stays quiet', async () => {
    const r = await readyShoot(1);
    const l = await addLine(u.ops!, r.id);
    expect(l.status).toBe('within_budget');
    const r1 = await update(u.producer!, r.id, l.id, { actual_amount: 9200, attachment_url: 'https://drive.example.test/receipt-1' });
    expect(r1.status).toBe('within_budget');
    expect(Number(r1.variance)).toBe(-800);
    const row = await line(l.id);
    expect(Number(row.variance)).toBe(-800);
    expect(row.attachment_url).toContain('receipt-1');
    expect(await outbox('expense.overspend', 'expense_id', l.id)).toHaveLength(0);
  });

  it('overspend inside the tolerance needs approval; beyond it, without an explanation, escalates to admin', async () => {
    const r = await readyShoot(1);
    const small = await addLine(u.ops!, r.id);
    expect((await update(u.producer!, r.id, small.id, { actual_amount: 10600 })).status).toBe('pending_approval'); // 6 % over
    const notified = (await outbox('expense.overspend', 'expense_id', small.id)).map((m) => m.recipient_user_id);
    expect(notified).toEqual(expect.arrayContaining([u.ops, u.admin]));

    const big = await addLine(u.ops!, r.id, { category: 'location', description: 'Studio' });
    expect((await update(u.producer!, r.id, big.id, { actual_amount: 13000 })).status).toBe('escalated'); // 30 %, no reason given
    expect((await outbox('expense.escalated', 'expense_id', big.id)).map((m) => m.recipient_user_id)).toContain(u.admin);
    expect((await update(u.producer!, r.id, big.id, { explanation: 'Overran by two hours; location charged overtime' })).status).toBe('pending_approval');
  });

  it('operations approve overspend with a reason; above the operations limit only an admin can', async () => {
    const r = await readyShoot(1);
    const l = await addLine(u.ops!, r.id);
    await update(u.producer!, r.id, l.id, { actual_amount: 11500, explanation: 'Extra lens' });
    await expect(fn(u.producer!, 'select public.approve_overspend($1, $2) as r', [l.id, 'ok'])).rejects.toThrow(/only operations can approve/);
    await expect(fn(u.ops!, 'select public.approve_overspend($1, $2) as r', [l.id, '  '])).rejects.toThrow(/reason is required/);
    expect((await fn<{ status: string }>(u.ops!, 'select public.approve_overspend($1, $2) as r', [l.id, 'Needed for the hero shot'])).status).toBe('approved_overspend');
    const row = await line(l.id);
    expect(row.overspend_approved_by).toBe(u.ops);
    expect(row.overspend_approval_reason).toBe('Needed for the hero shot');
    await expect(fn(u.ops!, 'select public.approve_overspend($1, $2) as r', [l.id, 'again'])).rejects.toThrow(/nothing to approve/);

    const huge = await addLine(u.ops!, r.id, { category: 'talent', description: 'Lead talent', approved_amount: 100000 });
    await update(u.producer!, r.id, huge.id, { actual_amount: 160000, explanation: 'Usage buy-out extended' }); // 60 000 over
    await expect(fn(u.ops!, 'select public.approve_overspend($1, $2) as r', [huge.id, 'Client agreed'])).rejects.toThrow(/operations limit.*admin must approve/);
    expect((await fn<{ status: string }>(u.admin!, 'select public.approve_overspend($1, $2) as r', [huge.id, 'Client agreed in writing'])).status).toBe('approved_overspend');
  });

  it('an approval covers only the amount it was given for: spending more re-opens it', async () => {
    const r = await readyShoot(1);
    const l = await addLine(u.ops!, r.id);
    await update(u.producer!, r.id, l.id, { actual_amount: 11000, explanation: 'Extra day' });
    await fn(u.ops!, 'select public.approve_overspend($1, $2) as r', [l.id, 'Approved']);
    expect((await line(l.id)).status).toBe('approved_overspend');
    expect((await update(u.producer!, r.id, l.id, { actual_amount: 11800 })).status).toBe('pending_approval');
    expect((await update(u.producer!, r.id, l.id, { actual_amount: 9000 })).status).toBe('within_budget'); // back under
  });

  it('producers cannot set or change what was approved, or add lines; strangers cannot see or write costs', async () => {
    const r = await readyShoot(1);
    await expect(addLine(u.producer!, r.id)).rejects.toThrow(/only operations set the approved amount/);
    const l = await addLine(u.ops!, r.id);
    await expect(update(u.producer!, r.id, l.id, { approved_amount: 99999 })).rejects.toThrow(/only operations change what was approved/);
    await expect(update(u.producer2!, r.id, l.id, { actual_amount: 1 })).rejects.toThrow(/not found/); // another producer
    await expect(update(u.crew1!, r.id, l.id, { actual_amount: 1 })).rejects.toThrow(/not found/);
    await expect(update(u.outsider!, r.id, l.id, { actual_amount: 1 })).rejects.toThrow(/not found/);
    for (const who of [u.producer2!, u.crew1!, u.outsider!, u.talentMgr!, u.editor!]) {
      expect(await rows(who, 'select id from public.shoot_expenses where shoot_id = $1', [r.id])).toHaveLength(0);
      await expect(fn(who, 'select public.shoot_cost_summary($1) as r', [r.id])).rejects.toThrow(/not found/);
    }
    expect(await rows(u.producer!, 'select id from public.shoot_expenses where shoot_id = $1', [r.id])).toHaveLength(1);
    await expect(asUser(w.db, u.ops!, (tx) => tx.query("update public.shoot_expenses set status = 'within_budget' where id = $1", [l.id]))).rejects.toThrow(/permission denied/);
  });

  it('lines are validated; a cancelled shoot takes no expenses; the summary adds up by category', async () => {
    const r = await readyShoot(1);
    await expect(addLine(u.ops!, r.id, { category: 'bribes' })).rejects.toThrow();
    await expect(addLine(u.ops!, r.id, { approved_amount: -5 })).rejects.toThrow();
    const a = await addLine(u.ops!, r.id, { approved_amount: 10000 });
    const b = await addLine(u.ops!, r.id, { category: 'food', description: 'Lunch', approved_amount: 4000 });
    await update(u.producer!, r.id, a.id, { actual_amount: 12000, explanation: 'Extra lens' });
    await update(u.producer!, r.id, b.id, { actual_amount: 3500 });
    await expect(update(u.producer!, r.id, b.id, { attachment_url: 'javascript:1' })).rejects.toThrow();

    const sum = await fn<any>(u.producer!, 'select public.shoot_cost_summary($1) as r', [r.id]);
    expect(Number(sum.approved)).toBe(14000);
    expect(Number(sum.actual)).toBe(15500);
    expect(Number(sum.variance)).toBe(1500);
    expect(sum.unresolved).toBe(1);
    expect(sum.by_category.equipment).toEqual({ approved: 10000, actual: 12000 });
    expect(sum.by_category.food).toEqual({ approved: 4000, actual: 3500 });

    const [c] = await w.shootCreatives(1);
    const slot = nextSlot();
    const s = await fn<{ id: string; version: number }>(u.producer!, 'select public.create_shoot($1, $2, $3, $4, null, $5) as r', ['Cancel me', 'Z', slot.starts, slot.ends, [c!.id]]);
    await fn(u.producer!, 'select public.cancel_shoot($1, $2, $3) as r', [s.id, s.version, 'Dropped']);
    await expect(addLine(u.ops!, s.id)).rejects.toThrow(/takes no expenses/);
  });
});
