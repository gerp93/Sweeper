import { ReactNode, useEffect, useRef, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import './Layout.css';
import { useRightSidebarSheet, useRightSidebarState } from '../context/RightSidebarContext';
import { useTableCellLabels } from '../utils/tableLabels';
import FeeReminderBanner from './FeeReminderBanner';
import SimplefinSyncBanner from './SimplefinSyncBanner';
import logo from '../assets/logo.png';

type IconName = 'ledger' | 'import' | 'reconcile' | 'projections' | 'accounts' | 'cash' | 'settings';

interface NavItem {
  to: string;
  label: string;
  icon: IconName;
  end?: boolean;
  /** On a phone: in the bottom bar (true) or behind its "More" button (false). */
  primary: boolean;
}

const NAV_ITEMS: NavItem[] = [
  { to: '/', label: 'Transactions', icon: 'ledger', end: true, primary: true },
  { to: '/import', label: 'Import', icon: 'import', primary: true },
  { to: '/reconcile', label: 'Reconcile', icon: 'reconcile', primary: true },
  { to: '/projections', label: 'Projections', icon: 'projections', primary: true },
  { to: '/accounts', label: 'Accounts', icon: 'accounts', primary: false },
  { to: '/cash', label: 'Cash Tracker', icon: 'cash', primary: false },
  { to: '/settings', label: 'Settings', icon: 'settings', primary: false },
];

const PRIMARY_ITEMS = NAV_ITEMS.filter((item) => item.primary);
const MORE_ITEMS = NAV_ITEMS.filter((item) => !item.primary);

// Simple 24px stroke icons for the phone's bottom bar. Drawn inline so there is nothing to load and they take the
// text color of whatever theme is active.
const ICON_PATHS: Record<IconName | 'more', ReactNode> = {
  ledger: (
    <>
      <path d="M6 3h12v18l-3-2-3 2-3-2-3 2z" />
      <path d="M9 8h6M9 12h6" />
    </>
  ),
  import: (
    <>
      <path d="M12 4v11M8 11l4 4 4-4" />
      <path d="M5 19h14" />
    </>
  ),
  reconcile: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M8 12.5l3 3 5-6" />
    </>
  ),
  projections: (
    <>
      <path d="M4 19V5" />
      <path d="M4 19h16" />
      <path d="M8 15l4-4 3 3 5-6" />
    </>
  ),
  accounts: (
    <>
      <circle cx="9" cy="8" r="3.2" />
      <path d="M3 20c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5" />
      <path d="M16 5.2a3 3 0 010 5.6M18.5 14.8c1.6.8 2.5 2.4 2.5 5.2" />
    </>
  ),
  cash: (
    <>
      <rect x="3" y="6" width="18" height="12" rx="2" />
      <circle cx="12" cy="12" r="2.6" />
      <path d="M6.5 9.5v.01M17.5 14.5v.01" />
    </>
  ),
  settings: (
    <>
      <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
      <circle cx="16" cy="7" r="2" />
      <circle cx="8" cy="17" r="2" />
    </>
  ),
  more: (
    <>
      <circle cx="5" cy="12" r="1.4" />
      <circle cx="12" cy="12" r="1.4" />
      <circle cx="19" cy="12" r="1.4" />
    </>
  ),
};

function Icon({ name }: { name: IconName | 'more' }) {
  return (
    <svg
      className="mobile-nav-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {ICON_PATHS[name]}
    </svg>
  );
}

function pageTitle(pathname: string): string {
  const match = NAV_ITEMS.find((item) => (item.end ? pathname === item.to : pathname.startsWith(item.to)));
  return match?.label ?? 'Sweeper';
}

export default function Layout({ children }: { children: ReactNode }) {
  const { content: rightSidebarContent, collapsed: rightSidebarCollapsed } = useRightSidebarState();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [rightSheetOpen, setRightSheetOpen] = useRightSidebarSheet();
  const location = useLocation();
  const mainRef = useRef<HTMLElement>(null);

  // Phone layout: label table cells for the card view (see utils/tableLabels.ts).
  useTableCellLabels(() => mainRef.current);

  // Going to another page closes whatever sheet was open, and a page without a right-hand rail has nothing to show.
  useEffect(() => {
    setSheetOpen(false);
    setRightSheetOpen(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname]);
  useEffect(() => {
    if (!rightSidebarContent) setRightSheetOpen(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rightSidebarContent]);

  const anySheetOpen = sheetOpen || rightSheetOpen;
  useEffect(() => {
    if (!anySheetOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSheetOpen(false);
        setRightSheetOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anySheetOpen]);

  const moreActive = MORE_ITEMS.some((item) => location.pathname.startsWith(item.to));

  return (
    <div className="app-root">
      <header className="mobile-topbar">
        <img src={logo} alt="" className="mobile-topbar-logo" />
        <span className="mobile-topbar-title">{pageTitle(location.pathname)}</span>
      </header>
      <FeeReminderBanner />
      <SimplefinSyncBanner />
      <div className="app-shell">
        <nav className="sidebar sidebar-left" aria-label="Main">
          <div className="sidebar-title">
            <img src={logo} alt="" className="sidebar-logo" />
            Sweeper
          </div>
          <ul>
            {NAV_ITEMS.map((item) => (
              <li key={item.to}>
                <NavLink to={item.to} end={item.end} className={({ isActive }) => (isActive ? 'active' : '')}>
                  {item.label}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
        <main className="main-content" ref={mainRef}>
          {children}
        </main>
        {rightSidebarContent && (
          <nav
            className={`sidebar sidebar-right${rightSidebarCollapsed ? ' collapsed' : ''}${rightSheetOpen ? ' sheet-open' : ''}`}
            aria-label="Months"
          >
            {rightSidebarContent}
          </nav>
        )}
      </div>

      {/* Phone layout only (hidden on a wider screen by index.css): the bottom tab bar and its "More" sheet, and the
          dimmed backdrop that closes whichever sheet is open. */}
      <div
        className={`sheet-backdrop${anySheetOpen ? ' open' : ''}`}
        onClick={() => {
          setSheetOpen(false);
          setRightSheetOpen(false);
        }}
      />
      <div className={`more-sheet${sheetOpen ? ' open' : ''}`} role="dialog" aria-label="More pages" aria-hidden={!sheetOpen}>
        <div className="sheet-grabber" />
        <ul>
          {MORE_ITEMS.map((item) => (
            <li key={item.to}>
              <NavLink to={item.to} className={({ isActive }) => (isActive ? 'active' : '')} tabIndex={sheetOpen ? 0 : -1}>
                <Icon name={item.icon} />
                {item.label}
              </NavLink>
            </li>
          ))}
        </ul>
      </div>
      <nav className="mobile-nav" aria-label="Main">
        {PRIMARY_ITEMS.map((item) => (
          <NavLink key={item.to} to={item.to} end={item.end} className={({ isActive }) => (isActive ? 'active' : '')}>
            <Icon name={item.icon} />
            <span>{item.label}</span>
          </NavLink>
        ))}
        <button
          type="button"
          className={moreActive || sheetOpen ? 'active' : ''}
          aria-expanded={sheetOpen}
          onClick={() => {
            setRightSheetOpen(false);
            setSheetOpen((v) => !v);
          }}
        >
          <Icon name="more" />
          <span>More</span>
        </button>
      </nav>
    </div>
  );
}
