import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { DEMO_ENABLED, DEMO_USERS, type DemoUser } from '../lib/demo';
import { Centered, ErrorNote } from '../components/ui';
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, Label } from '../components/ui/index';

export function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function signInWith(e: string, p: string) {
    if (!supabase) return;
    setBusy(true);
    setError(null);
    const { error } = await supabase.auth.signInWithPassword({ email: e, password: p });
    setBusy(false);
    if (error) setError('Email or password is incorrect, or the account is not active.');
    // Reload so the session is picked up even where the auth library does not emit a change event.
    else window.location.replace('/');
  }

  function signIn(e: FormEvent) {
    e.preventDefault();
    void signInWith(email, password);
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

  function useDemo(u: DemoUser) {
    setEmail(u.email);
    setPassword(u.password);
    void signInWith(u.email, u.password);
  }

  return (
    <Centered>
      <div className="flex w-full max-w-5xl flex-col items-stretch gap-6 md:flex-row md:items-start md:justify-center">
        <Card className="w-full max-w-md">
          <form onSubmit={signIn} aria-labelledby="login-title">
            <CardHeader>
              <CardTitle id="login-title" className="text-2xl">Sign in</CardTitle>
              <CardDescription>PROJECT ZERØ · The Urban Media operations system</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <Label>
                Email
                <Input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
              </Label>
              <Label>
                Password
                <Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
              </Label>
              <ErrorNote error={error} />
              {notice && <p className="notice">{notice}</p>}
              <Button type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</Button>
              <Button type="button" variant="link" onClick={forgot} className="justify-start">Forgot password?</Button>
              <p className="muted">
                Invited by an admin? <Link to="/sign-up">Create your account</Link>
              </p>
            </CardContent>
          </form>
        </Card>

        {DEMO_ENABLED && (
          <Card className="w-full max-w-xl" data-testid="demo-users">
            <CardHeader>
              <CardTitle>Test users</CardTitle>
              <CardDescription>
                Demo accounts for trying each role. Visible only in local and demo mode. Click “Sign in” to log straight in.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <table>
                <thead>
                  <tr><th>Role</th><th>Email (id)</th><th>Password</th><th></th></tr>
                </thead>
                <tbody>
                  {DEMO_USERS.map((u) => (
                    <tr key={u.email}>
                      <td><strong>{u.role}</strong><div className="muted">{u.name}</div></td>
                      <td><code>{u.email}</code></td>
                      <td><code>{u.password}</code></td>
                      <td><Button size="sm" disabled={busy} onClick={() => useDemo(u)} aria-label={`Sign in as ${u.role}`}>Sign in</Button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        )}
      </div>
    </Centered>
  );
}
