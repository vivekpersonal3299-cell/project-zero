import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { supabase, transition } from '../lib/supabase';
import { useAuth } from '../auth/AuthContext';
import { label, nextSteps } from '../lib/access';
import type { Task, TransitionRule } from '../lib/types';
import { ErrorNote, friendlyError } from '../components/ui';

/** FR-46 (core): personal queue. RLS returns only tasks this user may see. */
export function QueuePage() {
  const { access } = useAuth();
  const [tasks, setTasks] = useState<Task[]>([]);
  const [rules, setRules] = useState<TransitionRule[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!supabase) return;
    setLoading(true);
    const [t, r] = await Promise.all([
      supabase
        .from('tasks')
        .select('id, human_id, title, status, priority, due_date, version, owner_id, reviewer_id, blocked_reason, creative_id, brands(code), departments(code)')
        .not('status', 'in', '(completed,cancelled)')
        .order('due_date', { ascending: true, nullsFirst: false })
        .returns<Task[]>(),
      supabase.from('state_transitions').select('entity, from_state, to_state, allowed_roles, requires_reason').eq('entity', 'task'),
    ]);
    setLoading(false);
    if (t.error) return setError(friendlyError(t.error));
    setTasks(t.data ?? []);
    setRules((r.data as TransitionRule[]) ?? []);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function act(task: Task, rule: TransitionRule) {
    let reason: string | undefined;
    if (rule.requires_reason) {
      reason = window.prompt(`Reason for “${label(rule.to_state)}”`) ?? undefined;
      if (!reason) return;
    }
    try {
      setError(null);
      await transition({ entity: 'task', id: task.id, to: rule.to_state, expectedVersion: task.version, reason });
      await load();
    } catch (err) {
      setError(friendlyError(err));
    }
  }

  const roles = access?.roles ?? [];
  const mine = tasks.filter((t) => t.owner_id === access?.user_id);
  const toReview = tasks.filter((t) => t.reviewer_id === access?.user_id && t.status === 'submitted');
  const others = tasks.filter((t) => !mine.includes(t) && !toReview.includes(t));

  const section = (title: string, list: Task[]) => (
    <section aria-label={title}>
      <h2>
        {title} <span className="count">{list.length}</span>
      </h2>
      {list.length === 0 ? (
        <p className="muted">Nothing here.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>ID</th>
              <th>Brand</th>
              <th>Task</th>
              <th>Status</th>
              <th>Due</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {list.map((t) => (
              <tr key={t.id}>
                <td>{t.human_id}</td>
                <td>{t.brands?.code}</td>
                <td>
                  {t.creative_id && (t.departments?.code === 'EDIT' || t.departments?.code === 'DESIGN') ? <Link to={`/work/${t.id}`}>{t.title}</Link> : t.creative_id && t.departments?.code === 'QC' ? <Link to={`/qc/${t.id}`}>{t.title}</Link> : t.title}
                  {t.priority === 'urgent' && <span className="pill urgent">urgent</span>}
                  {t.blocked_reason && <div className="muted">Blocked: {t.blocked_reason}</div>}
                </td>
                <td>
                  <span className={`pill status-${t.status}`}>{label(t.status)}</span>
                </td>
                <td>{t.due_date ?? '—'}</td>
                <td className="actions">
                  {nextSteps(rules, 'task', t.status, roles).map((rule) => (
                    <button key={rule.to_state} type="button" onClick={() => act(t, rule)}>
                      {label(rule.to_state)}
                    </button>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );

  return (
    <div className="stack">
      <h1>My queue</h1>
      <ErrorNote error={error} />
      {loading ? (
        <p className="muted">Loading…</p>
      ) : (
        <>
          {section('Assigned to me', mine)}
          {section('Waiting for my review', toReview)}
          {others.length > 0 && section('My department', others)}
        </>
      )}
    </div>
  );
}
