import { useEffect, useRef } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { navFor } from '../lib/access';
import { ROLE_LABELS } from '../lib/types';

/** On phones tables stack into cards; give each cell its column name so values keep their meaning. */
export function labelCells(root: ParentNode): void {
  root.querySelectorAll('table').forEach((table) => {
    const heads = Array.from(table.querySelectorAll('thead th')).map((th) => th.textContent?.trim() ?? '');
    table.querySelectorAll('tbody tr').forEach((tr) => {
      Array.from(tr.children).forEach((cell, i) => {
        const name = heads[i];
        if (name && cell.getAttribute('data-label') !== name) cell.setAttribute('data-label', name);
      });
    });
  });
}

export function Shell() {
  const content = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = content.current;
    if (!el) return;
    labelCells(el);
    const observer = new MutationObserver(() => labelCells(el));
    observer.observe(el, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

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
      <main className="content" ref={content}>
        <Outlet />
      </main>
    </div>
  );
}
