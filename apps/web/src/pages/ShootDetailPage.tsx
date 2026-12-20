import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { useAuth } from '../auth/AuthContext';
import { hasAnyRole, label } from '../lib/access';
import {
  EXPENSE_CATEGORIES, bookingActions, captureProblem, emptyCapture, expenseNote, formatInr, formatWindow, needsDecision,
  parseAmount, readyBlockers, toCaptureItem, willHandOver, type CaptureEntry,
} from '../lib/production';
import type {
  BookingRow, ChecklistItemRow, ExpenseRow, ShootConflictRow, ShootCreativeRow, ShootRow, TalentRequirementRow, TalentRow,
} from '../lib/types';
import { ErrorNote, friendlyError } from '../components/ui';

interface CreativeInfo { id: string; human_id: string; brands: { code: string } | null }
interface CallSheet {
  creatives: Array<{ creative: string; brand: string; status: string; angle: string | null; hook: string | null; script: string | null; shot_list: string | null; product: string | null }>;
  other_brand_creatives: number;
  crew: Array<{ name: string; role: string }>;
  talent: Array<{ name: string; role: string; status: string; call_from: string; call_to: string; phone?: string }>;
  checklist: Array<{ item: string; done: boolean; mandatory: boolean }>;
}
interface CostSummary { approved: number; actual: number; variance: number; unresolved: number }
type Call = { fn: string; args: Record<string, unknown> };

/**
 * FR-21 to FR-26 on one page: plan, conflicts, readiness checks, talent, call sheet, capture and completion,
 * and costs. Buttons are hints only; the database refuses anything the person may not do.
 */
export function ShootDetailPage() {
  const { id = '' } = useParams<{ id: string }>();
  const { access } = useAuth();
  const roles = access?.roles ?? [];
  const isOps = hasAnyRole(roles, ['admin', 'ops_manager']);
  const canRun = hasAnyRole(roles, ['admin', 'ops_manager', 'producer', 'dept_lead']);

  const [shoot, setShoot] = useState<ShootRow | null>(null);
  const [creatives, setCreatives] = useState<ShootCreativeRow[]>([]);
  const [creativeInfo, setCreativeInfo] = useState<Record<string, CreativeInfo>>({});
  const [waiting, setWaiting] = useState<CreativeInfo[]>([]);
  const [crew, setCrew] = useState<Array<{ user_id: string; crew_role: string }>>([]);
  const [items, setItems] = useState<ChecklistItemRow[]>([]);
  const [conflicts, setConflicts] = useState<ShootConflictRow[]>([]);
  const [treqs, setTreqs] = useState<TalentRequirementRow[]>([]);
  const [bookings, setBookings] = useState<BookingRow[]>([]);
  const [talents, setTalents] = useState<Record<string, TalentRow>>({});
  const [expenses, setExpenses] = useState<ExpenseRow[]>([]);
  const [summary, setSummary] = useState<CostSummary | null>(null);
  const [sheet, setSheet] = useState<CallSheet | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [staff, setStaff] = useState<Array<{ user_id: string; full_name: string }>>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const [overrideReason, setOverrideReason] = useState('');
  const [cancelReason, setCancelReason] = useState('');
  const [capture, setCapture] = useState<Record<string, CaptureEntry>>({});
  const [notes, setNotes] = useState('');
  const [crewUser, setCrewUser] = useState('');
  const [crewRole, setCrewRole] = useState('');
  const [addCreative, setAddCreative] = useState('');

  const load = useCallback(async () => {
    if (!supabase) return;
    const s = await supabase.from('shoots').select('*').eq('id', id).maybeSingle<ShootRow>();
    if (s.error) return setError(friendlyError(s.error));
    if (!s.data) {
      setLoaded(true);
      return setError('This shoot does not exist, or you do not have access to it.');
    }
    setShoot(s.data);
    const [sc, cw, ck, cf, tq, bk, ex, pr, wt, cs, sm] = await Promise.all([
      supabase.from('shoot_creatives').select('*').eq('shoot_id', id).returns<ShootCreativeRow[]>(),
      supabase.from('shoot_crew').select('user_id, crew_role').eq('shoot_id', id),
      supabase.from('shoot_checklist_items').select('*').eq('shoot_id', id).order('label').returns<ChecklistItemRow[]>(),
      supabase.rpc('shoot_conflicts', { p_shoot: id }),
      supabase.from('talent_requirements').select('*').eq('shoot_id', id).returns<TalentRequirementRow[]>(),
      supabase.from('talent_bookings').select('*').eq('shoot_id', id).order('created_at').returns<BookingRow[]>(),
      supabase.from('shoot_expenses').select('*').eq('shoot_id', id).order('created_at').returns<ExpenseRow[]>(),
      supabase.from('profiles').select('user_id, full_name, status'),
      supabase.from('creatives').select('id, human_id, brands(code)').eq('status', 'talent_shoot').eq('type', 'video').returns<CreativeInfo[]>(),
      supabase.rpc('call_sheet', { p_shoot: id }),
      supabase.rpc('shoot_cost_summary', { p_shoot: id }),
    ]);
    setCreatives(sc.data ?? []);
    setCrew((cw.data ?? []) as Array<{ user_id: string; crew_role: string }>);
    setItems(ck.data ?? []);
    setConflicts((cf.data ?? []) as ShootConflictRow[]);
    setTreqs(tq.data ?? []);
    setBookings(bk.data ?? []);
    setExpenses(ex.data ?? []); // empty for people who may not see costs
    setSummary(sm.error ? null : (sm.data as CostSummary));
    setSheet(cs.error ? null : (cs.data as CallSheet));
    const people = (pr.data ?? []) as Array<{ user_id: string; full_name: string; status: string }>;
    setStaff(people.filter((p) => p.status === 'active')); // only active people can be added to crew

    setNames(Object.fromEntries(people.map((p) => [p.user_id, p.full_name])));
    setWaiting(wt.data ?? []);

    const ids = (sc.data ?? []).map((c) => c.creative_id);
    if (ids.length > 0) {
      const info = await supabase.from('creatives').select('id, human_id, brands(code)').in('id', ids).returns<CreativeInfo[]>();
      setCreativeInfo(Object.fromEntries((info.data ?? []).map((c) => [c.id, c])));
    }
    const tIds = Array.from(new Set((bk.data ?? []).map((b) => b.talent_id)));
    if (tIds.length > 0) {
      const t = await supabase.from('talents').select('*').in('id', tIds).returns<TalentRow[]>();
      setTalents(Object.fromEntries((t.data ?? []).map((x) => [x.id, x])));
    }
    setLoaded(true);
  }, [id]);

  useEffect(() => { load(); }, [load]);

  async function run(label_: string, calls: Call[] | Call, after?: () => void) {
    if (!supabase) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      for (const c of Array.isArray(calls) ? calls : [calls]) {
        const { error: err } = await supabase.rpc(c.fn, c.args);
        if (err) throw err;
      }
      setNotice(label_);
      after?.();
      await load();
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }

  const live = useMemo(() => creatives.filter((c) => c.status !== 'removed'), [creatives]);
  const planned = creatives.filter((c) => c.status === 'planned');
  const blockers = shoot ? readyBlockers(shoot, items, creatives) : [];
  const v = shoot?.version ?? 0;
  const mine = shoot ? (isOps || hasAnyRole(roles, ['producer', 'dept_lead'])) : false;
  const editable = mine && shoot && (shoot.status === 'planned' || shoot.status === 'ready');

  const entryFor = (cid: string): CaptureEntry => capture[cid] ?? emptyCapture();
  const setEntry = (cid: string, patch: Partial<CaptureEntry>) => setCapture((c) => ({ ...c, [cid]: { ...entryFor(cid), ...patch } }));
  const captureProblems = planned.map((c) => captureProblem(entryFor(c.creative_id))).filter(Boolean);
  const handOver = planned.filter((c) => willHandOver(entryFor(c.creative_id))).length;

  function saveCapture() {
    if (!shoot) return;
    return run('Capture saved.', {
      fn: 'record_capture',
      args: { p_shoot: shoot.id, p_expected_version: v, p_items: planned.map((c) => toCaptureItem(c.creative_id, entryFor(c.creative_id))) },
    });
  }

  if (!loaded) return <p className="muted">Loading…</p>;
  if (!shoot) return <div className="stack"><ErrorNote error={error} /><Link to="/shoots">Back to shoots</Link></div>;

  const hardConflicts = conflicts.filter((c) => c.kind !== 'talent');
  const confirmedOf = (tq: TalentRequirementRow) => bookings.filter((b) => b.requirement_id === tq.id && ['confirmed', 'attended'].includes(b.status)).length;

  return (
    <div className="stack">
      <div className="row between">
        <h1>{shoot.human_id} · {shoot.title} <span className={`pill sh-${shoot.status}`}>{label(shoot.status)}</span></h1>
        <Link className="button" to="/shoots">All shoots</Link>
      </div>
      <p className="muted">{formatWindow(shoot.starts_at, shoot.ends_at)} (India time) · {shoot.location} · Producer: {names[shoot.producer_id] ?? '—'}</p>
      <ErrorNote error={error} />
      {notice && <p role="status" className="notice">{notice}</p>}
      {shoot.ready_override_reason && <p className="warn">Marked Ready with an override: {shoot.ready_override_reason}</p>}
      {shoot.status === 'cancelled' && <p className="warn">Cancelled: {shoot.cancel_reason}</p>}

      {conflicts.length > 0 && (
        <div className="warn" role="status">
          <strong>Schedule clashes</strong>
          <ul>{conflicts.map((c, i) => (
            <li key={i}>{label(c.kind)}: {c.detail} — <Link to={`/shoots/${c.other_shoot_id}`}>{c.other_human_id}</Link>, {formatWindow(c.other_starts_at, c.other_ends_at)}</li>
          ))}</ul>
          {hardConflicts.length > 0 && <p className="muted">Clashes are a warning, not a block, so you can still go ahead.</p>}
        </div>
      )}

      <section className="card stack" aria-label="Creatives">
        <h2>Creatives <span className="count">{live.length}</span></h2>
        {live.length === 0 ? <p className="muted">No creatives are linked yet.</p> : (
          <table>
            <thead><tr><th>Creative</th><th>State</th>{shoot.status === 'ready' && <th>Shot</th>}<th>Takes (usable / captured)</th><th>Footage</th></tr></thead>
            <tbody>
              {live.map((c) => {
                const info = creativeInfo[c.creative_id];
                const e = entryFor(c.creative_id);
                const p = shoot.status === 'ready' && c.status === 'planned' ? captureProblem(e) : null;
                return (
                  <tr key={c.id}>
                    <td>{info?.human_id ?? '…'} · {info?.brands?.code}{c.reshoot_of_id && <span className="pill"> reshoot</span>}
                      {editable && shoot.status === 'planned' && c.status === 'planned' && (
                        <> <button type="button" className="link" disabled={busy}
                          onClick={() => run('Creative removed.', { fn: 'unlink_shoot_creative', args: { p_shoot: shoot.id, p_expected_version: v, p_creative: c.creative_id } })}>Remove</button></>
                      )}
                    </td>
                    <td><span className={`pill sc-${c.status}`}>{label(c.status)}</span></td>
                    {shoot.status === 'ready' && (
                      <td>
                        {c.status === 'planned' && canRun ? (
                          <div className="stack">
                            <div className="row">
                              <label>Captured<input inputMode="numeric" value={e.captured} onChange={(ev) => setEntry(c.creative_id, { captured: ev.target.value })} /></label>
                              <label>Usable<input inputMode="numeric" value={e.usable} onChange={(ev) => setEntry(c.creative_id, { usable: ev.target.value })} /></label>
                            </div>
                            <label>Footage link<input type="url" placeholder="https://…" value={e.url} onChange={(ev) => setEntry(c.creative_id, { url: ev.target.value })} /></label>
                            <label>Missing shots<input value={e.missing} onChange={(ev) => setEntry(c.creative_id, { missing: ev.target.value })} /></label>
                            <label>Needs a reshoot because<input value={e.reshoot} onChange={(ev) => setEntry(c.creative_id, { reshoot: ev.target.value })} /></label>
                            {p ? <span className="error" role="alert">{p}</span> : <span className="muted">{willHandOver(e) ? 'Will go to editing' : 'Will stay open'}</span>}
                          </div>
                        ) : '—'}
                      </td>
                    )}
                    <td>{c.usable_takes ?? '—'} / {c.captured_takes ?? '—'}{c.missing_shots && <div className="muted">Missing: {c.missing_shots}</div>}</td>
                    <td>{c.footage_url ? <a href={c.footage_url} target="_blank" rel="noreferrer">Open footage</a> : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {editable && (
          <div className="row">
            <label>Add a creative waiting for a shoot
              <select value={addCreative} onChange={(e) => setAddCreative(e.target.value)}>
                <option value="">Choose…</option>
                {waiting.filter((w) => !live.some((c) => c.creative_id === w.id && c.status === 'planned')).map((w) => <option key={w.id} value={w.id}>{w.human_id} · {w.brands?.code}</option>)}
              </select>
            </label>
            <button type="button" disabled={busy || !addCreative} onClick={() => run('Creative linked.', { fn: 'link_shoot_creative', args: { p_shoot: shoot.id, p_expected_version: v, p_creative: addCreative } }, () => setAddCreative(''))}>Link</button>
          </div>
        )}
      </section>

      <section className="card stack" aria-label="Readiness checklist">
        <h2>Readiness checks</h2>
        <ul className="plain">
          {items.map((i) => (
            <li key={i.id}>
              <label className="check">
                <input type="checkbox" checked={i.done} disabled={busy || !editable}
                  onChange={(e) => run('Check updated.', { fn: 'set_checklist_item', args: { p_shoot: shoot.id, p_code: i.code, p_done: e.target.checked, p_note: null } })} />
                {' '}{i.label}{!i.mandatory && <span className="muted"> (optional)</span>}
              </label>
            </li>
          ))}
        </ul>
        {shoot.status === 'planned' && mine && (
          <>
            {blockers.length > 0 && <div className="warn"><ul>{blockers.map((b) => <li key={b}>{b}</li>)}</ul></div>}
            <div className="row">
              <button type="button" disabled={busy || blockers.length > 0}
                onClick={() => run('Shoot is Ready.', { fn: 'mark_shoot_ready', args: { p_id: shoot.id, p_expected_version: v, p_override_reason: null } })}>
                Mark Ready
              </button>
              {isOps && blockers.length > 0 && (
                <>
                  <label>Override reason<input value={overrideReason} onChange={(e) => setOverrideReason(e.target.value)} /></label>
                  <button type="button" className="secondary" disabled={busy || !overrideReason.trim() || live.length === 0}
                    onClick={() => run('Marked Ready with an override.', { fn: 'mark_shoot_ready', args: { p_id: shoot.id, p_expected_version: v, p_override_reason: overrideReason.trim() } }, () => setOverrideReason(''))}>
                    Override and mark Ready
                  </button>
                </>
              )}
            </div>
          </>
        )}
        {shoot.status === 'ready' && <p className="muted">Changing the plan sends a Ready shoot back to Planned.</p>}
      </section>

      <section className="card stack" aria-label="Crew">
        <h2>Crew <span className="count">{crew.length}</span></h2>
        {crew.length === 0 ? <p className="muted">No crew added yet.</p> : (
          <ul className="plain">{crew.map((c) => (
            <li key={c.user_id}>{names[c.user_id] ?? c.user_id} — {c.crew_role}{' '}
              {editable && <button type="button" className="link" disabled={busy}
                onClick={() => run('Crew removed.', { fn: 'set_shoot_crew', args: { p_shoot: shoot.id, p_expected_version: v, p_user: c.user_id, p_role: null, p_remove: true } })}>Remove</button>}
            </li>))}
          </ul>
        )}
        {editable && (
          <div className="row">
            <label>Person
              <select value={crewUser} onChange={(e) => setCrewUser(e.target.value)}>
                <option value="">Choose…</option>
                {staff.map((p) => <option key={p.user_id} value={p.user_id}>{p.full_name}</option>)}
              </select>
            </label>
            <label>Role<input value={crewRole} onChange={(e) => setCrewRole(e.target.value)} placeholder="Camera, Lights…" /></label>
            <button type="button" disabled={busy || !crewUser || !crewRole.trim()}
              onClick={() => run('Crew saved.', { fn: 'set_shoot_crew', args: { p_shoot: shoot.id, p_expected_version: v, p_user: crewUser, p_role: crewRole.trim(), p_remove: false } }, () => { setCrewUser(''); setCrewRole(''); })}>
              Add
            </button>
          </div>
        )}
      </section>

      <TalentSection shoot={shoot} treqs={treqs} bookings={bookings} talents={talents} confirmedOf={confirmedOf}
        roles={roles} busy={busy} run={run} />

      {sheet && (
        <details className="card" aria-label="Call sheet">
          <summary><strong>Call sheet</strong></summary>
          <div className="stack">
            <p className="muted">Built live from the current plan, so it always matches it.{sheet.other_brand_creatives > 0 && ` ${sheet.other_brand_creatives} creative(s) for other brands are hidden.`}</p>
            {sheet.creatives.map((c) => (
              <div key={c.creative} className="stack">
                <h3>{c.creative} · {c.brand}{c.product ? ` · ${c.product}` : ''}</h3>
                {c.angle && <p>Angle: {c.angle}</p>}
                {c.hook && <p>Hook: {c.hook}</p>}
                {c.script && <p className="pre">{c.script}</p>}
                {c.shot_list && <p className="pre">Shot list: {c.shot_list}</p>}
              </div>
            ))}
            <h3>Crew</h3>
            {sheet.crew.length === 0 ? <p className="muted">None</p> : <ul className="plain">{sheet.crew.map((c, i) => <li key={i}>{c.name} — {c.role}</li>)}</ul>}
            <h3>Talent</h3>
            {sheet.talent.length === 0 ? <p className="muted">None</p> : (
              <ul className="plain">{sheet.talent.map((t, i) => (
                <li key={i}>{t.name} — {t.role} ({label(t.status)}), call {formatWindow(t.call_from, t.call_to)}{t.phone ? ` · ${t.phone}` : ''}</li>
              ))}</ul>
            )}
          </div>
        </details>
      )}

      {shoot.status === 'ready' && canRun && (
        <section className="card stack" aria-label="Capture and complete">
          <h2>Capture and complete</h2>
          <p className="muted">Fill in what was shot for each creative above. Only creatives with usable takes and a footage link are handed to editing; the rest stay open.</p>
          {captureProblems.length > 0 && <p className="warn" role="alert">{captureProblems.length} creative(s) need a fix before you can save.</p>}
          <label>Notes about the shoot<textarea value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
          <div className="row">
            <button type="button" className="secondary" disabled={busy || captureProblems.length > 0 || planned.length === 0} onClick={saveCapture}>Save capture</button>
            <button type="button" disabled={busy || captureProblems.length > 0}
              onClick={async () => {
                if (!supabase) return;
                setBusy(true); setError(null); setNotice(null);
                const saved = await supabase.rpc('record_capture', { p_shoot: shoot.id, p_expected_version: v, p_items: planned.map((c) => toCaptureItem(c.creative_id, entryFor(c.creative_id))) });
                if (saved.error) { setBusy(false); return setError(friendlyError(saved.error)); }
                const done = await supabase.rpc('complete_shoot', { p_id: shoot.id, p_expected_version: v, p_notes: notes.trim() || null });
                setBusy(false);
                if (done.error) return setError(friendlyError(done.error));
                const r = done.data as { captured: number; open: number; reshoot: number };
                setNotice(`Shoot completed: ${r.captured} handed to editing, ${r.open} left open, ${r.reshoot} need a reshoot.`);
                await load();
              }}>
              Complete shoot ({handOver} of {planned.length} go to editing)
            </button>
          </div>
        </section>
      )}

      {shoot.status === 'completed' && (
        <LateFootage creatives={creatives} creativeInfo={creativeInfo} canRun={canRun} busy={busy} run={run} />
      )}

      {(isOps || expenses.length > 0 || summary) && (
        <ExpensesSection shoot={shoot} expenses={expenses} summary={summary} isOps={isOps} busy={busy} run={run} />
      )}

      {mine && shoot.status !== 'completed' && shoot.status !== 'cancelled' && (
        <details className="card">
          <summary>Cancel this shoot</summary>
          <form className="stack" onSubmit={(e: FormEvent) => {
            e.preventDefault();
            run('Shoot cancelled.', { fn: 'cancel_shoot', args: { p_id: shoot.id, p_expected_version: v, p_reason: cancelReason.trim() } });
          }}>
            <p className="muted">Live talent bookings and talent requirements for this shoot are cancelled too, and the creatives are free to be planned again.</p>
            <label>Reason<input required value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} /></label>
            <button type="submit" className="danger" disabled={busy || !cancelReason.trim()}>Cancel shoot</button>
          </form>
        </details>
      )}
    </div>
  );
}

type Runner = (label: string, calls: Call[] | Call, after?: () => void) => Promise<void>;

function TalentSection(props: {
  shoot: ShootRow; treqs: TalentRequirementRow[]; bookings: BookingRow[]; talents: Record<string, TalentRow>;
  confirmedOf: (q: TalentRequirementRow) => number; roles: readonly import('../lib/types').Role[]; busy: boolean; run: Runner;
}) {
  const { shoot, treqs, bookings, talents, confirmedOf, roles, busy, run } = props;
  const [reason, setReason] = useState<Record<string, string>>({});
  const [override, setOverride] = useState<Record<string, string>>({});
  if (treqs.length === 0 && bookings.length === 0) {
    return (
      <section className="card stack" aria-label="Talent"><h2>Talent</h2>
        <p className="muted">No talent is needed for this shoot yet. The talent team raises requirements from the <Link to="/talent">Talent</Link> page.</p>
      </section>
    );
  }
  return (
    <section className="card stack" aria-label="Talent">
      <h2>Talent</h2>
      {treqs.map((q) => (
        <div key={q.id} className="stack">
          <h3>{q.human_id} · {q.role} <span className="count">{confirmedOf(q)} of {q.quantity} confirmed</span> <span className={`pill req-${q.status}`}>{label(q.status)}</span></h3>
          <table>
            <thead><tr><th>Booking</th><th>Talent</th><th>When</th><th>State</th><th>Actions</th></tr></thead>
            <tbody>
              {bookings.filter((b) => b.requirement_id === q.id).map((b) => {
                const actions = bookingActions(b.status, roles);
                return (
                  <tr key={b.id}>
                    <td>{b.human_id}</td>
                    <td>{talents[b.talent_id]?.display_name ?? '…'}</td>
                    <td>{formatWindow(b.starts_at, b.ends_at)}</td>
                    <td><span className={`pill bk-${b.status}`}>{label(b.status)}</span></td>
                    <td>
                      <div className="row">
                        {actions.includes('confirm') && (
                          <>
                            <button type="button" disabled={busy} onClick={() => run('Booking confirmed.', { fn: 'confirm_booking', args: { p_id: b.id, p_expected_version: b.version, p_override_reason: override[b.id]?.trim() || null } })}>Confirm</button>
                            <input aria-label="Override reason" placeholder="Override reason (operations)" value={override[b.id] ?? ''} onChange={(e) => setOverride((o) => ({ ...o, [b.id]: e.target.value }))} />
                          </>
                        )}
                        {actions.includes('attended') && <button type="button" disabled={busy} onClick={() => run('Checked in.', { fn: 'transition', args: { p_entity: 'talent_booking', p_id: b.id, p_to: 'attended', p_expected_version: b.version, p_reason: null } })}>Check in</button>}
                        {(actions.includes('no_show') || actions.includes('cancel')) && (
                          <>
                            <input aria-label="Reason" placeholder="Reason" value={reason[b.id] ?? ''} onChange={(e) => setReason((r) => ({ ...r, [b.id]: e.target.value }))} />
                            {actions.includes('no_show') && <button type="button" className="secondary" disabled={busy || !(reason[b.id] ?? '').trim()} onClick={() => run('Marked as no-show.', { fn: 'transition', args: { p_entity: 'talent_booking', p_id: b.id, p_to: 'no_show', p_expected_version: b.version, p_reason: reason[b.id]!.trim() } })}>No-show</button>}
                            {actions.includes('cancel') && <button type="button" className="secondary" disabled={busy || !(reason[b.id] ?? '').trim()} onClick={() => run('Booking cancelled.', { fn: 'transition', args: { p_entity: 'talent_booking', p_id: b.id, p_to: 'cancelled', p_expected_version: b.version, p_reason: reason[b.id]!.trim() } })}>Cancel</button>}
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ))}
      {shoot.status === 'cancelled' && <p className="muted">This shoot is cancelled, so its bookings were cancelled.</p>}
    </section>
  );
}

function LateFootage(props: {
  creatives: ShootCreativeRow[]; creativeInfo: Record<string, CreativeInfo>; canRun: boolean; busy: boolean; run: Runner;
}) {
  const { creatives, creativeInfo, canRun, busy, run } = props;
  const [form, setForm] = useState<Record<string, { url: string; usable: string }>>({});
  const open = creatives.filter((c) => c.status === 'open' || c.status === 'reshoot');
  if (open.length === 0) return null;
  return (
    <section className="card stack" aria-label="Footage still to come">
      <h2>Footage still to come <span className="count">{open.length}</span></h2>
      <p className="muted">These creatives were not handed to editing. Add usable takes and a footage link when they arrive; a reshoot is planned as a new shoot linking the same creative.</p>
      {open.map((c) => {
        const f = form[c.id] ?? { url: '', usable: '' };
        return (
          <div key={c.id} className="row">
            <strong>{creativeInfo[c.creative_id]?.human_id ?? '…'}</strong> <span className={`pill sc-${c.status}`}>{label(c.status)}</span>
            {c.reshoot_reason && <span className="muted">Reshoot: {c.reshoot_reason}</span>}
            {canRun && c.status === 'open' && (
              <>
                <label>Usable takes<input inputMode="numeric" value={f.usable} onChange={(e) => setForm((x) => ({ ...x, [c.id]: { ...f, usable: e.target.value } }))} /></label>
                <label>Footage link<input type="url" value={f.url} onChange={(e) => setForm((x) => ({ ...x, [c.id]: { ...f, url: e.target.value } }))} /></label>
                <button type="button" disabled={busy || !/^https?:\/\//i.test(f.url.trim()) || !(Number(f.usable) > 0)}
                  onClick={() => run('Footage added and sent to editing.', { fn: 'submit_late_footage', args: { p_shoot_creative: c.id, p_footage_url: f.url.trim(), p_usable_takes: Number(f.usable), p_captured_takes: null, p_assignee: null } })}>
                  Send to editing
                </button>
              </>
            )}
          </div>
        );
      })}
    </section>
  );
}

function ExpensesSection(props: {
  shoot: ShootRow; expenses: ExpenseRow[]; summary: CostSummary | null; isOps: boolean; busy: boolean; run: Runner;
}) {
  const { shoot, expenses, summary, isOps, busy, run } = props;
  const [draft, setDraft] = useState({ category: 'equipment', description: '', approved: '' });
  const [edit, setEdit] = useState<Record<string, { actual: string; link: string; why: string }>>({});
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const approved = parseAmount(draft.approved);
  const closed = shoot.status === 'cancelled';
  return (
    <section className="card stack" aria-label="Expenses">
      <h2>Costs</h2>
      {summary && (
        <p>Approved {formatInr(summary.approved)} · Actual {formatInr(summary.actual)} · Variance {formatInr(summary.variance)}
          {summary.unresolved > 0 && <>{' '}<span className="pill urgent">{summary.unresolved} over-budget line(s) need a decision</span></>}</p>
      )}
      {expenses.length > 0 && (
        <table>
          <thead><tr><th>Line</th><th>Approved</th><th>Actual</th><th>Variance</th><th>State</th><th>Record</th></tr></thead>
          <tbody>
            {expenses.map((x) => {
              const e = edit[x.id] ?? { actual: x.actual_amount?.toString() ?? '', link: x.attachment_url ?? '', why: x.explanation ?? '' };
              const actual = parseAmount(e.actual);
              return (
                <tr key={x.id}>
                  <td>{label(x.category)} · {x.description}</td>
                  <td>{formatInr(x.approved_amount, x.currency)}</td>
                  <td>{formatInr(x.actual_amount, x.currency)}</td>
                  <td>{x.actual_amount === null ? '—' : formatInr(x.variance, x.currency)}</td>
                  <td><span className={`pill ex-${x.status}`}>{expenseNote(x.status)}</span></td>
                  <td>
                    {!closed && (
                      <div className="stack">
                        <div className="row">
                          <label>Actual<input inputMode="decimal" value={e.actual} onChange={(ev) => setEdit((m) => ({ ...m, [x.id]: { ...e, actual: ev.target.value } }))} /></label>
                          <label>Receipt link<input type="url" value={e.link} onChange={(ev) => setEdit((m) => ({ ...m, [x.id]: { ...e, link: ev.target.value } }))} /></label>
                        </div>
                        <label>Why it differs<input value={e.why} onChange={(ev) => setEdit((m) => ({ ...m, [x.id]: { ...e, why: ev.target.value } }))} /></label>
                        <button type="button" className="secondary" disabled={busy || actual === null || Number.isNaN(actual)}
                          onClick={() => run('Expense saved.', { fn: 'record_expense', args: { p_shoot: shoot.id, p_id: x.id, p_data: { actual_amount: actual, attachment_url: e.link.trim() || null, explanation: e.why.trim() || null } } })}>
                          Save
                        </button>
                        {isOps && needsDecision(x.status) && (
                          <div className="row">
                            <input aria-label="Approval reason" placeholder="Reason for approving" value={reasons[x.id] ?? ''} onChange={(ev) => setReasons((r) => ({ ...r, [x.id]: ev.target.value }))} />
                            <button type="button" disabled={busy || !(reasons[x.id] ?? '').trim()}
                              onClick={() => run('Overspend approved.', { fn: 'approve_overspend', args: { p_id: x.id, p_reason: reasons[x.id]!.trim() } })}>
                              Approve overspend
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {isOps && !closed && (
        <form className="row" onSubmit={(ev) => {
          ev.preventDefault();
          run('Expense line added.', { fn: 'record_expense', args: { p_shoot: shoot.id, p_id: null, p_data: { category: draft.category, description: draft.description.trim(), approved_amount: approved } } },
            () => setDraft({ category: draft.category, description: '', approved: '' }));
        }}>
          <label>Category
            <select value={draft.category} onChange={(e) => setDraft({ ...draft, category: e.target.value })}>
              {EXPENSE_CATEGORIES.map((c) => <option key={c} value={c}>{label(c)}</option>)}
            </select>
          </label>
          <label>Description<input required value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} /></label>
          <label>Approved amount (₹)<input required inputMode="decimal" value={draft.approved} onChange={(e) => setDraft({ ...draft, approved: e.target.value })} /></label>
          <button type="submit" disabled={busy || approved === null || Number.isNaN(approved) || !draft.description.trim()}>Add line</button>
        </form>
      )}
    </section>
  );
}
