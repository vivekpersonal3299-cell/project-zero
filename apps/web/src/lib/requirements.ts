import type { Format } from './types';

/** Form state for a requirement. Quantities are strings so an empty box stays empty. */
export interface DraftForm {
  brandId: string;
  title: string;
  campaign: string;
  objective: string;
  brief: string;
  dueDate: string;
  priority: 'low' | 'normal' | 'high' | 'urgent';
  budget: string;
  clientApproval: boolean;
  ownerId: string;
  offerId: string;
  productIds: string[];
  lines: Record<Format, string>;
}

export function emptyDraft(ownerId = ''): DraftForm {
  return {
    brandId: '', title: '', campaign: '', objective: '', brief: '', dueDate: '', priority: 'normal',
    budget: '', clientApproval: false, ownerId, offerId: '', productIds: [], lines: { video: '', static: '' },
  };
}

/** Today in Asia/Kolkata as YYYY-MM-DD (the system's working timezone). */
export function todayIST(now: Date = new Date()): string {
  return new Date(now.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);
}

export function parseQty(v: string): number {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/**
 * What is still missing before the requirement can be SUBMITTED. This mirrors the database
 * rules only to give early feedback; the database is the one that actually enforces them.
 */
export function submissionProblems(d: DraftForm, today: string): string[] {
  const p: string[] = [];
  if (!d.brandId) p.push('Choose a brand.');
  if (!d.title.trim()) p.push('Add a title.');
  if (!d.objective.trim()) p.push('Add the objective.');
  if (!d.brief.trim()) p.push('Add the brief.');
  if (!d.dueDate) p.push('Set a due date.');
  else if (d.dueDate < today) p.push('The due date is in the past.');
  if (parseQty(d.lines.video) + parseQty(d.lines.static) === 0) p.push('Enter a quantity for at least one format.');
  if (!d.ownerId) p.push('Choose an accountable owner.');
  return p;
}

/** Needed later, at approval. Not blocking for a draft, but worth showing up front. */
export function approvalHeadsUp(d: DraftForm): string[] {
  const p: string[] = [];
  if (!d.offerId) p.push('No offer selected: approval will send this back with a query.');
  if (d.productIds.length === 0) p.push('No product selected: approval will send this back with a query.');
  return p;
}

export function toPayload(d: DraftForm): Record<string, unknown> {
  const lines = (['video', 'static'] as const)
    .map((format) => ({ format, quantity: parseQty(d.lines[format]) }))
    .filter((l) => l.quantity > 0);
  return {
    brand_id: d.brandId,
    title: d.title.trim(),
    campaign: d.campaign.trim() || null,
    objective: d.objective.trim() || null,
    brief: d.brief.trim() || null,
    due_date: d.dueDate || null,
    priority: d.priority,
    budget: d.budget.trim() === '' ? null : Number(d.budget),
    client_approval_required: d.clientApproval,
    owner_id: d.ownerId || null,
    offer_asset_id: d.offerId || null,
    product_ids: d.productIds,
    lines,
  };
}

// ---- months (plans are keyed by the first day of the month) ----

export function monthStart(date: string): string {
  return `${date.slice(0, 7)}-01`;
}

export function shiftMonth(month: string, delta: number): string {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7)) - 1 + delta;
  const year = y + Math.floor(m / 12);
  const mon = ((m % 12) + 12) % 12;
  return `${year}-${String(mon + 1).padStart(2, '0')}-01`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function monthLabel(month: string): string {
  return `${MONTHS[Number(month.slice(5, 7)) - 1] ?? '?'} ${month.slice(0, 4)}`;
}

/** Only send fields that differ, so a scope change records exactly what changed. */
export function changedFields(
  current: { due_date: string | null; priority: string; objective: string | null; brief: string | null; lines: Record<Format, number> },
  next: { dueDate: string; priority: string; objective: string; brief: string; lines: Record<Format, string> },
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (next.dueDate && next.dueDate !== current.due_date) out.due_date = next.dueDate;
  if (next.priority !== current.priority) out.priority = next.priority;
  if (next.objective.trim() !== (current.objective ?? '').trim()) out.objective = next.objective.trim();
  if (next.brief.trim() !== (current.brief ?? '').trim()) out.brief = next.brief.trim();
  const lines = (['video', 'static'] as const)
    .filter((f) => next.lines[f].trim() !== '' && Number(next.lines[f]) !== current.lines[f])
    .map((format) => ({ format, quantity: Number(next.lines[format]) }));
  if (lines.length) out.lines = lines;
  return out;
}
