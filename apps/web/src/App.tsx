import type { ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './auth/AuthContext';
import { supabaseConfigured } from './lib/supabase';
import { hasAnyRole, navFor } from './lib/access';
import type { Role } from './lib/types';
import { Shell } from './components/Shell';
import { Centered } from './components/ui';
import { LoginPage } from './pages/LoginPage';
import { SetPasswordPage } from './pages/SetPasswordPage';
import { SignUpPage } from './pages/SignUpPage';
import { TaskWorkPage } from './pages/TaskWorkPage';
import { OutputSpecsPage } from './pages/OutputSpecsPage';
import { QcQueuePage, QcReviewPage } from './pages/QcPages';
import { DashboardPage } from './pages/DashboardPage';
import { TasksPage, TaskDetailPage } from './pages/TaskPages';
import { DeliveryListPage, DeliveryDetailPage } from './pages/DeliveryPages';
import { QueuePage } from './pages/QueuePage';
import { BrandsPage } from './pages/BrandsPage';
import { UsersPage } from './pages/UsersPage';
import { BrandPage } from './pages/BrandPage';
import { RequirementsPage } from './pages/RequirementsPage';
import { RequirementFormPage } from './pages/RequirementFormPage';
import { RequirementDetailPage } from './pages/RequirementDetailPage';
import { IdeationPage } from './pages/IdeationPage';
import { ConceptPage } from './pages/ConceptPage';
import { LibraryPage } from './pages/LibraryPage';
import { ShootsPage } from './pages/ShootsPage';
import { ShootDetailPage } from './pages/ShootDetailPage';
import { TalentPage } from './pages/TalentPage';

export function App() {
  if (!supabaseConfigured) return <NotConfigured />;
  return (
    <AuthProvider>
      <BrowserRouter>
        <AppRoutes />
      </BrowserRouter>
    </AuthProvider>
  );
}

function AppRoutes() {
  const { loading, session, access } = useAuth();
  if (loading) return <Centered>Loading…</Centered>;

  return (
    <Routes>
      <Route path="/set-password" element={<SetPasswordPage />} />
      <Route path="/sign-up" element={<SignUpPage />} />
      {!session ? (
        <Route path="*" element={<LoginPage />} />
      ) : access?.status !== 'active' || navFor(access.roles).length === 0 ? (
        <Route path="*" element={<NoAccess status={access?.status} />} />
      ) : (
        <Route element={<Shell />}>
          <Route index element={<QueuePage />} />
          <Route path="requirements" element={<RequireRole roles={['admin', 'ops_manager', 'dept_lead', 'ideation']}><RequirementsPage /></RequireRole>} />
          <Route path="requirements/new" element={<RequireRole roles={['admin', 'ops_manager', 'dept_lead']}><RequirementFormPage /></RequireRole>} />
          <Route path="requirements/:id" element={<RequireRole roles={['admin', 'ops_manager', 'dept_lead', 'ideation']}><RequirementDetailPage /></RequireRole>} />
          <Route path="requirements/:id/edit" element={<RequireRole roles={['admin', 'ops_manager', 'dept_lead']}><RequirementFormPage /></RequireRole>} />
          <Route path="ideation" element={<RequireRole roles={['admin', 'ops_manager', 'dept_lead', 'ideation']}><IdeationPage /></RequireRole>} />
          <Route path="creatives/:creativeId/concept" element={<RequireRole roles={['admin', 'ops_manager', 'dept_lead', 'ideation']}><ConceptPage /></RequireRole>} />
          <Route path="concepts/:conceptId" element={<ConceptPage />} />
          <Route path="library" element={<LibraryPage />} />
          <Route path="shoots" element={<RequireRole roles={['admin', 'ops_manager', 'producer', 'dept_lead', 'talent_manager']}><ShootsPage /></RequireRole>} />
          <Route path="shoots/:id" element={<RequireRole roles={['admin', 'ops_manager', 'producer', 'dept_lead', 'talent_manager']}><ShootDetailPage /></RequireRole>} />
          <Route path="talent" element={<RequireRole roles={['admin', 'ops_manager', 'producer', 'dept_lead', 'talent_manager']}><TalentPage /></RequireRole>} />
          <Route path="brands" element={<RequireRole roles={['admin', 'ops_manager']}><BrandsPage /></RequireRole>} />
          <Route path="brands/:id" element={<RequireRole roles={['admin', 'ops_manager']}><BrandPage /></RequireRole>} />
          <Route path="tasks" element={<RequireRole roles={['admin', 'ops_manager', 'dept_lead', 'ideation', 'talent_manager', 'producer', 'editor', 'designer', 'qc_reviewer']}><TasksPage /></RequireRole>} />
          <Route path="tasks/:id" element={<RequireRole roles={['admin', 'ops_manager', 'dept_lead', 'ideation', 'talent_manager', 'producer', 'editor', 'designer', 'qc_reviewer']}><TaskDetailPage /></RequireRole>} />
          <Route path="dashboard" element={<RequireRole roles={['admin', 'ops_manager', 'dept_lead']}><DashboardPage /></RequireRole>} />
          <Route path="qc" element={<RequireRole roles={['admin', 'ops_manager', 'dept_lead', 'qc_reviewer']}><QcQueuePage /></RequireRole>} />
          <Route path="qc/:id" element={<RequireRole roles={['admin', 'ops_manager', 'dept_lead', 'qc_reviewer']}><QcReviewPage /></RequireRole>} />
          <Route path="delivery" element={<RequireRole roles={['admin', 'ops_manager']}><DeliveryListPage /></RequireRole>} />
          <Route path="delivery/:id" element={<RequireRole roles={['admin', 'ops_manager']}><DeliveryDetailPage /></RequireRole>} />
          <Route path="work/:id" element={<RequireRole roles={['admin', 'ops_manager', 'dept_lead', 'editor', 'designer', 'qc_reviewer']}><TaskWorkPage /></RequireRole>} />
          <Route path="admin/output-specs" element={<RequireRole roles={['admin', 'ops_manager']}><OutputSpecsPage /></RequireRole>} />
          <Route path="admin/users" element={<RequireRole roles={['admin']}><UsersPage /></RequireRole>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      )}
    </Routes>
  );
}

/** Hides screens a role has no use for. The database is what actually enforces access. */
function RequireRole({ roles, children }: { roles: Role[]; children: ReactNode }) {
  const { access } = useAuth();
  return hasAnyRole(access?.roles ?? [], roles) ? <>{children}</> : <Navigate to="/" replace />;
}

function NoAccess({ status }: { status?: string }) {
  const { signOut } = useAuth();
  const message =
    status === 'invited'
      ? 'Your invite has not been completed. Open the link in your invite email to set a password.'
      : status === 'deactivated'
        ? 'This account has been deactivated. Contact your admin if this is a mistake.'
        : 'Your account has no access yet. Ask an admin to assign you a role.';
  return (
    <Centered>
      <div className="card stack">
        <h1>No access</h1>
        <p>{message}</p>
        <button type="button" onClick={signOut}>Sign out</button>
      </div>
    </Centered>
  );
}

function NotConfigured() {
  return (
    <Centered>
      <div className="card stack">
        <h1>PROJECT ZERØ</h1>
        <p>
          The backend is not configured. Copy <code>.env.example</code> to <code>apps/web/.env.local</code> and set
          <code> VITE_NEON_AUTH_URL</code> and <code>VITE_NEON_DATA_API_URL</code>.
        </p>
      </div>
    </Centered>
  );
}
