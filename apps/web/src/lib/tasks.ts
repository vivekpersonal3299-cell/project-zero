/** Pure helpers for the task list, board, dashboard and reassignment screens (Phase 7). The database re-checks every rule. */

export interface TaskFact {
  id: string; human_id: string; title: string; status: string; priority: string; due_date: string | null; version: number;
  brand_id: string; brand_code: string | null; department_id: string; dept_code: string | null;
  owner_id: string | null; owner_name: string | null; reviewer_id: string | null;
  requirement_id: string | null; creative_id: string | null; estimate_points: number | null;
  blocked_reason: string | null; blocked_owner_id: string | null; blocked_until: string | null;
  is_open: boolean; is_overdue: boolean; days_overdue: number | null; is_blocked: boolean; pending_approval: boolean;
}

export interface TaskFilters {
  brand?: string; department?: string; owner?: string; from?: string; to?: string; status?: string[];
  mine?: boolean; overdue?: boolean; blocked?: boolean; open?: boolean;
}

/** Drops empty values so the database sees only the filters that are really set. */
export function filtersToJson(f: TaskFilters): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(f)) {
    if (v === undefined || v === null || v === '' || v === false) continue;
    if (Array.isArray(v) && v.length === 0) continue;
    out[k] = v;
  }
  return out;
}

export const BOARD_COLUMNS = ['not_started', 'ready', 'in_progress', 'submitted', 'revision_requested', 'blocked', 'approved', 'completed'] as const;

export function boardColumns(tasks: TaskFact[]): Array<{ status: string; tasks: TaskFact[] }> {
  return BOARD_COLUMNS.map((status) => ({ status, tasks: tasks.filter((t) => t.status === status) }));
}

export interface ChangeInput { newOwner: string; newDue: string; reason: string }

/** Why the change cannot be sent yet; empty when it can. Mirrors reassign_task(). */
export function reassignProblem(input: ChangeInput, current: { owner_id: string | null; due_date: string | null }, today: string): string[] {
  const out: string[] = [];
  const owner = input.newOwner || null;
  const due = input.newDue || null;
  if (!owner && !due) out.push('Choose a new owner or a new due date.');
  if (owner === current.owner_id && (!due || due === current.due_date)) out.push('Nothing would change.');
  if (due && due < today) out.push('The new due date cannot be in the past.');
  if (!input.reason.trim()) out.push('Give a reason for the change.');
  return out;
}

export interface DashboardData {
  filters: TaskFilters; as_of: string;
  totals: { tasks: number; open: number; overdue: number; blocked: number; pending_approval: number; unassigned: number };
  workload: Array<{ owner_id: string; owner_name: string; open: number; overdue: number; blocked: number; points: number }>;
  blocked: Array<{ id: string; human_id: string; title: string; brand_code: string; reason: string; blocked_owner_id: string; until: string; owner_name: string | null }>;
  overdue: Array<{ id: string; human_id: string; title: string; brand_code: string; dept_code: string; due_date: string; days_overdue: number; owner_id: string | null; owner_name: string | null; version: number }>;
  pending_approvals: { tasks_submitted: number; client_approvals: number; requirements: number };
  shoots: Array<{ id: string; human_id: string; title: string | null; location: string | null; starts_at: string; ends_at: string; status: string }>;
  plan: Array<{ brand_id: string; brand_code: string; format: string; month: string; planned: number; target: number; approved: number; delivered: number }>;
}

/** Share of the month's target already delivered, capped to 0–100 for a progress bar. */
export function progressPercent(delivered: number, target: number): number {
  if (!target || target <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((delivered / target) * 100)));
}

export function overdueLabel(days: number | null): string {
  if (!days || days <= 0) return '';
  return days === 1 ? '1 day late' : `${days} days late`;
}
