import { beforeAll, describe, expect, it } from 'vitest';
import { asUser, asUserCommit } from './support/db';
import { createWorld, type World } from './support/world';

let w: World;
let u: World['users'];

beforeAll(async () => {
  w = await createWorld();
  u = w.users;
}, 120_000);

const run = (who: string, sql: string, params: unknown[] = []) =>
  asUserCommit(w.db, who, async (tx) => (await tx.query<{ r: any }>(sql, params)).rows[0]!.r);
const dry = (who: string, sql: string, params: unknown[] = []) =>
  asUser(w.db, who, async (tx) => (await tx.query<{ r: any }>(sql, params)).rows[0]!.r);
const rows = (who: string, sql: string, params: unknown[] = []) =>
  asUser(w.db, who, async (tx) => (await tx.query<any>(sql, params)).rows);

const taskRow = async (id: string) => (await w.peek('select * from public.tasks where id = $1', [id]))[0];
const creativeRow = async (id: string) => (await w.peek('select * from public.creatives where id = $1', [id]))[0];
const move = async (who: string, id: string, to: string) =>
  run(who, 'select public.transition($1, $2, $3, $4, null) as r', ['task', id, to, (await taskRow(id)).version]);

/** A static creative on the design route, designer assigned and started. */
async function startedDesign() {
  const [c] = await w.designCreatives(1);
  const task = (await w.peek(
    `select t.* from public.tasks t join public.departments d on d.id = t.department_id
      where t.creative_id = $1 and d.code = 'DESIGN'`, [c!.id]))[0];
  await asUserCommit(w.db, u.designLead!, (tx) => tx.query('update public.tasks set owner_id = $2 where id = $1', [task.id, u.designer]));
  await move(u.designLead!, task.id, 'ready');
  await move(u.designer!, task.id, 'in_progress');
  return { creative: c!, taskId: task.id as string };
}

const draft = (over: Record<string, unknown> = {}) => ({
  kind: 'draft', filename: 'design_v1.png', format: 'png', size_bytes: 400_000, width: 1080, height: 1080,
  url: 'https://drive.example.test/drafts/design_v1', ...over,
});
const finalFile = (outputId: string, over: Record<string, unknown> = {}) => ({
  kind: 'final', output_id: outputId, filename: 'static_1x1.png', format: 'png', size_bytes: 300_000, width: 1080, height: 1080,
  url: 'https://drive.example.test/final/static-1x1', ...over,
});
const submit = async (who: string, taskId: string, input: object) =>
  run(who, 'select public.submit_asset($1, $2, $3::jsonb) as r', [taskId, (await taskRow(taskId)).version, JSON.stringify(input)]);

const itemsFor = async (type: string) =>
  w.peek<{ id: string; label: string; required: boolean }>(
    `select i.id, i.label, i.required from public.qc_checklist_items i join public.qc_checklist_templates t on t.id = i.template_id
      where t.kind = $1 and t.active order by i.position`, [type]);
const allPass = async (type: string) => (await itemsFor(type)).map((i) => ({ item_id: i.id, result: 'pass' }));

const review = async (who: string, qcTask: string, decision: 'pass' | 'fail', results: unknown, extra: { sev?: string; cat?: string; fb?: string } = {}) =>
  run(who, 'select public.submit_qc_review($1, $2, $3, $4::jsonb, $5, $6, $7) as r',
    [qcTask, (await taskRow(qcTask)).version, decision, JSON.stringify(results), extra.sev ?? null, extra.cat ?? null, extra.fb ?? null]);
const claim = (who: string, qcTask: string) => run(who, 'select public.claim_qc_task($1) as r', [qcTask]);

/** Draft submitted and sitting with QC. */
async function draftWithQc() {
  const d = await startedDesign();
  const res = await submit(u.designer!, d.taskId, draft());
  return { ...d, qcTask: res.qc_task_id as string, assetId: res.asset_id as string };
}

/** Draft passed, final exported and passed: the creative is now waiting for the client. */
async function awaitingClient() {
  const d = await draftWithQc();
  await claim(u.qc!, d.qcTask);
  await review(u.qc!, d.qcTask, 'pass', await allPass('static'));
  const out = (await w.peek("select id from public.creative_outputs where creative_id = $1 and status <> 'removed'", [d.creative.id]))[0];
  const fin = await submit(u.designer!, d.taskId, finalFile(out.id));
  await claim(u.qc!, fin.qc_task_id);
  await review(u.qc!, fin.qc_task_id, 'pass', await allPass('static'));
  return { ...d, outputId: out.id as string, finalQc: fin.qc_task_id as string, finalAsset: fin.asset_id as string };
}

const approveClient = (creative: string, over: Record<string, unknown> = {}) =>
  run(u.ops!, 'select public.record_client_approval($1, $2, $3, $4) as r',
    [creative, over.decision ?? 'approved', over.url ?? 'https://mail.example.test/client-ok', over.note ?? 'Approved by email']);
const clientChanges = (creative: string, notes: string[]) =>
  run(u.ops!, 'select public.record_client_approval($1, $2, $3, $4, $5::text[]) as r',
    [creative, 'changes_requested', 'https://mail.example.test/changes', null, notes]);
const deliver = (creative: string, key = 'DLV-1', who = u.ops!) =>
  run(who, 'select public.record_delivery($1, $2, $3, $4, $5) as r', [creative, key, 'Client Drive folder', 'https://drive.example.test/sent', null]);

describe('FR-40: checklist and approval of one exact version', () => {
  it('a checklist exists for each format with the four SRS groups', async () => {
    for (const type of ['video', 'static']) {
      const items = await w.peek(
        'select distinct group_name from public.qc_checklist_items i join public.qc_checklist_templates t on t.id = i.template_id where t.kind = $1', [type]);
      expect(items.map((i: any) => i.group_name).sort()).toEqual(['brand_commercial', 'creative_content', 'rights_approval', 'technical']);
    }
  });

  it('QC cannot approve when a required check fails, is unrecorded, or is N/A without a reason', async () => {
    const d = await draftWithQc();
    await claim(u.qc!, d.qcTask);
    const items = await itemsFor('static');
    const pass = await allPass('static');
    const required = items.filter((i) => i.required);

    await expect(review(u.qc!, d.qcTask, 'pass', pass.filter((p) => p.item_id !== required[0]!.id)))
      .rejects.toThrow(/cannot approve: required check not recorded/);
    await expect(review(u.qc!, d.qcTask, 'pass', pass.map((p) => (p.item_id === required[1]!.id ? { ...p, result: 'fail' } : p))))
      .rejects.toThrow(/cannot approve: required check failed/);
    await expect(review(u.qc!, d.qcTask, 'pass', pass.map((p) => (p.item_id === required[2]!.id ? { ...p, result: 'na' } : p))))
      .rejects.toThrow(/can only be N\/A with a reason/);
    await expect(review(u.qc!, d.qcTask, 'pass', [])).rejects.toThrow(/not recorded/);
    expect(await w.peek('select 1 from public.qc_reviews where asset_version_id = $1', [d.assetId])).toHaveLength(0);

    // N/A with a reason is fine; an optional check may fail
    const optional = items.find((i) => !i.required)!;
    const res = await review(u.qc!, d.qcTask, 'pass', pass.map((p) =>
      p.item_id === required[2]!.id ? { ...p, result: 'na', note: 'No price on this creative' }
      : p.item_id === optional.id ? { ...p, result: 'fail', note: 'Logo close to the edge' } : p));
    expect(res.decision).toBe('pass');
    const saved = await w.peek('select result, note, label, required from public.qc_review_results where review_id = $1', [res.review_id]);
    expect(saved).toHaveLength(items.length);
    expect(saved.find((s: any) => s.result === 'na')).toMatchObject({ note: 'No price on this creative', required: true });
  });

  it('records reviewer, time and exact version; passing the draft lets the designer export finals', async () => {
    const d = await draftWithQc();
    await claim(u.qc!, d.qcTask);
    const res = await review(u.qc!, d.qcTask, 'pass', await allPass('static'));
    const r = (await w.peek('select * from public.qc_reviews where id = $1', [res.review_id]))[0];
    expect(r).toMatchObject({ asset_version_id: d.assetId, reviewer_id: u.qc, decision: 'pass', qc_task_id: d.qcTask });
    expect(r.reviewed_at).toBeTruthy();
    expect((await taskRow(d.qcTask)).status).toBe('completed');
    expect((await taskRow(d.taskId)).status).toBe('approved');
    expect((await creativeRow(d.creative.id)).status).toBe('design');
    await expect(review(u.qc!, d.qcTask, 'pass', await allPass('static'))).rejects.toThrow(/no longer open|already reviewed/);
  });

  it('reviews are immutable, even for the table owner', async () => {
    const d = await draftWithQc();
    await claim(u.qc!, d.qcTask);
    const res = await review(u.qc!, d.qcTask, 'pass', await allPass('static'));
    await expect(w.db.query("update public.qc_reviews set decision = 'fail' where id = $1", [res.review_id])).rejects.toThrow(/append-only/);
    await expect(w.db.query('delete from public.qc_review_results where review_id = $1', [res.review_id])).rejects.toThrow(/append-only/);
  });

  it('the author, other brands and ordinary staff cannot review', async () => {
    const d = await draftWithQc();
    await expect(claim(u.designer!, d.qcTask)).rejects.toThrow(/not found/);
    await expect(claim(u.editor!, d.qcTask)).rejects.toThrow(/not found/);
    await expect(run(u.qc!, 'select public.qc_context($1) as r', [d.qcTask])).rejects.toThrow(/not found/); // not assigned yet
    await claim(u.qc!, d.qcTask);
    await expect(claim(u.qc2!, d.qcTask)).rejects.toThrow(/already assigned/);
    await expect(review(u.qc2!, d.qcTask, 'pass', await allPass('static'))).rejects.toThrow(/not found/);
    const ctx = await run(u.qc!, 'select public.qc_context($1) as r', [d.qcTask]);
    expect(ctx.items.length).toBeGreaterThan(5);
    expect(ctx.latest).toBe(true);
    expect(ctx.version.id).toBe(d.assetId);
  });

  it('someone who can merely see the review task, without being assigned, cannot decide it', async () => {
    const d = await draftWithQc();
    await claim(u.qc!, d.qcTask);
    await w.db.query('update public.tasks set reviewer_id = $2 where id = $1', [d.qcTask, u.qc2]);   // can see it, not assigned
    await expect(review(u.qc2!, d.qcTask, 'pass', await allPass('static'))).rejects.toThrow(/only the assigned reviewer or the QC lead/);
    await review(u.qc!, d.qcTask, 'pass', await allPass('static'));
  });

  it('the QC queue shows open reviews to reviewers of the brand, and not to other staff', async () => {
    const d = await draftWithQc();
    const q = await rows(u.qc!, 'select * from public.qc_queue()');
    expect(q.find((r: any) => r.task_id === d.qcTask)).toMatchObject({ kind: 'draft', version_no: 1, owner_id: null, mine: false });
    expect((await rows(u.qc2!, 'select * from public.qc_queue()')).some((r: any) => r.task_id === d.qcTask)).toBe(true);
    await claim(u.qc!, d.qcTask);
    expect((await rows(u.qc!, 'select * from public.qc_queue()')).find((r: any) => r.task_id === d.qcTask)).toMatchObject({ mine: true });
    expect((await rows(u.qc2!, 'select * from public.qc_queue()')).some((r: any) => r.task_id === d.qcTask)).toBe(false);   // taken by someone else
    await expect(rows(u.designer!, 'select * from public.qc_queue()')).rejects.toThrow(/QC queue is for/);
    await expect(rows(u.client!, 'select * from public.qc_queue()')).rejects.toThrow(/QC queue is for/);
  });

  it('a reviewer cannot take or review work they authored', async () => {
    const d = await draftWithQc();
    // make the designer a QC reviewer too: still cannot review their own upload
    await w.db.query("insert into public.user_roles (user_id, role) values ($1, 'qc_reviewer') on conflict do nothing", [u.designer]);
    await expect(claim(u.designer!, d.qcTask)).rejects.toThrow(/cannot review work you did yourself/);
    await w.db.query('update public.tasks set owner_id = $2 where id = $1', [d.qcTask, u.designer]);
    await expect(review(u.designer!, d.qcTask, 'pass', await allPass('static'))).rejects.toThrow(/cannot review work you did yourself/);
    await w.db.query("delete from public.user_roles where user_id = $1 and role = 'qc_reviewer'", [u.designer]);
  });

  it('only the newest version can be reviewed', async () => {
    const d = await draftWithQc();
    await claim(u.qc!, d.qcTask);
    await run(u.designLead!, 'select public.request_revision($1, $2, $3, null, null) as r', [d.taskId, (await taskRow(d.taskId)).version, ['Fix colours']]);
    await move(u.designer!, d.taskId, 'in_progress');
    const v2 = await submit(u.designer!, d.taskId, draft({ filename: 'design_v2.png', url: 'https://drive.example.test/drafts/v2' }));
    expect(v2.version_no).toBe(2);
    await w.db.query("update public.tasks set status = 'ready' where id = $1", [d.qcTask]);
    await expect(review(u.qcLead!, d.qcTask, 'pass', await allPass('static'))).rejects.toThrow(/newer version has been submitted/);
  });
});

describe('FR-41: rejection', () => {
  it('needs severity, category and feedback; reopens only the creator task; keeps history', async () => {
    const d = await draftWithQc();
    await claim(u.qc!, d.qcTask);
    const pass = await allPass('static');
    const items = await itemsFor('static');
    const failing = pass.map((p) => (p.item_id === items[0]!.id ? { ...p, result: 'fail', note: 'Wrong logo' } : p));

    await expect(review(u.qc!, d.qcTask, 'fail', failing, { cat: 'brand_commercial', fb: 'x' })).rejects.toThrow(/severity/);
    await expect(review(u.qc!, d.qcTask, 'fail', failing, { sev: 'major', fb: 'x' })).rejects.toThrow(/category/);
    await expect(review(u.qc!, d.qcTask, 'fail', failing, { sev: 'major', cat: 'brand_commercial', fb: '  ' })).rejects.toThrow(/feedback/);
    await expect(review(u.qc!, d.qcTask, 'fail', failing, { sev: 'huge', cat: 'brand_commercial', fb: 'x' })).rejects.toThrow(/severity/);

    const res = await review(u.qc!, d.qcTask, 'fail', failing, { sev: 'major', cat: 'brand_commercial', fb: 'Use the 2026 logo on the maroon background' });
    expect(res.decision).toBe('fail');
    const r = (await w.peek('select * from public.qc_reviews where id = $1', [res.review_id]))[0];
    expect(r).toMatchObject({ severity: 'major', category: 'brand_commercial', decision: 'fail' });

    expect((await taskRow(d.taskId)).status).toBe('revision_requested');
    expect((await creativeRow(d.creative.id)).status).toBe('design');
    const rev = (await w.peek('select * from public.revision_requests where asset_version_id = $1', [d.assetId]))[0];
    expect(rev.issues[0]).toContain('[major · brand_commercial] Use the 2026 logo');
    expect(rev.issues.join(' ')).toContain('Wrong logo');
    expect(await w.peek('select 1 from public.asset_versions where id = $1', [d.assetId])).toHaveLength(1);

    const seen = await rows(u.designer!, 'select decision, feedback from public.qc_reviews where creative_id = $1', [d.creative.id]);
    expect(seen).toEqual([{ decision: 'fail', feedback: 'Use the 2026 logo on the maroon background' }]);
    await move(u.designer!, d.taskId, 'in_progress');
    const v2 = await submit(u.designer!, d.taskId, draft({ filename: 'design_v2.png', url: 'https://drive.example.test/drafts/v2' }));
    expect(v2.version_no).toBe(2);
    expect(v2.qc_task_id).not.toBe(d.qcTask);
  });

  it('a rejected final is not deliverable', async () => {
    const a = await awaitingClient();
    await approveClient(a.creative.id);
    await clientChanges(a.creative.id, ['Bigger logo']);
    await move(u.designer!, a.taskId, 'in_progress');
    const f2 = await submit(u.designer!, a.taskId, finalFile(a.outputId, { url: 'https://drive.example.test/final/v2' }));
    await claim(u.qc!, f2.qc_task_id);
    await review(u.qc!, f2.qc_task_id, 'fail', await allPass('static'), { sev: 'minor', cat: 'technical', fb: 'Export is blurry' });
    expect((await creativeRow(a.creative.id)).status).toBe('design');
    expect((await w.peek('select status from public.creative_outputs where id = $1', [a.outputId]))[0].status).toBe('required');
    await expect(deliver(a.creative.id)).rejects.toThrow(/not ready for delivery/);
  });
});

describe('FR-42: client approval with evidence', () => {
  it('finals that pass QC move the creative to client approval; evidence is required; only ops record it', async () => {
    const d = await draftWithQc();
    await claim(u.qc!, d.qcTask);
    await review(u.qc!, d.qcTask, 'pass', await allPass('static'));
    const out = (await w.peek("select id from public.creative_outputs where creative_id = $1 and status <> 'removed'", [d.creative.id]))[0];
    const fin = await submit(u.designer!, d.taskId, finalFile(out.id));
    await expect(approveClient(d.creative.id)).rejects.toThrow(/not waiting for client approval/);
    await claim(u.qc!, fin.qc_task_id);
    await review(u.qc!, fin.qc_task_id, 'pass', await allPass('static'));
    expect((await creativeRow(d.creative.id)).status).toBe('client_approval');
    expect((await taskRow(d.taskId)).status).toBe('completed');

    await expect(approveClient(d.creative.id, { url: 'not a link' })).rejects.toThrow(/evidence is required/);
    await expect(run(u.designLead!, 'select public.record_client_approval($1, $2, $3) as r', [d.creative.id, 'approved', 'https://x.example.test/a'])).rejects.toThrow(/not found/);
    const ok = await approveClient(d.creative.id);
    expect(ok.creative_status).toBe('ready_for_delivery');
    const appr = (await w.peek('select * from public.client_approvals where id = $1', [ok.approval_id]))[0];
    expect(appr.asset_ids).toEqual([fin.asset_id]);
    await expect(w.db.query("update public.client_approvals set decision = 'changes_requested' where id = $1", [ok.approval_id])).rejects.toThrow(/append-only/);
  });

  it('a client change request invalidates the approval; the new version goes through QC again', async () => {
    const a = await awaitingClient();
    const ok = await approveClient(a.creative.id);
    expect(await dry(u.ops!, 'select app.has_active_client_approval($1) as r', [a.creative.id])).toBe(true);

    await expect(clientChanges(a.creative.id, [])).rejects.toThrow(/list what the client wants changed/);
    const ch = await clientChanges(a.creative.id, ['Make the offer bigger', 'New CTA']);
    expect(ch.invalidated).toBe(1);
    expect(await dry(u.ops!, 'select app.has_active_client_approval($1) as r', [a.creative.id])).toBe(false);
    expect(await w.peek('select 1 from public.client_approval_invalidations where approval_id = $1', [ok.approval_id])).toHaveLength(1);
    expect((await creativeRow(a.creative.id)).status).toBe('design');
    expect((await taskRow(a.taskId)).status).toBe('revision_requested');
    expect((await w.peek('select status from public.creative_outputs where id = $1', [a.outputId]))[0].status).toBe('required');
    await expect(deliver(a.creative.id)).rejects.toThrow(/not ready for delivery/);

    await move(u.designer!, a.taskId, 'in_progress');
    const f2 = await submit(u.designer!, a.taskId, finalFile(a.outputId, { url: 'https://drive.example.test/final/v2' }));
    expect(f2.version_no).toBe(2);
    await claim(u.qc!, f2.qc_task_id);
    await review(u.qc!, f2.qc_task_id, 'pass', await allPass('static'));
    expect((await creativeRow(a.creative.id)).status).toBe('client_approval');
    const ok2 = await approveClient(a.creative.id);
    const second = (await w.peek('select asset_ids from public.client_approvals where id = $1', [ok2.approval_id]))[0];
    expect(second.asset_ids).toEqual([f2.asset_id]);
  });

  it('operations can waive client approval for a creative, with a reason', async () => {
    const d = await draftWithQc();
    await expect(run(u.designLead!, 'select public.set_client_approval_required($1, false, $2) as r', [d.creative.id, 'x'])).rejects.toThrow(/not found/);
    await expect(run(u.ops!, 'select public.set_client_approval_required($1, false, $2) as r', [d.creative.id, ' '])).rejects.toThrow(/give a reason/);
    await run(u.ops!, 'select public.set_client_approval_required($1, false, $2) as r', [d.creative.id, 'Internal brand, no client sign-off']);
    await claim(u.qc!, d.qcTask);
    await review(u.qc!, d.qcTask, 'pass', await allPass('static'));
    const out = (await w.peek("select id from public.creative_outputs where creative_id = $1 and status <> 'removed'", [d.creative.id]))[0];
    const fin = await submit(u.designer!, d.taskId, finalFile(out.id));
    await claim(u.qc!, fin.qc_task_id);
    await review(u.qc!, fin.qc_task_id, 'pass', await allPass('static'));
    expect((await creativeRow(d.creative.id)).status).toBe('ready_for_delivery');
    expect((await deliver(d.creative.id, 'DLV-WAIVED')).duplicate).toBe(false);
  });

  it('a client sees only client-approved final files of their own brand', async () => {
    const a = await awaitingClient();
    expect(await rows(u.client!, 'select id from public.asset_versions where creative_id = $1', [a.creative.id])).toHaveLength(0);
    await approveClient(a.creative.id);
    const seen = await rows(u.client!, 'select id, kind from public.asset_versions where creative_id = $1', [a.creative.id]);
    expect(seen).toEqual([{ id: a.finalAsset, kind: 'final' }]);
    expect(await rows(u.client!, 'select id from public.qc_reviews')).toHaveLength(0);
    await clientChanges(a.creative.id, ['Change it']);
    expect(await rows(u.client!, 'select id from public.asset_versions where creative_id = $1', [a.creative.id])).toHaveLength(0);
  });
});

describe('FR-43: delivery counted once; UAT-07', () => {
  const monthDelivered = async () => {
    const month = new Date().toISOString().slice(0, 7) + '-01';
    const n = await w.peek(
      `select count(*)::int as n from public.creatives c
        where c.brand_id = $1 and c.type = 'static' and c.delivered_at is not null
          and date_trunc('month', c.delivered_at at time zone 'Asia/Kolkata')::date = $2::date`, [w.brandA, month]);
    const prog = await w.peek('select * from public.plan_progress($1, $2::date)', [w.brandA, month]).catch(() => []);
    const fromPlan = prog.find?.((x: any) => x.format === 'static');
    if (fromPlan) expect(Number(fromPlan.delivered)).toBe(n[0].n);
    return n[0].n as number;
  };

  it('needs a ready creative, passed QC, client approval, destination and evidence; operations only', async () => {
    const d = await draftWithQc();
    await expect(deliver(d.creative.id)).rejects.toThrow(/not ready for delivery/);
    const a = await awaitingClient();
    await expect(deliver(a.creative.id)).rejects.toThrow(/not ready for delivery/);
    await approveClient(a.creative.id);
    await expect(deliver(a.creative.id, 'K', u.designLead!)).rejects.toThrow(/not found/);
    await expect(deliver(a.creative.id, 'K', u.designer!)).rejects.toThrow(/not found/);
    await expect(run(u.ops!, 'select public.record_delivery($1, $2, $3, $4) as r', [a.creative.id, 'K', '', 'https://x.example.test'])).rejects.toThrow(/where it was delivered/);
    await expect(run(u.ops!, 'select public.record_delivery($1, $2, $3, $4) as r', [a.creative.id, 'K', 'Drive', 'no link'])).rejects.toThrow(/evidence is required/);
    await expect(run(u.ops!, 'select public.record_delivery($1, $2, $3, $4) as r', [a.creative.id, ' ', 'Drive', 'https://x.example.test'])).rejects.toThrow(/delivery key is required/);
    expect((await creativeRow(a.creative.id)).delivered_at).toBeNull();
  });

  it('UAT-07: approve, client changes, corrected version delivered, counted exactly once', async () => {
    const before = await monthDelivered();
    const a = await awaitingClient();
    await approveClient(a.creative.id);
    await clientChanges(a.creative.id, ['Different headline']);
    await move(u.designer!, a.taskId, 'in_progress');
    const f2 = await submit(u.designer!, a.taskId, finalFile(a.outputId, { url: 'https://drive.example.test/final/corrected' }));
    await claim(u.qc!, f2.qc_task_id);
    await review(u.qc!, f2.qc_task_id, 'pass', await allPass('static'));
    await approveClient(a.creative.id);

    const first = await deliver(a.creative.id, 'DLV-UAT7');
    expect(first.duplicate).toBe(false);
    const row = (await w.peek('select * from public.deliveries where id = $1', [first.delivery_id]))[0];
    expect(row).toMatchObject({ kind: 'delivery', destination: 'Client Drive folder', delivered_by: u.ops });
    expect(row.asset_ids).toEqual([f2.asset_id]);
    expect((await creativeRow(a.creative.id)).status).toBe('delivered');
    expect(await monthDelivered()).toBe(before + 1);

    const again = await deliver(a.creative.id, 'DLV-UAT7');
    expect(again).toMatchObject({ duplicate: true, delivery_id: first.delivery_id });
    await expect(deliver(a.creative.id, 'DLV-OTHER')).rejects.toThrow(/already delivered/);
    expect(await w.peek("select 1 from public.deliveries where creative_id = $1 and kind = 'delivery'", [a.creative.id])).toHaveLength(1);
    expect(await monthDelivered()).toBe(before + 1);
    await expect(w.db.query('delete from public.deliveries where id = $1', [first.delivery_id])).rejects.toThrow(/append-only/);
  });

  it('a delivery key cannot be reused for another creative', async () => {
    const a = await awaitingClient();
    await approveClient(a.creative.id);
    await deliver(a.creative.id, 'DLV-SHARED');
    const b = await awaitingClient();
    await approveClient(b.creative.id);
    await expect(deliver(b.creative.id, 'DLV-SHARED')).rejects.toThrow(/different creative/);
  });

  it('a critical post-delivery defect opens a correction; the original delivery stays; the correction does not count again', async () => {
    const before = await monthDelivered();
    const a = await awaitingClient();
    await approveClient(a.creative.id);
    const first = await deliver(a.creative.id, 'DLV-ORIG');
    const after = await monthDelivered();
    expect(after).toBe(before + 1);

    await expect(run(u.designer!, 'select public.report_delivery_defect($1, $2, $3) as r', [a.creative.id, 'critical', 'Wrong price'])).rejects.toThrow(/not found/);
    await expect(run(u.ops!, 'select public.report_delivery_defect($1, $2, $3) as r', [a.creative.id, 'critical', ' '])).rejects.toThrow(/describe the defect/);
    const inc = await run(u.ops!, 'select public.report_delivery_defect($1, $2, $3) as r', [a.creative.id, 'critical', "Price shown was last month's"]);
    await expect(run(u.ops!, 'select public.report_delivery_defect($1, $2, $3) as r', [a.creative.id, 'major', 'again'])).rejects.toThrow(/already an open correction/);
    expect((await creativeRow(a.creative.id)).status).toBe('delivered');
    expect((await taskRow(a.taskId)).status).toBe('revision_requested');
    expect(await w.peek('select 1 from public.deliveries where id = $1', [first.delivery_id])).toHaveLength(1);

    await expect(run(u.ops!, 'select public.record_correction_delivery($1, $2, $3, $4) as r', [inc.incident_id, 'DLV-FIX', 'Drive', 'https://x.example.test/fix']))
      .rejects.toThrow(/have not passed QC since the defect/);
    await move(u.designer!, a.taskId, 'in_progress');
    const f2 = await submit(u.designer!, a.taskId, finalFile(a.outputId, { url: 'https://drive.example.test/final/fixed' }));
    await claim(u.qc!, f2.qc_task_id);
    await review(u.qc!, f2.qc_task_id, 'pass', await allPass('static'));
    expect((await creativeRow(a.creative.id)).status).toBe('delivered');

    const fix = await run(u.ops!, 'select public.record_correction_delivery($1, $2, $3, $4) as r', [inc.incident_id, 'DLV-FIX', 'Client Drive folder', 'https://x.example.test/fix']);
    expect(fix.duplicate).toBe(false);
    expect((await w.peek('select kind, incident_id from public.deliveries where id = $1', [fix.delivery_id]))[0]).toMatchObject({ kind: 'correction', incident_id: inc.incident_id });
    expect((await w.peek('select status from public.correction_incidents where id = $1', [inc.incident_id]))[0].status).toBe('resolved');
    expect(await monthDelivered()).toBe(after);
    expect((await run(u.ops!, 'select public.record_correction_delivery($1, $2, $3, $4) as r', [inc.incident_id, 'DLV-FIX', 'x', 'https://x.example.test'])).duplicate).toBe(true);
    await expect(run(u.ops!, 'select public.record_correction_delivery($1, $2, $3, $4) as r', [inc.incident_id, 'DLV-FIX2', 'Drive', 'https://x.example.test/y'])).rejects.toThrow(/already resolved/);
  });
});

describe('guards the happy path never reaches', () => {
  const dateOff = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

  /** A confirmed talent booking on a shoot that includes this creative, with no usage rights recorded. */
  async function withRightsGap(creativeId: string) {
    const req = (await w.peek('select requirement_id from public.creatives where id = $1', [creativeId]))[0].requirement_id;
    let shoot = (await w.peek('select shoot_id from public.shoot_creatives where creative_id = $1 limit 1', [creativeId]))[0]?.shoot_id;
    if (!shoot) {
      shoot = (await w.peek(
        `insert into public.shoots (title, location, starts_at, ends_at, producer_id, created_by)
         values ('Rights shoot', 'Studio', now() + interval '2 day', now() + interval '2 day 4 hour', $1, $1) returning id`, [u.producer]))[0].id;
      await w.peek('insert into public.shoot_creatives (shoot_id, creative_id, brand_id) values ($1, $2, $3)', [shoot, creativeId, w.brandA]);
    }
    const talent = (await w.peek("insert into public.talents (display_name, category) values ('Meera ' || gen_random_uuid()::text, 'model') returning id"))[0].id;
    const tr = (await w.peek(
      `insert into public.talent_requirements (brand_id, requirement_id, shoot_id, role, quantity, needed_from, needed_to, usage_required, usage_territory, usage_media, created_by)
       values ($1, $2, $3, 'Lead', 1, now() + interval '2 day', now() + interval '2 day 4 hour', true, 'India', '{digital}', $4) returning id`,
      [w.brandA, req, shoot, u.producer]))[0].id;
    await w.peek(
      `insert into public.talent_bookings (brand_id, requirement_id, shoot_id, talent_id, starts_at, ends_at, status, created_by)
       values ($1, $2, $3, $4, now() + interval '2 day', now() + interval '2 day 4 hour', 'confirmed', $5)`, [w.brandA, tr, shoot, talent, u.producer]);
    return talent as string;
  }
  const grantRights = (talent: string, from = -10, to = 180) =>
    run(u.talentMgr!, 'select public.record_usage_rights($1, $2, $3::jsonb) as r', [talent, w.brandA, JSON.stringify({
      territory: 'India', media: ['digital'], rights_start: dateOff(from), rights_end: dateOff(to),
      evidence_url: 'https://drive.example.test/agreement', agreement_ref: 'AGR-1' })]);

  it('missing usage rights block QC approval of a final and delivery', async () => {
    const d = await draftWithQc();
    await claim(u.qc!, d.qcTask);
    await review(u.qc!, d.qcTask, 'pass', await allPass('static'));   // draft review does not need rights yet
    const talent = await withRightsGap(d.creative.id);
    const out = (await w.peek("select id from public.creative_outputs where creative_id = $1 and status <> 'removed'", [d.creative.id]))[0];
    const fin = await submit(u.designer!, d.taskId, finalFile(out.id));
    await claim(u.qc!, fin.qc_task_id);
    await expect(review(u.qc!, fin.qc_task_id, 'pass', await allPass('static'))).rejects.toThrow(/usage rights are missing/);
    await grantRights(talent, -200, -5);                              // expired rights are still a gap
    await expect(review(u.qc!, fin.qc_task_id, 'pass', await allPass('static'))).rejects.toThrow(/usage rights are expired/);
    await grantRights(talent);
    await review(u.qc!, fin.qc_task_id, 'pass', await allPass('static'));
    await approveClient(d.creative.id);

    // a second talent without rights appears before delivery: delivery is blocked until it is fixed
    const talent2 = await withRightsGap(d.creative.id);
    await expect(deliver(d.creative.id)).rejects.toThrow(/usage rights are missing/);
    expect((await creativeRow(d.creative.id)).delivered_at).toBeNull();
    await grantRights(talent2);
    expect((await deliver(d.creative.id, 'DLV-RIGHTS')).duplicate).toBe(false);
  });

  it('delivery and client approval re-check QC even if the status was forced', async () => {
    const d = await draftWithQc();
    await claim(u.qc!, d.qcTask);
    await review(u.qc!, d.qcTask, 'pass', await allPass('static'));
    const out = (await w.peek("select id from public.creative_outputs where creative_id = $1 and status <> 'removed'", [d.creative.id]))[0];
    await submit(u.designer!, d.taskId, finalFile(out.id));          // final exists but has not been reviewed
    await w.db.query("update public.creatives set status = 'client_approval' where id = $1", [d.creative.id]);
    await expect(approveClient(d.creative.id)).rejects.toThrow(/QC-approved final before the client/);
    await w.db.query("update public.creatives set status = 'ready_for_delivery' where id = $1", [d.creative.id]);
    await expect(deliver(d.creative.id)).rejects.toThrow(/QC-approved final before delivery/);
    await w.db.query("update public.creatives set status = 'client_approval' where id = $1", [d.creative.id]);
  });

  it('a passed final marks its output approved; a delivery needs an active client approval', async () => {
    const a = await awaitingClient();
    expect((await w.peek('select status from public.creative_outputs where id = $1', [a.outputId]))[0].status).toBe('approved');
    await w.db.query("update public.creatives set status = 'ready_for_delivery' where id = $1", [a.creative.id]);
    await expect(deliver(a.creative.id)).rejects.toThrow(/client approval is required before delivery/);
  });

  it('a client cannot read QC reviews, checklists or deliveries; staff of other brands cannot either', async () => {
    const a = await awaitingClient();
    await approveClient(a.creative.id);
    await deliver(a.creative.id, 'DLV-VIS');
    for (const t of ['qc_reviews', 'qc_review_results', 'qc_checklist_items', 'deliveries', 'client_approvals', 'correction_incidents']) {
      expect(await rows(u.client!, `select 1 from public.${t}`)).toHaveLength(0);
    }
    expect((await rows(u.designer!, 'select 1 from public.deliveries where creative_id = $1', [a.creative.id])).length).toBe(1);
    expect(await rows(u.outsider!, 'select 1 from public.deliveries')).toHaveLength(0);
  });
});
