import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { label } from '../lib/access';
import { deliveryBlockers, newDeliveryKey, parseLines, type DeliverySummary } from '../lib/qc';
import { ErrorNote, friendlyError } from '../components/ui';
import { Alert, Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, Label, Textarea } from '../components/ui/index';

interface Row { id: string; human_id: string; type: string; status: string; delivered_at: string | null; brands: { code: string } | null }

const STAGES = ['client_approval', 'ready_for_delivery', 'delivered'];
const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

/** Creatives that have passed QC and are heading to the client, ready to ship or already delivered. */
export function DeliveryListPage() {
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!supabase) return;
    supabase.from('creatives').select('id, human_id, type, status, delivered_at, brands(code)').in('status', STAGES).order('human_id').returns<Row[]>()
      .then((r) => (r.error ? setError(friendlyError(r.error)) : setRows(r.data ?? [])));
  }, []);
  return (
    <div className="flex flex-col gap-4">
      <h1>Delivery</h1>
      <ErrorNote error={error} />
      {STAGES.map((st) => (
        <section key={st} aria-label={label(st)}>
          <h2>{label(st)} <span className="count">{rows.filter((r) => r.status === st).length}</span></h2>
          {rows.filter((r) => r.status === st).length === 0 ? <p className="muted">Nothing here.</p> : (
            <table>
              <thead><tr><th>Creative</th><th>Brand</th><th>Type</th><th>Delivered</th><th></th></tr></thead>
              <tbody>
                {rows.filter((r) => r.status === st).map((r) => (
                  <tr key={r.id}><td>{r.human_id}</td><td>{r.brands?.code}</td><td>{r.type}</td><td>{r.delivered_at ? when(r.delivered_at) : '—'}</td>
                    <td className="actions"><Link className="button" to={`/delivery/${r.id}`}>Open</Link></td></tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      ))}
    </div>
  );
}

interface DeliveryRow { id: string; human_id: string; kind: string; destination: string; evidence_url: string; delivered_at: string; incident_id: string | null }
interface ApprovalRow { id: string; decision: string; evidence_url: string; evidence_note: string | null; change_notes: string[] | null; recorded_at: string }
interface Incident { id: string; severity: string; description: string; status: string; reported_at: string }

/** FR-42 / FR-43: record client approval or change requests with evidence, then deliver once. */
export function DeliveryDetailPage() {
  const { id } = useParams();
  const [sum, setSum] = useState<DeliverySummary | null>(null);
  const [deliveries, setDeliveries] = useState<DeliveryRow[]>([]);
  const [approvals, setApprovals] = useState<ApprovalRow[]>([]);
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [key, setKey] = useState('');

  const load = useCallback(async () => {
    if (!supabase || !id) return;
    const [s, d, a, i] = await Promise.all([
      supabase.rpc('delivery_summary', { p_creative: id }),
      supabase.from('deliveries').select('id, human_id, kind, destination, evidence_url, delivered_at, incident_id').eq('creative_id', id).order('delivered_at').returns<DeliveryRow[]>(),
      supabase.from('client_approvals').select('id, decision, evidence_url, evidence_note, change_notes, recorded_at').eq('creative_id', id).order('recorded_at', { ascending: false }).returns<ApprovalRow[]>(),
      supabase.from('correction_incidents').select('id, severity, description, status, reported_at').eq('creative_id', id).order('reported_at', { ascending: false }).returns<Incident[]>(),
    ]);
    if (s.error) return setError(friendlyError(s.error));
    const summary = s.data as DeliverySummary;
    setSum(summary);
    setKey((k) => k || newDeliveryKey(summary.creative.human_id));
    setDeliveries(d.data ?? []);
    setApprovals(a.data ?? []);
    setIncidents(i.data ?? []);
  }, [id]);
  useEffect(() => { void load(); }, [load]);

  async function call(fn: string, args: Record<string, unknown>, done: string) {
    if (!supabase) return;
    setError(null);
    setNotice(null);
    const r = await supabase.rpc(fn, args);
    if (r.error) return setError(friendlyError(r.error));
    setNotice(done);
    await load();
  }

  const blockers = useMemo(() => (sum ? deliveryBlockers(sum) : []), [sum]);
  if (!sum) return <div className="flex flex-col gap-3"><p><Link to="/delivery">← Delivery</Link></p><ErrorNote error={error ?? 'Loading…'} /></div>;
  const c = sum.creative;
  const open = incidents.find((x) => x.status === 'open');

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="muted m-0"><Link to="/delivery">← Delivery</Link></p>
          <h1 className="mt-1">{c.human_id}</h1>
          <p className="muted m-0">{c.type} · client approval {c.client_approval_required ? 'required' : 'not required'}</p>
        </div>
        <Badge tone={c.status === 'delivered' ? 'ok' : c.status === 'ready_for_delivery' ? 'info' : 'warn'}>{label(c.status)}</Badge>
      </div>
      <ErrorNote error={error} />
      {notice && <Alert tone="ok">{notice}</Alert>}

      {c.status !== 'delivered' && (
        <Alert tone={blockers.length ? 'warn' : 'ok'} data-testid="delivery-blockers">
          {blockers.length ? <><strong>Not ready yet</strong><ul className="m-0 list-disc pl-5">{blockers.map((b) => <li key={b}>{b}</li>)}</ul></> : 'Everything needed for delivery is in place.'}
        </Alert>
      )}

      {c.status === 'client_approval' && <ApprovalCard onApprove={(url, note) => call('record_client_approval', { p_creative: c.id, p_decision: 'approved', p_evidence_url: url, p_evidence_note: note || null }, 'Client approval recorded.')}
        onChanges={(url, note, lines) => call('record_client_approval', { p_creative: c.id, p_decision: 'changes_requested', p_evidence_url: url, p_evidence_note: note || null, p_change_notes: lines }, 'Changes sent back. The approval is invalidated and the new version goes through QC.')} />}
      {c.status === 'ready_for_delivery' && (
        <>
          <DeliverCard keyValue={key} onDeliver={(dest, url, note) => call('record_delivery', { p_creative: c.id, p_key: key, p_destination: dest, p_evidence_url: url, p_note: note || null }, 'Delivery recorded. It counts once towards the month.')} />
          <ChangesOnlyCard onChanges={(url, note, lines) => call('record_client_approval', { p_creative: c.id, p_decision: 'changes_requested', p_evidence_url: url, p_evidence_note: note || null, p_change_notes: lines }, 'Changes sent back. The approval is invalidated.')} />
        </>
      )}
      {c.status === 'delivered' && !open && <DefectCard onReport={(sev, desc) => call('report_delivery_defect', { p_creative: c.id, p_severity: sev, p_description: desc }, 'Correction opened. The creator task is reopened; the original delivery stays on record.')} />}
      {open && <CorrectionCard incident={open} onDeliver={(dest, url, k) => call('record_correction_delivery', { p_incident: open.id, p_key: k, p_destination: dest, p_evidence_url: url }, 'Corrected delivery recorded. It does not add to the count.')} />}

      <Card className="max-w-none">
        <CardHeader><CardTitle>History</CardTitle></CardHeader>
        <CardContent className="flex flex-col gap-2">
          {deliveries.length === 0 && approvals.length === 0 && <p className="muted m-0">Nothing recorded yet.</p>}
          {deliveries.map((d) => (
            <div key={d.id} className="flex flex-wrap items-center gap-2" data-testid="delivery-row">
              <Badge tone={d.kind === 'correction' ? 'warn' : 'ok'}>{d.kind === 'correction' ? 'Corrected delivery' : 'Delivered'} {d.human_id}</Badge>
              <span>{d.destination}</span><a href={d.evidence_url} target="_blank" rel="noreferrer">evidence</a><span className="muted">{when(d.delivered_at)}</span>
            </div>
          ))}
          {approvals.map((a) => (
            <div key={a.id} className="flex flex-wrap items-center gap-2">
              <Badge tone={a.decision === 'approved' ? 'info' : 'bad'}>{a.decision === 'approved' ? 'Client approved' : 'Client requested changes'}</Badge>
              <a href={a.evidence_url} target="_blank" rel="noreferrer">evidence</a>
              {a.change_notes && <span className="muted">{a.change_notes.join(' · ')}</span>}<span className="muted">{when(a.recorded_at)}</span>
            </div>
          ))}
          {incidents.map((x) => <div key={x.id}><Badge tone={x.status === 'open' ? 'bad' : 'neutral'}>Defect · {x.severity} · {x.status}</Badge> <span className="muted">{x.description}</span></div>)}
        </CardContent>
      </Card>
    </div>
  );
}

function Evidence({ url, setUrl, note, setNote }: { url: string; setUrl: (v: string) => void; note: string; setNote: (v: string) => void }) {
  return (
    <>
      <Label>Evidence link (the client's message or approval)<Input type="url" value={url} placeholder="https://…" onChange={(e) => setUrl(e.target.value)} /></Label>
      <Label>Note (optional)<Input value={note} onChange={(e) => setNote(e.target.value)} /></Label>
    </>
  );
}

function ApprovalCard({ onApprove, onChanges }: { onApprove: (u: string, n: string) => void; onChanges: (u: string, n: string, l: string[]) => void }) {
  const [url, setUrl] = useState(''); const [note, setNote] = useState(''); const [lines, setLines] = useState(''); const [problem, setProblem] = useState<string | null>(null);
  const check = () => (/^https?:\/\//i.test(url.trim()) ? true : (setProblem('Paste a link to the client\'s approval or message.'), false));
  return (
    <Card className="max-w-none">
      <CardHeader><CardTitle>Client approval</CardTitle><CardDescription>Operations record what the client said, with evidence.</CardDescription></CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Evidence url={url} setUrl={setUrl} note={note} setNote={setNote} />
        <Label>If the client wants changes, one per line<Textarea value={lines} onChange={(e) => setLines(e.target.value)} /></Label>
        <ErrorNote error={problem} />
        <div className="flex gap-2">
          <Button onClick={() => check() && (setProblem(null), onApprove(url.trim(), note.trim()))}>Record client approval</Button>
          <Button variant="secondary" onClick={() => { if (!check()) return; const l = parseLines(lines); if (!l.length) return setProblem('List what the client wants changed.'); setProblem(null); onChanges(url.trim(), note.trim(), l); }}>Client wants changes</Button>
        </div>
      </CardContent>
    </Card>
  );
}

function ChangesOnlyCard({ onChanges }: { onChanges: (u: string, n: string, l: string[]) => void }) {
  const [url, setUrl] = useState(''); const [note, setNote] = useState(''); const [lines, setLines] = useState(''); const [problem, setProblem] = useState<string | null>(null);
  return (
    <Card className="max-w-none">
      <CardHeader><CardTitle>Client asked for a change</CardTitle><CardDescription>This invalidates the approval; the new version goes through QC again.</CardDescription></CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Evidence url={url} setUrl={setUrl} note={note} setNote={setNote} />
        <Label>What should change (one per line)<Textarea value={lines} onChange={(e) => setLines(e.target.value)} /></Label>
        <ErrorNote error={problem} />
        <div><Button variant="secondary" onClick={() => { const l = parseLines(lines); if (!/^https?:\/\//i.test(url.trim())) return setProblem('Paste a link to the evidence.'); if (!l.length) return setProblem('List what the client wants changed.'); setProblem(null); onChanges(url.trim(), note.trim(), l); }}>Send back for changes</Button></div>
      </CardContent>
    </Card>
  );
}

function DeliverCard({ keyValue, onDeliver }: { keyValue: string; onDeliver: (d: string, u: string, n: string) => void }) {
  const [dest, setDest] = useState(''); const [url, setUrl] = useState(''); const [note, setNote] = useState(''); const [problem, setProblem] = useState<string | null>(null);
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!dest.trim()) return setProblem('Say where it was delivered.');
    if (!/^https?:\/\//i.test(url.trim())) return setProblem('Paste a link to the sent message or shared folder.');
    setProblem(null);
    onDeliver(dest.trim(), url.trim(), note.trim());
  }
  return (
    <Card className="max-w-none">
      <CardHeader><CardTitle>Record delivery</CardTitle><CardDescription>Pressing twice records one delivery: it counts once. Key {keyValue}</CardDescription></CardHeader>
      <CardContent>
        <form className="flex flex-col gap-3" onSubmit={submit}>
          <Label>Destination<Input value={dest} placeholder="Client Drive folder" onChange={(e) => setDest(e.target.value)} /></Label>
          <Label>Evidence link<Input type="url" value={url} placeholder="https://…" onChange={(e) => setUrl(e.target.value)} /></Label>
          <Label>Note (optional)<Input value={note} onChange={(e) => setNote(e.target.value)} /></Label>
          <ErrorNote error={problem} />
          <div><Button type="submit">Record delivery</Button></div>
        </form>
      </CardContent>
    </Card>
  );
}

function DefectCard({ onReport }: { onReport: (sev: string, desc: string) => void }) {
  const [sev, setSev] = useState('critical'); const [desc, setDesc] = useState(''); const [problem, setProblem] = useState<string | null>(null);
  return (
    <Card className="max-w-none">
      <CardHeader><CardTitle>Report a post-delivery defect</CardTitle><CardDescription>Opens a correction. The original delivery is never deleted.</CardDescription></CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Label>Severity<select className="w-full" value={sev} onChange={(e) => setSev(e.target.value)}><option>minor</option><option>major</option><option>critical</option></select></Label>
        <Label>What is wrong<Textarea value={desc} onChange={(e) => setDesc(e.target.value)} /></Label>
        <ErrorNote error={problem} />
        <div><Button variant="destructive" onClick={() => (desc.trim() ? (setProblem(null), onReport(sev, desc.trim())) : setProblem('Describe the defect.'))}>Open correction</Button></div>
      </CardContent>
    </Card>
  );
}

function CorrectionCard({ incident, onDeliver }: { incident: Incident; onDeliver: (d: string, u: string, k: string) => void }) {
  const [dest, setDest] = useState(''); const [url, setUrl] = useState(''); const [k] = useState(() => `FIX-${incident.id.slice(0, 8)}-${Math.random().toString(36).slice(2, 6)}`);
  return (
    <Card className="max-w-none">
      <CardHeader><CardTitle>Open correction · {incident.severity}</CardTitle><CardDescription>{incident.description}. Deliver once the corrected files pass QC. A corrected delivery does not add to the count.</CardDescription></CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Label>Destination<Input value={dest} onChange={(e) => setDest(e.target.value)} /></Label>
        <Label>Evidence link<Input type="url" value={url} onChange={(e) => setUrl(e.target.value)} /></Label>
        <div><Button disabled={!dest.trim() || !/^https?:\/\//i.test(url.trim())} onClick={() => onDeliver(dest.trim(), url.trim(), k)}>Record corrected delivery</Button></div>
      </CardContent>
    </Card>
  );
}
