import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { supabase, transition } from '../lib/supabase';
import { useAuth } from '../auth/AuthContext';
import { approvalHeadsUp, emptyDraft, parseQty, submissionProblems, toPayload, todayIST, type DraftForm } from '../lib/requirements';
import type { Brand, BrandAsset, Profile, RequirementRow } from '../lib/types';
import { ErrorNote, friendlyError } from '../components/ui';

interface Dup { id: string; human_id: string; title: string; status: string; due_date: string | null }
interface Template { id: string; name: string; brand_id: string | null }

/** FR-05: create or edit a draft. Saved atomically by the save_requirement function. */
export function RequirementFormPage() {
  const { id } = useParams();
  const editing = Boolean(id);
  const navigate = useNavigate();
  const { access } = useAuth();
  const [form, setForm] = useState<DraftForm>(() => emptyDraft(access?.user_id ?? ''));
  const [version, setVersion] = useState<number | null>(null);
  const [brands, setBrands] = useState<Brand[]>([]);
  const [people, setPeople] = useState<Pick<Profile, 'user_id' | 'full_name'>[]>([]);
  const [assets, setAssets] = useState<BrandAsset[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [templateId, setTemplateId] = useState('');
  const [dups, setDups] = useState<Dup[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = <K extends keyof DraftForm>(key: K, value: DraftForm[K]) => setForm((f) => ({ ...f, [key]: value }));
  const today = todayIST();

  // Reference lists
  useEffect(() => {
    (async () => {
      if (!supabase) return;
      const [b, p, t] = await Promise.all([
        supabase.from('brands').select('id, code, name, status, version').eq('status', 'active').order('code'),
        supabase.from('profiles').select('user_id, full_name').eq('status', 'active').order('full_name'),
        supabase.from('requirement_templates').select('id, name, brand_id').eq('active', true).order('name'),
      ]);
      setBrands((b.data as Brand[]) ?? []);
      setPeople((p.data as Pick<Profile, 'user_id' | 'full_name'>[]) ?? []);
      setTemplates((t.data as Template[]) ?? []);
    })();
  }, []);

  // Existing draft
  useEffect(() => {
    if (!id || !supabase) return;
    (async () => {
      const [r, l, p] = await Promise.all([
        supabase!.from('requirements').select('*').eq('id', id).single<RequirementRow>(),
        supabase!.from('requirement_lines').select('format, quantity').eq('requirement_id', id),
        supabase!.from('requirement_products').select('asset_id').eq('requirement_id', id),
      ]);
      if (r.error || !r.data) return setError(friendlyError(r.error));
      const d = r.data;
      const lines = { video: '', static: '' };
      for (const line of (l.data ?? []) as Array<{ format: 'video' | 'static'; quantity: number }>) lines[line.format] = String(line.quantity);
      setVersion(d.version);
      setForm({
        brandId: d.brand_id, title: d.title, campaign: d.campaign ?? '', objective: d.objective ?? '', brief: d.brief ?? '',
        dueDate: d.due_date ?? '', priority: d.priority, budget: d.budget == null ? '' : String(d.budget),
        clientApproval: d.client_approval_required, ownerId: d.owner_id ?? '', offerId: d.offer_asset_id ?? '',
        productIds: ((p.data ?? []) as Array<{ asset_id: string }>).map((x) => x.asset_id), lines,
      });
    })();
  }, [id]);

  // Offers and products of the chosen brand that are still valid
  useEffect(() => {
    if (!form.brandId || !supabase) return setAssets([]);
    supabase
      .from('brand_assets')
      .select('id, brand_id, kind, name, description, url, effective_from, effective_to, version')
      .eq('brand_id', form.brandId)
      .in('kind', ['offer', 'product'])
      .or(`effective_to.is.null,effective_to.gte.${today}`)
      .order('name')
      .then(({ data }) => setAssets((data as BrandAsset[]) ?? []));
  }, [form.brandId, today]);

  // Duplicate warning (never blocks)
  useEffect(() => {
    if (!supabase || !form.brandId || !form.title.trim()) return setDups([]);
    const timer = setTimeout(async () => {
      const { data } = await supabase!.rpc('requirement_duplicates', {
        p_brand: form.brandId, p_title: form.title, p_campaign: form.campaign || null,
        p_offer: form.offerId || null, p_exclude: id ?? null,
      });
      setDups((data as Dup[]) ?? []);
    }, 400);
    return () => clearTimeout(timer);
  }, [form.brandId, form.title, form.campaign, form.offerId, id]);

  const offers = assets.filter((a) => a.kind === 'offer');
  const products = assets.filter((a) => a.kind === 'product');
  const brandTemplates = templates.filter((t) => !t.brand_id || t.brand_id === form.brandId);
  const problems = useMemo(() => submissionProblems(form, today), [form, today]);
  const headsUp = useMemo(() => approvalHeadsUp(form), [form]);

  async function save(andSubmit: boolean) {
    if (!supabase) return;
    setError(null);
    if (!form.brandId || !form.title.trim()) return setError('Choose a brand and add a title first.');
    if (andSubmit && problems.length) return setError(problems.join(' '));
    setBusy(true);
    try {
      const { data, error } = await supabase.rpc('save_requirement', {
        p_id: id ?? null, p_expected_version: version, p_data: toPayload(form),
      });
      if (error) throw error;
      const saved = data as { id: string; version: number };
      if (andSubmit) await transition({ entity: 'requirement', id: saved.id, to: 'submitted', expectedVersion: saved.version });
      navigate(`/requirements/${saved.id}`);
    } catch (err) {
      setError(friendlyError(err));
      setBusy(false);
    }
  }

  async function fromTemplate() {
    if (!supabase || !templateId) return;
    if (!form.brandId || !form.dueDate) return setError('Choose a brand and a due date before using a template.');
    setBusy(true);
    setError(null);
    const { data, error } = await supabase.rpc('create_requirement_from_template', {
      p_template: templateId, p_brand: form.brandId, p_title: form.title, p_due_date: form.dueDate,
    });
    setBusy(false);
    if (error) return setError(friendlyError(error));
    navigate(`/requirements/${(data as { id: string }).id}/edit`);
  }

  const toggleProduct = (pid: string) =>
    set('productIds', form.productIds.includes(pid) ? form.productIds.filter((x) => x !== pid) : [...form.productIds, pid]);

  return (
    <form className="stack" onSubmit={(e: FormEvent) => { e.preventDefault(); save(false); }} aria-labelledby="req-title">
      <h1 id="req-title">{editing ? 'Edit requirement' : 'New requirement'}</h1>

      {!editing && (
        <div className="card row">
          <label>
            Start from a template (optional)
            <select value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
              <option value="">—</option>
              {brandTemplates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          <button type="button" disabled={!templateId || busy} onClick={fromTemplate}>Create draft from template</button>
          <span className="muted">Needs a brand and due date below.</span>
        </div>
      )}

      <div className="row">
        <label>
          Brand
          <select required disabled={editing} value={form.brandId} onChange={(e) => { set('brandId', e.target.value); set('offerId', ''); set('productIds', []); }}>
            <option value="">Choose…</option>
            {brands.map((b) => <option key={b.id} value={b.id}>{b.code} — {b.name}</option>)}
          </select>
        </label>
        <label>
          Title
          <input required value={form.title} onChange={(e) => set('title', e.target.value)} />
        </label>
        <label>
          Campaign
          <input value={form.campaign} onChange={(e) => set('campaign', e.target.value)} />
        </label>
      </div>

      {dups.length > 0 && (
        <div className="warn" role="status">
          <strong>Similar open work exists for this brand:</strong>
          <ul>
            {dups.map((d) => (
              <li key={d.id}>
                <Link to={`/requirements/${d.id}`} target="_blank" rel="noreferrer">{d.human_id}</Link> — {d.title} ({d.status.replace(/_/g, ' ')})
              </li>
            ))}
          </ul>
          <span className="muted">You can still save; check it is not a repeat.</span>
        </div>
      )}

      <div className="row">
        <label>
          Objective
          <input value={form.objective} onChange={(e) => set('objective', e.target.value)} />
        </label>
        <label>
          Due date
          <input type="date" min={today} value={form.dueDate} onChange={(e) => set('dueDate', e.target.value)} />
        </label>
        <label>
          Priority
          <select value={form.priority} onChange={(e) => set('priority', e.target.value as DraftForm['priority'])}>
            <option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option><option value="urgent">Urgent</option>
          </select>
        </label>
        <label>
          Accountable owner
          <select value={form.ownerId} onChange={(e) => set('ownerId', e.target.value)}>
            <option value="">Choose…</option>
            {people.map((p) => <option key={p.user_id} value={p.user_id}>{p.full_name}</option>)}
          </select>
        </label>
      </div>

      <label>
        Brief
        <textarea rows={5} value={form.brief} onChange={(e) => set('brief', e.target.value)} />
      </label>

      <fieldset className="roles">
        <legend>Quantity by format</legend>
        <label>Videos<input type="number" min={0} max={500} value={form.lines.video} onChange={(e) => set('lines', { ...form.lines, video: e.target.value })} /></label>
        <label>Static designs<input type="number" min={0} max={500} value={form.lines.static} onChange={(e) => set('lines', { ...form.lines, static: e.target.value })} /></label>
        <span className="muted">Approval creates exactly {parseQty(form.lines.video) + parseQty(form.lines.static)} creative(s).</span>
      </fieldset>

      <div className="row">
        <label>
          Offer
          <select value={form.offerId} disabled={!form.brandId} onChange={(e) => set('offerId', e.target.value)}>
            <option value="">None selected</option>
            {offers.map((o) => <option key={o.id} value={o.id}>{o.name}{o.effective_to ? ` (until ${o.effective_to})` : ''}</option>)}
          </select>
        </label>
        <label>
          Budget (optional, INR)
          <input type="number" min={0} step="0.01" value={form.budget} onChange={(e) => set('budget', e.target.value)} />
        </label>
        <label className="check">
          <input type="checkbox" checked={form.clientApproval} onChange={(e) => set('clientApproval', e.target.checked)} />
          Needs client approval before delivery
        </label>
      </div>

      <fieldset className="roles">
        <legend>Products</legend>
        {!form.brandId && <span className="muted">Choose a brand first.</span>}
        {form.brandId && products.length === 0 && <span className="muted">This brand has no products yet. Add them on the brand page.</span>}
        {products.map((p) => (
          <label key={p.id} className="check">
            <input type="checkbox" checked={form.productIds.includes(p.id)} onChange={() => toggleProduct(p.id)} />
            {p.name}
          </label>
        ))}
      </fieldset>

      {headsUp.length > 0 && <ul className="muted">{headsUp.map((h) => <li key={h}>{h}</li>)}</ul>}
      <ErrorNote error={error} />
      {problems.length > 0 && <p className="muted">To submit: {problems.join(' ')}</p>}

      <div className="row">
        <button type="submit" disabled={busy}>Save draft</button>
        <button type="button" disabled={busy || problems.length > 0} onClick={() => save(true)}>Save and submit</button>
        <Link to={editing ? `/requirements/${id}` : '/requirements'}>Cancel</Link>
      </div>
    </form>
  );
}
