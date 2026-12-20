import type { BookingStatus, ChecklistItemRow, ExpenseStatus, Role, ShootCreativeRow, ShootStatus } from './types';

/** All shoot times are India time (the server stores UTC). */
const IST_OFFSET_MIN = 330;

/** "2026-12-24T10:30" typed in a datetime-local box (India time) → ISO string for the server. */
export function istInputToIso(local: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (!m) return '';
  const utc = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!) - IST_OFFSET_MIN * 60_000;
  return new Date(utc).toISOString();
}

/** ISO string from the server → value for a datetime-local box, in India time. */
export function isoToIstInput(iso: string): string {
  return new Date(new Date(iso).getTime() + IST_OFFSET_MIN * 60_000).toISOString().slice(0, 16);
}

const fmtDay = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' });
const fmtTime = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });

/** "24 Dec 2026, 10:30–16:30" (or both dates if the window crosses midnight). */
export function formatWindow(startIso: string, endIso: string): string {
  const s = new Date(startIso);
  const e = new Date(endIso);
  const sameDay = fmtDay.format(s) === fmtDay.format(e);
  return sameDay
    ? `${fmtDay.format(s)}, ${fmtTime.format(s)}–${fmtTime.format(e)}`
    : `${fmtDay.format(s)} ${fmtTime.format(s)} – ${fmtDay.format(e)} ${fmtTime.format(e)}`;
}

export function formatInr(n: number | null | undefined, currency = 'INR'): string {
  if (n === null || n === undefined) return '—';
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency, maximumFractionDigits: 0 }).format(n);
}

/** What still stops a shoot being marked Ready. Mirrors the server; the server enforces it. */
export function readyBlockers(shoot: { status: ShootStatus }, items: readonly ChecklistItemRow[], creatives: readonly ShootCreativeRow[]): string[] {
  if (shoot.status !== 'planned') return [];
  const out: string[] = [];
  if (!creatives.some((c) => c.status === 'planned')) out.push('Link at least one creative.');
  const open = items.filter((i) => i.mandatory && !i.done).map((i) => i.label);
  if (open.length > 0) out.push(`Open checks: ${open.join(', ')}.`);
  return out;
}

export interface CaptureEntry {
  captured: string;
  usable: string;
  url: string;
  missing: string;
  reshoot: string;
}

export function emptyCapture(): CaptureEntry {
  return { captured: '', usable: '', url: '', missing: '', reshoot: '' };
}

const toCount = (s: string) => (s.trim() === '' ? 0 : Number(s));

/** Problems with one creative's capture entry (usable takes need a link, usable ≤ captured, whole numbers). */
export function captureProblem(e: CaptureEntry): string | null {
  const cap = toCount(e.captured);
  const use = toCount(e.usable);
  if (!Number.isInteger(cap) || !Number.isInteger(use) || cap < 0 || use < 0) return 'Takes must be whole numbers.';
  if (use > cap) return 'Usable takes cannot be more than captured takes.';
  if (use > 0 && !/^https?:\/\//i.test(e.url.trim())) return 'Add the footage link (https://…) for the usable takes.';
  return null;
}

/** Will this creative be handed to editing when the shoot completes? */
export function willHandOver(e: CaptureEntry): boolean {
  return toCount(e.usable) > 0 && /^https?:\/\//i.test(e.url.trim()) && e.reshoot.trim() === '';
}

export function toCaptureItem(creativeId: string, e: CaptureEntry): Record<string, unknown> {
  return {
    creative_id: creativeId,
    captured_takes: toCount(e.captured),
    usable_takes: toCount(e.usable),
    footage_url: e.url.trim() || null,
    missing_shots: e.missing.trim() || null,
    reshoot_reason: e.reshoot.trim() || null,
  };
}

export type BookingAction = 'confirm' | 'cancel' | 'attended' | 'no_show' | 'replace';

/** Buttons to show for a booking. The server re-checks role, conflicts and reasons. */
export function bookingActions(status: BookingStatus, roles: readonly Role[]): BookingAction[] {
  const manage = roles.some((r) => r === 'admin' || r === 'ops_manager' || r === 'talent_manager');
  const plan = manage || roles.includes('producer');
  const out: BookingAction[] = [];
  if (status === 'hold') {
    if (manage) out.push('confirm', 'replace');
    if (plan) out.push('cancel');
  } else if (status === 'confirmed') {
    if (plan) out.push('attended', 'no_show', 'cancel');
    if (manage) out.push('replace');
  }
  return out;
}

export const EXPENSE_CATEGORIES = ['talent', 'crew', 'location', 'equipment', 'props', 'travel', 'food', 'other'] as const;

export function expenseNote(status: ExpenseStatus): string {
  switch (status) {
    case 'within_budget': return 'Within the approved amount';
    case 'pending_approval': return 'Over budget — waiting for operations to approve';
    case 'escalated': return 'Over the limit with no explanation — escalated to admin';
    case 'approved_overspend': return 'Overspend approved';
  }
}

/** Unresolved overspend that still needs someone's decision. */
export function needsDecision(status: ExpenseStatus): boolean {
  return status === 'pending_approval' || status === 'escalated';
}

export function parseAmount(s: string): number | null {
  const t = s.trim().replace(/,/g, '');
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n : NaN;
}
