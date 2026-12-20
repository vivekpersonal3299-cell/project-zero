import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { label } from '../lib/access';
import type { ConceptStatus, Format } from '../lib/types';
import { ErrorNote, friendlyError } from '../components/ui';

interface Row {
  key: string;
  creativeId: string;
  creativeHuman: string;
  brandId: string;
  brand: string;
  requirement: string;
  due: string | null;
  format: Format;
  conceptId: string | null;
  conceptHuman: string | null;
  status: ConceptStatus | null;
  angle: string | null;
}

interface ConceptJoin {
  id: string; human_id: string; status: ConceptStatus; creative_id: string; brand_id: string; format: Format; angle: string | null;
  creatives: { human_id: string } | null;
  requirements: { title: string; due_date: string | null } | null;
  brands: { code: string } | null;
}
interface CreativeJoin {
  id: string; human_id: string; type: Format; brand_id: string;
  requirements: { title: string; due_date: string | null } | null;
  brands: { code: string } | null;
}

/** Reviewers first, then work that came back, then drafts, then creatives still waiting for a concept. */
const ORDER: Array<ConceptStatus | 'none'> = ['submitted', 'change_requested', 'rejected', 'draft', 'none'];
const FILTERS: Array<{ value: string; text: string }> = [
  { value: '', text: 'Everything open' },
  { value: 'none', text: 'No concept yet' },
  { value: 'draft', text: 'Draft' },
  { value: 'submitted', text: 'Waiting for review' },
  { value: 'rejected', text: 'Rejected' },
  { value: 'change_requested', text: 'Change requested' },
];

/** FR-10 / FR-11: the ideation worklist. Row-level security limits it to brands and concepts this user may see. */
export function IdeationPage() {
  const [rows, setRows] = useState<Row[]>([]);
  const [brandFilter, setBrandFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      if (!supabase) return;
      const [cs, cr] = await Promise.all([
        supabase
          .from('concepts')
          .select('id, human_id, status, creative_id, brand_id, format, angle, creatives(human_id), requirements(title, due_date), brands(code)')
          .in('status', ['draft', 'submitted', 'rejected', 'change_requested'])
          .returns<ConceptJoin[]>(),
        supabase
          .from('creatives')
          .select('id, human_id, type, brand_id, requirements(title, due_date), brands(code)')
          .eq('status', 'ideation')
          .returns<CreativeJoin[]>(),
      ]);
      const failure = cs.error ?? cr.error;
      if (failure) setError(friendlyError(failure));

      const withConcept = new Set((cs.data ?? []).map((c) => c.creative_id));
      const list: Row[] = (cs.data ?? []).map((c) => ({
        key: c.id, creativeId: c.creative_id, creativeHuman: c.creatives?.human_id ?? '?', brandId: c.brand_id,
        brand: c.brands?.code ?? '?', requirement: c.requirements?.title ?? '', due: c.requirements?.due_date ?? null,
        format: c.format, conceptId: c.id, conceptHuman: c.human_id, status: c.status, angle: c.angle,
      }));
      for (const c of cr.data ?? []) {
        if (withConcept.has(c.id)) continue;
        list.push({
          key: c.id, creativeId: c.id, creativeHuman: c.human_id, brandId: c.brand_id, brand: c.brands?.code ?? '?',
          requirement: c.requirements?.title ?? '', due: c.requirements?.due_date ?? null, format: c.type,
          conceptId: null, conceptHuman: null, status: null, angle: null,
        });
      }
      list.sort((a, b) =>
        ORDER.indexOf(a.status ?? 'none') - ORDER.indexOf(b.status ?? 'none')
        || (a.due ?? '9999').localeCompare(b.due ?? '9999')
        || a.creativeHuman.localeCompare(b.creativeHuman));
      setRows(list);
      setLoading(false);
    })();
  }, []);

  const brands = useMemo(() => [...new Map(rows.map((r) => [r.brandId, r.brand])).entries()], [rows]);
  const shown = rows.filter((r) =>
    (!brandFilter || r.brandId === brandFilter) && (!statusFilter || (r.status ?? 'none') === statusFilter));
  const waiting = rows.filter((r) => r.status === 'submitted').length;

  return (
    <div className="stack">
      <div className="row between">
        <h1>Ideation</h1>
        <Link className="button" to="/library">Concept library</Link>
      </div>
      <ErrorNote error={error} />
      {waiting > 0 && <p className="notice" role="status">{waiting} concept{waiting === 1 ? '' : 's'} waiting for review.</p>}

      <div className="row">
        <label>Brand
          <select value={brandFilter} onChange={(e) => setBrandFilter(e.target.value)}>
            <option value="">All brands</option>
            {brands.map(([id, code]) => <option key={id} value={id}>{code}</option>)}
          </select>
        </label>
        <label>Show
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            {FILTERS.map((f) => <option key={f.value} value={f.value}>{f.text}</option>)}
          </select>
        </label>
      </div>

      {loading ? <p className="muted">Loading…</p> : shown.length === 0 ? (
        <p className="muted">Nothing is waiting in ideation.</p>
      ) : (
        <table>
          <thead>
            <tr><th>Creative</th><th>Brand</th><th>Requirement</th><th>Type</th><th>Concept</th><th>Due</th><th></th></tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.key}>
                <td>{r.creativeHuman}</td>
                <td>{r.brand}</td>
                <td>{r.requirement}</td>
                <td>{r.format}</td>
                <td>
                  {r.status ? <><span className={`pill c-${r.status}`}>{label(r.status)}</span> {r.angle ?? ''}</> : <span className="muted">Not started</span>}
                </td>
                <td>{r.due ?? '—'}</td>
                <td className="actions">
                  <Link to={r.conceptId ? `/concepts/${r.conceptId}` : `/creatives/${r.creativeId}/concept`}>
                    {r.conceptId ? (r.status === 'submitted' ? 'Review' : 'Open') : 'Write concept'}
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
