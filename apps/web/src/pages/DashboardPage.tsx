import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { filtersToJson, overdueLabel, progressPercent, type DashboardData, type TaskFilters } from '../lib/tasks';
import { label } from '../lib/access';
import { ErrorNote, friendlyError } from '../components/ui';
import { Badge, Card, CardContent, CardHeader, CardTitle, Input, Label, Select } from '../components/ui/index';

interface Option { id: string; code: string }
const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

function Stat({ title, value, to }: { title: string; value: number; to?: string }) {
  const body = (
    <Card>
      <CardContent className="flex flex-col gap-1 p-4">
        <span className="muted">{title}</span>
        <span className="text-3xl font-semibold">{value}</span>
      </CardContent>
    </Card>
  );
  return to ? <Link to={to} aria-label={`${title}: ${value}`}>{body}</Link> : body;
}

/** FR-47: workload, blocked work, overdue work, pending approvals, shoots and monthly progress. Totals come from the same rows as the task list. */
export function DashboardPage() {
  const [filters, setFilters] = useState<TaskFilters>({});
  const [brands, setBrands] = useState<Option[]>([]);
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!supabase) return;
    supabase.from('brands').select('id, code').order('code').returns<Option[]>().then((r) => setBrands(r.data ?? []));
  }, []);
  useEffect(() => {
    if (!supabase) return;
    supabase.rpc('dashboard', { p_filters: filtersToJson(filters) }).then((r) => {
      if (r.error) return setError(friendlyError(r.error));
      setError(null);
      setData(r.data as DashboardData);
    });
  }, [filters]);
  const set = (patch: Partial<TaskFilters>) => setFilters((f) => ({ ...f, ...patch }));

  return (
    <div className="flex flex-col gap-4">
      <h1>Dashboard</h1>
      <ErrorNote error={error} />
      <Card>
        <CardContent className="flex flex-wrap items-end gap-3 pt-4">
          <Label>Brand
            <Select value={filters.brand ?? ''} onChange={(e) => set({ brand: e.target.value || undefined })}>
              <option value="">All brands</option>
              {brands.map((b) => <option key={b.id} value={b.id}>{b.code}</option>)}
            </Select>
          </Label>
          <Label>Due from <Input type="date" value={filters.from ?? ''} onChange={(e) => set({ from: e.target.value || undefined })} /></Label>
          <Label>Due to <Input type="date" value={filters.to ?? ''} onChange={(e) => set({ to: e.target.value || undefined })} /></Label>
          {data ? <span className="muted">As of {data.as_of}. Totals use these same filters.</span> : null}
        </CardContent>
      </Card>

      {data ? (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-6">
            <Stat title="Tasks" value={data.totals.tasks} to="/tasks" />
            <Stat title="Open" value={data.totals.open} />
            <Stat title="Overdue" value={data.totals.overdue} />
            <Stat title="Blocked" value={data.totals.blocked} />
            <Stat title="Waiting for approval" value={data.totals.pending_approval} />
            <Stat title="Unassigned" value={data.totals.unassigned} />
          </div>

          <Card>
            <CardHeader><CardTitle>Overdue work</CardTitle></CardHeader>
            <CardContent>
              {data.overdue.length === 0 ? <p className="muted">Nothing is overdue.</p> : (
                <table>
                  <thead><tr><th>Task</th><th>Brand</th><th>Dept</th><th>Owner</th><th>Due</th><th></th></tr></thead>
                  <tbody>
                    {data.overdue.map((t) => (
                      <tr key={t.id}>
                        <td>{t.human_id} · {t.title}</td><td>{t.brand_code}</td><td>{t.dept_code}</td>
                        <td>{t.owner_name ?? <span className="muted">Unassigned</span>}</td>
                        <td>{t.due_date} <Badge>{overdueLabel(t.days_overdue)}</Badge></td>
                        <td><Link to={`/tasks/${t.id}`}>Reassign or reschedule</Link></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>Blocked work</CardTitle></CardHeader>
            <CardContent>
              {data.blocked.length === 0 ? <p className="muted">Nothing is blocked.</p> : (
                <ul>{data.blocked.map((b) => <li key={b.id}><Link to={`/tasks/${b.id}`}>{b.human_id} · {b.title}</Link> ({b.brand_code}) — {b.reason}, until {b.until}</li>)}</ul>
              )}
            </CardContent>
          </Card>

          <div className="grid gap-4 md:grid-cols-2">
            <Card>
              <CardHeader><CardTitle>Workload by person</CardTitle></CardHeader>
              <CardContent>
                {data.workload.length === 0 ? <p className="muted">No assigned open work.</p> : (
                  <table>
                    <thead><tr><th>Person</th><th>Open</th><th>Overdue</th><th>Blocked</th><th>Points</th></tr></thead>
                    <tbody>{data.workload.map((w) => <tr key={w.owner_id}><td>{w.owner_name}</td><td>{w.open}</td><td>{w.overdue}</td><td>{w.blocked}</td><td>{w.points}</td></tr>)}</tbody>
                  </table>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader><CardTitle>Waiting for approval</CardTitle></CardHeader>
              <CardContent>
                <ul>
                  <li>Submitted tasks: {data.pending_approvals.tasks_submitted}</li>
                  <li><Link to="/delivery">Client approvals: {data.pending_approvals.client_approvals}</Link></li>
                  <li><Link to="/requirements">Requirements to review: {data.pending_approvals.requirements}</Link></li>
                </ul>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader><CardTitle>Shoots in this period</CardTitle></CardHeader>
            <CardContent>
              {data.shoots.length === 0 ? <p className="muted">No shoots planned.</p> : (
                <ul>{data.shoots.map((s) => <li key={s.id}><Link to={`/shoots/${s.id}`}>{s.human_id}</Link> · {when(s.starts_at)} · {s.location ?? 'Location to be set'} — {label(s.status)}</li>)}</ul>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>Monthly deliverables</CardTitle></CardHeader>
            <CardContent>
              {data.plan.length === 0 ? <p className="muted">No monthly plan to show.</p> : (
                <table>
                  <thead><tr><th>Brand</th><th>Format</th><th>Planned</th><th>Approved</th><th>Delivered</th><th>Target</th><th>Progress</th></tr></thead>
                  <tbody>
                    {data.plan.map((p) => (
                      <tr key={p.brand_id + p.format}>
                        <td>{p.brand_code}</td><td>{p.format}</td><td>{p.planned}</td><td>{p.approved}</td><td>{p.delivered}</td><td>{p.target}</td>
                        <td><progress max={100} value={progressPercent(p.delivered, p.target)} aria-label={`${p.brand_code} ${p.format} progress`} /> {progressPercent(p.delivered, p.target)}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </CardContent>
          </Card>
        </>
      ) : null}
    </div>
  );
}
