import { createClient } from '@supabase/supabase-js';

// Browser client: anon key + the signed-in user's JWT only.
// All business rules are enforced in Postgres (RLS + RPC functions), never here.
const url = import.meta.env.VITE_SUPABASE_URL;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const supabaseConfigured = Boolean(url && anonKey && !anonKey.startsWith('replace'));

export const supabase = supabaseConfigured ? createClient(url, anonKey) : null;

/** Every state change goes through the server-side transition engine. */
export async function transition(params: {
  entity: string;
  id: string;
  to: string;
  expectedVersion: number;
  reason?: string;
}) {
  if (!supabase) throw new Error('Supabase is not configured');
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
