// Edge Function: admin-invite (FR-02)
// 1. Verifies the CALLER is an active admin, using the caller's own JWT (my_access RPC).
// 2. Uses the service role (server-side only) to send the Supabase invite email.
//    The auth trigger creates an 'invited' profile; this function then sets department,
//    roles and brand memberships, and records an audit event naming the admin.
// The service-role key never leaves this function.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { validateInvite } from './validate.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': Deno.env.get('APP_ORIGIN') ?? '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json(405, { error: 'method not allowed' });

  const url = Deno.env.get('SUPABASE_URL')!;
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const authHeader = req.headers.get('Authorization');
  if (!authHeader) return json(401, { error: 'not authenticated' });

  // Caller check with the caller's own token: RLS and status rules apply.
  const asCaller = createClient(url, anonKey, { global: { headers: { Authorization: authHeader } } });
  const { data: access, error: accessError } = await asCaller.rpc('my_access');
  if (accessError || !access) return json(401, { error: 'not authenticated' });
  if (access.status !== 'active' || !access.roles?.includes('admin')) {
    return json(403, { error: 'only an admin can invite users' });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json(400, { error: 'invalid JSON' });
  }
  const parsed = validateInvite(body);
  if (!parsed.ok) return json(400, { error: parsed.error });
  const input = parsed.value;

  const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
  const { data: invited, error: inviteError } = await admin.auth.admin.inviteUserByEmail(input.email, {
    data: { full_name: input.full_name },
    redirectTo: `${Deno.env.get('APP_ORIGIN') ?? ''}/set-password`,
  });
  if (inviteError || !invited.user) {
    return json(400, { error: inviteError?.message ?? 'invite failed' });
  }
  const userId = invited.user.id;

  const steps = [
    admin.from('profiles').update({ department_id: input.department_id }).eq('user_id', userId),
    admin.from('user_roles').upsert(input.roles.map((role) => ({ user_id: userId, role, granted_by: access.user_id }))),
    input.brand_ids.length
      ? admin.from('brand_memberships').upsert(input.brand_ids.map((brand_id) => ({ brand_id, user_id: userId })))
      : Promise.resolve({ error: null }),
    admin.from('audit_events').insert({
      actor_id: access.user_id,
      action: 'user.invited',
      entity_type: 'profiles',
      entity_id: userId,
      after: { roles: input.roles, brand_ids: input.brand_ids, department_id: input.department_id },
    }),
  ];
  for (const step of steps) {
    const { error } = await step;
    if (error) return json(500, { error: `invite sent but setup failed: ${error.message}`, user_id: userId });
  }

  return json(200, { user_id: userId, status: 'invited' });
});
