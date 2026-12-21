import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../auth/AuthContext';
import { ROLE_LABELS, type Brand, type Profile, type Role } from '../lib/types';
import { ErrorNote, friendlyError } from '../components/ui';

const ALL_ROLES = Object.keys(ROLE_LABELS) as Role[];

interface Department {
  id: string;
  name: string;
}

/** FR-02: invite, roles, deactivate / reactivate. Admin only (enforced in the database). */
export function UsersPage() {
  const { access } = useAuth();
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [roles, setRoles] = useState<Array<{ user_id: string; role: Role }>>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [brands, setBrands] = useState<Brand[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!supabase) return;
    const [p, r, d, b] = await Promise.all([
      supabase.from('profiles').select('user_id, human_id, full_name, status, department_id').order('full_name'),
      supabase.from('user_roles').select('user_id, role'),
      supabase.from('departments').select('id, name').order('name'),
      supabase.from('brands').select('id, code, name, status, version').eq('status', 'active').order('code'),
    ]);
    const firstError = p.error ?? r.error ?? d.error ?? b.error;
    if (firstError) return setError(friendlyError(firstError));
    setProfiles((p.data as Profile[]) ?? []);
    setRoles((r.data as Array<{ user_id: string; role: Role }>) ?? []);
    setDepartments((d.data as Department[]) ?? []);
    setBrands((b.data as Brand[]) ?? []);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const rolesByUser = useMemo(() => {
    const map = new Map<string, Set<Role>>();
    for (const { user_id, role } of roles) {
      if (!map.has(user_id)) map.set(user_id, new Set());
      map.get(user_id)!.add(role);
    }
    return map;
  }, [roles]);

  const deptName = (id: string | null) => departments.find((d) => d.id === id)?.name ?? '—';

  async function toggleRole(userId: string, role: Role, has: boolean) {
    if (!supabase) return;
    setError(null);
    const { error } = has
      ? await supabase.from('user_roles').delete().eq('user_id', userId).eq('role', role)
      : await supabase.from('user_roles').insert({ user_id: userId, role, granted_by: access?.user_id });
    if (error) setError(friendlyError(error));
    load();
  }

  async function setStatus(p: Profile, status: 'active' | 'deactivated') {
    if (!supabase) return;
    let reason: string | null = null;
    if (status === 'deactivated') {
      reason = window.prompt(`Why is ${p.full_name} being deactivated?`);
      if (!reason) return;
    }
    setError(null);
    const { error } = await supabase.rpc('admin_set_user_status', { p_user: p.user_id, p_status: status, p_reason: reason });
    if (error) setError(friendlyError(error));
    else setNotice(`${p.full_name} is now ${status}.`);
    load();
  }

  return (
    <div className="stack">
      <h1>Users & roles</h1>
      <InviteForm departments={departments} brands={brands} onInvited={(msg) => { setNotice(msg); load(); }} />
      <ErrorNote error={error} />
      {notice && <p className="notice">{notice}</p>}
      <table>
        <thead>
          <tr>
            <th>ID</th>
            <th>Name</th>
            <th>Department</th>
            <th>Status</th>
            <th>Roles</th>
            <th>Account</th>
          </tr>
        </thead>
        <tbody>
          {profiles.map((p) => {
            const userRoles = rolesByUser.get(p.user_id) ?? new Set<Role>();
            return (
              <tr key={p.user_id}>
                <td>{p.human_id}</td>
                <td>{p.full_name}</td>
                <td>{deptName(p.department_id)}</td>
                <td>
                  <span className={`pill user-${p.status}`}>{p.status}</span>
                </td>
                <td>
                  <details>
                    <summary>{[...userRoles].map((r) => ROLE_LABELS[r]).join(', ') || 'No roles'}</summary>
                    <fieldset className="roles">
                      <legend className="sr-only">Roles for {p.full_name}</legend>
                      {ALL_ROLES.map((role) => (
                        <label key={role} className="check">
                          <input type="checkbox" checked={userRoles.has(role)} onChange={() => toggleRole(p.user_id, role, userRoles.has(role))} />
                          {ROLE_LABELS[role]}
                        </label>
                      ))}
                    </fieldset>
                  </details>
                </td>
                <td className="actions">
                  {p.status === 'deactivated' ? (
                    <button type="button" onClick={() => setStatus(p, 'active')}>Reactivate</button>
                  ) : (
                    p.user_id !== access?.user_id && (
                      <button type="button" className="danger" onClick={() => setStatus(p, 'deactivated')}>Deactivate</button>
                    )
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function InviteForm({ departments, brands, onInvited }: { departments: Department[]; brands: Brand[]; onInvited: (msg: string) => void }) {
  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [selectedRoles, setSelectedRoles] = useState<Role[]>([]);
  const [brandIds, setBrandIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = <T,>(list: T[], value: T) => (list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!supabase) return;
    setBusy(true);
    setError(null);
    const { error } = await supabase.rpc('admin_invite_user', {
      p_email: email,
      p_full_name: fullName,
      p_department: departmentId || null,
      p_roles: selectedRoles,
      p_brand_ids: brandIds,
    });
    setBusy(false);
    if (error) return setError(friendlyError(error));
    onInvited(`Invitation saved for ${email}. Ask them to create an account at ${window.location.origin}/sign-up with that email and verify it.`);
    setEmail('');
    setFullName('');
    setSelectedRoles([]);
    setBrandIds([]);
  }

  return (
    <details className="card">
      <summary>Invite a user</summary>
      <form className="stack" onSubmit={submit}>
        <div className="row">
          <label>
            Email
            <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <label>
            Full name
            <input required value={fullName} onChange={(e) => setFullName(e.target.value)} />
          </label>
          <label>
            Department
            <select value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
              <option value="">—</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </select>
          </label>
        </div>
        <fieldset className="roles">
          <legend>Roles</legend>
          {ALL_ROLES.map((role) => (
            <label key={role} className="check">
              <input type="checkbox" checked={selectedRoles.includes(role)} onChange={() => setSelectedRoles(toggle(selectedRoles, role))} />
              {ROLE_LABELS[role]}
            </label>
          ))}
        </fieldset>
        <fieldset className="roles">
          <legend>Brands</legend>
          {brands.length === 0 && <span className="muted">No active brands yet.</span>}
          {brands.map((b) => (
            <label key={b.id} className="check">
              <input type="checkbox" checked={brandIds.includes(b.id)} onChange={() => setBrandIds(toggle(brandIds, b.id))} />
              {b.code}
            </label>
          ))}
        </fieldset>
        <ErrorNote error={error} />
        <button type="submit" disabled={busy || selectedRoles.length === 0}>
          {busy ? 'Sending…' : 'Send invite'}
        </button>
      </form>
    </details>
  );
}
