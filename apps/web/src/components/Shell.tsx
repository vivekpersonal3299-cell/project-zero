import { NavLink, Outlet } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { navFor } from '../lib/access';
import { ROLE_LABELS } from '../lib/types';

export function Shell() {
  const { access, signOut } = useAuth();
  const nav = navFor(access?.roles ?? []);
  return (
    <div className="layout">
      <header className="topbar">
        <span className="brand">PROJECT ZERØ</span>
        <nav aria-label="Main">
          {nav.map((item) => (
            <NavLink key={item.path} to={item.path} end={item.path === '/'}>
              {item.label}
            </NavLink>
          ))}
        </nav>
        <div className="me">
          <span title={access?.roles.map((r) => ROLE_LABELS[r]).join(', ')}>{access?.full_name}</span>
          <button type="button" className="link" onClick={signOut}>
            Sign out
          </button>
        </div>
      </header>
      <main className="content">
        <Outlet />
      </main>
    </div>
  );
}
