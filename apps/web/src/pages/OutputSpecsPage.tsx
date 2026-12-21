import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { supabase } from '../lib/supabase';
import type { OutputSpec } from '../lib/assets';
import { ErrorNote, friendlyError } from '../components/ui';
import { Alert, Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, Label, Select } from '../components/ui/index';

/** Operations and admin maintain the catalogue of output sizes, formats and limits (FR-31, FR-36). */
export function OutputSpecsPage() {
  const [specs, setSpecs] = useState<OutputSpec[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [f, setF] = useState({ code: '', label: '', kind: 'static', width: '', height: '', duration: '', formats: 'png, jpg', maxMb: '' });

  const load = useCallback(async () => {
    if (!supabase) return;
    const r = await supabase.from('output_specs').select('id, code, label, kind, width, height, formats, active').order('kind').order('label').returns<OutputSpec[]>();
    if (r.error) return setError(friendlyError(r.error));
    setSpecs(r.data ?? []);
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function add(e: FormEvent) {
    e.preventDefault();
    if (!supabase) return;
    setError(null);
    const { error } = await supabase.rpc('save_output_spec', {
      p_id: null,
      p_input: {
        code: f.code.trim(), label: f.label.trim(), kind: f.kind, width: f.width, height: f.height, duration_sec: f.duration,
        formats: f.formats.split(',').map((x) => x.trim()).filter(Boolean), max_size_mb: f.maxMb,
      },
    });
    if (error) return setError(friendlyError(error));
    setNotice(`Added ${f.label}.`);
    setF({ ...f, code: '', label: '', width: '', height: '', duration: '', maxMb: '' });
    await load();
  }

  return (
    <div className="flex flex-col gap-5">
      <h1>Output specs</h1>
      <ErrorNote error={error} />
      {notice && <Alert tone="ok">{notice}</Alert>}
      <Card className="max-w-none">
        <CardHeader><CardTitle>Catalogue</CardTitle><CardDescription>Final files are checked against these at submission, and a missing size blocks handover.</CardDescription></CardHeader>
        <CardContent>
          <table>
            <thead><tr><th>Name</th><th>Code</th><th>Type</th><th>Size</th><th>Formats</th></tr></thead>
            <tbody>
              {specs.map((s) => (
                <tr key={s.id}>
                  <td>{s.label} {!s.active && <Badge tone="bad">inactive</Badge>}</td>
                  <td><code>{s.code}</code></td><td>{s.kind}</td>
                  <td>{s.width && s.height ? `${s.width}×${s.height}` : '—'}</td>
                  <td>{s.formats.join(', ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
      <Card className="max-w-none">
        <CardHeader><CardTitle>Add a spec</CardTitle></CardHeader>
        <CardContent>
          <form className="grid gap-3 md:grid-cols-4" onSubmit={add}>
            <Label>Name<Input required value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} placeholder="Banner 970×250" /></Label>
            <Label>Code<Input required value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} placeholder="banner_970x250" /></Label>
            <Label>Type<Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="static">Static / banner</option><option value="video">Video</option></Select></Label>
            <Label>Formats (comma separated)<Input value={f.formats} onChange={(e) => setF({ ...f, formats: e.target.value })} /></Label>
            <Label>Width<Input inputMode="numeric" value={f.width} onChange={(e) => setF({ ...f, width: e.target.value })} /></Label>
            <Label>Height<Input inputMode="numeric" value={f.height} onChange={(e) => setF({ ...f, height: e.target.value })} /></Label>
            <Label>Duration (s, optional)<Input inputMode="numeric" value={f.duration} onChange={(e) => setF({ ...f, duration: e.target.value })} /></Label>
            <Label>Max size (MB)<Input inputMode="numeric" value={f.maxMb} onChange={(e) => setF({ ...f, maxMb: e.target.value })} /></Label>
            <div className="md:col-span-4"><Button type="submit">Add spec</Button></div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
