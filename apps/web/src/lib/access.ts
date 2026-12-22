import type { Role, TransitionRule } from './types';

export interface NavItem {
  path: string;
  label: string;
}

const STAFF: Role[] = ['admin', 'ops_manager', 'dept_lead', 'ideation', 'talent_manager', 'producer', 'editor', 'designer', 'qc_reviewer'];

/** People who plan shoots and work with talent (D1 placeholder). */
const SHOOT_TEAM: Role[] = ['admin', 'ops_manager', 'producer', 'dept_lead', 'talent_manager'];

const NAV: Array<NavItem & { roles: Role[] }> = [
  { path: '/', label: 'My queue', roles: STAFF },
  { path: '/tasks', label: 'Tasks', roles: STAFF },
  { path: '/dashboard', label: 'Dashboard', roles: ['admin', 'ops_manager', 'dept_lead'] },
  { path: '/requirements', label: 'Requirements', roles: ['admin', 'ops_manager', 'dept_lead', 'ideation'] },
  { path: '/ideation', label: 'Ideation', roles: ['admin', 'ops_manager', 'dept_lead', 'ideation'] },
  { path: '/library', label: 'Library', roles: STAFF },
  { path: '/qc', label: 'QC queue', roles: ['admin', 'ops_manager', 'dept_lead', 'qc_reviewer'] },
  { path: '/delivery', label: 'Delivery', roles: ['admin', 'ops_manager'] },
  { path: '/shoots', label: 'Shoots', roles: SHOOT_TEAM },
  { path: '/talent', label: 'Talent', roles: SHOOT_TEAM },
  { path: '/brands', label: 'Brands', roles: ['admin', 'ops_manager'] },
  { path: '/admin/output-specs', label: 'Output specs', roles: ['admin', 'ops_manager'] },
  { path: '/admin/users', label: 'Users & roles', roles: ['admin'] },
];

/**
 * Navigation for a set of roles. This only decides what to SHOW;
 * the database enforces what each user can actually read or change.
 */
export function navFor(roles: readonly Role[]): NavItem[] {
  return NAV.filter((item) => item.roles.some((r) => roles.includes(r))).map(({ path, label }) => ({ path, label }));
}

export function hasAnyRole(roles: readonly Role[], wanted: readonly Role[]): boolean {
  return wanted.some((r) => roles.includes(r));
}

/** Next steps to offer as buttons. The server re-checks role, ownership and guards. */
export function nextSteps(rules: readonly TransitionRule[], entity: string, status: string, roles: readonly Role[]) {
  return rules.filter(
    (r) => r.entity === entity && r.from_state === status && r.to_state !== 'blocked' && hasAnyRole(roles, r.allowed_roles),
  );
}

export function label(state: string): string {
  return state.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}
