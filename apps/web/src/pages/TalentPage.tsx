import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { useAuth } from '../auth/AuthContext';
import { hasAnyRole, label } from '../lib/access';
import { formatInr, formatWindow, parseAmount } from '../lib/production';
import type { RightsExpiryRow, ShootRow, TalentPrivateRow, TalentRequirementRow, TalentRow } from '../lib/types';
import { ErrorNote, friendlyError } from '../components/ui';

interface ReqOpt { id: string; human_id: string; title: string; brand_id: string; brands: { code: string } | null }
const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);
const EMPTY = { display_name: '', category: '', city: '', languages: '', skills: '', brand_fit: '', portfolio_url: '', contact_phone: '', contact_email: '', rate_amount: '', agreement_ref: '', notes: '' };

/** FR-15 to FR-18: find talent, keep profiles, raise talent needs for a shoot, hold people against them, watch rights expiry. */
export function TalentPage() {
  const { access } = useAuth();
  const roles = access?.roles ?? [];
  const manage = hasAnyRole(roles, ['admin', 'ops_manager', 'talent_manager']);
  const plan = manage || hasAnyRole(roles, ['producer']);

  const [q, setQ] = useState({ text: '', category: '', city: '', language: '', skill: '' });
  const [results, setResults] = useState<TalentRow[]>([]);
  const [priv, setPriv] = useState<Record<string, TalentPrivateRow>>({});
  const [shoots, setShoots] = useState<ShootRow[]>([]);
  const [reqs, setReqs] = useState<ReqOpt[]>([]);
  const [open, setOpen] = useState<TalentRequirementRow[]>([]);
  const [expiring, setExpiring] = useState<RightsExpiryRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<TalentRow | null>(null);
  const [form, setForm] = useState({ ...EMPTY });
  const [need, setNeed] = useState({ shoot: '', requirement: '', role: '', quantity: '1', budget: '', usage: false, territory: '', media: '', months: '' });
  const [pick, setPick] = useState<Record<string, string>>({});

  const search = useCallback(async () => {
    if (!supabase) return;
    const { data, error: err } = await supabase.rpc('search_talents', {
      p_q: q.text.trim() || null, p_category: q.category.trim() || null, p_city: q.city.trim() || null,
      p_language: q.language.trim() || null, p_skill: q.skill.trim() || null,
    });
    if (err) return setError(friendlyError(err));
    setResults((data ?? []) as TalentRow[]);
    if (manage) {
      const p = await supabase.from('talent_private').select('*').returns<TalentPrivateRow[]>();
      setPriv(Object.fromEntries((p.data ?? []).map((x) => [x.talent_id, x])));
    }
  }, [q, manage]);

  const loadSide = useCallback(async () => {
    if (!supabase) return;
    const [s, r, o, x] = await Promise.all([
      supabase.from('shoots').select('*').in('status', ['planned', 'ready']).order('starts_at').returns<ShootRow[]>(),
      supabase.from('requirements').select('id, human_id, title, brand_id, brands(code)').eq('status', 'approved').returns<ReqOpt[]>(),
      supabase.from('talent_requirements').select('*').eq('status', 'open').order('created_at').returns<TalentRequirementRow[]>(),
      manage ? supabase.rpc('expiring_rights', { p_days: null }) : Promise.resolve({ data: [], error: null }),
    ]);
    setShoots(s.data ?? []);
    setReqs(r.data ?? []);
    setOpen(o.data ?? []);
    setExpiring((x.data ?? []) as RightsExpiryRow[]);
  }, [manage]);

  useEffect(() => { search(); loadSide(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function call(fn: string, args: Record<string, unknown>, done: string, after?: () => void) {
    if (!supabase) return;
    setBusy(true); setError(null); setNotice(null);
    const { error: err } = await supabase.rpc(fn, args);
    setBusy(false);
    if (err) return setError(friendlyError(err));
    setNotice(done);
    after?.();
    await Promise.all([search(), loadSide()]);
  }

  function startEdit(t: TalentRow | null) {
    setEditing(t);
    const p = t ? priv[t.id] : undefined;
    setForm(t ? {
      display_name: t.display_name, category: t.category, city: t.city ?? '', languages: t.languages.join(', '), skills: t.skills.join(', '),
      brand_fit: t.brand_fit.join(', '), portfolio_url: t.portfolio_url ?? '', contact_phone: p?.contact_phone ?? '', contact_email: p?.contact_email ?? '',
      rate_amount: p?.rate_amount?.toString() ?? '', agreement_ref: p?.agreement_ref ?? '', notes: p?.notes ?? '',
    } : { ...EMPTY });
  }

  function save(e: FormEvent) {
    e.preventDefault();
    const rate = parseAmount(form.rate_amount);
    call('save_talent', {
      p_id: editing?.id ?? null, p_expected_version: editing?.version ?? null,
      p_data: {
        display_name: form.display_name.trim(), category: form.category.trim(), city: form.city.trim() || null,
        languages: list(form.languages), skills: list(form.skills), brand_fit: list(form.brand_fit), portfolio_url: form.portfolio_url.trim() || null,
        contact_phone: form.contact_phone.trim() || null, contact_email: form.contact_email.trim() || null,
        rate_amount: rate, agreement_ref: form.agreement_ref.trim() || null, notes: form.notes.trim() || null,
      },
    }, editing ? 'Profile updated.' : 'Profile created.', () => startEdit(null));
  }

  function raise(e: FormEvent) {
    e.preventDefault();
    const r = reqs.find((x) => x.id === need.requirement);
    if (!r) return;
    const budget = parseAmount(need.budget);
    call('create_talent_requirement', {
      p_data: {
        brand_id: r.brand_id, requirement_id: r.id, shoot_id: need.shoot, role: need.role.trim(), quantity: Number(need.quantity) || 1,
        budget, usage_required: need.usage, usage_territory: need.usage ? need.territory.trim() || null : null,
        usage_media: need.usage ? list(need.media) : [], usage_months: need.usage && need.months ? Number(need.months) : null,
      },
    }, 'Talent requirement raised.', () => setNeed({ shoot: '', requirement: '', role: '', quantity: '1', budget: '', usage: false, territory: '', media: '', months: '' }));
  }

  const shootOf = (id: string) => shoots.find((s) => s.id === id);

  return (
    <div className="stack">
      <div className="row between"><h1>Talent</h1><Link className="button" to="/shoots">Shoots</Link></div>
      <ErrorNote error={error} />
      {notice && <p role="status" className="notice">{notice}</p>}

      {expiring.length > 0 && (
        <div className="warn" role="status">
          <strong>Usage rights to renew</strong>
          <ul>{expiring.map((x) => <li key={x.rights_id}>{x.talent_name} · {x.brand_code} · {x.territory} — {x.state === 'expired' ? 'expired' : `ends in ${x.days_left} day(s)`} ({x.rights_end})</li>)}</ul>
        </div>
      )}

      <form className="card stack" aria-label="Search talent" onSubmit={(e) => { e.preventDefault(); search(); }}>
        <h2>Find talent</h2>
        <div className="row">
          <label>Name or notes<input value={q.text} onChange={(e) => setQ({ ...q, text: e.target.value })} /></label>
          <label>Category<input value={q.category} onChange={(e) => setQ({ ...q, category: e.target.value })} /></label>
          <label>City<input value={q.city} onChange={(e) => setQ({ ...q, city: e.target.value })} /></label>
          <label>Language<input value={q.language} onChange={(e) => setQ({ ...q, language: e.target.value })} /></label>
          <label>Skill<input value={q.skill} onChange={(e) => setQ({ ...q, skill: e.target.value })} /></label>
        </div>
        <button type="submit">Search</button>
      </form>

      {results.length === 0 ? <p className="muted">No talent found.</p> : (
        <table>
          <thead><tr><th>Talent</th><th>Category</th><th>City</th><th>Languages</th><th>Skills</th>{manage && <th>Rate</th>}<th /></tr></thead>
          <tbody>
            {results.map((t) => (
              <tr key={t.id}>
                <td>{t.human_id} · {t.display_name}</td><td>{t.category}</td><td>{t.city ?? '—'}</td>
                <td>{t.languages.join(', ') || '—'}</td><td>{t.skills.join(', ') || '—'}</td>
                {manage && <td>{formatInr(priv[t.id]?.rate_amount ?? null, priv[t.id]?.rate_currency ?? 'INR')}</td>}
                <td>{manage && <button type="button" className="secondary" onClick={() => startEdit(t)}>Edit</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {manage && (
        <form className="card stack" onSubmit={save} aria-label={editing ? 'Edit talent' : 'Add talent'}>
          <h2>{editing ? `Edit ${editing.display_name}` : 'Add talent'}</h2>
          <p className="muted">Contact, rate and agreement are visible only to the talent team and operations.</p>
          <div className="row">
            <label>Name<input required value={form.display_name} onChange={(e) => setForm({ ...form, display_name: e.target.value })} /></label>
            <label>Category<input required value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} /></label>
            <label>City<input value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} /></label>
          </div>
          <div className="row">
            <label>Languages (comma separated)<input value={form.languages} onChange={(e) => setForm({ ...form, languages: e.target.value })} /></label>
            <label>Skills<input value={form.skills} onChange={(e) => setForm({ ...form, skills: e.target.value })} /></label>
            <label>Brand fit<input value={form.brand_fit} onChange={(e) => setForm({ ...form, brand_fit: e.target.value })} /></label>
          </div>
          <label>Portfolio link<input type="url" value={form.portfolio_url} onChange={(e) => setForm({ ...form, portfolio_url: e.target.value })} /></label>
          <div className="row">
            <label>Phone<input value={form.contact_phone} onChange={(e) => setForm({ ...form, contact_phone: e.target.value })} /></label>
            <label>Email<input type="email" value={form.contact_email} onChange={(e) => setForm({ ...form, contact_email: e.target.value })} /></label>
            <label>Rate (₹)<input inputMode="decimal" value={form.rate_amount} onChange={(e) => setForm({ ...form, rate_amount: e.target.value })} /></label>
            <label>Agreement reference<input value={form.agreement_ref} onChange={(e) => setForm({ ...form, agreement_ref: e.target.value })} /></label>
          </div>
          <label>Notes<textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>
          <div className="row">
            <button type="submit" disabled={busy}>{editing ? 'Save changes' : 'Add talent'}</button>
            {editing && <button type="button" className="secondary" onClick={() => startEdit(null)}>Cancel edit</button>}
          </div>
        </form>
      )}

      {plan && (
        <form className="card stack" onSubmit={raise} aria-label="Raise a talent requirement">
          <h2>Raise a talent requirement</h2>
          <p className="muted">A requirement is tied to a shoot that already includes a creative of that brand.</p>
          <div className="row">
            <label>Shoot
              <select required value={need.shoot} onChange={(e) => setNeed({ ...need, shoot: e.target.value })}>
                <option value="">Choose…</option>
                {shoots.map((s) => <option key={s.id} value={s.id}>{s.human_id} · {s.title} · {formatWindow(s.starts_at, s.ends_at)}</option>)}
              </select>
            </label>
            <label>Brand requirement
              <select required value={need.requirement} onChange={(e) => setNeed({ ...need, requirement: e.target.value })}>
                <option value="">Choose…</option>
                {reqs.map((r) => <option key={r.id} value={r.id}>{r.human_id} · {r.brands?.code} · {r.title}</option>)}
              </select>
            </label>
          </div>
          <div className="row">
            <label>Role<input required value={need.role} onChange={(e) => setNeed({ ...need, role: e.target.value })} placeholder="Lead model" /></label>
            <label>How many<input inputMode="numeric" value={need.quantity} onChange={(e) => setNeed({ ...need, quantity: e.target.value })} /></label>
            <label>Budget (₹)<input inputMode="decimal" value={need.budget} onChange={(e) => setNeed({ ...need, budget: e.target.value })} /></label>
          </div>
          <label className="check"><input type="checkbox" checked={need.usage} onChange={(e) => setNeed({ ...need, usage: e.target.checked })} /> Usage rights are needed before delivery</label>
          {need.usage && (
            <div className="row">
              <label>Territory<input value={need.territory} onChange={(e) => setNeed({ ...need, territory: e.target.value })} placeholder="India" /></label>
              <label>Media (comma separated)<input value={need.media} onChange={(e) => setNeed({ ...need, media: e.target.value })} placeholder="digital, ooh" /></label>
              <label>Months<input inputMode="numeric" value={need.months} onChange={(e) => setNeed({ ...need, months: e.target.value })} /></label>
            </div>
          )}
          <button type="submit" disabled={busy || !need.shoot || !need.requirement || !need.role.trim()}>Raise requirement</button>
        </form>
      )}

      <section className="card stack" aria-label="Open talent requirements">
        <h2>Open talent requirements <span className="count">{open.length}</span></h2>
        {open.length === 0 ? <p className="muted">Nothing is waiting for talent.</p> : (
          <table>
            <thead><tr><th>Need</th><th>Shoot</th><th>Budget</th>{plan && <th>Put someone on hold</th>}</tr></thead>
            <tbody>
              {open.map((r) => (
                <tr key={r.id}>
                  <td>{r.human_id} · {r.role} × {r.quantity}</td>
                  <td>{shootOf(r.shoot_id) ? <Link to={`/shoots/${r.shoot_id}`}>{shootOf(r.shoot_id)!.human_id}</Link> : <Link to={`/shoots/${r.shoot_id}`}>Open</Link>}</td>
                  <td>{formatInr(r.budget)}</td>
                  {plan && (
                    <td>
                      <div className="row">
                        <select aria-label={`Talent for ${r.human_id}`} value={pick[r.id] ?? ''} onChange={(e) => setPick((p) => ({ ...p, [r.id]: e.target.value }))}>
                          <option value="">Choose from search results…</option>
                          {results.map((t) => <option key={t.id} value={t.id}>{t.display_name}</option>)}
                        </select>
                        <button type="button" disabled={busy || !pick[r.id]} onClick={() => call('create_booking_hold', { p_requirement: r.id, p_talent: pick[r.id] }, 'Hold placed. Confirm it from the shoot page.')}>Hold</button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="muted">Confirming, checking in and cancelling happen on the shoot page, where schedule clashes are shown.</p>
        <p className="muted">{label('hold')} means the person is pencilled in; it does not block anyone else.</p>
      </section>
    </div>
  );
}
