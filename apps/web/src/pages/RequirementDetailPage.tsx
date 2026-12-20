import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { supabase, transition } from '../lib/supabase';
import { useAuth } from '../auth/AuthContext';
import { hasAnyRole, label, nextSteps } from '../lib/access';
import { changedFields } from '../lib/requirements';
import type { CreativeRow, Format, QueryRow, RequirementRow, RevisionRow, TransitionRule } from '../lib/types';
import { ErrorNote, friendlyError } from '../components/ui';

type Names = Record<string, string>;

/** FR-05, FR-06, FR-08: one requirement, its stages, history and (for operations) scope changes. */
export function RequirementDetailPage() {
  const { id } = useParams();
  const { access } = useAuth();
  const roles = access?.roles ?? [];
  const [req, setReq] = useState<RequirementRow | null>(null);
  const [lines, setLines] = useState<Record<Format, number>>({ video: 0, static: 0 });
  const [products, setProducts] = useState<string[]>([]);
  const [offerName, setOfferName] = useState<string | null>(null);
  const [creatives, setCreatives] = useState<CreativeRow[]>([]);
  const [revisions, setRevisions] = useState<RevisionRow[]>([]);
  const [queries, setQueries] = useState<QueryRow[]>([]);
  const [rules, setRules] = useState<TransitionRule[]>([]);
  const [names, setNames] = useState<Names>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!supabase || !id) return;
    const r = await supabase.from('requirements').select('*, brands(code)').eq('id', id).maybeSingle<RequirementRow>();
    if (r.error) return setError(friendlyError(r.error));
    if (!r.data) return setError('This requirement does not exist, or you do not have access to it.');
    setReq(r.data);

    const [l, p, c, v, q, t, people] = await Promise.all([
      supabase.from('requirement_lines').select('format, quantity').eq('requirement_id', id),
      supabase.from('requirement_products').select('brand_assets(name)').eq('requirement_id', id),
      supabase.from('creatives').select('id, human_id, type, status').eq('requirement_id', id).order('type').order('seq'),
      supabase.from('requirement_revisions').select('id, revision_no, reason, changed_by, created_at, before, after').eq('requirement_id', id).order('revision_no', { ascending: false }),
      supabase.from('requirement_queries').select('id, question, status, created_at').eq('requirement_id', id).order('created_at', { ascending: false }),
      supabase.from('state_transitions').select('entity, from_state, to_state, allowed_roles, requires_reason').eq('entity', 'requirement'),
      supabase.from('profiles').select('user_id, full_name'),
    ]);
    const counts: Record<Format, number> = { video: 0, static: 0 };
    for (const line of (l.data ?? []) as Array<{ format: Format; quantity: number }>) counts[line.format] = line.quantity;
    setLines(counts);
    setProducts(((p.data ?? []) as unknown as Array<{ brand_assets: { name: string } | null }>).map((x) => x.brand_assets?.name ?? '?'));
    setCreatives((c.data as CreativeRow[]) ?? []);
    setRevisions((v.data as RevisionRow[]) ?? []);
    setQueries((q.data as QueryRow[]) ?? []);
    setRules((t.data as TransitionRule[]) ?? []);
    setNames(Object.fromEntries(((people.data ?? []) as Array<{ user_id: string; full_name: string }>).map((x) => [x.user_id, x.full_name])));
    if (r.data.offer_asset_id) {
      const o = await supabase.from('brand_assets').select('name').eq('id', r.data.offer_asset_id).maybeSingle<{ name: string }>();
      setOfferName(o.data?.name ?? null);
    } else setOfferName(null);
  }, [id]);

  useEffect(() => { load(); }, [load]);

  async function act(rule: TransitionRule) {
    if (!req || !supabase) return;
    setError(null);
    setNotice(null);
    setWarning(null);
    try {
      if (rule.to_state === 'approved') {
        const { data, error } = await supabase.rpc('approve_requirement', { p_id: req.id, p_expected_version: req.version });
        if (error) throw error;
        const res = data as { approved: boolean; gaps?: string[] };
        if (res.approved) setNotice('Approved. Creatives and their first tasks have been created.');
        else setWarning(`Not approved. Sent back to the requester with a query: ${(res.gaps ?? []).join('; ')}.`);
      } else {
        let reason: string | undefined;
        if (rule.requires_reason) {
          reason = window.prompt(`Reason for “${label(rule.to_state)}”`) ?? undefined;
          if (!reason) return;
        }
        await transition({ entity: 'requirement', id: req.id, to: rule.to_state, expectedVersion: req.version, reason });
      }
      await load();
    } catch (err) {
      setError(friendlyError(err));
    }
  }

  if (!req) return <div className="stack"><ErrorNote error={error} />{!error && <p className="muted">Loading…</p>}</div>;

  const editable = ['draft', 'revision_requested'].includes(req.status) && hasAnyRole(roles, ['admin', 'ops_manager', 'dept_lead']);
  const revisable = ['approved', 'in_production', 'on_hold'].includes(req.status) && hasAnyRole(roles, ['admin', 'ops_manager']);
  const steps = nextSteps(rules, 'requirement', req.status, roles);
  const who = (uid: string | null) => (uid ? names[uid] ?? 'Unknown' : '—');
  const live = creatives.filter((c) => c.status !== 'cancelled');

  return (
    <div className="stack">
      <div className="row between">
        <h1>{req.human_id} · {req.title}</h1>
        <span className={`pill req-${req.status}`}>{label(req.status)}</span>
      </div>
      <p className="muted"><Link to="/requirements">← All requirements</Link></p>
      <ErrorNote error={error} />
      {notice && <p className="notice" role="status">{notice}</p>}
      {warning && <div className="warn" role="status">{warning}</div>}

      {queries.filter((q) => q.status === 'open').map((q) => (
        <div key={q.id} className="warn" role="status"><strong>Open query:</strong> {q.question}</div>
      ))}

      <div className="row">
        {editable && <Link className="button" to={`/requirements/${req.id}/edit`}>Edit</Link>}
        {steps.map((rule) => (
          <button key={rule.to_state} type="button" onClick={() => act(rule)}>
            {rule.to_state === 'approved' ? 'Approve' : label(rule.to_state)}
          </button>
        ))}
      </div>

      <section className="card stack" aria-label="Details">
        <dl className="facts">
          <dt>Brand</dt><dd>{req.brands?.code}</dd>
          <dt>Campaign</dt><dd>{req.campaign ?? '—'}</dd>
          <dt>Due</dt><dd>{req.due_date ?? '—'}</dd>
          <dt>Priority</dt><dd>{req.priority}</dd>
          <dt>Accountable owner</dt><dd>{who(req.owner_id)}</dd>
          <dt>Requester</dt><dd>{who(req.requester_id)}</dd>
          <dt>Offer</dt><dd>{offerName ?? '—'}</dd>
          <dt>Products</dt><dd>{products.length ? products.join(', ') : '—'}</dd>
          <dt>Quantity</dt><dd>{lines.video} video, {lines.static} static</dd>
          <dt>Budget</dt><dd>{req.budget == null ? '—' : `${req.budget} ${req.budget_currency}`}</dd>
          <dt>Client approval</dt><dd>{req.client_approval_required ? 'Required' : 'Not required'}</dd>
        </dl>
        <div><strong>Objective</strong><p>{req.objective ?? '—'}</p></div>
        <div><strong>Brief</strong><p className="pre">{req.brief ?? '—'}</p></div>
      </section>

      {creatives.length > 0 && (
        <section aria-label="Creatives">
          <h2>Creatives <span className="count">{live.length}</span></h2>
          <table>
            <thead><tr><th>ID</th><th>Type</th><th>Stage</th></tr></thead>
            <tbody>
              {creatives.map((c) => (
                <tr key={c.id}><td>{c.human_id}</td><td>{c.type}</td><td><span className={`pill status-${c.status}`}>{label(c.status)}</span></td></tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {revisable && <ReviseForm req={req} lines={lines} onDone={(msg) => { setNotice(msg); load(); }} onError={setError} />}

      {revisions.length > 0 && (
        <section aria-label="Scope change history">
          <h2>Scope changes <span className="count">{revisions.length}</span></h2>
          <ol className="history">
            {revisions.map((rv) => (
              <li key={rv.id}>
                <strong>#{rv.revision_no}</strong> by {who(rv.changed_by)} on {rv.created_at.slice(0, 10)} — “{rv.reason}”
                <ul>
                  {diff(rv.before, rv.after).map((d) => <li key={d}>{d}</li>)}
                </ul>
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}

function show(key: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (key === 'lines' && typeof value === 'object') {
    const l = value as Record<string, number>;
    return `${l.video ?? 0} video, ${l.static ?? 0} static`;
  }
  return String(value);
}

/** Human-readable list of what a scope change altered. */
export function diff(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const key of Object.keys(after)) {
    if (JSON.stringify(before[key]) === JSON.stringify(after[key])) continue;
    const name = key === 'creatives' ? 'live creatives' : key.replace(/_/g, ' ');
    out.push(`${name}: ${show(key, before[key])} → ${show(key, after[key])}`);
  }
  return out;
}

function ReviseForm({ req, lines, onDone, onError }: {
  req: RequirementRow; lines: Record<Format, number>; onDone: (msg: string) => void; onError: (e: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [dueDate, setDueDate] = useState(req.due_date ?? '');
  const [priority, setPriority] = useState<string>(req.priority);
  const [video, setVideo] = useState(String(lines.video));
  const [stat, setStat] = useState(String(lines.static));
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setDueDate(req.due_date ?? ''); setPriority(req.priority); setVideo(String(lines.video)); setStat(String(lines.static));
  }, [req.due_date, req.priority, lines.video, lines.static]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!supabase) return;
    const changes = changedFields(
      { due_date: req.due_date, priority: req.priority, objective: req.objective, brief: req.brief, lines },
      { dueDate, priority, objective: req.objective ?? '', brief: req.brief ?? '', lines: { video, static: stat } },
    );
    if (Object.keys(changes).length === 0) return onError('Change at least one field.');
    if (!reason.trim()) return onError('A reason is required for a scope change.');
    setBusy(true);
    onError(null);
    const { error } = await supabase.rpc('revise_requirement', {
      p_id: req.id, p_expected_version: req.version, p_reason: reason.trim(), p_changes: changes,
    });
    setBusy(false);
    if (error) return onError(friendlyError(error));
    setReason('');
    setOpen(false);
    onDone('Scope change recorded. Everyone with open work on it has been notified.');
  }

  return (
    <details className="card" open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>Change scope or deadline</summary>
      <form className="stack" onSubmit={submit}>
        <div className="row">
          <label>Due date<input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></label>
          <label>Priority
            <select value={priority} onChange={(e) => setPriority(e.target.value)}>
              <option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option><option value="urgent">Urgent</option>
            </select>
          </label>
          <label>Videos<input type="number" min={0} max={500} value={video} onChange={(e) => setVideo(e.target.value)} /></label>
          <label>Static designs<input type="number" min={0} max={500} value={stat} onChange={(e) => setStat(e.target.value)} /></label>
        </div>
        <p className="muted">Reducing a quantity cancels only creatives whose work has not started. Delivered work and incurred expenses stay.</p>
        <label>Reason (required)<input value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        <div><button type="submit" disabled={busy}>Record change</button></div>
      </form>
    </details>
  );
}
