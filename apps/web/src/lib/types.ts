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
