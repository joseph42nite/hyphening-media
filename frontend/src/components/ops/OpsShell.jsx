import React, { useState } from 'react';
import { LogOut, Menu, X } from 'lucide-react';
import logoImg from '../../assets/logo.png';
import './OpsShell.css';

/**
 * The Ops Center frame: top bar, the page list in a left sidebar, and the page.
 *
 * Wide screens get the full sidebar, tablets a strip of icons, and phones (768px
 * and under) a ☰ menu that holds the pages, the user and the logout button.
 *
 *   nav      [{ group: 'Work' | null, items: [{ id, label, icon, badge?, title? }] }]
 *   active   the id of the page showing
 *   onSelect (id) => void
 *   status   optional node beside the logo (the live-sync dot)
 *   actions  optional node in the top bar and the phone menu (the alerts button)
 */
export default function OpsShell({ auth, roleLabel, nav, active, onSelect, onLogout, status, actions, children }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const pick = (id) => { setMenuOpen(false); onSelect(id); };
  const current = nav.flatMap(g => g.items).find(i => i.id === active);

  const navList = (variant) => nav.map((g, gi) => (
    <div key={g.group || gi} className="ops-nav-section">
      {g.group && <div className="ops-nav-group">{g.group}</div>}
      {g.items.map(({ id, label, icon: Icon, badge, title }) => (
        <button
          key={id}
          type="button"
          onClick={() => pick(id)}
          className={`ops-nav-item${active === id ? ' is-active' : ''}`}
          aria-current={active === id ? 'page' : undefined}
          title={variant === 'rail' ? (badge ? `${label} (${badge})` : label) : title}
        >
          {Icon && <Icon size={17} className="ops-nav-icon" />}
          <span className="ops-nav-label">{label}</span>
          {badge ? <span className="ops-nav-badge">{badge > 99 ? '99+' : badge}</span> : null}
        </button>
      ))}
    </div>
  ));

  return (
    <div className="dashboard-wrapper ops-shell">
      <div className="dashboard-ambient-glow" />
      <div className="dashboard-vignette" />

      <header className="dashboard-header">
        <div className="dashboard-header-main">
          <div className="dashboard-header-left">
            <span onClick={() => pick(nav[0]?.items[0]?.id)} style={{ display: 'flex', alignItems: 'center', height: '40px', cursor: 'pointer' }}>
              <img src={logoImg} alt="Hyphening Media" style={{ height: '80px', width: 'auto' }} />
            </span>
            {status}
            {current && <span className="ops-current-page">{current.label}</span>}
          </div>

          <div className="dashboard-header-right dashboard-header-desktop-right">
            {actions}
            <div className="dashboard-user-info">
              <div className="dashboard-user-name">{auth?.name}</div>
              <div className="dashboard-user-role">{roleLabel}</div>
            </div>
            <button onClick={onLogout} className="btn btn-secondary btn-logout">
              <LogOut size={16} /> <span>Logout</span>
            </button>
          </div>

          <button
            className="dashboard-mobile-menu-toggle"
            onClick={() => setMenuOpen(o => !o)}
            aria-label={menuOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={menuOpen}
          >
            {menuOpen ? <X size={20} strokeWidth={3} /> : <Menu size={20} strokeWidth={3} />}
          </button>
        </div>

        {menuOpen && (
          <div className="dashboard-mobile-drawer">
            <nav className="ops-drawer-nav" aria-label="Pages">{navList('drawer')}</nav>
            <div className="dashboard-mobile-drawer-user">
              <div>
                <div className="dashboard-mobile-drawer-name">{auth?.name}</div>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{auth?.email}</div>
              </div>
              <span className="dashboard-mobile-drawer-role">{roleLabel}</span>
            </div>
            {actions}
            <button onClick={onLogout} className="btn btn-secondary ops-drawer-logout">
              <LogOut size={16} /> Logout
            </button>
          </div>
        )}
      </header>

      <div className="ops-layout">
        <nav className="ops-sidebar" aria-label="Pages">{navList('rail')}</nav>
        <main className="ops-main">{children}</main>
      </div>
    </div>
  );
}

/** The role as the top bar shows it: ops_social_media_manager → "social media manager". */
export const roleLabelOf = (role) => (role || '').replace('ops_', '').replaceAll('_', ' ');
