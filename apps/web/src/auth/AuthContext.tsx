import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { supabase } from '../lib/supabase';
import type { Access } from '../lib/types';

/** Only truthiness and the access token matter to the app. */
export interface Session {
  access_token: string;
}

interface AuthState {
  loading: boolean;
  session: Session | null;
  access: Access | null;
  refreshAccess: () => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [session, setSession] = useState<Session | null>(null);
  const [access, setAccess] = useState<Access | null>(null);

  const refreshAccess = useCallback(async () => {
    if (!supabase) return;
    let { data, error } = await supabase.rpc('my_access');
    if (!error && !data) {
      // A new login has no profile yet: claim a pending invitation for its verified email, if any.
      const claim = await supabase.rpc('claim_invitation');
      if (!claim.error && claim.data === true) ({ data, error } = await supabase.rpc('my_access'));
    }
    setAccess(error ? null : (data as Access | null));
  }, []);

  useEffect(() => {
    if (!supabase) {
      setLoading(false);
      return;
    }
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: sub } = supabase.auth.onAuthStateChange((_event, s) => setSession(s));
    return () => sub.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (session) await refreshAccess();
      else setAccess(null);
      if (!cancelled) setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [session, refreshAccess]);

  const signOut = useCallback(async () => {
    await supabase?.auth.signOut();
  }, []);

  return (
    <AuthContext.Provider value={{ loading, session, access, refreshAccess, signOut }}>{children}</AuthContext.Provider>
  );
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
