import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import type { Brand } from '../lib/types';
import { ErrorNote, friendlyError } from '../components/ui';

/** FR-03 (core): brand list and creation for admin / operations. */
export function BrandsPage() {
  const [brands, setBrands] = useState<Brand[]>([]);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!supabase) return;
    const { data, error } = await supabase.from('brands').select('id, code, name, status, version').order('code');
    if (error) setError(friendlyError(error));
    else setBrands((data as Brand[]) ?? []);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function create(e: FormEvent) {
    e.preventDefault();
    if (!supabase) return;
    setError(null);
    const { error } = await supabase.from('brands').insert({ code: code.trim().toUpperCase(), name: name.trim() });
    if (error) return setError(friendlyError(error));
    setCode('');
    setName('');
    load();
  }

  async function setStatus(brand: Brand, status: Brand['status']) {
    if (!supabase) return;
    setError(null);
    // Optimistic concurrency: only update if nobody changed the brand meanwhile.
    const { data, error } = await supabase
      .from('brands')
      .update({ status })
      .eq('id', brand.id)
      .eq('version', brand.version)
      .select('id');
    if (error) return setError(friendlyError(error));
    if (!data?.length) setError('Someone else changed this brand just now. Refreshed — please try again.');
    load();
  }

  return (
    <div className="stack">
      <h1>Brands</h1>
      <form className="row" onSubmit={create} aria-label="Add brand">
        <label>
          Code
          <input required pattern="[A-Za-z0-9]{2,12}" title="2–12 letters or digits" value={code} onChange={(e) => setCode(e.target.value)} />
        </label>
        <label>
          Name
          <input required value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <button type="submit">Add brand</button>
      </form>
      <ErrorNote error={error} />
      <table>
        <thead>
          <tr>
            <th>Code</th>
            <th>Name</th>
            <th>Status</th>
            <th>Change</th>
          </tr>
        </thead>
        <tbody>
          {brands.map((b) => (
            <tr key={b.id}>
              <td><Link to={`/brands/${b.id}`}>{b.code}</Link></td>
              <td>{b.name}</td>
              <td>
                <span className={`pill brand-${b.status}`}>{b.status}</span>
              </td>
              <td className="actions">
                {(['active', 'paused', 'archived'] as const)
                  .filter((s) => s !== b.status)
                  .map((s) => (
                    <button key={s} type="button" onClick={() => setStatus(b, s)}>
                      {s === 'active' ? 'Activate' : s === 'paused' ? 'Pause' : 'Archive'}
                    </button>
                  ))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
