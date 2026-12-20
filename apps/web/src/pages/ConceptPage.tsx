import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { supabase, transition } from '../lib/supabase';
import { useAuth } from '../auth/AuthContext';
import { hasAnyRole, label } from '../lib/access';
import {
  ROUTE_DEPARTMENT, ROUTE_LABEL, conceptProblems, draftFromVersion, emptyConceptDraft, offerInEffect, toConceptPayload,
  type ConceptDraft,
} from '../lib/concepts';
import { todayIST } from '../lib/requirements';
import type {
  ConceptLinkRow, ConceptReviewRow, ConceptRow, ConceptVersionRow, Format,
} from '../lib/types';
import { ErrorNote, friendlyError } from '../components/ui';

interface CreativeFull { id: string; human_id: string; type: Format; status: string; brand_id: string; requirement_id: string }
interface ReqInfo {
  id: string; human_id: string; title: string; objective: string | null; brief: string | null;
  due_date: string | null; offer_asset_id: string | null;
}
interface AssetOpt { id: string; kind: 'offer' | 'product'; name: string; effective_from: string; effective_to: string | null }
type Saved = { concept_id: string; version: number; version_no: number; status: string };

/**
 * FR-10 / FR-11 / FR-12: write a concept, submit it, review it, revise it. Reached from the ideation list
 * (by creative, before a concept exists) or from the library (by concept).
 */
export function ConceptPage() {
  const { conceptId, creativeId } = useParams<{ conceptId: string; creativeId: string }>();
  const navigate = useNavigate();
  const { access } = useAuth();
  const roles = access?.roles ?? [];
  const me = access?.user_id ?? '';

  const [creative, setCreative] = useState<CreativeFull | null>(null);
  const [req, setReq] = useState<ReqInfo | null>(null);
  const [concept, setConcept] = useState<ConceptRow | null>(null);
  const [versions, setVersions] = useState<ConceptVersionRow[]>([]);
  const [reviews, setReviews] = useState<ConceptReviewRow[]>([]);
  const [links, setLinks] = useState<ConceptLinkRow[]>([]);
  const [assets, setAssets] = useState<AssetOpt[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState<ConceptDraft>(emptyConceptDraft());
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const today = todayIST();

  const load = useCallback(async () => {
    if (!supabase) return;
    let con: ConceptRow | null = null;
    let crId = creativeId ?? null;
    if (conceptId) {
      const c = await supabase.from('concepts').select('*').eq('id', conceptId).maybeSingle<ConceptRow>();
      if (c.error) return setError(friendlyError(c.error));
      if (!c.data) return setError('This concept does not exist, or you do not have access to it.');
      con = c.data;
      crId = c.data.creative_id;
    }
    if (!crId) return;
    const cr = await supabase.from('creatives').select('id, human_id, type, status, brand_id, requirement_id').eq('id', crId).maybeSingle<CreativeFull>();
    if (cr.error) return setError(friendlyError(cr.error));
    if (!cr.data) return setError('This creative does not exist, or you do not have access to it.');
    if (!con) {
      const c = await supabase.from('concepts').select('*').eq('creative_id', crId).maybeSingle<ConceptRow>();
      con = c.data ?? null;
    }

    const [rq, rp, as, people] = await Promise.all([
      supabase.from('requirements').select('id, human_id, title, objective, brief, due_date, offer_asset_id').eq('id', cr.data.requirement_id).maybeSingle<ReqInfo>(),
      supabase.from('requirement_products').select('asset_id').eq('requirement_id', cr.data.requirement_id),
      supabase.from('brand_assets').select('id, kind, name, effective_from, effective_to')
        .eq('brand_id', cr.data.brand_id).in('kind', ['offer', 'product']).order('name'),
      supabase.from('profiles').select('user_id, full_name'),
    ]);
    setCreative(cr.data);
    setReq(rq.data ?? null);
    setAssets((as.data as AssetOpt[]) ?? []);
    setNames(Object.fromEntries(((people.data ?? []) as Array<{ user_id: string; full_name: string }>).map((p) => [p.user_id, p.full_name])));

    let latest: ConceptVersionRow | null = null;
    if (con) {
      const [v, r, l] = await Promise.all([
        supabase.from('concept_versions').select('*').eq('concept_id', con.id).order('version_no', { ascending: false }),
        supabase.from('concept_reviews').select('*').eq('concept_id', con.id).order('decided_at', { ascending: false }),
        supabase.from('concept_links').select('*').eq('concept_id', con.id).order('created_at'),
      ]);
      setVersions((v.data as ConceptVersionRow[]) ?? []);
      setReviews((r.data as ConceptReviewRow[]) ?? []);
      setLinks((l.data as ConceptLinkRow[]) ?? []);
      latest = ((v.data as ConceptVersionRow[]) ?? [])[0] ?? null;
      setDraft(draftFromVersion(con, latest));
    } else {
      setVersions([]); setReviews([]); setLinks([]);
      const productIds = ((rp.data ?? []) as Array<{ asset_id: string }>).map((p) => p.asset_id);
      setDraft({ ...emptyConceptDraft(), offerId: rq.data?.offer_asset_id ?? '', productId: productIds.length === 1 ? productIds[0]! : '' });
    }
    setConcept(con);
    setLoaded(true);
  }, [conceptId, creativeId]);

  useEffect(() => { load(); }, [load]);

  const latest = versions[0] ?? null;
  const canWrite = hasAnyRole(roles, ['admin', 'ops_manager', 'ideation', 'dept_lead']);
  const canReview = hasAnyRole(roles, ['admin', 'ops_manager', 'dept_lead']);
  const isAuthorOrLead = !concept || concept.created_by === me || canReview;
  const editable = canWrite && isAuthorOrLead && (!concept || concept.status === 'draft');
  const offers = assets.filter((a) => a.kind === 'offer');
  const products = assets.filter((a) => a.kind === 'product');
  const selectedOffer = offers.find((o) => o.id === draft.offerId);
  const offerOk = selectedOffer ? offerInEffect(selectedOffer, today) : false;
  const versionNo = latest?.version_no ?? 1;
  const problems = useMemo(
    () => (creative ? conceptProblems(draft, creative.type, versionNo, offerOk) : []),
    [draft, creative, versionNo, offerOk],
  );
  const who = (id: string | null) => (id ? names[id] ?? 'Unknown' : '—');
  const assetName = (id: string | null) => assets.find((a) => a.id === id)?.name ?? '—';
  const set = <K extends keyof ConceptDraft>(key: K, value: ConceptDraft[K]) => setDraft((d) => ({ ...d, [key]: value }));

  async function save(): Promise<Saved | null> {
    if (!supabase || !creative) return null;
    const { data, error: err } = await supabase.rpc('save_concept', {
      p_creative: creative.id,
      p_expected_version: concept?.version ?? null,
      p_data: toConceptPayload(draft, creative.type, versionNo, !concept),
    });
    if (err) { setError(friendlyError(err)); return null; }
    return data as Saved;
  }

  async function run(work: () => Promise<string | void>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const msg = await work();
      if (msg) setNotice(msg);
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  const afterWrite = async (saved: Saved) => {
    if (!conceptId) navigate(`/concepts/${saved.concept_id}`, { replace: true });
    else await load();
  };

  const onSave = (e: FormEvent) => {
    e.preventDefault();
    run(async () => {
      const saved = await save();
      if (!saved) return;
      await afterWrite(saved);
      return 'Draft saved.';
    });
  };

  const onSubmit = () => run(async () => {
    const saved = await save();
    if (!saved) return;
    await transition({ entity: 'concept', id: saved.concept_id, to: 'submitted', expectedVersion: saved.version });
    await afterWrite(saved);
    return 'Submitted for review. This version is now locked.';
  });

  const onRevise = () => run(async () => {
    if (!supabase || !concept) return;
    const { error: err } = await supabase.rpc('revise_concept', { p_concept: concept.id, p_expected_version: concept.version });
    if (err) throw err;
    await load();
    return 'A new version has been started. The earlier versions are kept as they were.';
  });

  if (!loaded || !creative) {
    return <div className="stack"><ErrorNote error={error} />{!error && <p className="muted">Loading…</p>}</div>;
  }

  const rejection = concept?.status === 'rejected' ? reviews.find((r) => r.decision === 'rejected') : undefined;
  const sentBack = concept?.status === 'change_requested' ? reviews.find((r) => r.invalidated_at) : undefined;
  const approvedReview = concept?.status === 'approved' ? reviews.find((r) => r.decision === 'approved' && !r.invalidated_at) : undefined;
  const approvedVersion = concept?.approved_version_id ? versions.find((v) => v.id === concept.approved_version_id) : undefined;
  const shown = concept?.status === 'approved' && approvedVersion ? approvedVersion : latest;

  return (
    <div className="stack">
      <div className="row between">
        <h1>{concept ? concept.human_id : 'New concept'} · {creative.human_id}</h1>
        {concept && <span className={`pill c-${concept.status}`}>{label(concept.status)}</span>}
      </div>
      <p className="muted">
        <Link to="/ideation">← Ideation</Link> · <Link to="/library">Library</Link>
        {req && <> · <Link to={`/requirements/${req.id}`}>{req.human_id}</Link></>} · {creative.type}
      </p>
      <ErrorNote error={error} />
      {notice && <p className="notice" role="status">{notice}</p>}

      {rejection && (
        <div className="warn" role="status"><strong>Rejected by {who(rejection.decided_by)}:</strong> {rejection.feedback}</div>
      )}
      {concept?.status === 'change_requested' && (
        <div className="warn" role="status">
          <strong>Sent back for changes.</strong>{' '}
          {sentBack?.invalidated_reason ?? 'Something this concept relies on changed (for example its offer), so it needs a new version.'}
        </div>
      )}
      {approvedReview && (
        <p className="notice" role="status">
          Version {approvedVersion?.version_no} approved by {who(approvedReview.decided_by)} on {approvedReview.decided_at.slice(0, 10)}.
          {approvedReview.route && <> Sent to <strong>{ROUTE_DEPARTMENT[approvedReview.route]}</strong>.</>}
        </p>
      )}

      {req && (
        <section className="card stack" aria-label="Requirement">
          <h2>{req.title}</h2>
          <dl className="facts">
            <dt>Objective</dt><dd>{req.objective ?? '—'}</dd>
            <dt>Due</dt><dd>{req.due_date ?? '—'}</dd>
            <dt>Offer on the requirement</dt><dd>{assetName(req.offer_asset_id)}</dd>
          </dl>
          <div><strong>Brief</strong><p className="pre">{req.brief ?? '—'}</p></div>
        </section>
      )}

      {editable ? (
        <form className="card stack" onSubmit={onSave} aria-label="Concept">
          <h2>{concept ? `Draft · version ${versionNo}` : 'Start the concept'}</h2>
          <div className="row">
            <label>Angle<input value={draft.angle} onChange={(e) => set('angle', e.target.value)} placeholder="e.g. Gifting for her" /></label>
            <label>Tags (comma separated)<input value={draft.tags} onChange={(e) => set('tags', e.target.value)} /></label>
            <label>Product
              <select value={draft.productId} onChange={(e) => set('productId', e.target.value)}>
                <option value="">None selected</option>
                {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
          </div>

          {creative.type === 'video' ? (
            <>
              <label>Hook<input value={draft.hook} onChange={(e) => set('hook', e.target.value)} /></label>
              <label>Script<textarea rows={6} value={draft.script} onChange={(e) => set('script', e.target.value)} /></label>
              <label>Storyboard (optional)<textarea rows={3} value={draft.storyboard} onChange={(e) => set('storyboard', e.target.value)} /></label>
              <label>Production
                <select value={draft.route} onChange={(e) => set('route', e.target.value as ConceptDraft['route'])}>
                  <option value="">Choose…</option>
                  <option value="shoot">{ROUTE_LABEL.shoot}</option>
                  <option value="existing_footage">{ROUTE_LABEL.existing_footage}</option>
                </select>
              </label>
            </>
          ) : (
            <label>Static design brief<textarea rows={6} value={draft.staticBrief} onChange={(e) => set('staticBrief', e.target.value)} /></label>
          )}

          <fieldset className="stack">
            <legend>Verification</legend>
            <label>Offer
              <select value={draft.offerId} onChange={(e) => set('offerId', e.target.value)}>
                <option value="">None selected</option>
                {offers.map((o) => (
                  <option key={o.id} value={o.id}>{o.name}{offerInEffect(o, today) ? '' : ' (not in effect today)'}</option>
                ))}
              </select>
            </label>
            <label className="check">
              <input type="checkbox" checked={draft.sourceVerified} onChange={(e) => set('sourceVerified', e.target.checked)} />
              {' '}I have checked the offer and the source of every claim in this concept
            </label>
            <label>Source note (optional)<input value={draft.sourceNote} onChange={(e) => set('sourceNote', e.target.value)} placeholder="Where the claims come from" /></label>
          </fieldset>

          {versionNo > 1 && (
            <label>What changed from the previous version (required)
              <input value={draft.changeNote} onChange={(e) => set('changeNote', e.target.value)} />
            </label>
          )}

          {problems.length > 0 && (
            <div className="muted" aria-live="polite">To submit: {problems.join(' ')}</div>
          )}
          <div className="row">
            <button type="submit" disabled={busy}>Save draft</button>
            <button type="button" disabled={busy || problems.length > 0} onClick={onSubmit}>Submit for review</button>
          </div>
        </form>
      ) : (
        <>
          {concept && (
            <section className="card stack" aria-label="Concept">
              <h2>Version {shown?.version_no}{concept.status === 'approved' ? ' (approved)' : ''}</h2>
              <dl className="facts">
                <dt>Angle</dt><dd>{concept.angle ?? '—'}</dd>
                <dt>Tags</dt><dd>{concept.tags.length ? concept.tags.join(', ') : '—'}</dd>
                <dt>Product</dt><dd>{assetName(concept.product_asset_id)}</dd>
              </dl>
              {shown && <VersionView v={shown} format={concept.format} assetName={assetName} who={who} />}
            </section>
          )}
          {concept?.status === 'submitted' && !canReview && <p className="muted">This concept is waiting for review. It cannot be edited while it is being reviewed.</p>}
          {!concept && !canWrite && <p className="muted">Only ideation staff and operations can write concepts.</p>}
        </>
      )}

      {concept && ['rejected', 'change_requested'].includes(concept.status) && canWrite && isAuthorOrLead && (
        <div className="card stack">
          <p>Start a new version to address this. The version you see now stays on record.</p>
          <div><button type="button" disabled={busy} onClick={onRevise}>Start a revision</button></div>
        </div>
      )}

      {concept?.status === 'submitted' && canReview && latest && (
        <ReviewPanel
          concept={concept}
          mine={concept.created_by === me || latest.created_by === me}
          busy={busy}
          onDecide={(decision, feedback) => run(async () => {
            if (!supabase) return;
            const { data, error: err } = await supabase.rpc('review_concept', {
              p_id: concept.id, p_expected_version: concept.version, p_decision: decision, p_feedback: feedback || null,
            });
            if (err) throw err;
            await load();
            const res = data as { route?: keyof typeof ROUTE_DEPARTMENT };
            return decision === 'approved'
              ? `Approved. One task was created for ${res.route ? ROUTE_DEPARTMENT[res.route] : 'the next team'}.`
              : 'Rejected. The author has your feedback and the concept stays in ideation.';
          })}
        />
      )}

      {concept?.status === 'approved' && canReview && (
        <WithdrawPanel busy={busy} onWithdraw={(reason) => run(async () => {
          if (!supabase) return;
          const { error: err } = await supabase.rpc('withdraw_concept_approval', {
            p_id: concept.id, p_expected_version: concept.version, p_reason: reason,
          });
          if (err) throw err;
          await load();
          return 'Approval withdrawn. Unstarted downstream work was cancelled and a revision task was opened.';
        })} />
      )}

      {concept && (
        <LinksSection
          concept={concept} links={links} canWrite={canWrite} canReview={canReview} me={me} who={who}
          onError={setError} onChanged={load}
        />
      )}

      {versions.length > 0 && (
        <section className="versions" aria-label="Version history">
          <h2>Versions <span className="count">{versions.length}</span></h2>
          {versions.map((v) => {
            const review = reviews.find((r) => r.version_id === v.id);
            return (
              <details key={v.id} open={v.id === latest?.id && !editable}>
                <summary>
                  <strong>Version {v.version_no}</strong> · {who(v.created_by)} · {(v.submitted_at ?? v.created_at).slice(0, 10)}
                  {' '}
                  {v.id === concept?.approved_version_id && concept.status === 'approved' && <span className="pill c-approved">Approved</span>}
                  {review?.decision === 'rejected' && <span className="pill c-rejected">Rejected</span>}
                  {!v.submitted_at && <span className="pill c-draft">Draft</span>}
                  {review?.invalidated_at && <span className="pill c-change_requested">Approval withdrawn</span>}
                </summary>
                {concept && <VersionView v={v} format={concept.format} assetName={assetName} who={who} />}
                {review?.feedback && <p><strong>Feedback:</strong> {review.feedback}</p>}
                {review?.invalidated_reason && <p><strong>Withdrawn:</strong> {review.invalidated_reason}</p>}
              </details>
            );
          })}
        </section>
      )}
    </div>
  );
}

function VersionView({ v, format, assetName, who }: {
  v: ConceptVersionRow; format: Format; assetName: (id: string | null) => string; who: (id: string | null) => string;
}) {
  return (
    <dl className="facts">
      {format === 'video' ? (
        <>
          <dt>Hook</dt><dd>{v.hook ?? '—'}</dd>
          <dt>Script</dt><dd className="pre">{v.script ?? '—'}</dd>
          <dt>Storyboard</dt><dd className="pre">{v.storyboard ?? '—'}</dd>
        </>
      ) : (
        <><dt>Static brief</dt><dd className="pre">{v.static_brief ?? '—'}</dd></>
      )}
      <dt>Production</dt><dd>{v.production_route ? ROUTE_LABEL[v.production_route] : '—'}</dd>
      <dt>Offer</dt><dd>{assetName(v.offer_asset_id)}</dd>
      <dt>Source check</dt>
      <dd>{v.source_verified ? `Verified by ${who(v.source_verified_by)}${v.source_note ? ` · ${v.source_note}` : ''}` : 'Not verified'}</dd>
      {v.change_note && <><dt>What changed</dt><dd>{v.change_note}</dd></>}
    </dl>
  );
}

function ReviewPanel({ concept, mine, busy, onDecide }: {
  concept: ConceptRow; mine: boolean; busy: boolean; onDecide: (decision: 'approved' | 'rejected', feedback: string) => void;
}) {
  const [feedback, setFeedback] = useState('');
  return (
    <section className="card stack" aria-label="Review">
      <h2>Review {concept.human_id}</h2>
      {mine && <p className="muted">You wrote this concept, so someone else needs to review it.</p>}
      <label>Feedback (required to reject)
        <textarea rows={3} value={feedback} onChange={(e) => setFeedback(e.target.value)} />
      </label>
      <div className="row">
        <button type="button" disabled={busy || mine} onClick={() => onDecide('approved', feedback.trim())}>Approve</button>
        <button type="button" disabled={busy || !feedback.trim()} onClick={() => onDecide('rejected', feedback.trim())}>Reject</button>
      </div>
      <p className="muted">Approving locks this version and creates one task for the team that does the next step.</p>
    </section>
  );
}

function WithdrawPanel({ busy, onWithdraw }: { busy: boolean; onWithdraw: (reason: string) => void }) {
  const [reason, setReason] = useState('');
  return (
    <details className="card">
      <summary>Withdraw this approval</summary>
      <div className="stack">
        <p className="muted">Use this when something the concept relies on has changed. Work that has not started is cancelled; work already under way is left for people to decide.</p>
        <label>Reason (required)<input value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        <div><button type="button" disabled={busy || !reason.trim()} onClick={() => onWithdraw(reason.trim())}>Withdraw approval</button></div>
      </div>
    </details>
  );
}

function LinksSection({ concept, links, canWrite, canReview, me, who, onError, onChanged }: {
  concept: ConceptRow; links: ConceptLinkRow[]; canWrite: boolean; canReview: boolean; me: string;
  who: (id: string | null) => string; onError: (e: string | null) => void; onChanged: () => void;
}) {
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');

  async function add(e: FormEvent) {
    e.preventDefault();
    if (!supabase) return;
    onError(null);
    const { error } = await supabase.from('concept_links').insert({ concept_id: concept.id, url: url.trim(), label: name.trim() || null });
    if (error) return onError(error.message.includes('url_check') ? 'Links must start with http:// or https://.' : friendlyError(error));
    setUrl(''); setName('');
    onChanged();
  }
  async function approve(id: string, approved: boolean) {
    if (!supabase) return;
    onError(null);
    const { error } = await supabase.from('concept_links').update({ approved }).eq('id', id);
    if (error) return onError(friendlyError(error));
    onChanged();
  }
  async function remove(id: string) {
    if (!supabase) return;
    onError(null);
    const { error } = await supabase.from('concept_links').delete().eq('id', id);
    if (error) return onError(friendlyError(error));
    onChanged();
  }

  if (links.length === 0 && !(canWrite && concept.status !== 'cancelled')) return null;
  return (
    <section className="stack" aria-label="Reference links">
      <h2>Reference links <span className="count">{links.length}</span></h2>
      {links.length > 0 && (
        <table>
          <thead><tr><th>Link</th><th>Added by</th><th>Status</th><th></th></tr></thead>
          <tbody>
            {links.map((l) => (
              <tr key={l.id}>
                <td><a href={l.url} target="_blank" rel="noreferrer noopener">{l.label || l.url}</a></td>
                <td>{who(l.added_by)}</td>
                <td>{l.approved ? <span className="pill c-approved">Approved by {who(l.approved_by)}</span> : <span className="pill c-draft">Not approved</span>}</td>
                <td className="actions">
                  {canReview && <button type="button" onClick={() => approve(l.id, !l.approved)}>{l.approved ? 'Unapprove' : 'Approve'}</button>}
                  {(canReview || (l.added_by === me && !l.approved)) && <button type="button" onClick={() => remove(l.id)}>Remove</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {canWrite && concept.status !== 'cancelled' && (
        <form className="row" onSubmit={add} aria-label="Add reference link">
          <label>Link (https://…)<input type="url" required value={url} onChange={(e) => setUrl(e.target.value)} /></label>
          <label>Label<input value={name} onChange={(e) => setName(e.target.value)} /></label>
          <button type="submit">Add link</button>
        </form>
      )}
    </section>
  );
}
