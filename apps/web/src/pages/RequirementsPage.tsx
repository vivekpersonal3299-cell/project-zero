import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { useAuth } from '../auth/AuthContext';
import { hasAnyRole, label } from '../lib/access';
import type { Brand, RequirementRow } from '../lib/types';
import { ErrorNote, friendlyError } from '../components/ui';

const STATUSES = ['draft', 'submitted', 'revision_requested', 'approved', 'in_production', 'on_hold', 'fulfilled', 'closed', 'cancelled'];

/** FR-05: requirement list. Row-level security returns only brands this user belongs to. */
export function RequirementsPage() {
  const { access } = useAuth();
  const [rows, setRows] = useState<RequirementRow[]>([]);
  const [brands, setBrands] = useState<Brand[]>([]);
  const [brandFilter, setBrandFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      if (!supabase) return;
      const [r, b] = await Promise.all([
        supabase
          .from('requirements')
          .select('id, human_id, brand_id, title, due_date, priority, status, version, owner_id, requester_id, brands(code)')
          .order('created_at', { ascending: false })
          .returns<RequirementRow[]>(),
        supabase.from('brands').select('id, code, name, status, version').order('code'),
      ]);
      setLoading(false);
      if (r.error) return setError(friendlyError(r.error));
      setRows(r.data ?? []);
      setBrands((b.data as Brand[]) ?? []);
    })();
  }, []);

  const shown = useMemo(
    () => rows.filter((r) => (!brandFilter || r.brand_id === brandFilter) && (!statusFilter || r.status === statusFilter)),
    [rows, brandFilter, statusFilter],
  );
  const canCreate = hasAnyRole(access?.roles ?? [], ['admin', 'ops_manager', 'dept_lead']);

  return (
    <div className="stack">
      <div className="row between">
        <h1>Requirements</h1>
        {canCreate && <Link className="button" to="/requirements/new">New requirement</Link>}
      </div>
      <div className="row">
        <label>
          Brand
          <select value={brandFilter} onChange={(e) => setBrandFilter(e.target.value)}>
            <option value="">All brands</option>
            {brands.map((b) => <option key={b.id} value={b.id}>{b.code}</option>)}
          </select>
        </label>
        <label>
          Status
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="">All statuses</option>
            {STATUSES.map((s) => <option key={s} value={s}>{label(s)}</option>)}
          </select>
        </label>
      </div>
      <ErrorNote error={error} />
      {loading ? (
        <p className="muted">Loading…</p>
      ) : shown.length === 0 ? (
        <p className="muted">No requirements match.</p>
      ) : (
        <table>
          <thead>
            <tr><th>ID</th><th>Brand</th><th>Title</th><th>Status</th><th>Priority</th><th>Due</th></tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.id}>
                <td><Link to={`/requirements/${r.id}`}>{r.human_id}</Link></td>
                <td>{r.brands?.code}</td>
                <td>{r.title}</td>
                <td><span className={`pill req-${r.status}`}>{label(r.status)}</span></td>
                <td>{r.priority === 'urgent' ? <span className="pill urgent">urgent</span> : r.priority}</td>
                <td>{r.due_date ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
