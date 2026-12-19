import type { ReactNode } from 'react';

export function ErrorNote({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <p role="alert" className="error">
      {error}
    </p>
  );
}

export function Centered({ children }: { children: ReactNode }) {
  return <div className="centered">{children}</div>;
}

/** Turn a Postgres / Supabase error into a sentence a user can act on. */
export function friendlyError(err: unknown): string {
  const e = err as { message?: string; code?: string } | null;
  if (e?.code === '40001') return 'Someone else changed this just now. Refresh and try again.';
  if (e?.code === '42501') return e.message ?? 'You do not have permission to do this.';
  return e?.message ?? 'Something went wrong.';
}
