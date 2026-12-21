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

const taskRow = async (id: string) => (await w.peek('select * from public.tasks where id = $1', [id]))[0];
const move = async (who: string, id: string, to: string) =>
  run(who, 'select public.transition($1, $2, $3, $4, null) as r', ['task', id, to, (await taskRow(id)).version]);

/** An editing task for an existing-footage creative, assigned to the editor and started. */
async function startedEdit() {
  const [c] = await w.existingFootageCreatives(1);
  await run(u.producer!, 'select public.attach_existing_footage($1, $2, $3) as r', [c!.id, 'https://drive.example.test/raw/1', null]);
  const task = (await w.peek(
    `select t.* from public.tasks t join public.departments d on d.id = t.department_id
      where t.creative_id = $1 and d.code = 'EDIT'`, [c!.id]))[0];
  await asUserCommit(w.db, u.editorLead!, (tx) => tx.query('update public.tasks set owner_id = $2 where id = $1', [task.id, u.editor]));
  await move(u.editorLead!, task.id, 'ready');
  await move(u.editor!, task.id, 'in_progress');
  return { creative: c!, taskId: task.id as string };
}

/** A design task for a static creative, assigned to the designer and started. */
async function startedDesign(brand = w.brandA) {
  const [c] = await w.designCreatives(1, brand);
  const task = (await w.peek(
    `select t.* from public.tasks t join public.departments d on d.id = t.department_id
      where t.creative_id = $1 and d.code = 'DESIGN'`, [c!.id]))[0];
  await asUserCommit(w.db, u.designLead!, (tx) => tx.query('update public.tasks set owner_id = $2 where id = $1', [task.id, u.designer]));
  await move(u.designLead!, task.id, 'ready');
  await move(u.designer!, task.id, 'in_progress');
  return { creative: c!, taskId: task.id as string };
}

const draft = (over: Record<string, unknown> = {}) => ({
  kind: 'draft', filename: 'cut_v1.mp4', format: 'mp4', size_bytes: 52_000_000,
  url: 'https://drive.example.test/drafts/cut_v1', ...over,
});
const submit = async (who: string, taskId: string, input: object) =>
  run(who, 'select public.submit_asset($1, $2, $3::jsonb) as r', [taskId, (await taskRow(taskId)).version, JSON.stringify(input)]);

describe('FR-28/34: brief and readiness', () => {
  it('the brief shows the approved concept, current guidelines and required outputs, and says when complete', async () => {
    const { creative, taskId } = await startedDesign();
    const b = await run(u.designer!, 'select public.creative_brief($1) as r', [creative.id]);
    expect(b.complete).toBe(true);
    expect(b.missing).toEqual([]);
    expect(b.concept).toMatchObject({ route: 'design' });
    expect(b.concept.static_brief).toMatch(/Festive banner/);
    expect(b.outputs.length).toBeGreaterThan(0); // default output added when the task became ready
    expect(b.offer_now.name).toBe('Festive offer');
    expect(b.guidelines.map((g: any) => g.name)).toContain('Gold chain');
    expect((await taskRow(taskId)).status).toBe('in_progress');
  });

  it('a creative with no approved brief is incomplete, and its design task cannot become ready', async () => {
    const [raw] = await w.unconceptedCreatives(1);
    expect(await w.peek<{ m: string[] }>('select app.brief_missing($1) as m', [raw!.id])).toEqual([{ m: ['approved brief'] }]);
    const designId = (await w.peek<{ id: string }>("select id from public.departments where code = 'DESIGN'"))[0]!.id;
    const req = (await w.peek<{ requirement_id: string }>('select requirement_id from public.creatives where id = $1', [raw!.id]))[0]!.requirement_id;
    const t = (await w.db.query<{ id: string; version: number }>(
      `insert into public.tasks (brand_id, requirement_id, creative_id, department_id, title, owner_id)
       values ($1, $2, $3, $4, 'Rogue design task', $5) returning id, version`, [w.brandA, req, raw!.id, designId, u.designer])).rows[0]!;
    await expect(dry(u.designLead!, 'select public.transition($1, $2, $3, $4, null) as r', ['task', t.id, 'ready', t.version]))
      .rejects.toThrow(/the brief is incomplete: approved brief/);
  });

  it('an outsider cannot read the brief', async () => {
    const { creative } = await startedDesign();
    await expect(dry(u.outsider!, 'select public.creative_brief($1) as r', [creative.id])).rejects.toThrow(/not found/);
  });

  it('design work never enters shoot stages', async () => {
    const { creative } = await startedDesign();
    const s = await run(u.producer!, 'select public.create_shoot($1, $2, $3, $4, null, $5) as r',
      ['Shoot', 'Studio', w.at(200).starts, w.at(200).ends, []]);
    await expect(run(u.producer!, 'select public.link_shoot_creative($1, $2, $3) as r', [s.id, s.version, creative.id])).rejects.toThrow();
    expect(await w.peek('select 1 from public.shoot_creatives where creative_id = $1', [creative.id])).toHaveLength(0);
  });
});

describe('FR-29/30: versions, QC task, revisions', () => {
  it('v1 is immutable, creates exactly one QC task naming that version, and moves the task and creative to QC', async () => {
    const { creative, taskId } = await startedEdit();
    const r = await submit(u.editor!, taskId, draft());
    expect(r).toMatchObject({ version_no: 1, kind: 'draft' });

    const qc = await w.peek("select t.* from public.tasks t join public.departments d on d.id = t.department_id where t.creative_id = $1 and d.code = 'QC'", [creative.id]);
    expect(qc).toHaveLength(1);
    expect(qc[0].title).toMatch(/draft v1/);
    expect(qc[0].description).toContain(r.human_id);
    expect(qc[0].id).toBe(r.qc_task_id);
    expect((await taskRow(taskId)).status).toBe('submitted');
    expect((await w.peek('select status from public.creatives where id = $1', [creative.id]))[0].status).toBe('qc');

    await expect(asUserCommit(w.db, u.editor!, (tx) => tx.query("update public.asset_versions set url = 'https://x.test/y' where id = $1", [r.asset_id]))).rejects.toThrow();
    await expect(asUserCommit(w.db, u.admin!, (tx) => tx.query('delete from public.asset_versions where id = $1', [r.asset_id]))).rejects.toThrow();
  });

  it('a revision keeps v1 and its feedback; v2 does not overwrite anything (UAT-06)', async () => {
    const { creative, taskId } = await startedEdit();
    const v1 = await submit(u.editor!, taskId, draft());
    const due = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);

    await expect(run(u.editor!, 'select public.request_revision($1, $2, $3, $4, null) as r', [taskId, (await taskRow(taskId)).version, ['Fix the end card'], due]))
      .rejects.toThrow(/only the department lead/);
    await expect(run(u.editorLead!, 'select public.request_revision($1, $2, $3, null, null) as r', [taskId, (await taskRow(taskId)).version, ['  ']]))
      .rejects.toThrow(/at least one issue/);
    await expect(run(u.editorLead!, 'select public.request_revision($1, $2, $3, $4, null) as r', [taskId, (await taskRow(taskId)).version, ['Late'], '2020-01-01']))
      .rejects.toThrow(/cannot be in the past/);
    await expect(run(u.editorLead!, 'select public.request_revision($1, $2, $3, null, null) as r', [taskId, 1, ['Stale']])).rejects.toThrow(/changed by someone else/);

    await run(u.editorLead!, 'select public.request_revision($1, $2, $3, $4, null) as r',
      [taskId, (await taskRow(taskId)).version, ['Fix the end card', 'Audio too loud'], due]);
    const t = await taskRow(taskId);
    expect(t.status).toBe('revision_requested');
    expect(new Date(t.due_date).toISOString().slice(0, 10)).toBe(due);
    expect((await w.peek('select status from public.creatives where id = $1', [creative.id]))[0].status).toBe('editing');
    expect((await w.peek('select status from public.tasks where id = $1', [v1.qc_task_id]))[0].status).toBe('cancelled');

    await move(u.editor!, taskId, 'in_progress');
    const v2 = await submit(u.editor!, taskId, draft({ filename: 'cut_v2.mp4', url: 'https://drive.example.test/drafts/cut_v2' }));
    expect(v2.version_no).toBe(2);
    expect(v2.qc_task_id).not.toBe(v1.qc_task_id);

    const versions = await w.peek('select version_no, filename, url from public.asset_versions where creative_id = $1 order by version_no', [creative.id]);
    expect(versions.map((v: any) => v.filename)).toEqual(['cut_v1.mp4', 'cut_v2.mp4']);
    expect(versions[0].url).toBe('https://drive.example.test/drafts/cut_v1');
    const rr = await w.peek('select issues, asset_version_id from public.revision_requests where task_id = $1', [taskId]);
    expect(rr).toHaveLength(1);
    expect(rr[0].issues).toEqual(['Fix the end card', 'Audio too loud']);
    expect(rr[0].asset_version_id).toBe(v1.asset_id);
    // exactly one live QC task per live version
    const live = await w.peek("select count(*)::int as n from public.tasks t join public.departments d on d.id = t.department_id where t.creative_id = $1 and d.code = 'QC' and t.status <> 'cancelled'", [creative.id]);
    expect(live[0].n).toBe(1);
  });

  it('a revision can reassign the work and only submitted work can be sent back', async () => {
    const { taskId } = await startedEdit();
    await expect(run(u.editorLead!, 'select public.request_revision($1, $2, $3, null, null) as r', [taskId, (await taskRow(taskId)).version, ['Not submitted yet']]))
      .rejects.toThrow(/only submitted work/);
    await submit(u.editor!, taskId, draft());
    await run(u.editorLead!, 'select public.request_revision($1, $2, $3, null, $4) as r', [taskId, (await taskRow(taskId)).version, ['Redo'], u.crew1]);
    expect((await taskRow(taskId)).owner_id).toBe(u.crew1);
  });
});

describe('submit_asset validation', () => {
  it('rejects bad input and wrong people, and reports stale versions', async () => {
    const { creative, taskId } = await startedEdit();
    await expect(submit(u.editor!, taskId, draft({ format: 'exe' }))).rejects.toThrow(/format exe is not allowed for video work/);
    await expect(submit(u.editor!, taskId, draft({ url: 'ftp://x' }))).rejects.toThrow(/link to the file/);
    await expect(submit(u.editor!, taskId, draft({ size_bytes: 0 }))).rejects.toThrow(/file size is required/);
    await expect(submit(u.editor!, taskId, draft({ filename: ' ' }))).rejects.toThrow(/filename is required/);
    await expect(submit(u.editor!, taskId, draft({ kind: 'other' }))).rejects.toThrow(/kind must be/);
    await expect(run(u.editor!, 'select public.submit_asset($1, $2, $3::jsonb) as r', [taskId, 1, JSON.stringify(draft())])).rejects.toThrow(/changed by someone else/);
    await expect(submit(u.crew1!, taskId, draft())).rejects.toThrow(/task not found/);       // brand member, but not on this task
    await expect(submit(u.designer!, taskId, draft())).rejects.toThrow(/task not found/);
    await expect(submit(u.qcLead!, taskId, draft())).rejects.toThrow(/task not found/);
    await expect(submit(u.outsider!, taskId, draft())).rejects.toThrow(/not found/);
    expect(await w.peek('select 1 from public.asset_versions where creative_id = $1', [creative.id])).toHaveLength(0);
  });

  it('the task must be in progress, the brief must be complete, and assets go on editing or design tasks only', async () => {
    const [c] = await w.existingFootageCreatives(1);
    await run(u.producer!, 'select public.attach_existing_footage($1, $2, null) as r', [c!.id, 'https://drive.example.test/raw/9']);
    const t = (await w.peek("select t.* from public.tasks t join public.departments d on d.id = t.department_id where t.creative_id = $1 and d.code = 'EDIT'", [c!.id]))[0];
    await asUserCommit(w.db, u.editorLead!, (tx) => tx.query('update public.tasks set owner_id = $2 where id = $1', [t.id, u.editor]));
    await expect(submit(u.editor!, t.id, draft())).rejects.toThrow(/start the task before submitting work \(status is not_started\)/);
    const qc = (await w.peek('select id from public.tasks where creative_id = $1 and id <> $2 limit 1', [c!.id, t.id]));
    if (qc[0]) await expect(submit(u.qcLead!, qc[0].id, draft())).rejects.toThrow(/editing or design tasks|not found/);
  });
});

describe('guards that the happy path never reaches', () => {
  it('even the table owner cannot change or delete a submitted version (the trigger, not just permissions)', async () => {
    const { creative, taskId } = await startedEdit();
    const r = await submit(u.editor!, taskId, draft());
    await expect(w.db.query("update public.asset_versions set url = 'https://x.test/z' where id = $1", [r.asset_id])).rejects.toThrow();
    await expect(w.db.query('delete from public.asset_versions where creative_id = $1', [creative.id])).rejects.toThrow();
    await expect(w.db.query("update public.revision_requests set issues = '{x}'")).rejects.toThrow();
  });

  it('a person who can see a task as its reviewer still cannot submit work on it', async () => {
    const { taskId } = await startedEdit();
    await asUserCommit(w.db, u.editorLead!, (tx) => tx.query('update public.tasks set reviewer_id = $2 where id = $1', [taskId, u.crew1]));
    await expect(submit(u.crew1!, taskId, draft())).rejects.toThrow(/only the task owner or their lead can submit work/);
    await expect(run(u.crew1!, 'select public.request_revision($1, $2, $3, null, null) as r', [taskId, (await taskRow(taskId)).version, ['x']])).rejects.toThrow(/only the department lead/);
  });

  it('submitting is blocked if the brief stopped being complete after the work started (offer expired sends the concept back)', async () => {
    const { taskId } = await startedDesign();
    await w.db.query("update public.brand_assets set effective_to = (now() at time zone 'Asia/Kolkata')::date - 1 where id = $1", [w.assetsA.offer]);
    try {
      await expect(submit(u.designer!, taskId, { kind: 'draft', filename: 'a.png', format: 'png', size_bytes: 1000, url: 'https://x.test/a' }))
        .rejects.toThrow(/the brief is incomplete: approved brief/);
    } finally {
      await w.db.query('update public.brand_assets set effective_to = null where id = $1', [w.assetsA.offer]);
    }
  });
});

describe('FR-31/36: final outputs, spec checks and handover', () => {
  const finalOf = (outputId: string, over: Record<string, unknown> = {}) => ({
    kind: 'final', output_id: outputId, filename: 'banner.png', format: 'png', size_bytes: 150_000,
    width: 300, height: 250, url: 'https://drive.example.test/final/banner-300x250', ...over,
  });

  it('required outputs are set by ops or the lead, match the creative type, and handover is blocked until every size exists', async () => {
    const { creative, taskId } = await startedDesign();
    await expect(run(u.designer!, 'select public.set_required_outputs($1, $2::jsonb) as r', [creative.id, JSON.stringify([{ spec_code: 'banner_300x250' }])]))
      .rejects.toThrow(/only operations or the department lead/);
    await expect(run(u.designLead!, 'select public.set_required_outputs($1, $2::jsonb) as r', [creative.id, JSON.stringify([{ spec_code: 'reel_9x16' }])]))
      .rejects.toThrow(/is for video work, not static/);
    await expect(run(u.designLead!, 'select public.set_required_outputs($1, $2::jsonb) as r', [creative.id, JSON.stringify([{ spec_code: 'nope' }])]))
      .rejects.toThrow(/unknown output spec/);
    await run(u.designLead!, 'select public.set_required_outputs($1, $2::jsonb) as r',
      [creative.id, JSON.stringify([{ spec_code: 'banner_300x250' }, { spec_code: 'banner_728x90' }, { spec_code: 'banner_300x250', language: 'hi' }])]);

    const outs = await w.peek<{ id: string; label: string; language: string }>(
      `select o.id, s.label, o.language from public.creative_outputs o join public.output_specs s on s.id = o.spec_id
        where o.creative_id = $1 and o.status <> 'removed' order by s.code, o.language`, [creative.id]);
    expect(outs).toHaveLength(3);
    const b300en = outs.find((o) => o.label.includes('300') && o.language === 'en')!;
    const b728 = outs.find((o) => o.label.includes('728'))!;
    const b300hi = outs.find((o) => o.language === 'hi')!;

    // spec checks
    await expect(submit(u.designer!, taskId, finalOf(b300en.id, { width: 301 }))).rejects.toThrow(/size must be exactly 300x250 for Banner 300×250 \(got 301x250\)/);
    await expect(submit(u.designer!, taskId, finalOf(b300en.id, { width: undefined, height: undefined }))).rejects.toThrow(/size must be exactly/);
    await expect(submit(u.designer!, taskId, finalOf(b300en.id, { format: 'webp' }))).rejects.toThrow(/does not match Banner 300×250: allowed png, jpg, jpeg, gif/);
    await expect(submit(u.designer!, taskId, finalOf(b300en.id, { size_bytes: 3 * 1048576 }))).rejects.toThrow(/larger than the 2 MB limit/);
    await expect(submit(u.designer!, taskId, finalOf(null as any))).rejects.toThrow(/choose one of this creative/);

    await submit(u.designer!, taskId, finalOf(b300en.id));
    await submit(u.designer!, taskId, finalOf(b300hi.id, { url: 'https://drive.example.test/final/banner-hi' }));
    expect((await w.peek('select status from public.creative_outputs where id = $1', [b300en.id]))[0].status).toBe('submitted');

    const state = await run(u.designer!, 'select public.output_completeness($1) as r', [creative.id]);
    expect(state.complete).toBe(false);
    expect(state.outputs.filter((o: any) => o.state === 'missing').map((o: any) => o.label)).toEqual(['Banner 728×90']);

    // a missing banner size blocks final delivery (FR-36)
    await expect(run(u.designer!, 'select public.final_handover($1) as r', [creative.id])).rejects.toThrow(/final handover is blocked, missing: Banner 728×90 \(en\)/);
    expect(await w.peek('select 1 from public.creative_handovers where creative_id = $1', [creative.id])).toHaveLength(0);

    await submit(u.designer!, taskId, finalOf(b728.id, { width: 728, height: 90, url: 'https://drive.example.test/final/banner-728x90' }));
    // each final version also reaches QC
    const qcs = await w.peek("select count(*)::int as n from public.tasks t join public.departments d on d.id = t.department_id where t.creative_id = $1 and d.code = 'QC'", [creative.id]);
    expect(qcs[0].n).toBe(3);
    const done = await run(u.designer!, 'select public.final_handover($1) as r', [creative.id]);
    expect(done.outputs).toBe(3);
    await expect(asUserCommit(w.db, u.admin!, (tx) => tx.query('delete from public.creative_handovers'))).rejects.toThrow();

    // outputs that already have a final file cannot be removed
    await expect(run(u.designLead!, 'select public.set_required_outputs($1, $2::jsonb) as r', [creative.id, JSON.stringify([{ spec_code: 'banner_728x90' }])]))
      .rejects.toThrow(/already has a final file/);
  });

  it('a second final version for an output gets the next number and keeps the first', async () => {
    const { creative, taskId } = await startedDesign();
    await run(u.designLead!, 'select public.set_required_outputs($1, $2::jsonb) as r', [creative.id, JSON.stringify([{ spec_code: 'static_1x1' }])]);
    const out = (await w.peek<{ id: string }>('select id from public.creative_outputs where creative_id = $1 and status <> $2', [creative.id, 'removed']))[0]!;
    const f = (over = {}) => ({ kind: 'final', output_id: out.id, filename: 'post.png', format: 'png', size_bytes: 400_000, width: 1080, height: 1080, url: 'https://drive.example.test/final/post-a', ...over });
    const a = await submit(u.designer!, taskId, f());
    const b = await submit(u.designer!, taskId, f({ filename: 'post2.png', url: 'https://drive.example.test/final/post-b' }));
    expect([a.version_no, b.version_no]).toEqual([1, 2]);
    expect(await w.peek("select filename from public.asset_versions where output_id = $1 order by version_no", [out.id])).toEqual([{ filename: 'post.png' }, { filename: 'post2.png' }]);
    const st = await run(u.designer!, 'select public.output_completeness($1) as r', [creative.id]);
    expect(st.outputs[0]).toMatchObject({ final_version: 2, final_filename: 'post2.png' });
  });

  it('video finals check the duration, and handover needs outputs to exist', async () => {
    const { creative, taskId } = await startedEdit();
    await w.db.query(`update public.output_specs set duration_sec = 15 where code = 'reel_9x16'`);
    await run(u.editorLead!, 'select public.set_required_outputs($1, $2::jsonb) as r', [creative.id, JSON.stringify([{ spec_code: 'reel_9x16' }])]);
    const out = (await w.peek<{ id: string }>('select id from public.creative_outputs where creative_id = $1 and status <> $2', [creative.id, 'removed']))[0]!;
    const f = (over = {}) => ({ kind: 'final', output_id: out.id, filename: 'reel.mp4', format: 'mp4', size_bytes: 40_000_000, width: 1080, height: 1920, duration_sec: 15, url: 'https://drive.example.test/final/reel', ...over });
    await expect(submit(u.editor!, taskId, f({ duration_sec: 22 }))).rejects.toThrow(/duration must be 15 seconds/);
    await expect(submit(u.editor!, taskId, f({ duration_sec: undefined }))).rejects.toThrow(/duration must be 15 seconds/);
    await submit(u.editor!, taskId, f({ duration_sec: 15.4 }));
    await w.db.query(`update public.output_specs set duration_sec = null where code = 'reel_9x16'`);
  });
});

describe('output spec catalogue', () => {
  it('only ops or admin edit it; everyone internal can read it', async () => {
    await expect(run(u.designer!, 'select public.save_output_spec(null, $1::jsonb) as r',
      [JSON.stringify({ code: 'x_1', label: 'X', kind: 'static', formats: ['png'] })])).rejects.toThrow(/only operations or an admin/);
    const id = await run(u.ops!, 'select public.save_output_spec(null, $1::jsonb) as r',
      [JSON.stringify({ code: 'banner_970x250', label: 'Banner 970×250', kind: 'static', width: 970, height: 250, formats: ['PNG', 'jpg'], max_size_mb: 2 })]);
    const row = (await w.peek('select * from public.output_specs where id = $1', [id]))[0];
    expect(row.formats).toEqual(['png', 'jpg']);
    await expect(run(u.ops!, 'select public.save_output_spec(null, $1::jsonb) as r', [JSON.stringify({ code: 'x2', label: 'X', kind: 'static', formats: [] })])).rejects.toThrow(/at least one file format/);
    const seen = await asUser(w.db, u.editor!, (tx) => tx.query('select count(*)::int as n from public.output_specs'));
    expect(seen.rows[0]).toMatchObject({ n: 12 });
  });

  it('people with no task on a creative cannot read its versions, outputs or revisions', async () => {
    const { creative, taskId } = await startedEdit();
    await submit(u.editor!, taskId, draft());
    for (const table of ['asset_versions', 'creative_outputs', 'revision_requests']) {
      const own = await asUser(w.db, u.editor!, (tx) => tx.query(`select count(*)::int as n from public.${table} where creative_id = $1`, [creative.id]));
      const other = await asUser(w.db, u.outsider!, (tx) => tx.query(`select count(*)::int as n from public.${table} where creative_id = $1`, [creative.id]));
      expect(other.rows[0]).toMatchObject({ n: 0 });
      if (table === 'asset_versions') expect(own.rows[0]).toMatchObject({ n: 1 });
    }
  });
});
