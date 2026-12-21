/** Pure helpers for the editing / design work page (Phase 5). The database re-checks everything. */

export interface AssetForm {
  kind: 'draft' | 'final';
  outputId: string;
  filename: string;
  format: string;
  sizeMb: string;
  width: string;
  height: string;
  duration: string;
  url: string;
  notes: string;
}

export const emptyAssetForm = (): AssetForm => ({
  kind: 'draft', outputId: '', filename: '', format: '', sizeMb: '', width: '', height: '', duration: '', url: '', notes: '',
});

/** "Banner_v2.PNG" → "png" */
export function formatFromFilename(name: string): string {
  const m = /\.([A-Za-z0-9]{2,5})$/.exec(name.trim());
  return m ? m[1]!.toLowerCase() : '';
}

const num = (s: string) => (s.trim() === '' ? undefined : Number(s));

/** Build the submit_asset payload, or explain what is missing. */
export function toAssetInput(f: AssetForm): { input: Record<string, unknown> } | { error: string } {
  if (!f.filename.trim()) return { error: 'Enter the file name.' };
  const format = (f.format.trim() || formatFromFilename(f.filename)).toLowerCase().replace(/^\./, '');
  if (!/^[a-z0-9]{2,5}$/.test(format)) return { error: 'Enter the file format, for example mp4 or png.' };
  const mb = num(f.sizeMb);
  if (mb === undefined || !Number.isFinite(mb) || mb <= 0) return { error: 'Enter the file size in MB.' };
  if (!/^https?:\/\//i.test(f.url.trim())) return { error: 'Paste a link to the file (starting with http or https).' };
  if (f.kind === 'final' && !f.outputId) return { error: 'Choose which required output this file is for.' };
  for (const [label, v] of [['width', f.width], ['height', f.height], ['duration', f.duration]] as const) {
    const n = num(v);
    if (n !== undefined && (!Number.isFinite(n) || n <= 0)) return { error: `Enter a valid ${label}, or leave it empty.` };
  }
  const input: Record<string, unknown> = {
    kind: f.kind,
    filename: f.filename.trim(),
    format,
    size_bytes: Math.round(mb * 1048576),
    url: f.url.trim(),
  };
  if (f.kind === 'final') input.output_id = f.outputId;
  const w = num(f.width), h = num(f.height), d = num(f.duration);
  if (w !== undefined) input.width = w;
  if (h !== undefined) input.height = h;
  if (d !== undefined) input.duration_sec = d;
  if (f.notes.trim()) input.notes = f.notes.trim();
  return { input };
}

/** One issue per line; blanks and bullets are dropped. */
export function parseIssues(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*[-*•\d.)]+\s*/, '').trim())
    .filter(Boolean);
}

export type Tone = 'ok' | 'warn' | 'bad' | 'neutral' | 'info';

export function outputTone(state: string): Tone {
  switch (state) {
    case 'approved': return 'ok';
    case 'submitted': return 'info';
    case 'missing': return 'bad';
    case 'required': return 'warn';
    default: return 'neutral';
  }
}

export function formatBytes(n: number): string {
  if (n >= 1073741824) return `${(n / 1073741824).toFixed(1)} GB`;
  if (n >= 1048576) return `${(n / 1048576).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

export interface Brief {
  creative: { id: string; human_id: string; type: 'video' | 'static'; status: string };
  concept: null | { version_no: number; hook: string | null; script: string | null; storyboard: string | null; static_brief: string | null; route: string };
  offer_now: null | { name: string; url: string | null; version: number; effective_to: string | null };
  guidelines: Array<{ kind: string; name: string; url: string | null; version: number }>;
  source: null | { source: string; footage_url: string; usable_takes: number | null };
  outputs: Array<{ id: string; status: string; language: string; variation: string; spec: string; width: number | null; height: number | null; duration_sec: number | null; formats: string[] }>;
  missing: string[];
  complete: boolean;
}

export interface Completeness {
  complete: boolean;
  outputs: Array<{ output_id: string; label: string; language: string; variation: string; status: string; state: string; final_version: number | null; final_url: string | null; final_filename: string | null }>;
}

export interface AssetVersion {
  id: string; human_id: string; kind: 'draft' | 'final'; version_no: number; filename: string; format: string; size_bytes: number;
  width: number | null; height: number | null; duration_sec: number | null; url: string; notes: string | null;
  output_id: string | null; qc_task_id: string | null; uploaded_by: string; uploaded_at: string;
}

export interface RevisionRequest {
  id: string; task_id: string; asset_version_id: string | null; issues: string[]; new_due_date: string | null;
  assigned_to: string | null; requested_by: string; requested_at: string;
}

export interface OutputSpec { id: string; code: string; label: string; kind: 'video' | 'static'; width: number | null; height: number | null; formats: string[]; active: boolean }
