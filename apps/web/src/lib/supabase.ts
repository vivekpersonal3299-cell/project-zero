import { createClient } from '@neon/neon-js/supabase';

// Browser client for Neon: the Data API (PostgREST-style .from/.rpc) plus Neon Auth.
// The `/supabase` entry point keeps the familiar auth API (signInWithPassword, getSession,
// onAuthStateChange, ...) so pages did not need to change. The export keeps its historical
// name `supabase` to avoid touching every page.
// Only the signed-in user's JWT is used. All business rules are enforced in Postgres
// (RLS + RPC functions), never here.
const authUrl = import.meta.env.VITE_NEON_AUTH_URL;
const dataApiUrl = import.meta.env.VITE_NEON_DATA_API_URL;

export const supabaseConfigured = Boolean(
  authUrl && dataApiUrl && !authUrl.startsWith('replace') && !dataApiUrl.startsWith('replace'),
);

export const supabase = supabaseConfigured
  ? createClient({ auth: { url: authUrl }, dataApi: { url: dataApiUrl } })
  : null;

/** Every state change goes through the server-side transition engine. */
export async function transition(params: {
  entity: string;
  id: string;
  to: string;
  expectedVersion: number;
  reason?: string;
}) {
  if (!supabase) throw new Error('Backend is not configured');
  const { data, error } = await supabase.rpc('transition', {
    p_entity: params.entity,
    p_id: params.id,
    p_to: params.to,
    p_expected_version: params.expectedVersion,
    p_reason: params.reason ?? null,
  });
  if (error) throw error;
  return data;
}
