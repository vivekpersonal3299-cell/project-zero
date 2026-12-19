// Pure input validation for admin-invite (unit-tested from Node and Deno).

export const ROLES = [
  'admin', 'ops_manager', 'dept_lead', 'ideation', 'talent_manager',
  'producer', 'editor', 'designer', 'qc_reviewer', 'client',
] as const;
export type Role = (typeof ROLES)[number];

export interface InviteInput {
  email: string;
  full_name: string;
  roles: Role[];
  brand_ids: string[];
  department_id: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateInvite(body: unknown): { ok: true; value: InviteInput } | { ok: false; error: string } {
  if (typeof body !== 'object' || body === null) return { ok: false, error: 'body must be a JSON object' };
  const b = body as Record<string, unknown>;

  const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
  if (!EMAIL.test(email)) return { ok: false, error: 'a valid email is required' };

  const full_name = typeof b.full_name === 'string' ? b.full_name.trim() : '';
  if (full_name.length < 2 || full_name.length > 120) return { ok: false, error: 'full_name must be 2–120 characters' };

  const roles = Array.isArray(b.roles) ? [...new Set(b.roles)] : [];
  if (roles.length === 0) return { ok: false, error: 'at least one role is required' };
  if (!roles.every((r): r is Role => typeof r === 'string' && (ROLES as readonly string[]).includes(r))) {
    return { ok: false, error: 'unknown role' };
  }
  if (roles.includes('client') && roles.length > 1) {
    return { ok: false, error: 'a client account cannot hold staff roles' };
  }

  const brand_ids = Array.isArray(b.brand_ids) ? [...new Set(b.brand_ids)] : [];
  if (!brand_ids.every((id): id is string => typeof id === 'string' && UUID.test(id))) {
    return { ok: false, error: 'brand_ids must be UUIDs' };
  }

  const department_id = b.department_id == null || b.department_id === '' ? null : b.department_id;
  if (department_id !== null && (typeof department_id !== 'string' || !UUID.test(department_id))) {
    return { ok: false, error: 'department_id must be a UUID' };
  }

  return { ok: true, value: { email, full_name, roles, brand_ids, department_id } };
}
