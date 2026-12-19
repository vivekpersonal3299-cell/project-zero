import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { useAuth } from '../auth/AuthContext';
import { Centered, ErrorNote } from '../components/ui';

/** Landing page for invite and password-reset links. */
export function SetPasswordPage() {
  const { session, refreshAccess } = useAuth();
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!supabase) return;
    if (password.length < 10) return setError('Use at least 10 characters.');
    if (password !== confirm) return setError('The two passwords do not match.');
    setBusy(true);
    setError(null);
    const { error } = await supabase.auth.updateUser({ password });
    if (error) {
      setBusy(false);
      return setError(error.message);
    }
    await supabase.rpc('accept_invite'); // no-op unless the account was 'invited'
    await refreshAccess();
    navigate('/');
  }

  if (!session) {
    return (
      <Centered>
        <p className="card">This link has expired or was already used. Ask an admin for a new invite, or use “Forgot password”.</p>
      </Centered>
    );
  }

  return (
    <Centered>
      <form className="card stack" onSubmit={save} aria-labelledby="pw-title">
        <h1 id="pw-title">Set your password</h1>
        <label>
          New password
          <input type="password" autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        <label>
          Confirm password
          <input type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </label>
        <ErrorNote error={error} />
        <button type="submit" disabled={busy}>
          {busy ? 'Saving…' : 'Save and continue'}
        </button>
      </form>
    </Centered>
  );
}
