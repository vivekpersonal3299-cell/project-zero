import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { formatBytes } from '../lib/assets';
import {
  GROUP_LABELS, SEVERITIES, approvalBlockers, groupItems, rejectProblem, toResults,
  type Answers, type CheckResult, type QcContext,
} from '../lib/qc';
import { ErrorNote, friendlyError } from '../components/ui';
import { Alert, Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, Label, Select, Textarea } from '../components/ui/index';

interface QueueRow {
  task_id: string; human_id: string; title: string; brand_code: string; creative_human_id: string; kind: 'draft' | 'final';
  version_no: number; due_date: string | null; owner_id: string | null; owner_name: string | null; waiting_since: string; mine: boolean;
}

const hoursSince = (iso: string) => Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 3_600_000));

/** FR-40: the QC waiting list. Reviewers take a review; the lead sees who has what. */
export function QcQueuePage() {
  const nav = useNavigate();
  const [rows, setRows] = useState<QueueRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!supabase) return;
    const r = await supabase.rpc('qc_queue');
    setLoading(false);
    if (r.error) return setError(friendlyError(r.error));
    setRows((r.data as QueueRow[]) ?? []);
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function take(row: QueueRow) {
    if (!supabase) return;
    setError(null);
    const r = await supabase.rpc('claim_qc_task', { p_task: row.task_id });
    if (r.error) return setError(friendlyError(r.error));
    nav(`/qc/${row.task_id}`);
  }

  return (
    <div className="flex flex-col gap-4">
      <h1>QC queue</h1>
      <ErrorNote error={error} />
      {loading ? <p className="muted">Loading…</p> : rows.length === 0 ? <p className="muted">No reviews waiting.</p> : (
        <table>
          <thead><tr><th>Task</th><th>Brand</th><th>Creative</th><th>Version</th><th>Waiting</th><th>Reviewer</th><th></th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.task_id}>
                <td>{r.human_id}</td><td>{r.brand_code}</td><td>{r.creative_human_id}</td>
                <td><Badge tone={r.kind === 'final' ? 'ok' : 'info'}>{r.kind} v{r.version_no}</Badge></td>
                <td>{hoursSince(r.waiting_since)} h</td>
                <td>{r.owner_name ?? '—'}</td>
                <td className="actions">
                  {r.mine || r.owner_id ? <Link className="button" to={`/qc/${r.task_id}`}>Open</Link> : <Button size="sm" onClick={() => take(r)}>Take this review</Button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** FR-40 / FR-41: review one exact version against its checklist, then pass or reject. */
export function QcReviewPage() {
  const { id } = useParams();
  const [ctx, setCtx] = useState<QcContext | null>(null);
  const [version, setVersion] = useState<number | null>(null);
  const [answers, setAnswers] = useState<Answers>({});
  const [mode, setMode] = useState<'pass' | 'fail'>('pass');
  const [sev, setSev] = useState('');
  const [cat, setCat] = useState('');
  const [fb, setFb] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!supabase || !id) return;
    const [c, t] = await Promise.all([
      supabase.rpc('qc_context', { p_task: id }),
      supabase.from('tasks').select('version').eq('id', id).single<{ version: number }>(),
    ]);
    setLoading(false);
    if (c.error) return setError(friendlyError(c.error));
    setCtx(c.data as QcContext);
    setVersion(t.data?.version ?? null);
  }, [id]);
  useEffect(() => { void load(); }, [load]);

  const items = ctx?.items ?? [];
  const blockers = useMemo(() => approvalBlockers(items, answers), [items, answers]);
  const set = (itemId: string, patch: { result?: CheckResult; note?: string }) =>
    setAnswers((a) => ({ ...a, [itemId]: { ...a[itemId], ...patch } }));

  async function submit() {
    if (!supabase || !id || version === null) return;
    setError(null);
    setNotice(null);
    if (mode === 'pass' && blockers.length > 0) return setError(blockers[0]!);
    if (mode === 'fail') {
      const p = rejectProblem(sev, cat, fb);
      if (p) return setError(p);
    }
    const r = await supabase.rpc('submit_qc_review', {
      p_task: id, p_expected_version: version, p_decision: mode, p_results: toResults(answers),
      p_severity: mode === 'fail' ? sev : null, p_category: mode === 'fail' ? cat : null, p_feedback: mode === 'fail' ? fb : null,
    });
    if (r.error) return setError(friendlyError(r.error));
    setNotice(mode === 'pass' ? 'Approved. This exact version is recorded as passed.' : 'Rejected. The creator has your feedback and their task is reopened.');
    await load();
  }

  if (loading) return <p className="muted">Loading…</p>;
  if (!ctx) return <div className="flex flex-col gap-3"><p><Link to="/qc">← QC queue</Link></p><ErrorNote error={error ?? 'Review not found.'} /></div>;

  const v = ctx.version;
  const done = !!ctx.review;
  return (
    <div className="flex flex-col gap-5">
      <div>
        <p className="muted m-0"><Link to="/qc">← QC queue</Link></p>
        <h1 className="mt-1">QC · {ctx.creative.human_id} · {v.kind} v{v.version_no}</h1>
        <p className="muted m-0">{ctx.template.label} · {v.human_id}</p>
      </div>
      <ErrorNote error={error} />
      {notice && <Alert tone="ok">{notice}</Alert>}
      {!ctx.latest && !done && <Alert tone="warn">A newer version has been submitted. This one can no longer be reviewed.</Alert>}
      {ctx.rights_gaps.length > 0 && v.kind === 'final' && (
        <Alert tone="bad" data-testid="rights-gaps">
          Usage rights are not in place: {ctx.rights_gaps.map((g) => `${g.talent_name} (${g.gap})`).join(', ')}. A final cannot be approved until this is fixed.
        </Alert>
      )}

      <Card className="max-w-none">
        <CardHeader><CardTitle>The version under review</CardTitle></CardHeader>
        <CardContent className="flex flex-wrap items-center gap-3">
          <a href={v.url} target="_blank" rel="noreferrer">{v.filename}</a>
          <span className="muted">{v.format.toUpperCase()} · {formatBytes(v.size_bytes)}{v.width && v.height ? ` · ${v.width}×${v.height}` : ''}{v.duration_sec ? ` · ${v.duration_sec}s` : ''}</span>
          {v.notes && <span className="muted">Note: {v.notes}</span>}
        </CardContent>
      </Card>

      {done && ctx.review ? (
        <Alert tone={ctx.review.decision === 'pass' ? 'ok' : 'bad'} data-testid="review-result">
          <strong>{ctx.review.decision === 'pass' ? 'Passed' : 'Rejected'}</strong>
          {ctx.review.severity && <> · {ctx.review.severity} · {GROUP_LABELS[ctx.review.category ?? ''] ?? ctx.review.category}</>}
          {ctx.review.feedback && <p className="m-0 mt-1">{ctx.review.feedback}</p>}
        </Alert>
      ) : (
        <>
          {groupItems(items).map((g) => (
            <Card key={g.group} className="max-w-none">
              <CardHeader><CardTitle>{g.label}</CardTitle></CardHeader>
              <CardContent className="flex flex-col gap-3">
                {g.items.map((it) => {
                  const a = answers[it.id] ?? {};
                  return (
                    <div key={it.id} className="flex flex-wrap items-center gap-3" data-testid="qc-item">
                      <div className="min-w-64 flex-1">{it.label} {!it.required && <span className="muted">(optional)</span>}</div>
                      <div className="flex gap-1" role="radiogroup" aria-label={it.label}>
                        {(['pass', 'fail', 'na'] as const).map((r) => (
                          <Button key={r} type="button" size="sm" aria-pressed={a.result === r}
                            variant={a.result === r ? (r === 'fail' ? 'destructive' : 'default') : 'outline'}
                            onClick={() => set(it.id, { result: r })}>{r === 'na' ? 'N/A' : r === 'pass' ? 'Pass' : 'Fail'}</Button>
                        ))}
                      </div>
                      <Input className="w-64" placeholder={a.result === 'na' && it.required ? 'Reason (required)' : 'Note (optional)'}
                        value={a.note ?? ''} onChange={(e) => set(it.id, { note: e.target.value })} aria-label={`Note for ${it.label}`} />
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          ))}

          <Card className="max-w-none">
            <CardHeader>
              <CardTitle>Decision</CardTitle>
              <CardDescription>You cannot approve while a required check is failed or empty.</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <div className="flex gap-2">
                <Button type="button" size="sm" variant={mode === 'pass' ? 'default' : 'outline'} onClick={() => setMode('pass')}>Approve</Button>
                <Button type="button" size="sm" variant={mode === 'fail' ? 'destructive' : 'outline'} onClick={() => setMode('fail')}>Reject</Button>
              </div>
              {mode === 'pass' && blockers.length > 0 && (
                <Alert tone="warn" data-testid="blockers"><ul className="m-0 list-disc pl-5">{blockers.map((b) => <li key={b}>{b}</li>)}</ul></Alert>
              )}
              {mode === 'fail' && (
                <div className="grid gap-3 md:grid-cols-2">
                  <Label>Severity<Select value={sev} onChange={(e) => setSev(e.target.value)}><option value="">Choose…</option>{SEVERITIES.map((s) => <option key={s} value={s}>{s}</option>)}</Select></Label>
                  <Label>Defect category<Select value={cat} onChange={(e) => setCat(e.target.value)}><option value="">Choose…</option>{Object.entries(GROUP_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Label>
                  <Label className="md:col-span-2">Feedback the creator can act on<Textarea value={fb} onChange={(e) => setFb(e.target.value)} /></Label>
                </div>
              )}
              <div>
                <Button type="button" variant={mode === 'fail' ? 'destructive' : 'default'} onClick={submit} disabled={!ctx.latest}>
                  {mode === 'pass' ? 'Approve this version' : 'Reject and send back'}
                </Button>
              </div>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
