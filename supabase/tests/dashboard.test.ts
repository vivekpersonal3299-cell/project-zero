import { beforeAll, describe, expect, it } from 'vitest';
import { asUser, asUserCommit } from './support/db';
import { createWorld, type World } from './support/world';

let w: World;
let u: World['users'];
let designA: Array<{ id: string }>;
let designB: Array<{ id: string }>;

beforeAll(async () => {
  w = await createWorld();
  u = w.users;
  designA = await w.designCreatives(3);
  designB = await w.designCreatives(1, w.brandB);
}, 120_000);

const run = (who: string, sql: string, params: unknown[] = []) =>
  asUserCommit(w.db, who, async (tx) => (await tx.query<{ r: any }>(sql, params)).rows[0]!.r);
const rows = (who: string, sql: string, params: unknown[] = []) =>
  asUser(w.db, who, async (tx) => (await tx.query<any>(sql, params)).rows);
const list = async (who: string, filters: object = {}) =>
  (await rows(who, 'select * from public.task_list($1::jsonb)', [JSON.stringify(filters)])) as any[];
const dash = (who: string, filters: object = {}) =>
  run(who, 'select public.dashboard($1::jsonb) as r', [JSON.stringify(filters)]);
const taskOf = async (creativeId: string) => (await w.peek(
  `select t.* from public.tasks t join public.departments d on d.id = t.department_id
    where t.creative_id = $1 and d.code = 'DESIGN'`, [creativeId]))[0];
const tRow = async (id: string) => (await w.peek('select * from public.tasks where id = $1', [id]))[0];
const dayOffset = (n: number) => w.peek<{ d: string }>(`select (app.today_ist() + $1::int)::text as d`, [n]).then((r) => r[0]!.d);
const reassign = async (who: string, id: string, owner: string | null, due: string | null, reason: string | null, version?: number) =>
  run(who, 'select public.reassign_task($1, $2, $3, $4, $5) as r', [id, version ?? (await tRow(id)).version, owner, due, reason]);

describe('FR-45 task detail keeps owner, reviewer, dates and history', () => {
  it('shows every mandatory field in the shared task facts', async () => {
    const t = await taskOf(designA[0]!.id);
    await w.peek('update public.tasks set owner_id = $2, priority = $3, estimate_points = 3, due_date = $4 where id = $1',
      [t.id, u.designer, 'high', await dayOffset(5)]);
    const [f] = await list(u.designLead!, { department: t.department_id, brand: w.brandA });
    expect(f).toMatchObject({ human_id: expect.stringMatching(/^T-/), brand_code: 'ARTH', dept_code: 'DESIGN' });
    expect(Object.keys(f)).toEqual(expect.arrayContaining(
      ['owner_id', 'reviewer_id', 'priority', 'estimate_points', 'due_date', 'status', 'creative_id', 'blocked_reason']));
  });
});

describe('FR-46 lists and filters return only permitted, accurate records', () => {
  it('filters by brand, department, due date and owner', async () => {
    const [a0, a1, a2] = [await taskOf(designA[0]!.id), await taskOf(designA[1]!.id), await taskOf(designA[2]!.id)];
    await w.peek('update public.tasks set due_date = $2, owner_id = $3 where id = $1', [a1.id, await dayOffset(10), u.designer2]);
    await w.peek('update public.tasks set due_date = $2 where id = $1', [a2.id, await dayOffset(20)]);

    const brandA = await list(u.designLead!, { brand: w.brandA });
    const brandB = await list(u.designLead!, { brand: w.brandB });
    expect(brandA.every((t) => t.brand_id === w.brandA)).toBe(true);
    expect(brandB.every((t) => t.brand_id === w.brandB)).toBe(true);
    expect(brandB.length).toBeGreaterThan(0);

    const inWindow = await list(u.designLead!, { brand: w.brandA, from: await dayOffset(8), to: await dayOffset(12) });
    expect(inWindow.map((t) => t.id)).toEqual([a1.id]);

    const byOwner = await list(u.designLead!, { owner: u.designer2 });
    expect(byOwner.map((t) => t.id)).toContain(a1.id);
    expect(byOwner.every((t) => t.owner_id === u.designer2)).toBe(true);
    expect(a0.id).not.toBe(a1.id);
  });

  it('the personal queue shows only my own tasks', async () => {
    const mine = await list(u.designer!, { mine: true });
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((t) => t.owner_id === u.designer)).toBe(true);
  });

  it('a lead\'s personal queue holds only their own tasks, not the whole department', async () => {
    expect((await list(u.designLead!)).length).toBeGreaterThan(0);           // the lead can see many
    const mine = await list(u.designLead!, { mine: true });
    expect(mine.every((t) => t.owner_id === u.designLead)).toBe(true);
    expect(mine).toHaveLength(0);                                              // and owns none of them
  });

  it('a person sees only what row security lets them see', async () => {
    expect(await list(u.outsider!)).toHaveLength(0);                       // no brand, no tasks
    const asDesigner = await list(u.designer2!);                             // brand A only
    expect(asDesigner.every((t) => t.brand_id === w.brandA)).toBe(true);
    expect((await list(u.designLead!)).length).toBeGreaterThan(asDesigner.length);
  });

  it('can filter overdue, blocked and open work', async () => {
    const t = await taskOf(designA[0]!.id);
    await w.peek('update public.tasks set due_date = $2 where id = $1', [t.id, await dayOffset(-3)]);
    const over = await list(u.designLead!, { overdue: true });
    expect(over.map((x) => x.id)).toContain(t.id);
    expect(over.find((x) => x.id === t.id).days_overdue).toBe(3);
    expect(over.every((x) => x.is_overdue)).toBe(true);
    expect((await list(u.designLead!, { open: true })).every((x) => x.is_open)).toBe(true);
  });
});

describe('FR-47 dashboard totals reconcile with the tasks behind them', () => {
  it('uses the same filters as the list, so counts equal the rows', async () => {
    // extra open overdue work that is not blocked, and a finished task that is past its date
    await w.peek(`update public.tasks set due_date = app.today_ist() - 8 where id = $1`, [(await taskOf(designA[2]!.id)).id]);
    await w.peek(`update public.tasks set status = 'completed', due_date = app.today_ist() - 9 where id = $1`, [(await taskOf(designB[0]!.id)).id]);
    const t = await taskOf(designA[1]!.id);
    await w.peek(
      `update public.tasks set status = 'blocked', blocked_reason = 'Waiting for the offer wording', blocked_owner_id = $2,
              blocked_until = (app.today_ist() + 2) where id = $1`, [t.id, u.ops]);
    for (const filters of [{}, { brand: w.brandA }, { brand: w.brandB }]) {
      const d = await dash(u.ops!, filters);
      const rowsNow = await list(u.ops!, filters);
      expect(d.totals.tasks).toBe(rowsNow.length);
      expect(d.totals.open).toBe(rowsNow.filter((x) => x.is_open).length);
      expect(d.totals.overdue).toBe(rowsNow.filter((x) => x.is_overdue).length);
      expect(d.totals.blocked).toBe(rowsNow.filter((x) => x.is_blocked).length);
      expect(d.overdue).toHaveLength(d.totals.overdue);
      expect(d.blocked).toHaveLength(d.totals.blocked);
      const perOwner = (d.workload as any[]).reduce((n, o) => n + o.open, 0);
      expect(perOwner).toBe(rowsNow.filter((x) => x.is_open && x.owner_id).length);
      if (filters && !(filters as any).brand) {
        expect(d.totals.overdue).toBeGreaterThanOrEqual(2);
        expect(d.totals.overdue).not.toBe(d.totals.blocked);
        expect((d.overdue as any[]).map((x) => x.id)).not.toContain((await taskOf(designB[0]!.id)).id);   // finished work is never overdue
      }
      expect(d.totals.unassigned).toBe(rowsNow.filter((x) => x.is_open && !x.owner_id).length);
    }
  });

  it('lists the blocked reason, who holds the block and until when', async () => {
    const d = await dash(u.ops!, { brand: w.brandA });
    const b = (d.blocked as any[])[0];
    expect(b).toMatchObject({ reason: 'Waiting for the offer wording', blocked_owner_id: u.ops });
    expect(b.until).toBeTruthy();
  });

  it('a date filter changes the totals and the list the same way', async () => {
    const window = { brand: w.brandA, from: await dayOffset(8), to: await dayOffset(12) };
    const d = await dash(u.ops!, window);
    expect(d.totals.tasks).toBe((await list(u.ops!, window)).length);
    expect(d.totals.tasks).toBeLessThan((await dash(u.ops!, { brand: w.brandA })).totals.tasks);
  });

  it('includes shoots in the window and pending approvals', async () => {
    const d = await dash(u.ops!, {});
    expect(Array.isArray(d.shoots)).toBe(true);
    expect(d.pending_approvals).toHaveProperty('client_approvals');
    expect(d.pending_approvals.tasks_submitted).toBe((await list(u.ops!, {})).filter((x) => x.pending_approval).length);
    expect(Array.isArray(d.plan)).toBe(true);
  });

  it('is for staff, not clients or people outside the company', async () => {
    await expect(dash(u.client!)).rejects.toThrow(/staff/);
  });
});

describe('FR-48 reassigning and revising dates, with a reason', () => {
  it('a lead reassigns, the new owner sees it at once, the old owner stays in the log', async () => {
    const t = await taskOf(designA[2]!.id);
    await w.peek('update public.tasks set owner_id = $2, due_date = $3 where id = $1', [t.id, u.designer, await dayOffset(7)]);
    const newDue = await dayOffset(9);
    const out = await reassign(u.designLead!, t.id, u.designer2!, newDue, 'Designer is on leave');
    expect(out).toMatchObject({ owner_id: u.designer2, previous_owner_id: u.designer });

    expect((await list(u.designer2!, { mine: true })).map((x) => x.id)).toContain(t.id);
    expect((await list(u.designer!, { mine: true })).map((x) => x.id)).not.toContain(t.id);

    const [log] = await w.peek("select *, new_due::text as new_due_text from public.task_changes where task_id = $1 and reason <> 'automatic change'", [t.id]);
    expect(log).toMatchObject({ old_owner: u.designer, new_owner: u.designer2, reason: 'Designer is on leave', changed_by: u.designLead });
    expect(log.new_due_text).toBe(newDue);

    const audit = await w.peek(`select * from public.audit_events where entity_id = $1 and action = 'task.reassigned'`, [t.id]);
    expect(audit).toHaveLength(1);
    expect(audit[0].before.owner_id).toBe(u.designer);
    expect(audit[0].reason).toBe('Designer is on leave');

    const msgs = await w.peek(
      `select message_type, recipient_user_id from public.notification_outbox where payload ->> 'task_id' = $1 and message_type in ('task.assigned', 'task.unassigned', 'task.rescheduled')`, [t.id]);
    expect(msgs.some((m) => m.message_type === 'task.assigned' && m.recipient_user_id === u.designer2)).toBe(true);
    expect(msgs.some((m) => m.message_type === 'task.unassigned' && m.recipient_user_id === u.designer)).toBe(true);
    expect(msgs.some((m) => m.message_type === 'task.rescheduled' && m.recipient_user_id === u.designer2)).toBe(true);
  });

  it('shows the full change history on the task', async () => {
    const t = await taskOf(designA[2]!.id);
    const h = await run(u.designLead!, 'select public.task_history($1) as r', [t.id]);
    const logged = h.changes.filter((c: any) => c.reason !== 'automatic change');
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ old_owner_name: 'Designer', new_owner_name: 'Designer two', reason: 'Designer is on leave' });
    await expect(run(u.outsider!, 'select public.task_history($1) as r', [t.id])).rejects.toThrow(/not found/);
  });

  it('can revise just the date', async () => {
    const t = await taskOf(designA[2]!.id);
    await reassign(u.designLead!, t.id, null, await dayOffset(12), 'Client moved the launch');
    const log = await w.peek("select * from public.task_changes where task_id = $1 and reason <> 'automatic change' order by changed_at, id", [t.id]);
    expect(log).toHaveLength(2);
    expect(log[1].old_owner).toBe(log[1].new_owner);
  });

  it('needs a reason, a real change and a current version', async () => {
    const t = await taskOf(designA[2]!.id);
    await expect(reassign(u.designLead!, t.id, u.designer!, null, '   ')).rejects.toThrow(/reason/);
    await expect(reassign(u.designLead!, t.id, u.designer!, null, null)).rejects.toThrow(/reason/);
    await expect(reassign(u.designLead!, t.id, null, null, 'why')).rejects.toThrow(/new owner or a new due date/);
    const cur = await tRow(t.id);
    await expect(reassign(u.designLead!, t.id, cur.owner_id, null, 'no-op')).rejects.toThrow(/nothing would change/);
    await expect(reassign(u.designLead!, t.id, u.designer!, null, 'stale', cur.version - 1)).rejects.toThrow(/changed by someone else/);
  });

  it('the new owner must be an active member of the brand, and dates cannot be in the past', async () => {
    const t = await taskOf(designA[2]!.id);
    await expect(reassign(u.designLead!, t.id, u.outsider!, null, 'try')).rejects.toThrow(/active member/);
    await expect(reassign(u.designLead!, t.id, u.designer!, await dayOffset(-1), 'past')).rejects.toThrow(/past/);
    await w.peek(`update public.profiles set status = 'deactivated' where user_id = $1`, [u.designer2]);
    await expect(reassign(u.designLead!, t.id, u.designer2!, null, 'inactive')).rejects.toThrow(/active member/);
    await w.peek(`update public.profiles set status = 'active' where user_id = $1`, [u.designer2]);
  });

  it('only the department lead or operations can do it, not the owner or other staff', async () => {
    const t = await taskOf(designA[2]!.id);
    await expect(reassign(u.designer2!, t.id, u.designer!, null, 'swap')).rejects.toThrow(/only the department lead/);
    await expect(reassign(u.editorLead!, t.id, u.designer!, null, 'other dept')).rejects.toThrow(/only the department lead|not found/);
    await expect(reassign(u.client!, t.id, u.designer!, null, 'client')).rejects.toThrow(/not found|only the department lead/);
    await reassign(u.ops!, t.id, u.designer!, null, 'Ops balancing the load');
    expect((await tRow(t.id)).owner_id).toBe(u.designer);
  });

  it('cannot move a finished task', async () => {
    const t = await taskOf(designB[0]!.id);
    await w.peek(`update public.tasks set status = 'completed' where id = $1`, [t.id]);
    await expect(reassign(u.designLead!, t.id, u.designer!, null, 'late')).rejects.toThrow(/completed task cannot be changed/);
  });

  it('a direct edit of an existing owner or due date without a reason is refused', async () => {
    const t = await taskOf(designA[0]!.id);
    const edit = (col: string, val: unknown) =>
      asUserCommit(w.db, u.designLead!, (tx) => tx.query(`update public.tasks set ${col} = $2 where id = $1`, [t.id, val]));
    await expect(edit('owner_id', u.designer2)).rejects.toThrow(/give a reason|Reassign/);
    await expect(edit('due_date', await dayOffset(30))).rejects.toThrow(/give a reason|Reassign/);
    await edit('title', 'Renamed by the lead');                                  // other edits stay open
  });
});

describe('Reminders and escalation', () => {
  const remind = (now: string) => w.peek<{ r: any }>('select public.run_task_reminders($1::timestamptz) as r', [now]).then((x) => x[0]!.r);
  const outbox = (type: string, taskId: string) => w.peek(
    'select * from public.notification_outbox where message_type = $1 and payload ->> \'task_id\' = $2', [type, taskId]);
  let t: any;

  beforeAll(async () => {
    t = await taskOf(designB[0]!.id);
    await w.peek(`update public.tasks set status = 'in_progress', owner_id = $2, due_date = '2027-03-10' where id = $1`, [t.id, u.designer]);
  });

  it('reminds the owner within a day of the due time, exactly once', async () => {
    expect((await remind('2027-03-09T06:00:00+05:30')).reminders).toBe(0);        // too early
    expect((await remind('2027-03-10T06:00:00+05:30')).reminders).toBeGreaterThanOrEqual(1);
    expect((await remind('2027-03-10T09:00:00+05:30')).reminders).toBe(0);        // already sent
    const sent = await outbox('task.reminder', t.id);
    expect(sent).toHaveLength(1);
    expect(sent[0].recipient_user_id).toBe(u.designer);
  });

  it('escalates to the leads and operations once overdue past the window, once each', async () => {
    expect((await remind('2027-03-10T23:00:00+05:30')).escalations).toBe(0);      // due day not over yet
    expect((await remind('2027-03-11T02:00:00+05:30')).escalations).toBe(0);      // overdue, but inside the 4 h grace
    expect((await remind('2027-03-11T05:00:00+05:30')).escalations).toBeGreaterThanOrEqual(1);
    const esc = await outbox('task.escalation', t.id);
    const who = esc.map((m: any) => m.recipient_user_id);
    expect(who).toEqual(expect.arrayContaining([u.designLead, u.ops]));
    expect(who).not.toContain(u.designer);
    expect((await remind('2027-03-11T08:00:00+05:30')).escalations).toBe(0);
    expect(await outbox('task.escalation', t.id)).toHaveLength(esc.length);
  });

  it('waits out non-working days instead of sending', async () => {
    const t2 = await taskOf(designA[0]!.id);
    await w.peek(`update public.tasks set status = 'in_progress', owner_id = $2, due_date = '2027-03-14' where id = $1`, [t2.id, u.designer]);
    const sunday = await remind('2027-03-14T06:00:00+05:30');
    expect(sunday).toMatchObject({ reminders: 0, escalations: 0, skipped: 'non-working day' });
    expect(await outbox('task.reminder', t2.id)).toHaveLength(0);
    await w.peek(`update public.settings set value = '{"workdays":[1,2,3,4,5,6],"holidays":["2027-03-15"]}'::jsonb where setting_key = 'work_calendar'`);
    expect((await remind('2027-03-15T06:00:00+05:30')).skipped).toBe('non-working day');
    await w.peek(`update public.settings set value = '{"workdays":[1,2,3,4,5,6],"holidays":[]}'::jsonb where setting_key = 'work_calendar'`);
  });

  it('does not nag about finished or blocked work', async () => {
    const t3 = await taskOf(designA[1]!.id);                                       // blocked earlier in this file
    expect((await tRow(t3.id)).status).toBe('blocked');
    await w.peek(`update public.tasks set due_date = '2027-03-17' where id = $1`, [t3.id]);
    await remind('2027-03-17T06:00:00+05:30');
    expect(await outbox('task.reminder', t3.id)).toHaveLength(0);                  // blocked: no reminder to the owner
    await remind('2027-03-18T09:00:00+05:30');
    const escalated = (await outbox('task.escalation', t3.id)).length;
    expect(escalated).toBeGreaterThan(0);                                          // but overdue blocked work does escalate
    await w.peek(`update public.tasks set status = 'completed', due_date = '2027-03-19' where id = $1`, [t3.id]);
    await remind('2027-03-21T09:00:00+05:30');
    expect(await outbox('task.escalation', t3.id)).toHaveLength(escalated);        // finished: nothing new
  });

  it('is not callable by app users', async () => {
    await expect(run(u.admin!, 'select public.run_task_reminders() as r')).rejects.toThrow(/permission denied/);
  });
});
