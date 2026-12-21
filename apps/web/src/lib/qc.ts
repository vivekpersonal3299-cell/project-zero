/** Pure helpers for QC review and delivery screens (Phase 6). The database re-checks every rule. */

export type CheckResult = 'pass' | 'fail' | 'na';

export interface QcItem { id: string; group: string; label: string; required: boolean }
export interface QcContext {
  task_id: string;
  creative: { id: string; human_id: string; type: 'video' | 'static'; status: string };
  version: { id: string; human_id: string; kind: 'draft' | 'final'; version_no: number; filename: string; format: string; size_bytes: number;
             width: number | null; height: number | null; duration_sec: number | null; url: string; notes: string | null; uploaded_by: string };
  latest: boolean;
  review: null | { decision: 'pass' | 'fail'; severity: string | null; category: string | null; feedback: string | null; reviewed_at: string };
  template: { id: string; label: string };
  items: QcItem[];
  rights_gaps: Array<{ talent_name: string; gap: string; booking_human_id: string }>;
}

export const GROUP_LABELS: Record<string, string> = {
  brand_commercial: 'Brand and commercial',
  creative_content: 'Creative and content',
  technical: 'Technical',
  rights_approval: 'Rights and approval',
};
export const SEVERITIES = ['minor', 'major', 'critical'] as const;

export type Answers = Record<string, { result?: CheckResult; note?: string }>;

/** Why approving is not possible yet; empty when it is. Mirrors the database rule. */
export function approvalBlockers(items: QcItem[], answers: Answers): string[] {
  const out: string[] = [];
  for (const it of items.filter((i) => i.required)) {
    const a = answers[it.id];
    if (!a?.result) out.push(`Not recorded: ${it.label}`);
    else if (a.result === 'fail') out.push(`Failed: ${it.label}`);
    else if (a.result === 'na' && !a.note?.trim()) out.push(`N/A needs a reason: ${it.label}`);
  }
  return out;
}

/** What the reviewer filled in, in the shape submit_qc_review expects. */
export function toResults(answers: Answers): Array<{ item_id: string; result: CheckResult; note?: string }> {
  return Object.entries(answers)
    .filter(([, a]) => a.result)
    .map(([item_id, a]) => ({ item_id, result: a.result!, ...(a.note?.trim() ? { note: a.note.trim() } : {}) }));
}

export function rejectProblem(severity: string, category: string, feedback: string): string | null {
  if (!SEVERITIES.includes(severity as (typeof SEVERITIES)[number])) return 'Choose a severity.';
  if (!GROUP_LABELS[category]) return 'Choose a defect category.';
  if (!feedback.trim()) return 'Write feedback the creator can act on.';
  return null;
}

export function groupItems(items: QcItem[]): Array<{ group: string; label: string; items: QcItem[] }> {
  const order = Object.keys(GROUP_LABELS);
  return order
    .map((g) => ({ group: g, label: GROUP_LABELS[g]!, items: items.filter((i) => i.group === g) }))
    .filter((g) => g.items.length > 0);
}

export interface DeliverySummary {
  creative: { id: string; human_id: string; type: string; status: string; client_approval_required: boolean; delivered_at: string | null };
  outputs: Array<{ output_id: string; asset_id: string | null; version_no: number | null; reviewed: boolean; passed: boolean }>;
  client_approval_active: boolean;
  rights_gaps: Array<{ talent_name: string; gap: string; booking_human_id: string }>;
}

/** What still stands between this creative and delivery, for the checklist on the delivery page. */
export function deliveryBlockers(s: DeliverySummary): string[] {
  const out: string[] = [];
  if (s.creative.status === 'delivered') return out;
  if (s.outputs.length === 0 || s.outputs.some((o) => !o.passed)) out.push('Every required output needs a QC-approved final.');
  if (s.creative.client_approval_required && !s.client_approval_active) out.push('Client approval is not recorded.');
  for (const g of s.rights_gaps) out.push(`Usage rights ${g.gap} for ${g.talent_name}.`);
  return out;
}

/** A stable key so pressing the button twice records one delivery. */
export function newDeliveryKey(creativeHumanId: string, now = new Date()): string {
  return `${creativeHumanId}-${now.toISOString().slice(0, 10)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function parseLines(text: string): string[] {
  return text.split(/\r?\n/).map((l) => l.replace(/^\s*[-*•\d.)]+\s*/, '').trim()).filter(Boolean);
}
