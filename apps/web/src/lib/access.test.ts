import { describe, expect, it } from 'vitest';
import { label, navFor, nextSteps } from './access';
import type { TransitionRule } from './types';

describe('navFor', () => {
  it('admins see everything', () => {
    expect(navFor(['admin']).map((n) => n.path)).toEqual(['/', '/tasks', '/dashboard', '/requirements', '/ideation', '/library', '/qc', '/delivery', '/shoots', '/talent', '/brands', '/admin/output-specs', '/admin/users']);
  });
  it('operations see queue, ideation, library, shoots, talent and brands, not user admin', () => {
    expect(navFor(['ops_manager']).map((n) => n.path)).toEqual(['/', '/tasks', '/dashboard', '/requirements', '/ideation', '/library', '/qc', '/delivery', '/shoots', '/talent', '/brands', '/admin/output-specs']);
  });
  it('QC reviewers see the QC queue and not delivery', () => {
    expect(navFor(['qc_reviewer']).map((n) => n.path)).toEqual(['/', '/tasks', '/library', '/qc']);
  });
  it('editors see their queue and the concept library', () => {
    expect(navFor(['editor']).map((n) => n.path)).toEqual(['/', '/tasks', '/library']);
  });
  it('leads and ideation can open requirements and ideation but not brands or user admin', () => {
    expect(navFor(['dept_lead']).map((n) => n.path)).toEqual(['/', '/tasks', '/dashboard', '/requirements', '/ideation', '/library', '/qc', '/shoots', '/talent']);
    expect(navFor(['ideation']).map((n) => n.path)).toEqual(['/', '/tasks', '/requirements', '/ideation', '/library']);
  });
  it('producers and the talent team see shoots and talent, but not requirements or brands', () => {
    expect(navFor(['producer']).map((n) => n.path)).toEqual(['/', '/tasks', '/library', '/shoots', '/talent']);
    expect(navFor(['talent_manager']).map((n) => n.path)).toEqual(['/', '/tasks', '/library', '/shoots', '/talent']);
  });
  it('clients and users with no roles see nothing internal', () => {
    expect(navFor(['client'])).toEqual([]);
    expect(navFor([])).toEqual([]);
  });
});

describe('nextSteps', () => {
  const rules: TransitionRule[] = [
    { entity: 'task', from_state: 'ready', to_state: 'in_progress', allowed_roles: ['editor', 'dept_lead'], requires_reason: false },
    { entity: 'task', from_state: 'ready', to_state: 'cancelled', allowed_roles: ['dept_lead'], requires_reason: true },
    { entity: 'task', from_state: 'ready', to_state: 'blocked', allowed_roles: ['editor'], requires_reason: true },
    { entity: 'requirement', from_state: 'ready', to_state: 'x', allowed_roles: ['editor'], requires_reason: false },
  ];
  it('offers only steps the role may take, and never "blocked" (it has its own form)', () => {
    expect(nextSteps(rules, 'task', 'ready', ['editor']).map((r) => r.to_state)).toEqual(['in_progress']);
    expect(nextSteps(rules, 'task', 'ready', ['dept_lead']).map((r) => r.to_state)).toEqual(['in_progress', 'cancelled']);
  });
});

describe('label', () => {
  it('turns states into readable labels', () => {
    expect(label('revision_requested')).toBe('Revision requested');
  });
});
