import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite, Transaction } from '@electric-sql/pglite';
import { asUser, asUserCommit, createBrand, createTestDb, createUser, futureDate } from './support/db';

let db: PGlite;
let brandA: string;
let brandB: string;
let editDept: string;
let designDept: string;
let ops: string;
let editLead: string;
let designLead: string;
let editor1: string;
let editor2: string;
let qc: string;

type Tx = Transaction | PGlite;

async function newTask(tx: Tx, opts: { owner?: string | null; reviewer?: string | null; brand?: string; dept?: string; title?: string } = {}) {
  const res = await tx.query<{ id: string; version: number; human_id: string }>(
    `insert into public.tasks (brand_id, department_id, title, owner_id, reviewer_id, due_date)
     values ($1, $2, $3, $4, $5, $6) returning id, version, human_id`,
    [opts.brand ?? brandA, opts.dept ?? editDept, opts.title ?? 'Edit reel v1',
     opts.owner === undefined ? editor1 : opts.owner, opts.reviewer === undefined ? qc : opts.reviewer, futureDate()],
  );
  return res.rows[0]!;
}

async function move(tx: Tx, id: string, to: string, reason?: string) {
  const v = (await tx.query<{ version: number }>('select version from public.tasks where id = $1', [id])).rows[0];
  const version = v?.version ?? 1;
  const res = await tx.query<{ transition: { version: number } }>(
    "select public.transition('task', $1, $2, $3, $4)", [id, to, version, reason ?? null]);
  return res.rows[0]!.transition;
}

/** Superuser view of a task, bypassing RLS. */
async function peek(id: string) {
  return (await db.query<any>('select * from public.tasks where id = $1', [id])).rows[0];
}

beforeAll(async () => {
  db = await createTestDb();
  brandA = await createBrand(db, 'ARTH');
  brandB = await createBrand(db, 'OTHER');
  editDept = (await db.query<{ id: string }>("select id from public.departments where code = 'EDIT'")).rows[0]!.id;
  designDept = (await db.query<{ id: string }>("select id from public.departments where code = 'DESIGN'")).rows[0]!.id;
  ops = await createUser(db, { name: 'Ops', roles: ['ops_manager'], department: 'OPS' });
  editLead = await createUser(db, { name: 'Edit lead', roles: ['dept_lead'], brands: [brandA], department: 'EDIT' });
  designLead = await createUser(db, { name: 'Design lead', roles: ['dept_lead'], brands: [brandA], department: 'DESIGN' });
  editor1 = await createUser(db, { name: 'Editor 1', roles: ['editor'], brands: [brandA], department: 'EDIT' });
  editor2 = await createUser(db, { name: 'Editor 2', roles: ['editor'], brands: [brandA], department: 'EDIT' });
  qc = await createUser(db, { name: 'QC', roles: ['qc_reviewer'], brands: [brandA], department: 'QC' });
}, 60_000);

describe('FR-45 / FR-28: who can see a task', () => {
  it('editors see only their own tasks; the lead sees the department; another lead does not', async () => {
    const t1 = await asUserCommit(db, editLead, (tx) => newTask(tx, { owner: editor1, title: 'mine' }));
    await asUserCommit(db, editLead, (tx) => newTask(tx, { owner: editor2, title: 'theirs' }));

    const e1 = await asUser(db, editor1, (tx) => tx.query<{ id: string }>('select id from public.tasks'));
    expect(e1.rows.map((r) => r.id)).toEqual([t1.id]);

    const lead = await asUser(db, editLead, (tx) => tx.query('select id from public.tasks'));
    expect(lead.rows.length).toBeGreaterThanOrEqual(2);

    const other = await asUser(db, designLead, (tx) => tx.query('select id from public.tasks'));
    expect(other.rows).toHaveLength(0);
  });

  it('the reviewer can see the task they review', async () => {
    const t = await asUserCommit(db, editLead, (tx) => newTask(tx, { title: 'review me' }));
    const seen = await asUser(db, qc, (tx) => tx.query('select id from public.tasks where id = $1', [t.id]));
    expect(seen.rows).toHaveLength(1);
  });

  it('editors cannot create tasks; a lead cannot create tasks for another department', async () => {
    await expect(asUser(db, editor1, (tx) => newTask(tx))).rejects.toThrow(/row-level security/);
    await expect(asUser(db, designLead, (tx) => newTask(tx, { dept: editDept }))).rejects.toThrow(/row-level security/);
  });

  it('a task cannot link to another brand\'s work', async () => {
    const reqB = await asUserCommit(db, ops, async (tx) =>
      (await tx.query<{ id: string }>("insert into public.requirements (brand_id, title) values ($1, 'B work') returning id", [brandB])).rows[0]!);
    await expect(asUser(db, ops, (tx) =>
      tx.query('insert into public.tasks (brand_id, department_id, title, requirement_id) values ($1, $2, $3, $4)',
        [brandA, editDept, 'cross', reqB.id]))).rejects.toThrow(/different brand/);
  });
});

describe('Task lifecycle (§13) and separation of duties', () => {
  it('full happy path: ready → in progress → submitted → approved → completed', async () => {
    const t = await asUserCommit(db, editLead, (tx) => newTask(tx));
    await asUserCommit(db, editLead, (tx) => move(tx, t.id, 'ready'));
    await asUserCommit(db, editor1, (tx) => move(tx, t.id, 'in_progress'));
    await asUserCommit(db, editor1, (tx) => move(tx, t.id, 'submitted'));
    await asUserCommit(db, qc, (tx) => move(tx, t.id, 'approved'));
    await asUserCommit(db, editLead, (tx) => move(tx, t.id, 'completed'));
    expect((await peek(t.id)).status).toBe('completed');
  });

  it('the owner cannot approve their own submission, even as the lead', async () => {
    const t = await asUserCommit(db, editLead, (tx) => newTask(tx, { owner: editLead, reviewer: qc }));
    await asUserCommit(db, editLead, (tx) => move(tx, t.id, 'ready'));
    await asUserCommit(db, editLead, (tx) => move(tx, t.id, 'in_progress'));
    await asUserCommit(db, editLead, (tx) => move(tx, t.id, 'submitted'));
    await expect(asUser(db, editLead, (tx) => move(tx, t.id, 'approved'))).rejects.toThrow(/your own work/);
  });

  it('another editor cannot start a task they do not own', async () => {
    const t = await asUserCommit(db, editLead, async (tx) => {
      const task = await newTask(tx);
      await move(tx, task.id, 'ready');
      return task;
    });
    await expect(asUser(db, editor2, (tx) => move(tx, t.id, 'in_progress'))).rejects.toThrow(/not found/);
  });

  it('a user who cannot see a task learns nothing about it, even with the right version', async () => {
    const t = await asUserCommit(db, editLead, async (tx) => {
      const task = await newTask(tx);
      await move(tx, task.id, 'ready');
      return task;
    });
    const { version } = await peek(t.id);
    for (const to of ['in_progress', 'cancelled', 'nonsense']) {
      await expect(
        asUser(db, editor2, (tx) => tx.query("select public.transition('task', $1, $2, $3, 'x')", [t.id, to, version])),
      ).rejects.toThrow(/not found/);
    }
  });

  it('a task with a reviewer cannot skip review', async () => {
    const t = await asUserCommit(db, editLead, async (tx) => {
      const task = await newTask(tx);
      await move(tx, task.id, 'ready');
      return task;
    });
    await asUserCommit(db, editor1, (tx) => move(tx, t.id, 'in_progress'));
    await expect(asUser(db, editor1, (tx) => move(tx, t.id, 'completed'))).rejects.toThrow(/submit it for review/);
  });

  it('owner and reviewer must be different people', async () => {
    await expect(asUser(db, editLead, (tx) => newTask(tx, { owner: editor1, reviewer: editor1 }))).rejects.toThrow(/reviewer_not_owner/);
  });

  it('a task needs an owner before it is ready', async () => {
    await expect(asUser(db, editLead, async (tx) => {
      const t = await newTask(tx, { owner: null });
      await move(tx, t.id, 'ready');
    })).rejects.toThrow(/assign an owner/);
  });
});

describe('Dependencies', () => {
  it('a task is not ready until its dependencies are finished', async () => {
    const [up, down] = await asUserCommit(db, editLead, async (tx) => {
      const a = await newTask(tx, { title: 'upstream', reviewer: null });
      const b = await newTask(tx, { title: 'downstream' });
      await tx.query('insert into public.task_dependencies (task_id, depends_on_id) values ($1, $2)', [b.id, a.id]);
      return [a, b];
    });
    await expect(asUser(db, editLead, (tx) => move(tx, down.id, 'ready'))).rejects.toThrow(/unfinished dependencies/);

    await asUserCommit(db, editLead, (tx) => move(tx, up.id, 'ready'));
    await asUserCommit(db, editor1, async (tx) => {
      await move(tx, up.id, 'in_progress');
      await move(tx, up.id, 'completed');
    });
    await asUserCommit(db, editLead, (tx) => move(tx, down.id, 'ready'));
    expect((await peek(down.id)).status).toBe('ready');
  });

  it('dependency cycles are rejected', async () => {
    await expect(asUser(db, editLead, async (tx) => {
      const a = await newTask(tx);
      const b = await newTask(tx);
      await tx.query('insert into public.task_dependencies (task_id, depends_on_id) values ($1, $2)', [b.id, a.id]);
      await tx.query('insert into public.task_dependencies (task_id, depends_on_id) values ($1, $2)', [a.id, b.id]);
    })).rejects.toThrow(/cycle/);
  });
});

describe('Blocked (§13 exception rules)', () => {
  it('blocking needs reason, owner and date; unblocking clears them; history is kept', async () => {
    const t = await asUserCommit(db, editLead, async (tx) => {
      const task = await newTask(tx);
      await move(tx, task.id, 'ready');
      return task;
    });
    const v = (await peek(t.id)).version;

    await expect(asUser(db, editor1, (tx) =>
      tx.query('select public.block_task($1, $2, $3, $4, $5)', [t.id, v, '', editLead, futureDate(2)]))).rejects.toThrow(/reason, an owner/);

    await asUserCommit(db, editor1, (tx) =>
      tx.query('select public.block_task($1, $2, $3, $4, $5)', [t.id, v, 'Footage link is broken', editLead, futureDate(2)]));
    let row = await peek(t.id);
    expect(row).toMatchObject({ status: 'blocked', blocked_reason: 'Footage link is broken', blocked_owner_id: editLead });

    await asUserCommit(db, editor1, (tx) => move(tx, t.id, 'ready'));
    row = await peek(t.id);
    expect(row).toMatchObject({ status: 'ready', blocked_reason: null, blocked_owner_id: null, blocked_until: null });

    const history = await db.query<{ after: { status: string } }>(
      "select after from public.audit_events where entity_id = $1 and action = 'transition' order by id", [t.id]);
    expect(history.rows.map((r) => r.after.status)).toEqual(['ready', 'blocked', 'ready']);
  });

  it('blocked cannot be reached by a plain transition without details', async () => {
    await expect(asUser(db, editLead, async (tx) => {
      const t = await newTask(tx);
      await move(tx, t.id, 'blocked', 'no details');
    })).rejects.toThrow(/blocked_has_details/);
  });
});

describe('FR-48 core / FR-02: reassignment keeps history and notifies', () => {
  it('reassigning records the old owner in the audit and queues a notice for the new owner', async () => {
    const t = await asUserCommit(db, editLead, (tx) => newTask(tx, { owner: editor1 }));
    // Changing an existing owner needs a reason (FR-48, Phase 7), so it goes through reassign_task.
    await asUserCommit(db, editLead, (tx) => tx.query('select public.reassign_task($1, $2, $3, null, $4)', [t.id, t.version, editor2, 'Workload balance']));

    const audit = await db.query<{ before: { owner_id: string }; after: { owner_id: string } }>(
      "select before, after from public.audit_events where entity_id = $1 and action = 'tasks.update'", [t.id]);
    expect(audit.rows.at(-1)).toMatchObject({ before: { owner_id: editor1 }, after: { owner_id: editor2 } });

    const notices = await db.query<{ recipient_user_id: string }>(
      "select recipient_user_id from public.notification_outbox where message_type = 'task.assigned' and payload->>'task_id' = $1 order by created_at", [t.id]);
    expect(notices.rows.map((r) => r.recipient_user_id)).toEqual([editor1, editor2]);
  });

  it('a deactivated owner\'s tasks remain, still showing who owned them', async () => {
    const leaver = await createUser(db, { name: 'Leaver', roles: ['editor'], brands: [brandA], department: 'EDIT' });
    const admin = await createUser(db, { name: 'Admin', roles: ['admin'] });
    const t = await asUserCommit(db, editLead, (tx) => newTask(tx, { owner: leaver }));
    await asUserCommit(db, admin, (tx) => tx.query("select public.admin_set_user_status($1, 'deactivated', 'Left')", [leaver]));
    const row = await asUser(db, editLead, (tx) => tx.query<{ owner_id: string }>('select owner_id from public.tasks where id = $1', [t.id]));
    expect(row.rows).toEqual([{ owner_id: leaver }]);
  });

  it('editors cannot reassign tasks or change status columns', async () => {
    const t = await asUserCommit(db, editLead, (tx) => newTask(tx, { owner: editor1 }));
    const res = await asUser(db, editor1, (tx) => tx.query('update public.tasks set owner_id = $1 where id = $2', [editor2, t.id]));
    expect(res.affectedRows).toBe(0);
    await expect(asUser(db, editLead, (tx) =>
      tx.query("update public.tasks set status = 'completed' where id = $1", [t.id]))).rejects.toThrow(/permission denied/);
  });
});
