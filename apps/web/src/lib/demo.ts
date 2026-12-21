/**
 * Test accounts for trying the system without setting anything up.
 * Shown on the sign-in page ONLY when running locally (`npm run dev`) or when the build sets
 * VITE_DEMO_MODE=true. A normal production build never contains the panel's data path, so no real
 * login has a published password. The accounts exist in the local demo backend and in the demo seed.
 */
export const DEMO_ENABLED: boolean = import.meta.env.DEV || import.meta.env.VITE_DEMO_MODE === 'true';

export interface DemoUser {
  email: string;
  password: string;
  name: string;
  role: string;
  note: string;
}

export const DEMO_USERS: DemoUser[] = [
  { email: 'admin@demo.test', password: 'Demo-Admin-2026', name: 'Asha Admin', role: 'Admin', note: 'Everything, including users and invitations' },
  { email: 'ops@demo.test', password: 'Demo-Ops-2026', name: 'Omar Ops', role: 'Operations manager', note: 'Requirements, brands, shoots, output specs' },
  { email: 'lead@demo.test', password: 'Demo-Lead-2026', name: 'Lena Lead', role: 'Department lead (Editing)', note: 'Assign work, request revisions' },
  { email: 'ideation@demo.test', password: 'Demo-Idea-2026', name: 'Ishaan Ideation', role: 'Ideation', note: 'Write concepts' },
  { email: 'talent@demo.test', password: 'Demo-Talent-2026', name: 'Tara Talent', role: 'Talent manager', note: 'Talent, holds, rights' },
  { email: 'producer@demo.test', password: 'Demo-Prod-2026', name: 'Priya Producer', role: 'Producer', note: 'Plan and run shoots' },
  { email: 'editor@demo.test', password: 'Demo-Editor-2026', name: 'Ethan Editor', role: 'Editor', note: 'Edit queue, submit drafts and finals' },
  { email: 'designer@demo.test', password: 'Demo-Design-2026', name: 'Diya Designer', role: 'Designer', note: 'Design queue, banners and statics' },
  { email: 'qc@demo.test', password: 'Demo-QC-2026', name: 'Quinn QC', role: 'QC reviewer', note: 'Review submitted versions' },
  { email: 'client@demo.test', password: 'Demo-Client-2026', name: 'Cleo Client', role: 'Client', note: 'Sees only approvals for their brand' },
];
