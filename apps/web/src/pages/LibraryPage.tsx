import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { label } from '../lib/access';
import type { Brand, LibraryRow } from '../lib/types';
import { ErrorNote, friendlyError } from '../components/ui';

const PAGE = 25;

interface Filters {
  brand: string; q: string; angle: string; product: string; format: string; approved: string; tag: string; from: string; to: string;
}
const EMPTY: Filters = { brand: '', q: '', angle: '', product: '', format: '', approved: '', tag: '', from: '', to: '' };

/** FR-09: concept library. The server only returns concepts this user may see (approved vs draft is shown on each row). */
export function LibraryPage() {
  const [filters, setFilters] = useState<Filters>(EMPTY);
  const [brands, setBrands] = useState<Brand[]>([]);
  const [products, setProducts] = useState<Array<{ id: string; name: string }>>([]);
  const [rows, setRows] = useState<LibraryRow[]>([]);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [searched, setSearched] = useState(false);

  const run = useCallback(async (f: Filters, offset: number) => {
    if (!supabase) return;
    setBusy(true);
    setError(null);
    const { data, error: err } = await supabase.rpc('search_concepts', {
      p_brand: f.brand || null,
      p_q: f.q.trim() || null,
      p_angle: f.angle.trim() || null,
      p_product: f.product || null,
      p_format: f.format || null,
      p_approved: f.approved === '' ? null : f.approved === 'yes',
      p_tag: f.tag.trim() || null,
      p_from: f.from || null,
      p_to: f.to || null,
      p_limit: PAGE + 1,
      p_offset: offset,
    });
    setBusy(false);
    if (err) return setError(friendlyError(err));
    const list = (data as LibraryRow[]) ?? [];
    setMore(list.length > PAGE);
    setRows((prev) => (offset === 0 ? list.slice(0, PAGE) : [...prev, ...list.slice(0, PAGE)]));
    setSearched(true);
  }, []);

  useEffect(() => {
    (async () => {
      if (!supabase) return;
      const b = await supabase.from('brands').select('id, code, name, status, version').order('code');
      setBrands((b.data as Brand[]) ?? []);
      run(EMPTY, 0);
    })();
  }, [run]);

  // Product choices follow the chosen brand.
  useEffect(() => {
    (async () => {
      if (!supabase || !filters.brand) return setProducts([]);
      const p = await supabase.from('brand_assets').select('id, name').eq('brand_id', filters.brand).eq('kind', 'product').order('name');
      setProducts((p.data as Array<{ id: string; name: string }>) ?? []);
    })();
  }, [filters.brand]);

  const set = (key: keyof Filters, value: string) => setFilters((f) => ({ ...f, [key]: value, ...(key === 'brand' ? { product: '' } : {}) }));
  const submit = (e: FormEvent) => { e.preventDefault(); run(filters, 0); };
  const clear = () => { setFilters(EMPTY); run(EMPTY, 0); };

  return (
    <div className="stack">
      <h1>Concept library</h1>
      <form className="card stack" onSubmit={submit} aria-label="Search concepts">
        <div className="row">
          <label>Search<input value={filters.q} onChange={(e) => set('q', e.target.value)} placeholder="Hook, script, brief, product…" /></label>
          <label>Brand
            <select value={filters.brand} onChange={(e) => set('brand', e.target.value)}>
              <option value="">All my brands</option>
              {brands.map((b) => <option key={b.id} value={b.id}>{b.code}</option>)}
            </select>
          </label>
          <label>Product
            <select value={filters.product} disabled={!filters.brand} onChange={(e) => set('product', e.target.value)}>
              <option value="">{filters.brand ? 'Any product' : 'Pick a brand first'}</option>
              {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
        </div>
        <div className="row">
          <label>Angle<input value={filters.angle} onChange={(e) => set('angle', e.target.value)} /></label>
          <label>Tag<input value={filters.tag} onChange={(e) => set('tag', e.target.value)} /></label>
          <label>Format
            <select value={filters.format} onChange={(e) => set('format', e.target.value)}>
              <option value="">Any</option><option value="video">Video</option><option value="static">Static</option>
            </select>
          </label>
          <label>Approval
            <select value={filters.approved} onChange={(e) => set('approved', e.target.value)}>
              <option value="">Approved and draft</option><option value="yes">Approved only</option><option value="no">Not approved</option>
            </select>
          </label>
        </div>
        <div className="row">
          <label>From<input type="date" value={filters.from} onChange={(e) => set('from', e.target.value)} /></label>
          <label>To<input type="date" min={filters.from || undefined} value={filters.to} onChange={(e) => set('to', e.target.value)} /></label>
          <button type="submit" disabled={busy}>Search</button>
          <button type="button" onClick={clear} disabled={busy}>Clear</button>
        </div>
        <p className="muted">Date means the approval date for approved concepts, and the date started for the rest.</p>
      </form>

      <ErrorNote error={error} />
      {searched && rows.length === 0 && !busy && <p className="muted">No concepts match.</p>}
      {rows.length > 0 && (
        <table>
          <thead>
            <tr><th>Concept</th><th>Brand</th><th>Creative</th><th>Type</th><th>Angle</th><th>Starts with</th><th>Tags</th><th>State</th><th>Date</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.concept_id}>
                <td><Link to={`/concepts/${r.concept_id}`}>{r.human_id}</Link></td>
                <td>{r.brand_code}</td>
                <td>{r.creative_human_id}</td>
                <td>{r.format}</td>
                <td>{r.angle ?? '—'}{r.product_name ? <span className="muted"> · {r.product_name}</span> : null}</td>
                <td>{r.headline || '—'}</td>
                <td>{r.tags.length ? r.tags.join(', ') : '—'}</td>
                <td><span className={`pill c-${r.status}`}>{r.approved ? 'Approved' : label(r.status)}</span></td>
                <td>{(r.approved_at ?? r.created_at).slice(0, 10)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {more && <div><button type="button" disabled={busy} onClick={() => run(filters, rows.length)}>Show more</button></div>}
    </div>
  );
}
