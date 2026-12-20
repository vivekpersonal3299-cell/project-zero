export type Role =
  | 'admin' | 'ops_manager' | 'dept_lead' | 'ideation' | 'talent_manager'
  | 'producer' | 'editor' | 'designer' | 'qc_reviewer' | 'client';

export const ROLE_LABELS: Record<Role, string> = {
  admin: 'MD / Admin',
  ops_manager: 'Operations manager',
  dept_lead: 'Department lead',
  ideation: 'Ideation / scriptwriter',
  talent_manager: 'Talent manager',
  producer: 'Shoot producer / crew',
  editor: 'Editor',
  designer: 'Designer',
  qc_reviewer: 'QC reviewer',
  client: 'Client',
};

/** Shape returned by the my_access() RPC. */
export interface Access {
  user_id: string;
  human_id: string;
  full_name: string;
  status: 'invited' | 'active' | 'deactivated';
  department_id: string | null;
  roles: Role[];
  brand_ids: string[];
}

export interface TransitionRule {
  entity: string;
  from_state: string;
  to_state: string;
  allowed_roles: Role[];
  requires_reason: boolean;
}

export interface Task {
  id: string;
  human_id: string;
  title: string;
  status: string;
  priority: string;
  due_date: string | null;
  version: number;
  owner_id: string | null;
  reviewer_id: string | null;
  blocked_reason: string | null;
  brands: { code: string } | null;
}

export interface Profile {
  user_id: string;
  human_id: string;
  full_name: string;
  status: Access['status'];
  department_id: string | null;
}

export interface Brand {
  id: string;
  code: string;
  name: string;
  status: 'active' | 'paused' | 'archived';
  version: number;
}

export type Format = 'video' | 'static';
export type AssetKind = 'guideline' | 'offer' | 'logo' | 'product' | 'reference';

export interface BrandDetail extends Brand {
  approval_route: 'internal' | 'client';
  default_turnaround_days: number | null;
}

export interface BrandAsset {
  id: string;
  brand_id: string;
  kind: AssetKind;
  name: string;
  description: string | null;
  url: string | null;
  effective_from: string;
  effective_to: string | null;
  version: number;
}

export interface PlanRow {
  format: Format;
  plan_month: string;
  planned: number;
  carried_in: number;
  target: number;
  approved: number;
  delivered: number;
  remaining: number;
}

export interface RequirementRow {
  id: string;
  human_id: string;
  brand_id: string;
  title: string;
  campaign: string | null;
  objective: string | null;
  brief: string | null;
  due_date: string | null;
  priority: 'low' | 'normal' | 'high' | 'urgent';
  budget: number | null;
  budget_currency: string;
  client_approval_required: boolean;
  owner_id: string | null;
  requester_id: string;
  offer_asset_id: string | null;
  status: string;
  version: number;
  brands: { code: string } | null;
}

export interface CreativeRow {
  id: string;
  human_id: string;
  type: Format;
  status: string;
}

export interface RevisionRow {
  id: number;
  revision_no: number;
  reason: string;
  changed_by: string | null;
  created_at: string;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
}

export interface QueryRow {
  id: string;
  question: string;
  status: 'open' | 'resolved';
  created_at: string;
}
