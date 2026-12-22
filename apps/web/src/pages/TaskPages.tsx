import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { useAuth } from '../auth/AuthContext';
import { label } from '../lib/access';
import { boardColumns, filtersToJson, overdueLabel, reassignProblem, type TaskFact, type TaskFilters } from '../lib/tasks';
import { ErrorNote, friendlyError } from '../components/ui';
import { Alert, Badge, Button, Card, CardContent, CardHeader, CardTitle, Input, Label, Select } from '../components/ui/index';

interface Option { id: string; code: string }

const STATUSES = ['not_started', 'ready', 'in_progress', 'submitted', 'revision_requested', 'blocked', 'approved', 'completed', 'cancelled'];
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

function StatusBadge({ t }: { t: TaskFact }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <Badge>{label(t.status)}</Badge>
      {t.is_overdue ? <Badge className="text-[var(--color-danger)]">{overdueLabel(t.days_overdue)}</Badge> : null}
    </span>
  );
}

/** FR-46: list and board, with brand, department, owner and due-date filters plus the personal queue. */
export function TasksPage() {
  const [filters, setFilters] = useState<TaskFilters>({ open: true });
  const [view, setView] = useState<'list' | 'board'>('list');
  const [tasks, setTasks] = useState<TaskFact[]>([]);
  const [brands, setBrands] = useState<Option[]>([]);
  const [depts, setDepts] = useState<Option[]>([]);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<TaskFilters>) => setFilters((f) => ({ ...f, ...patch }));

  useEffect(() => {
    if (!supabase) return;
    supabase.from('brands').select('id, code').order('code').returns<Option[]>().then((r) => setBrands(r.data ?? []));
    supabase.from('departments').select('id, code').order('code').returns<Option[]>().then((r) => setDepts(r.data ?? []));
  }, []);

  useEffect(() => {
    if (!supabase) return;
    supabase.rpc('task_list', { p_filters: filtersToJson(filters) }).then((r) => {
      if (r.error) return setError(friendlyError(r.error));
      setError(null);
      setTasks((r.data as TaskFact[]) ?? []);
    });
  }, [filters]);

  const columns = useMemo(() => boardColumns(tasks), [tasks]);

  return (
    <div className="flex flex-col gap-4">
      <h1>Tasks</h1>
      <ErrorNote error={error} />
      <Card>
        <CardContent className="flex flex-wrap items-end gap-3 pt-4">
          <Label>Brand
            <Select value={filters.brand ?? ''} onChange={(e) => set({ brand: e.target.value || undefined })}>
              <option value="">All brands</option>
              {brands.map((b) => <option key={b.id} value={b.id}>{b.code}</option>)}
            </Select>
          </Label>
          <Label>Department
            <Select value={filters.department ?? ''} onChange={(e) => set({ department: e.target.value || undefined })}>
              <option value="">All departments</option>
              {depts.map((d) => <option key={d.id} value={d.id}>{d.code}</option>)}
            </Select>
          </Label>
          <Label>Due from
            <Input type="date" value={filters.from ?? ''} onChange={(e) => set({ from: e.target.value || undefined })} />
          </Label>
          <Label>Due to
            <Input type="date" value={filters.to ?? ''} onChange={(e) => set({ to: e.target.value || undefined })} />
          </Label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={!!filters.mine} onChange={(e) => set({ mine: e.target.checked })} /> Mine only</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={!!filters.overdue} onChange={(e) => set({ overdue: e.target.checked })} /> Overdue</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={!!filters.blocked} onChange={(e) => set({ blocked: e.target.checked })} /> Blocked</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={!!filters.open} onChange={(e) => set({ open: e.target.checked })} /> Open only</label>
          <div className="ml-auto flex gap-2" role="group" aria-label="View">
            <Button variant={view === 'list' ? 'default' : 'secondary'} size="sm" onClick={() => setView('list')}>List</Button>
            <Button variant={view === 'board' ? 'default' : 'secondary'} size="sm" onClick={() => setView('board')}>Board</Button>
          </div>
        </CardContent>
      </Card>

      <p className="muted">{tasks.length} task{tasks.length === 1 ? '' : 's'}</p>

      {view === 'list' ? (
        tasks.length === 0 ? <p className="muted">No tasks match these filters.</p> : (
          <table>
            <thead><tr><th>ID</th><th>Brand</th><th>Dept</th><th>Task</th><th>Owner</th><th>Status</th><th>Due</th></tr></thead>
            <tbody>
              {tasks.map((t) => (
                <tr key={t.id}>
                  <td>{t.human_id}</td><td>{t.brand_code}</td><td>{t.dept_code}</td>
                  <td><Link to={`/tasks/${t.id}`}>{t.title}</Link></td>
                  <td>{t.owner_name ?? <span className="muted">Unassigned</span>}</td>
                  <td><StatusBadge t={t} /></td>
                  <td>{t.due_date ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )
      ) : (
        <div className="grid gap-3 overflow-x-auto" style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(170px, 1fr))` }}>
          {columns.map((c) => (
            <section key={c.status} aria-label={label(c.status)} className="flex flex-col gap-2">
              <h2>{label(c.status)} <span className="count">{c.tasks.length}</span></h2>
              {c.tasks.map((t) => (
                <Card key={t.id}>
                  <CardContent className="flex flex-col gap-1 p-3">
                    <Link to={`/tasks/${t.id}`}>{t.human_id} · {t.title}</Link>
                    <span className="muted">{t.brand_code} · {t.owner_name ?? 'Unassigned'}</span>
                    <span className="muted">{t.due_date ?? 'No date'} {t.is_overdue ? `· ${overdueLabel(t.days_overdue)}` : ''}</span>
                  </CardContent>
                </Card>
              ))}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

interface History {
  changes: Array<{ at: string; by_name: string | null; old_owner_name: string | null; new_owner_name: string | null; old_due: string | null; new_due: string | null; reason: string }>;
  events: Array<{ at: string; by_name: string | null; action: string; from: string | null; to: string | null; reason: string | null }>;
  dependencies: Array<{ id: string; human_id: string; title: string; status: string }>;
  revisions: Array<{ issues: string[]; at: string }>;
}
interface Member { user_id: string; profiles: { full_name: string } | null }

const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

/** FR-45 and FR-48: one task with every field, its history, and (for leads and operations) reassign / reschedule. */
export function TaskDetailPage() {
  const { id } = useParams();
  const { access } = useAuth();
  const [task, setTask] = useState<TaskFact | null>(null);
  const [history, setHistory] = useState<History | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [owner, setOwner] = useState('');
  const [due, setDue] = useState('');
  const [reason, setReason] = useState('');
  const canChange = (access?.roles ?? []).some((r) => r === 'admin' || r === 'ops_manager' || r === 'dept_lead');

  const load = useCallback(async () => {
    if (!supabase || !id) return;
    const [t, h] = await Promise.all([
      supabase.from('task_facts').select('*').eq('id', id).returns<TaskFact[]>(),
      supabase.rpc('task_history', { p_task: id }),
    ]);
    if (t.error || !t.data?.[0]) return setError(friendlyError(t.error ?? { message: 'Task not found' }));
    setTask(t.data[0]);
    if (!h.error) setHistory(h.data as History);
    const m = await supabase.from('brand_memberships').select('user_id, profiles(full_name)').eq('brand_id', t.data[0].brand_id).returns<Member[]>();
    setMembers(m.data ?? []);
  }, [id]);
  useEffect(() => { load(); }, [load]);

  const problems = task ? reassignProblem({ newOwner: owner, newDue: due, reason }, task, today()) : [];

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!supabase || !task) return;
    setSaved(null);
    if (problems.length) return setError(problems[0]!);
    const r = await supabase.rpc('reassign_task', { p_task: task.id, p_expected_version: task.version, p_new_owner: owner || null, p_new_due: due || null, p_reason: reason });
    if (r.error) return setError(friendlyError(r.error));
    setError(null); setSaved('Saved. The new owner has been told and the change is in the history.');
    setOwner(''); setDue(''); setReason('');
    await load();
  }

  if (!task) return <div><ErrorNote error={error} /><p className="muted">Loading…</p></div>;
  return (
    <div className="flex flex-col gap-4">
      <Link to="/tasks">← Tasks</Link>
      <h1>{task.human_id} · {task.title}</h1>
      <ErrorNote error={error} />
      {saved ? <Alert>{saved}</Alert> : null}
      <Card>
        <CardHeader><CardTitle>Details</CardTitle></CardHeader>
        <CardContent>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-1 md:grid-cols-4">
            <dt>Status</dt><dd><StatusBadge t={task} /></dd>
            <dt>Brand</dt><dd>{task.brand_code}</dd>
            <dt>Department</dt><dd>{task.dept_code}</dd>
            <dt>Owner</dt><dd>{task.owner_name ?? 'Unassigned'}</dd>
            <dt>Priority</dt><dd>{label(task.priority)}</dd>
            <dt>Estimate</dt><dd>{task.estimate_points ?? '—'}</dd>
            <dt>Due</dt><dd>{task.due_date ?? '—'}</dd>
            <dt>Links</dt>
            <dd>
              {task.creative_id ? <Link to={`/work/${task.id}`}>Open the work</Link> : null}
              {task.requirement_id ? <> <Link to={`/requirements/${task.requirement_id}`}>Requirement</Link></> : null}
            </dd>
          </dl>
          {task.is_blocked ? (
            <Alert className="mt-3">Blocked: {task.blocked_reason} (until {task.blocked_until})</Alert>
          ) : null}
        </CardContent>
      </Card>

      {history?.dependencies.length ? (
        <Card>
          <CardHeader><CardTitle>Depends on</CardTitle></CardHeader>
          <CardContent><ul>{history.dependencies.map((d) => <li key={d.id}><Link to={`/tasks/${d.id}`}>{d.human_id} · {d.title}</Link> — {label(d.status)}</li>)}</ul></CardContent>
        </Card>
      ) : null}

      {canChange && task.is_open ? (
        <Card>
          <CardHeader><CardTitle>Reassign or change the date</CardTitle></CardHeader>
          <CardContent>
            <form onSubmit={submit} className="flex flex-col gap-3">
              <Label>New owner
                <Select value={owner} onChange={(e) => setOwner(e.target.value)}>
                  <option value="">Keep {task.owner_name ?? 'unassigned'}</option>
                  {members.filter((m) => m.user_id !== task.owner_id).map((m) => <option key={m.user_id} value={m.user_id}>{m.profiles?.full_name ?? m.user_id}</option>)}
                </Select>
              </Label>
              <Label>New due date
                <Input type="date" value={due} min={today()} onChange={(e) => setDue(e.target.value)} />
              </Label>
              <Label>Reason (kept in the history)
                <Input value={reason} onChange={(e) => setReason(e.target.value)} />
              </Label>
              <div><Button type="submit" disabled={problems.length > 0}>Save change</Button></div>
              {problems.length > 0 && (owner || due || reason) ? <p className="muted">{problems[0]}</p> : null}
            </form>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader><CardTitle>Owner and date changes</CardTitle></CardHeader>
        <CardContent>
          {!history?.changes.length ? <p className="muted">No changes yet.</p> : (
            <ul>
              {history.changes.map((c, i) => (
                <li key={i}>
                  {when(c.at)} · {c.by_name ?? 'System'}:
                  {c.old_owner_name !== c.new_owner_name ? ` owner ${c.old_owner_name ?? 'none'} → ${c.new_owner_name ?? 'none'}` : ''}
                  {c.old_due !== c.new_due ? ` due ${c.old_due ?? 'none'} → ${c.new_due ?? 'none'}` : ''} — “{c.reason}”
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>History</CardTitle></CardHeader>
        <CardContent>
          {!history?.events.length ? <p className="muted">Nothing recorded yet.</p> : (
            <ul>{history.events.map((e, i) => (
              <li key={i}>{when(e.at)} · {e.by_name ?? 'System'} · {e.action}{e.from && e.to ? ` (${label(e.from)} → ${label(e.to)})` : ''}{e.reason ? ` — “${e.reason}”` : ''}</li>
            ))}</ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
