import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { useAuth } from '../auth/AuthContext';
import { hasAnyRole, label } from '../lib/access';
import { formatWindow, isoToIstInput, istInputToIso } from '../lib/production';
import type { ShootRow } from '../lib/types';
import { ErrorNote, friendlyError } from '../components/ui';

interface WaitingCreative { id: string; human_id: string; brand_id: string; brands: { code: string } | null; requirements: { title: string } | null }

/** FR-21: shoots list and "plan a shoot". Row-level security returns only shoots this person may see. */
export function ShootsPage() {
  const { access } = useAuth();
  const navigate = useNavigate();
  const roles = access?.roles ?? [];
  const canPlan = hasAnyRole(roles, ['admin', 'ops_manager', 'producer', 'dept_lead']);

  const [rows, setRows] = useState<ShootRow[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [waiting, setWaiting] = useState<WaitingCreative[]>([]);
  const [status, setStatus] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [title, setTitle] = useState('');
  const [place, setPlace] = useState('');
  const [starts, setStarts] = useState('');
  const [ends, setEnds] = useState('');
  const [picked, setPicked] = useState<string[]>([]);

  const load = useCallback(async () => {
    if (!supabase) return;
    const [s, p, c] = await Promise.all([
      supabase.from('shoots').select('*').order('starts_at', { ascending: false }).returns<ShootRow[]>(),
      supabase.from('profiles').select('user_id, full_name'),
      supabase.from('creatives').select('id, human_id, brand_id, brands(code), requirements(title)')
        .eq('status', 'talent_shoot').eq('type', 'video').order('human_id').returns<WaitingCreative[]>(),
    ]);
    const failure = s.error ?? c.error;
    if (failure) setError(friendlyError(failure));
    setRows(s.data ?? []);
    setNames(Object.fromEntries(((p.data ?? []) as Array<{ user_id: string; full_name: string }>).map((x) => [x.user_id, x.full_name])));
    setWaiting(c.data ?? []);
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  async function create(e: FormEvent) {
    e.preventDefault();
    if (!supabase) return;
    setBusy(true);
    setError(null);
    const { data, error: err } = await supabase.rpc('create_shoot', {
      p_title: title.trim(), p_location: place.trim(), p_starts_at: istInputToIso(starts), p_ends_at: istInputToIso(ends),
      p_producer: null, p_creatives: picked,
    });
    setBusy(false);
    if (err) return setError(friendlyError(err));
    navigate(`/shoots/${(data as { id: string }).id}`);
  }

  const shown = rows.filter((r) => !status || r.status === status);
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const timeProblem = starts && ends && istInputToIso(ends) <= istInputToIso(starts) ? 'The end must be after the start.' : null;

  return (
    <div className="stack">
      <div className="row between">
        <h1>Shoots</h1>
        <Link className="button" to="/talent">Talent</Link>
      </div>
      <ErrorNote error={error} />

      <label>Show
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All shoots</option>
          {['planned', 'ready', 'completed', 'cancelled'].map((s) => <option key={s} value={s}>{label(s)}</option>)}
        </select>
      </label>

      {loading ? <p className="muted">Loading…</p> : shown.length === 0 ? (
        <p className="muted">No shoots yet.</p>
      ) : (
        <table>
          <thead><tr><th>Shoot</th><th>Title</th><th>When (India time)</th><th>Where</th><th>Producer</th><th>State</th></tr></thead>
          <tbody>
            {shown.map((s) => (
              <tr key={s.id}>
                <td><Link to={`/shoots/${s.id}`}>{s.human_id}</Link></td>
                <td>{s.title}</td>
                <td>{formatWindow(s.starts_at, s.ends_at)}</td>
                <td>{s.location}</td>
                <td>{names[s.producer_id] ?? '—'}</td>
                <td><span className={`pill sh-${s.status}`}>{label(s.status)}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {canPlan && (
        <form className="card stack" onSubmit={create} aria-label="Plan a shoot">
          <h2>Plan a shoot</h2>
          <div className="row">
            <label>Title<input required value={title} onChange={(e) => setTitle(e.target.value)} /></label>
            <label>Location<input required value={place} onChange={(e) => setPlace(e.target.value)} /></label>
          </div>
          <div className="row">
            <label>Starts (India time)<input type="datetime-local" required value={starts} onChange={(e) => setStarts(e.target.value)} /></label>
            <label>Ends (India time)<input type="datetime-local" required min={starts || undefined} value={ends} onChange={(e) => setEnds(e.target.value)} /></label>
          </div>
          {timeProblem && <p className="warn" role="status">{timeProblem}</p>}
          <fieldset className="stack">
            <legend>Creatives waiting for a shoot <span className="count">{waiting.length}</span></legend>
            {waiting.length === 0 ? <p className="muted">No approved concepts are waiting for a shoot.</p> : (
              <div className="picklist">
                {waiting.map((c) => (
                  <label key={c.id} className="check">
                    <input type="checkbox" checked={picked.includes(c.id)} onChange={() => toggle(c.id)} />
                    {' '}{c.human_id} · {c.brands?.code} · {c.requirements?.title}
                  </label>
                ))}
              </div>
            )}
            <p className="muted">You can also add or remove creatives after the shoot is created. The same creative can only be on one shoot.</p>
          </fieldset>
          <div className="row">
            <button type="submit" disabled={busy || !!timeProblem}>Create shoot ({picked.length} creative{picked.length === 1 ? '' : 's'})</button>
            {starts && <span className="muted">Start {isoToIstInput(istInputToIso(starts)).replace('T', ' ')}</span>}
          </div>
        </form>
      )}
    </div>
  );
}
