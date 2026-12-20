import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { monthLabel, monthStart, shiftMonth, todayIST } from '../lib/requirements';
import type { AssetKind, BrandAsset, BrandDetail, Format, PlanRow } from '../lib/types';
import { ErrorNote, friendlyError } from '../components/ui';

const KINDS: AssetKind[] = ['guideline', 'offer', 'product', 'logo', 'reference'];
const KIND_LABEL: Record<AssetKind, string> = { guideline: 'Guidelines', offer: 'Approved offers', product: 'Products', logo: 'Logos', reference: 'Reference links' };

/** FR-03 and FR-04: brand settings, reference assets with effective dates, and the monthly plan. */
export function BrandPage() {
  const { id } = useParams();
  const [brand, setBrand] = useState<BrandDetail | null>(null);
  const [assets, setAssets] = useState<BrandAsset[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!supabase || !id) return;
    const [b, a] = await Promise.all([
      supabase.from('brands').select('id, code, name, status, version, approval_route, default_turnaround_days').eq('id', id).maybeSingle<BrandDetail>(),
      supabase.from('brand_assets').select('id, brand_id, kind, name, description, url, effective_from, effective_to, version')
        .eq('brand_id', id).order('kind').order('name').order('effective_from', { ascending: false }),
    ]);
    if (b.error) return setError(friendlyError(b.error));
    if (!b.data) return setError('Brand not found, or you do not have access to it.');
    setBrand(b.data);
    setAssets((a.data as BrandAsset[]) ?? []);
  }, [id]);

  useEffect(() => { load(); }, [load]);

  if (!brand) return <div className="stack"><ErrorNote error={error} />{!error && <p className="muted">Loading…</p>}</div>;

  return (
    <div className="stack">
      <h1>{brand.code} · {brand.name} <span className={`pill brand-${brand.status}`}>{brand.status}</span></h1>
      <p className="muted"><Link to="/brands">← All brands</Link></p>
      <ErrorNote error={error} />
      <BrandSettings brand={brand} onSaved={load} onError={setError} />
      <PlanSection brandId={brand.id} archived={brand.status === 'archived'} onError={setError} />
      <AssetsSection brand={brand} assets={assets} onChanged={load} onError={setError} />
    </div>
  );
}

function BrandSettings({ brand, onSaved, onError }: { brand: BrandDetail; onSaved: () => void; onError: (e: string | null) => void }) {
  const [route, setRoute] = useState(brand.approval_route);
  const [days, setDays] = useState(brand.default_turnaround_days == null ? '' : String(brand.default_turnaround_days));
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!supabase) return;
    onError(null);
    const { data, error } = await supabase.from('brands')
      .update({ approval_route: route, default_turnaround_days: days === '' ? null : Number(days) })
      .eq('id', brand.id).eq('version', brand.version).select('id');
    if (error) return onError(friendlyError(error));
    if (!data?.length) onError('Someone else changed this brand just now. Refreshed, please try again.');
    onSaved();
  }
  return (
    <form className="card row" onSubmit={save} aria-label="Brand settings">
      <label>Approval route
        <select value={route} onChange={(e) => setRoute(e.target.value as BrandDetail['approval_route'])}>
          <option value="internal">Internal approval only</option>
          <option value="client">Client approves before delivery</option>
        </select>
      </label>
      <label>Default turnaround (days)<input type="number" min={1} value={days} onChange={(e) => setDays(e.target.value)} /></label>
      <button type="submit">Save settings</button>
    </form>
  );
}

function PlanSection({ brandId, archived, onError }: { brandId: string; archived: boolean; onError: (e: string | null) => void }) {
  const [month, setMonth] = useState(monthStart(todayIST()));
  const [progress, setProgress] = useState<PlanRow[]>([]);
  const [plans, setPlans] = useState<Record<Format, { id: string; version: number; planned_qty: number } | undefined>>({ video: undefined, static: undefined });
  const [draft, setDraft] = useState<Record<Format, string>>({ video: '', static: '' });

  const load = useCallback(async () => {
    if (!supabase) return;
    const [p, rows] = await Promise.all([
      supabase.rpc('plan_progress', { p_brand: brandId, p_month: month }),
      supabase.from('deliverable_plans').select('id, format, planned_qty, version').eq('brand_id', brandId).eq('month', month),
    ]);
    if (p.error) return onError(friendlyError(p.error));
    setProgress((p.data as PlanRow[]) ?? []);
    const next: typeof plans = { video: undefined, static: undefined };
    const text: Record<Format, string> = { video: '', static: '' };
    for (const r of (rows.data ?? []) as Array<{ id: string; format: Format; planned_qty: number; version: number }>) {
      next[r.format] = r; text[r.format] = String(r.planned_qty);
    }
    setPlans(next);
    setDraft(text);
  }, [brandId, month, onError]);

  useEffect(() => { load(); }, [load]);

  async function save(format: Format) {
    if (!supabase || draft[format] === '') return;
    onError(null);
    const qty = Number(draft[format]);
    const existing = plans[format];
    const res = existing
      ? await supabase.from('deliverable_plans').update({ planned_qty: qty }).eq('id', existing.id).eq('version', existing.version).select('id')
      : await supabase.from('deliverable_plans').insert({ brand_id: brandId, month, format, planned_qty: qty }).select('id');
    if (res.error) return onError(friendlyError(res.error));
    if (!res.data?.length) onError('Someone else changed this plan just now. Refreshed, please try again.');
    load();
  }

  return (
    <section aria-label="Monthly plan" className="stack">
      <div className="row between">
        <h2>Monthly plan: {monthLabel(month)}</h2>
        <div className="row">
          <button type="button" onClick={() => setMonth(shiftMonth(month, -1))} aria-label="Previous month">‹</button>
          <button type="button" onClick={() => setMonth(shiftMonth(month, 1))} aria-label="Next month">›</button>
        </div>
      </div>
      <table>
        <thead>
          <tr><th>Format</th><th>Planned</th><th>Carried in</th><th>Approved</th><th>Delivered</th><th>Remaining</th><th>Set plan</th></tr>
        </thead>
        <tbody>
          {(['video', 'static'] as const).map((f) => {
            const row = progress.find((p) => p.format === f);
            return (
              <tr key={f}>
                <td>{f}</td>
                <td>{row?.planned ?? 0}</td>
                <td>{row?.carried_in ?? 0}</td>
                <td>{row?.approved ?? 0}</td>
                <td>{row?.delivered ?? 0}</td>
                <td>{row?.remaining ?? 0}</td>
                <td className="actions">
                  {!archived && (
                    <>
                      <input aria-label={`Planned ${f} for ${monthLabel(month)}`} type="number" min={0} value={draft[f]} onChange={(e) => setDraft({ ...draft, [f]: e.target.value })} />
                      <button type="button" onClick={() => save(f)}>Save</button>
                    </>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="muted">Delivered counts each approved creative once. Unfinished work carries into the next month under the current carry-over policy.</p>
    </section>
  );
}

function AssetsSection({ brand, assets, onChanged, onError }: {
  brand: BrandDetail; assets: BrandAsset[]; onChanged: () => void; onError: (e: string | null) => void;
}) {
  const [kind, setKind] = useState<AssetKind>('offer');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [description, setDescription] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const today = todayIST();

  async function add(e: FormEvent) {
    e.preventDefault();
    if (!supabase) return;
    onError(null);
    const { error } = await supabase.from('brand_assets').insert({
      brand_id: brand.id, kind, name: name.trim(), url: url.trim() || null, description: description.trim() || null,
      ...(from ? { effective_from: from } : {}), effective_to: to || null,
    });
    if (error) return onError(error.code === '23505' ? 'An open version with this name already exists. End-date it first.' : friendlyError(error));
    setName(''); setUrl(''); setDescription(''); setFrom(''); setTo('');
    onChanged();
  }

  async function endToday(a: BrandAsset) {
    if (!supabase) return;
    onError(null);
    const { error } = await supabase.from('brand_assets').update({ effective_to: today }).eq('id', a.id);
    if (error) return onError(friendlyError(error));
    onChanged();
  }

  return (
    <section aria-label="Brand assets" className="stack">
      <h2>Guidelines, offers, products and links</h2>
      {brand.status !== 'archived' && (
        <form className="card stack" onSubmit={add} aria-label="Add asset">
          <div className="row">
            <label>Kind
              <select value={kind} onChange={(e) => setKind(e.target.value as AssetKind)}>
                {KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
              </select>
            </label>
            <label>Name<input required value={name} onChange={(e) => setName(e.target.value)} /></label>
            <label>Link (https://…)<input type="url" value={url} onChange={(e) => setUrl(e.target.value)} /></label>
          </div>
          <div className="row">
            <label>Details<input value={description} onChange={(e) => setDescription(e.target.value)} /></label>
            <label>Effective from<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <label>Effective until (optional)<input type="date" min={from || undefined} value={to} onChange={(e) => setTo(e.target.value)} /></label>
            <button type="submit">Add</button>
          </div>
        </form>
      )}
      {KINDS.map((k) => {
        const list = assets.filter((a) => a.kind === k);
        if (list.length === 0) return null;
        return (
          <div key={k}>
            <h3>{KIND_LABEL[k]}</h3>
            <table>
              <thead><tr><th>Name</th><th>Details</th><th>Effective</th><th></th></tr></thead>
              <tbody>
                {list.map((a) => {
                  const ended = a.effective_to !== null && a.effective_to < today;
                  return (
                    <tr key={a.id} className={ended ? 'ended' : undefined}>
                      <td>{a.url ? <a href={a.url} target="_blank" rel="noreferrer noopener">{a.name}</a> : a.name}</td>
                      <td>{a.description ?? ''}</td>
                      <td>{a.effective_from} → {a.effective_to ?? 'open'}{ended && <span className="pill brand-archived">ended</span>}</td>
                      <td className="actions">
                        {a.effective_to === null && brand.status !== 'archived' && <button type="button" onClick={() => endToday(a)}>End today</button>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        );
      })}
    </section>
  );
}
