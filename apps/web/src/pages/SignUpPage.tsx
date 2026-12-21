import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { Centered, ErrorNote } from '../components/ui';

/**
 * Account creation for invited people. Anyone can create a login, but it has no access
 * unless an admin invited that exact (verified) email: see claim_invitation() in the database.
 */
export function SignUpPage() {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!supabase) return;
    if (password.length < 10) return setError('Use at least 10 characters.');
    setBusy(true);
    setError(null);
    const { error } = await supabase.auth.signUp({ email, password, options: { data: { name: fullName } } });
    setBusy(false);
    if (error) return setError(error.message);
    setDone(true);
  }

  if (done) {
    return (
      <Centered>
        <div className="card stack">
          <h1>Check your email</h1>
          <p>
            Verify <strong>{email}</strong> using the link we sent, then <Link to="/">sign in</Link>. If an admin invited
            this email, your access appears as soon as you sign in.
          </p>
        </div>
      </Centered>
    );
  }

  return (
    <Centered>
      <form className="card stack" onSubmit={submit} aria-labelledby="signup-title">
        <h1 id="signup-title">Create your account</h1>
        <label>
          Full name
          <input required autoComplete="name" value={fullName} onChange={(e) => setFullName(e.target.value)} />
        </label>
        <label>
          Email (the address you were invited with)
          <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label>
          Password
          <input type="password" autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        <ErrorNote error={error} />
        <button type="submit" disabled={busy}>{busy ? 'Creating…' : 'Create account'}</button>
        <p className="muted"><Link to="/">Back to sign in</Link></p>
      </form>
    </Centered>
  );
}
