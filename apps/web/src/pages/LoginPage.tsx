import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { Centered, ErrorNote } from '../components/ui';

export function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function signIn(e: FormEvent) {
    e.preventDefault();
    if (!supabase) return;
    setBusy(true);
    setError(null);
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    setBusy(false);
    if (error) setError('Email or password is incorrect, or the account is not active.');
  }

  async function forgot() {
    if (!supabase || !email) {
      setError('Enter your email first.');
      return;
    }
    await supabase.auth.resetPasswordForEmail(email, { redirectTo: `${window.location.origin}/set-password` });
    // Same message whether or not the account exists.
    setNotice('If that email has an account, a reset link is on its way.');
  }

  return (
    <Centered>
      <form className="card stack" onSubmit={signIn} aria-labelledby="login-title">
        <h1 id="login-title">Sign in</h1>
        <label>
          Email
          <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label>
          Password
          <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        <ErrorNote error={error} />
        {notice && <p className="notice">{notice}</p>}
        <button type="submit" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        <button type="button" className="link" onClick={forgot}>
          Forgot password?
        </button>
        <p className="muted">
          Invited by an admin? <Link to="/sign-up">Create your account</Link>
        </p>
      </form>
    </Centered>
  );
}
