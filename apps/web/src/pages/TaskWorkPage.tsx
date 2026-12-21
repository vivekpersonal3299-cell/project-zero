import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { supabase, transition } from '../lib/supabase';
import { useAuth } from '../auth/AuthContext';
import { label, nextSteps } from '../lib/access';
import {
  emptyAssetForm, formatBytes, formatFromFilename, outputTone, parseIssues, toAssetInput,
  type AssetForm, type AssetVersion, type Brief, type Completeness, type OutputSpec, type RevisionRequest,
} from '../lib/assets';
import type { Profile, TransitionRule } from '../lib/types';
import { ErrorNote, friendlyError } from '../components/ui';
import { Alert, Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, Label, Select, Textarea } from '../components/ui/index';

interface WorkTask {
  id: string; human_id: string; title: string; status: string; priority: string; due_date: string | null; version: number;
  owner_id: string | null; creative_id: string | null; blocked_reason: string | null;
  brands: { code: string } | null; departments: { code: string } | null;
}

const when = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

/** Phase 5: one editing or design task: brief, outputs, versions, submit, revisions, handover. */
export function TaskWorkPage() {
  const { id } = useParams();
  const { access } = useAuth();
  const roles = access?.roles ?? [];
  const isLead = roles.some((r) => r === 'admin' || r === 'ops_manager' || r === 'dept_lead');
  const isOpsAdmin = roles.some((r) => r === 'admin' || r === 'ops_manager');

  const [task, setTask] = useState<WorkTask | null>(null);
  const [brief, setBrief] = useState<Brief | null>(null);
  const [outs, setOuts] = useState<Completeness | null>(null);
  const [versions, setVersions] = useState<AssetVersion[]>([]);
  const [revisions, setRevisions] = useState<RevisionRequest[]>([]);
  const [verdicts, setVerdicts] = useState<Record<string, { decision: 'pass' | 'fail'; severity: string | null }>>({});
  const [rules, setRules] = useState<TransitionRule[]>([]);
  const [people, setPeople] = useState<Profile[]>([]);
  const [specs, setSpecs] = useState<OutputSpec[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!supabase || !id) return;
    const t = await supabase
      .from('tasks')
      .select('id, human_id, title, status, priority, due_date, version, owner_id, creative_id, blocked_reason, brands(code), departments(code)')
      .eq('id', id)
      .single<WorkTask>();
    if (t.error || !t.data) {
      setLoading(false);
      return setError(friendlyError(t.error ?? { message: 'Task not found.' }));
    }
    setTask(t.data);
    const [r, p] = await Promise.all([
      supabase.from('state_transitions').select('entity, from_state, to_state, allowed_roles, requires_reason').eq('entity', 'task'),
      supabase.from('profiles').select('user_id, human_id, full_name, status, department_id').returns<Profile[]>(),
    ]);
    setRules((r.data as TransitionRule[]) ?? []);
    setPeople(p.data ?? []);
    const cid = t.data.creative_id;
    if (cid) {
      const [b, c, v, rv, s, qr] = await Promise.all([
        supabase.rpc('creative_brief', { p_creative: cid }),
        supabase.rpc('output_completeness', { p_creative: cid }),
        supabase.from('asset_versions').select('*').eq('creative_id', cid).order('uploaded_at', { ascending: false }).returns<AssetVersion[]>(),
        supabase.from('revision_requests').select('*').eq('creative_id', cid).order('requested_at', { ascending: false }).returns<RevisionRequest[]>(),
        supabase.from('output_specs').select('id, code, label, kind, width, height, formats, active').eq('active', true).returns<OutputSpec[]>(),
        supabase.from('qc_reviews').select('asset_version_id, decision, severity').eq('creative_id', cid),
      ]);
      setVerdicts(Object.fromEntries(((qr.data as Array<{ asset_version_id: string; decision: 'pass' | 'fail'; severity: string | null }>) ?? []).map((r) => [r.asset_version_id, r])));
      if (b.error) setError(friendlyError(b.error));
      setBrief((b.data as Brief) ?? null);
      setOuts((c.data as Completeness) ?? null);
      setVersions(v.data ?? []);
      setRevisions(rv.data ?? []);
      setSpecs(s.data ?? []);
    }
    setLoading(false);
  }, [id]);

  useEffect(() => { void load(); }, [load]);

  const name = (uid: string | null) => people.find((p) => p.user_id === uid)?.full_name ?? '—';
  const isOwner = task?.owner_id === access?.user_id;
  const isDesign = task?.departments?.code === 'DESIGN';

  async function run(fn: () => Promise<unknown>, done?: string) {
    setError(null);
    setNotice(null);
    try {
      await fn();
      if (done) setNotice(done);
      await load();
    } catch (e) {
      setError(friendlyError(e));
    }
  }

  async function step(rule: TransitionRule) {
    if (!task) return;
    let reason: string | undefined;
    if (rule.requires_reason) {
      reason = window.prompt(`Reason for “${label(rule.to_state)}”`) ?? undefined;
      if (!reason) return;
    }
    await run(() => transition({ entity: 'task', id: task.id, to: rule.to_state, expectedVersion: task.version, reason }));
  }

  if (loading) return <p className="muted">Loading…</p>;
  if (!task) return <ErrorNote error={error ?? 'Task not found.'} />;

  const canWork = (isOwner || isLead) && (task.status === 'in_progress' || task.status === 'approved');
  const steps = nextSteps(rules, 'task', task.status, roles).filter((r) => isLead || isOwner);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="muted m-0"><Link to="/">← My queue</Link></p>
          <h1 className="mt-1">{task.human_id} · {task.title}</h1>
          <p className="muted m-0">
            {task.brands?.code} · {isDesign ? 'Design' : 'Editing'} · Owner: {name(task.owner_id)} · Due {task.due_date ?? '—'} · Priority {task.priority}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={task.status === 'blocked' || task.status === 'revision_requested' ? 'bad' : task.status === 'submitted' ? 'info' : task.status === 'in_progress' ? 'warn' : 'neutral'}>
            {label(task.status)}
          </Badge>
          {steps.map((rule) => (
            <Button key={rule.to_state} size="sm" variant="secondary" onClick={() => step(rule)}>{label(rule.to_state)}</Button>
          ))}
        </div>
      </div>

      <ErrorNote error={error} />
      {notice && <Alert tone="ok">{notice}</Alert>}

      {brief && !brief.complete && (
        <Alert tone="bad" data-testid="brief-blocked">
          <strong>Blocked: the brief is incomplete.</strong> Missing: {brief.missing.join(', ')}. This task cannot start until it is fixed.
        </Alert>
      )}
      {task.status === 'revision_requested' && revisions[0] && (
        <Alert tone="warn" data-testid="revision-banner">
          <strong>Revision requested</strong> by {name(revisions[0].requested_by)}
          {revisions[0].new_due_date && <> · new due date {revisions[0].new_due_date}</>}
          <ul className="my-1 list-disc pl-5">{revisions[0].issues.map((i, k) => <li key={k}>{i}</li>)}</ul>
        </Alert>
      )}

      {brief ? <BriefCard brief={brief} /> : <Alert tone="warn">This task is not linked to a creative, so it has no brief.</Alert>}

      {brief && (
        <OutputsCard
          brief={brief} outs={outs} specs={specs} isLead={isLead}
          onSave={(items) => run(() => rpcOrThrow('set_required_outputs', { p_creative: brief.creative.id, p_items: items }), 'Required outputs saved.')}
          onHandover={() => run(() => rpcOrThrow('final_handover', { p_creative: brief.creative.id }), 'Final handover recorded.')}
          canHandover={isLead || isOwner}
        />
      )}

      {brief && canWork && <SubmitCard brief={brief} outs={outs} taskVersion={task.version} taskId={task.id}
        onSubmit={(input) => run(() => rpcOrThrow('submit_asset', { p_task: task.id, p_expected_version: task.version, p_input: input }), 'Submitted. A QC task was created for exactly this version.')} />}
      {brief && !canWork && (task.status === 'ready' || task.status === 'not_started' || task.status === 'revision_requested') && (isOwner || isLead) && (
        <Alert tone="info">Start the task to submit work{task.status === 'revision_requested' ? ' on the revision' : ''}.</Alert>
      )}

      {isLead && task.status === 'submitted' && (
        <RevisionCard people={people} dueDate={task.due_date}
          onSend={(issues, due, assignee) => run(() => rpcOrThrow('request_revision', { p_task: task.id, p_expected_version: task.version, p_issues: issues, p_new_due: due || null, p_assignee: assignee || null }), 'Sent back for revision.')} />
      )}

      <VersionsCard versions={versions} revisions={revisions} name={name} verdicts={verdicts} />
      {isOpsAdmin && <p className="muted">Output size and format rules live in <Link to="/admin/output-specs">Output specs</Link>.</p>}
    </div>
  );
}

async function rpcOrThrow(fn: string, args: Record<string, unknown>) {
  if (!supabase) throw new Error('Backend is not configured');
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw error;
  return data;
}

function BriefCard({ brief }: { brief: Brief }) {
  const c = brief.concept;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Brief · {brief.creative.human_id}</CardTitle>
        <CardDescription>{brief.creative.type === 'video' ? 'Video' : 'Static'} · approved concept v{c?.version_no ?? '—'} · route {c?.route ?? '—'}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 md:grid-cols-2">
        <div className="flex flex-col gap-2">
          {c?.hook && <div><h3>Hook</h3><p className="pre">{c.hook}</p></div>}
          {c?.script && <div><h3>Script</h3><p className="pre">{c.script}</p></div>}
          {c?.storyboard && <div><h3>Storyboard</h3><p className="pre">{c.storyboard}</p></div>}
          {c?.static_brief && <div><h3>Design brief</h3><p className="pre">{c.static_brief}</p></div>}
          {!c && <p className="muted">No approved concept yet.</p>}
        </div>
        <div className="flex flex-col gap-2">
          {brief.offer_now && (
            <div>
              <h3>Current offer</h3>
              <p className="m-0">{brief.offer_now.name} <span className="muted">· version {brief.offer_now.version}{brief.offer_now.effective_to ? ` · ends ${brief.offer_now.effective_to}` : ''}</span></p>
            </div>
          )}
          {brief.source && (
            <div>
              <h3>Source footage</h3>
              <p className="m-0"><a href={brief.source.footage_url} target="_blank" rel="noreferrer">Open footage</a> <span className="muted">· {brief.source.usable_takes ?? '?'} usable takes</span></p>
            </div>
          )}
          <div>
            <h3>Brand guidelines and assets</h3>
            {brief.guidelines.length === 0 ? <p className="muted m-0">None recorded.</p> : (
              <ul className="plain">
                {brief.guidelines.map((g, i) => (
                  <li key={i}><Badge>{g.kind}</Badge> {g.url ? <a href={g.url} target="_blank" rel="noreferrer">{g.name}</a> : g.name} <span className="muted">v{g.version}</span></li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function OutputsCard({ brief, outs, specs, isLead, canHandover, onSave, onHandover }: {
  brief: Brief; outs: Completeness | null; specs: OutputSpec[]; isLead: boolean; canHandover: boolean;
  onSave: (items: Array<{ spec_code: string; language: string; variation: string }>) => void; onHandover: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [rows, setRows] = useState<Array<{ spec_code: string; language: string; variation: string }>>([]);
  const kindSpecs = useMemo(() => specs.filter((s) => s.kind === brief.creative.type), [specs, brief.creative.type]);
  const current = useMemo(() => brief.outputs.map((o) => ({ spec_code: specs.find((s) => s.label === o.spec)?.code ?? '', language: o.language, variation: o.variation })), [brief.outputs, specs]);

  const list = outs?.outputs ?? [];
  return (
    <Card>
      <CardHeader>
        <CardTitle>Required outputs</CardTitle>
        <CardDescription>Every size, language and variation below needs a final file before handover.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {list.length === 0 ? <p className="muted m-0">No outputs yet. Default outputs are added when the task is marked ready.</p> : (
          <table>
            <thead><tr><th>Output</th><th>Language</th><th>Variation</th><th>State</th><th>Final file</th></tr></thead>
            <tbody>
              {list.map((o) => (
                <tr key={o.output_id}>
                  <td>{o.label}</td><td>{o.language}</td><td>{o.variation || '—'}</td>
                  <td><Badge tone={outputTone(o.state)}>{label(o.state)}</Badge></td>
                  <td>{o.final_url ? <><a href={o.final_url} target="_blank" rel="noreferrer">{o.final_filename}</a> <span className="muted">v{o.final_version}</span></> : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {canHandover && list.length > 0 && <Button size="sm" onClick={onHandover}>Record final handover</Button>}
          {isLead && !editing && <Button size="sm" variant="outline" onClick={() => { setRows(current.length ? current : [{ spec_code: kindSpecs[0]?.code ?? '', language: 'en', variation: '' }]); setEditing(true); }}>Edit required outputs</Button>}
          {outs && list.length > 0 && !outs.complete && <span className="muted">Handover is blocked until every output has a final file.</span>}
        </div>
        {editing && (
          <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); onSave(rows.filter((r) => r.spec_code)); setEditing(false); }}>
            {rows.map((r, i) => (
              <div key={i} className="flex flex-wrap items-end gap-2">
                <Label className="min-w-56 flex-1">Output
                  <Select value={r.spec_code} onChange={(e) => setRows(rows.map((x, k) => k === i ? { ...x, spec_code: e.target.value } : x))}>
                    <option value="">Choose…</option>
                    {kindSpecs.map((s) => <option key={s.id} value={s.code}>{s.label}</option>)}
                  </Select>
                </Label>
                <Label className="w-24">Language
                  <Input value={r.language} onChange={(e) => setRows(rows.map((x, k) => k === i ? { ...x, language: e.target.value } : x))} />
                </Label>
                <Label className="w-40">Variation
                  <Input value={r.variation} placeholder="optional" onChange={(e) => setRows(rows.map((x, k) => k === i ? { ...x, variation: e.target.value } : x))} />
                </Label>
                <Button type="button" size="sm" variant="ghost" onClick={() => setRows(rows.filter((_, k) => k !== i))}>Remove</Button>
              </div>
            ))}
            <div className="flex gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => setRows([...rows, { spec_code: '', language: 'en', variation: '' }])}>Add output</Button>
              <Button type="submit" size="sm">Save outputs</Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
            </div>
          </form>
        )}
      </CardContent>
    </Card>
  );
}

function SubmitCard({ brief, outs, onSubmit }: { brief: Brief; outs: Completeness | null; taskVersion: number; taskId: string; onSubmit: (input: Record<string, unknown>) => void }) {
  const [form, setForm] = useState<AssetForm>(emptyAssetForm());
  const [problem, setProblem] = useState<string | null>(null);
  const set = (patch: Partial<AssetForm>) => setForm((f) => ({ ...f, ...patch }));
  const outputs = outs?.outputs ?? [];
  const chosen = brief.outputs.find((o) => o.id === form.outputId);

  function submit(e: FormEvent) {
    e.preventDefault();
    const r = toAssetInput(form);
    if ('error' in r) return setProblem(r.error);
    setProblem(null);
    onSubmit(r.input);
    setForm(emptyAssetForm());
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Submit work</CardTitle>
        <CardDescription>Each submission is a new, permanent version. Earlier versions and feedback are kept. Every version creates one QC task.</CardDescription>
      </CardHeader>
      <CardContent>
        <form className="flex flex-col gap-3" onSubmit={submit}>
          <div className="flex gap-2" role="radiogroup" aria-label="What are you submitting">
            <Button type="button" size="sm" variant={form.kind === 'draft' ? 'default' : 'outline'} onClick={() => set({ kind: 'draft', outputId: '' })}>Draft</Button>
            <Button type="button" size="sm" variant={form.kind === 'final' ? 'default' : 'outline'} onClick={() => set({ kind: 'final' })}>Final export</Button>
          </div>
          {form.kind === 'final' && (
            <Label>Which required output?
              <Select value={form.outputId} onChange={(e) => set({ outputId: e.target.value })}>
                <option value="">Choose…</option>
                {outputs.map((o) => <option key={o.output_id} value={o.output_id}>{o.label} · {o.language}{o.variation ? ` · ${o.variation}` : ''}</option>)}
              </Select>
              {chosen && <span className="muted font-normal">Needs {chosen.width && chosen.height ? `${chosen.width}×${chosen.height}` : 'the right size'}{chosen.duration_sec ? `, ${chosen.duration_sec}s` : ''}, format {chosen.formats.join(' / ')}</span>}
            </Label>
          )}
          <div className="grid gap-3 md:grid-cols-3">
            <Label>File name<Input value={form.filename} placeholder="cut_v2.mp4" onChange={(e) => set({ filename: e.target.value, format: formatFromFilename(e.target.value) || form.format })} /></Label>
            <Label>Format<Input value={form.format} placeholder="mp4" onChange={(e) => set({ format: e.target.value })} /></Label>
            <Label>Size (MB)<Input inputMode="decimal" value={form.sizeMb} onChange={(e) => set({ sizeMb: e.target.value })} /></Label>
            <Label>Width (px)<Input inputMode="numeric" value={form.width} onChange={(e) => set({ width: e.target.value })} /></Label>
            <Label>Height (px)<Input inputMode="numeric" value={form.height} onChange={(e) => set({ height: e.target.value })} /></Label>
            {brief.creative.type === 'video' && <Label>Duration (s)<Input inputMode="decimal" value={form.duration} onChange={(e) => set({ duration: e.target.value })} /></Label>}
          </div>
          <Label>Link to the file<Input type="url" value={form.url} placeholder="https://drive…" onChange={(e) => set({ url: e.target.value })} /></Label>
          <Label>Notes for QC (optional)<Textarea value={form.notes} onChange={(e) => set({ notes: e.target.value })} /></Label>
          <ErrorNote error={problem} />
          <div><Button type="submit">Submit {form.kind === 'final' ? 'final export' : 'draft'} to QC</Button></div>
        </form>
      </CardContent>
    </Card>
  );
}

function RevisionCard({ people, dueDate, onSend }: { people: Profile[]; dueDate: string | null; onSend: (issues: string[], due: string, assignee: string) => void }) {
  const [text, setText] = useState('');
  const [due, setDue] = useState('');
  const [assignee, setAssignee] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Send back for revision</CardTitle>
        <CardDescription>The submitted version stays on record. The editor or designer works on a new version.</CardDescription>
      </CardHeader>
      <CardContent>
        <form className="flex flex-col gap-3" onSubmit={(e) => {
          e.preventDefault();
          const issues = parseIssues(text);
          if (issues.length === 0) return setProblem('List at least one issue, one per line.');
          setProblem(null);
          onSend(issues, due, assignee);
          setText(''); setDue(''); setAssignee('');
        }}>
          <Label>Issues to fix (one per line)<Textarea value={text} onChange={(e) => setText(e.target.value)} placeholder={'Fix the end card\nAudio too loud'} /></Label>
          <div className="grid gap-3 md:grid-cols-2">
            <Label>Revised due date{dueDate ? <span className="muted font-normal"> (now {dueDate})</span> : null}<Input type="date" value={due} onChange={(e) => setDue(e.target.value)} /></Label>
            <Label>Reassign to (optional)
              <Select value={assignee} onChange={(e) => setAssignee(e.target.value)}>
                <option value="">Keep the same person</option>
                {people.filter((p) => p.status === 'active').map((p) => <option key={p.user_id} value={p.user_id}>{p.full_name}</option>)}
              </Select>
            </Label>
          </div>
          <ErrorNote error={problem} />
          <div><Button type="submit" variant="secondary">Request revision</Button></div>
        </form>
      </CardContent>
    </Card>
  );
}

function VersionsCard({ versions, revisions, name, verdicts }: { versions: AssetVersion[]; revisions: RevisionRequest[]; name: (id: string | null) => string; verdicts: Record<string, { decision: 'pass' | 'fail'; severity: string | null }> }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Version history</CardTitle>
        <CardDescription>Submitted versions cannot be changed or deleted.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        {versions.length === 0 && <p className="muted m-0">Nothing submitted yet.</p>}
        {versions.map((v) => {
          const rev = revisions.find((r) => r.asset_version_id === v.id);
          return (
            <div key={v.id} className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-2)] p-3" data-testid="version">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={v.kind === 'final' ? 'ok' : 'info'}>{v.kind === 'final' ? 'Final' : 'Draft'} v{v.version_no}</Badge>
                {verdicts[v.id] ? <Badge tone={verdicts[v.id]!.decision === 'pass' ? 'ok' : 'bad'}>QC {verdicts[v.id]!.decision === 'pass' ? 'passed' : `rejected · ${verdicts[v.id]!.severity}`}</Badge> : <Badge>Awaiting QC</Badge>}
                <a href={v.url} target="_blank" rel="noreferrer">{v.filename}</a>
                <span className="muted">{v.format.toUpperCase()} · {formatBytes(v.size_bytes)}{v.width && v.height ? ` · ${v.width}×${v.height}` : ''}{v.duration_sec ? ` · ${v.duration_sec}s` : ''}</span>
                <span className="muted ml-auto">{name(v.uploaded_by)} · {when(v.uploaded_at)} · {v.human_id}</span>
              </div>
              {v.notes && <p className="muted m-0 mt-1">Note: {v.notes}</p>}
              {rev && (
                <div className="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-sm text-amber-200">
                  Sent back by {name(rev.requested_by)} · {when(rev.requested_at)}
                  <ul className="my-1 list-disc pl-5">{rev.issues.map((i, k) => <li key={k}>{i}</li>)}</ul>
                </div>
              )}
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
