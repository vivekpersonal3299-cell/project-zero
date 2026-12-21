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
  creative_id?: string | null;
  departments?: { code: string } | null;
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

// ---- Phase 3: ideation ------------------------------------------------------
export type ConceptStatus = 'draft' | 'submitted' | 'approved' | 'rejected' | 'change_requested' | 'cancelled';
export type ProductionRoute = 'shoot' | 'existing_footage' | 'design';

export interface ConceptRow {
  id: string;
  human_id: string;
  brand_id: string;
  requirement_id: string;
  creative_id: string;
  format: Format;
  angle: string | null;
  product_asset_id: string | null;
  tags: string[];
  status: ConceptStatus;
  approved_version_id: string | null;
  approved_at: string | null;
  version: number;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface ConceptVersionRow {
  id: string;
  concept_id: string;
  version_no: number;
  hook: string | null;
  script: string | null;
  storyboard: string | null;
  static_brief: string | null;
  production_route: ProductionRoute | null;
  offer_asset_id: string | null;
  source_verified: boolean;
  source_verified_by: string | null;
  source_verified_at: string | null;
  source_note: string | null;
  change_note: string | null;
  created_by: string;
  created_at: string;
  submitted_at: string | null;
}

export interface ConceptReviewRow {
  id: string;
  version_id: string;
  decision: 'approved' | 'rejected';
  feedback: string | null;
  decided_by: string;
  decided_at: string;
  route: ProductionRoute | null;
  task_id: string | null;
  invalidated_at: string | null;
  invalidated_reason: string | null;
}

export interface ConceptLinkRow {
  id: string;
  concept_id: string;
  url: string;
  label: string | null;
  approved: boolean;
  approved_by: string | null;
  approved_at: string | null;
  added_by: string;
  created_at: string;
}

export interface LibraryRow {
  concept_id: string;
  human_id: string;
  brand_id: string;
  brand_code: string;
  creative_human_id: string;
  format: Format;
  angle: string | null;
  product_name: string | null;
  tags: string[];
  status: ConceptStatus;
  approved: boolean;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
  headline: string;
  version_no: number;
}

// ---- Phase 4: talent and shoots ----------------------------------------------
export type ShootStatus = 'planned' | 'ready' | 'completed' | 'cancelled';
export type ShootCreativeStatus = 'planned' | 'captured' | 'open' | 'reshoot' | 'removed';
export type BookingStatus = 'hold' | 'confirmed' | 'cancelled' | 'replaced' | 'attended' | 'no_show';
export type ExpenseStatus = 'within_budget' | 'pending_approval' | 'escalated' | 'approved_overspend';

export interface ShootRow {
  id: string;
  human_id: string;
  title: string;
  location: string;
  starts_at: string;
  ends_at: string;
  producer_id: string;
  status: ShootStatus;
  ready_override_reason: string | null;
  ready_override_at: string | null;
  plan_revision: number;
  completed_at: string | null;
  completion_notes: string | null;
  cancel_reason: string | null;
  version: number;
  created_by: string;
}

export interface ShootCreativeRow {
  id: string;
  shoot_id: string;
  creative_id: string;
  brand_id: string;
  status: ShootCreativeStatus;
  captured_takes: number | null;
  usable_takes: number | null;
  footage_url: string | null;
  missing_shots: string | null;
  notes: string | null;
  reshoot_of_id: string | null;
  reshoot_reason: string | null;
}

export interface ChecklistItemRow {
  id: string;
  shoot_id: string;
  code: string;
  label: string;
  mandatory: boolean;
  done: boolean;
  note: string | null;
}

export interface ShootConflictRow {
  kind: 'producer' | 'crew' | 'location' | 'talent';
  detail: string;
  other_shoot_id: string;
  other_human_id: string;
  other_starts_at: string;
  other_ends_at: string;
}

export interface TalentRow {
  id: string;
  human_id: string;
  display_name: string;
  category: string;
  city: string | null;
  languages: string[];
  skills: string[];
  brand_fit: string[];
  portfolio_url: string | null;
  status: 'active' | 'inactive';
  version: number;
}

export interface TalentPrivateRow {
  talent_id: string;
  contact_phone: string | null;
  contact_email: string | null;
  rate_amount: number | null;
  rate_currency: string;
  agreement_ref: string | null;
  notes: string | null;
}

export interface TalentRequirementRow {
  id: string;
  human_id: string;
  brand_id: string;
  requirement_id: string;
  shoot_id: string;
  role: string;
  quantity: number;
  needed_from: string;
  needed_to: string;
  budget: number | null;
  usage_required: boolean;
  usage_territory: string | null;
  usage_media: string[];
  status: 'open' | 'fulfilled' | 'cancelled';
  version: number;
}

export interface BookingRow {
  id: string;
  human_id: string;
  brand_id: string;
  requirement_id: string;
  shoot_id: string;
  talent_id: string;
  starts_at: string;
  ends_at: string;
  status: BookingStatus;
  version: number;
  checked_in_at: string | null;
}

export interface ExpenseRow {
  id: string;
  shoot_id: string;
  category: string;
  description: string;
  approved_amount: number;
  actual_amount: number | null;
  variance: number;
  currency: string;
  attachment_url: string | null;
  explanation: string | null;
  status: ExpenseStatus;
  version: number;
}

export interface RightsExpiryRow {
  rights_id: string;
  talent_name: string;
  brand_code: string;
  territory: string;
  rights_end: string;
  days_left: number;
  state: 'expired' | 'expiring';
}
