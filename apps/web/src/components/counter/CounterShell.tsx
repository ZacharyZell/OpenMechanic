'use client';

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  BarChart3,
  BellRing,
  CalendarClock,
  ChevronDown,
  Command,
  FileDown,
  FilePlus2,
  LayoutGrid,
  Package,
  Search,
  Settings,
  Upload,
  Users,
} from 'lucide-react';
import { AppTopBar, Badge } from '@/components/ui';
import {
  authApi,
  dispatchApi,
  exportApi,
  type AuthSessionResponse,
} from '@/lib/api-client';
import { useTheme } from '@/lib/theme';
import { useCounterShortcuts } from '@/lib/keyboard/useCounterShortcuts';
import {
  CommandPalette,
  type ScopedRoCommandContext,
} from './CommandPalette';
import {
  normalizeDispatchCards,
  type NormalizedDispatchCard,
} from './ro-types';

interface CounterShellContextValue {
  session: AuthSessionResponse | null;
  authChecked: boolean;
  setRoCommandContext: (ctx: ScopedRoCommandContext | null) => void;
  setSlashHandler: (fn: (() => void) | null) => void;
  openPalette: () => void;
  shortcutLabel: string;
  intakeLabel: string;
  dispatchLabel: string;
  triggerExport: (kind: 'csv' | 'iif' | 'backup') => void;
}

const CounterShellContext = createContext<CounterShellContextValue | null>(null);

export function useCounterShell(): CounterShellContextValue {
  const ctx = useContext(CounterShellContext);
  if (!ctx) {
    throw new Error('useCounterShell must be used inside CounterShell');
  }
  return ctx;
}

export function CounterShell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const { toggleTheme } = useTheme();

  const [session, setSession] = useState<AuthSessionResponse | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [exportsOpen, setExportsOpen] = useState(false);
  const [recentRos, setRecentRos] = useState<NormalizedDispatchCard[]>([]);
  const [roContext, setRoContext] = useState<ScopedRoCommandContext | null>(null);
  const [slashHandler, setSlashHandlerState] = useState<(() => void) | null>(null);
  const [exportStatus, setExportStatus] = useState<string | null>(null);

  const setSlashHandler = useCallback((fn: (() => void) | null) => {
    setSlashHandlerState(() => fn);
  }, []);

  useEffect(() => {
    let cancelled = false;
    authApi
      .me()
      .then((res) => {
        if (!cancelled) setSession(res);
      })
      .catch(() => {
        if (!cancelled) setSession(null);
      })
      .finally(() => {
        if (!cancelled) setAuthChecked(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!paletteOpen || recentRos.length > 0) return;
    dispatchApi
      .list()
      .then((res) => {
        setRecentRos(normalizeDispatchCards(res));
      })
      .catch(() => {
        // Ignore when unauthenticated
      });
  }, [paletteOpen, recentRos.length]);

  const handleTogglePalette = useCallback(() => {
    setExportsOpen(false);
    setPaletteOpen((prev) => !prev);
  }, []);

  const handleNewIntake = useCallback(() => {
    setExportsOpen(false);
    router.push('/counter/intake');
  }, [router]);

  const handleSchedule = useCallback(() => {
    setExportsOpen(false);
    router.push('/counter/schedule');
  }, [router]);

  const handleDispatchBoard = useCallback(() => {
    setExportsOpen(false);
    router.push('/counter');
  }, [router]);

  const handleNavigateParts = useCallback(() => {
    setExportsOpen(false);
    router.push('/counter/parts');
  }, [router]);

  const shortcuts = useCounterShortcuts({
    onTogglePalette: handleTogglePalette,
    onNewIntake: handleNewIntake,
    onSchedule: handleSchedule,
    onDispatchBoard: handleDispatchBoard,
    onNavigateParts: handleNavigateParts,
    onSlashTrigger: slashHandler ?? undefined,
  });

  const triggerExport = useCallback(async (kind: 'csv' | 'iif' | 'backup') => {
    setExportsOpen(false);
    const url =
      kind === 'backup'
        ? exportApi.getFullBackupUrl()
        : exportApi.getAccountingExportUrl(kind);

    try {
      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) {
        setExportStatus(`Export failed (${res.status})`);
        return;
      }
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objectUrl;
      a.download =
        kind === 'csv'
          ? 'openmechanic-accounting.csv'
          : kind === 'iif'
            ? 'openmechanic-quickbooks.iif'
            : 'openmechanic-shop-backup.json';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(objectUrl);
      setExportStatus(`Downloaded ${kind.toUpperCase()} export`);
      setTimeout(() => setExportStatus(null), 3000);
    } catch {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  }, []);

  async function handleLogout() {
    await authApi.logout().catch(() => undefined);
    setSession(null);
    router.push('/');
  }

  const activeSurface = pathname.startsWith('/counter/parts')
    ? 'parts'
    : pathname.startsWith('/counter/followups')
      ? 'schedule'
      : pathname.startsWith('/counter/schedule')
        ? 'schedule'
      : pathname.startsWith('/counter/customers')
        ? 'customers'
        : pathname.startsWith('/counter/reports')
          ? 'reports'
          : pathname.startsWith('/counter/import')
            ? 'import'
            : pathname.startsWith('/counter/settings')
              ? 'settings'
              : 'counter';

  const contextValue = useMemo<CounterShellContextValue>(
    () => ({
      session,
      authChecked,
      setRoCommandContext: setRoContext,
      setSlashHandler,
      openPalette: () => setPaletteOpen(true),
      shortcutLabel: shortcuts.paletteLabel,
      intakeLabel: shortcuts.intakeLabel,
      dispatchLabel: shortcuts.dispatchLabel,
      triggerExport,
    }),
    [
      session,
      authChecked,
      setSlashHandler,
      shortcuts.paletteLabel,
      shortcuts.intakeLabel,
      shortcuts.dispatchLabel,
      triggerExport,
    ],
  );

  const navLinks = [
    {
      href: '/counter',
      label: 'Dispatch',
      shortcut: null,
      active: pathname === '/counter',
      Icon: LayoutGrid,
    },
    {
      href: '/counter/intake',
      label: 'Intake',
      shortcut: shortcuts.intakeLabel,
      active: pathname.startsWith('/counter/intake'),
      Icon: FilePlus2,
    },
    {
      href: '/counter/schedule',
      label: 'Schedule',
      shortcut: shortcuts.dispatchLabel,
      active: pathname.startsWith('/counter/schedule'),
      Icon: CalendarClock,
    },
    {
      href: '/counter/followups',
      label: 'Follow-ups',
      shortcut: null,
      active: pathname.startsWith('/counter/followups'),
      Icon: BellRing,
    },
    {
      href: '/counter/customers',
      label: 'CRM',
      shortcut: null,
      active: pathname.startsWith('/counter/customers'),
      Icon: Users,
    },
    {
      href: '/counter/parts',
      label: 'Parts Hub',
      shortcut: null,
      active: pathname.startsWith('/counter/parts'),
      Icon: Package,
    },
    {
      href: '/counter/reports',
      label: 'Reports',
      shortcut: null,
      active: pathname.startsWith('/counter/reports'),
      Icon: BarChart3,
    },
    {
      href: '/counter/import',
      label: 'Import',
      shortcut: null,
      active: pathname.startsWith('/counter/import'),
      Icon: Upload,
    },
    {
      href: '/counter/settings',
      label: 'Settings',
      shortcut: null,
      active: pathname.startsWith('/counter/settings'),
      Icon: Settings,
    },
  ];

  return (
    <CounterShellContext.Provider value={contextValue}>
      <div className="density-compact min-h-safe-screen flex flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
        <AppTopBar
          activeSurface={activeSurface}
          user={
            session
              ? {
                  fullName: session.user.full_name,
                  roleCode: session.activeShop.role_code,
                  shopName: session.activeShop.shop_name,
                }
              : null
          }
          onLogout={handleLogout}
          rightSlot={
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              data-testid="cmd-palette-trigger"
              aria-label={`Open command palette (${shortcuts.paletteLabel})`}
              className="inline-flex items-center gap-1.5 min-h-[36px] px-2.5 py-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)] text-xs font-semibold cursor-pointer whitespace-nowrap"
            >
              <Search className="h-3.5 w-3.5 text-[var(--text-muted)]" aria-hidden="true" />
              <span className="hidden md:inline">Actions</span>
              <span className="mono-code text-[11px] px-1.5 py-0.5 rounded bg-[var(--bg-surface-alt)] border border-[var(--border-subtle)]">
                {shortcuts.paletteLabel}
              </span>
            </button>
          }
        />

        {/* Service Counter Sub-Navigation Bar */}
        <div className="no-print w-full border-b border-[var(--border-subtle)] bg-[var(--bg-surface-alt)]">
          <div className="max-w-[1600px] mx-auto px-3 sm:px-5 py-1.5 flex flex-wrap items-center justify-between gap-2">
            <nav
              aria-label="Service Counter navigation"
              className="flex flex-wrap items-center gap-1.5"
            >
              {navLinks.map(({ href, label, shortcut, active, Icon }) => (
                <Link
                  key={href}
                  href={href}
                  aria-current={active ? 'page' : undefined}
                  className={[
                    'inline-flex items-center gap-1.5 min-h-[32px] px-2.5 py-1 rounded-md text-xs font-semibold transition-colors whitespace-nowrap',
                    active
                      ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                      : 'bg-[var(--bg-canvas)] text-[var(--text-primary)] border border-[var(--border-subtle)] hover:bg-[var(--bg-surface)]',
                  ].join(' ')}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{label}</span>
                  {shortcut && (
                    <span
                      className={[
                        'mono-code text-[10px] px-1 rounded',
                        active
                          ? 'bg-black/20 text-white'
                          : 'bg-[var(--bg-surface-alt)] text-[var(--text-muted)]',
                      ].join(' ')}
                    >
                      {shortcut}
                    </span>
                  )}
                </Link>
              ))}

              {/* Free Exports Dropdown */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setExportsOpen((prev) => !prev)}
                  aria-expanded={exportsOpen}
                  data-testid="counter-exports-menu"
                  className="inline-flex items-center gap-1.5 min-h-[32px] px-2.5 py-1 rounded-md text-xs font-semibold bg-[var(--bg-canvas)] text-[var(--text-primary)] border border-[var(--border-subtle)] hover:bg-[var(--bg-surface)] cursor-pointer whitespace-nowrap"
                >
                  <FileDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Exports</span>
                  <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
                </button>
                {exportsOpen && (
                  <div
                    role="menu"
                    className="absolute left-0 mt-1 z-30 w-56 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] shadow-lg p-1.5 flex flex-col gap-1"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => void triggerExport('csv')}
                      className="w-full text-left px-2.5 py-2 rounded-md text-xs font-medium hover:bg-[var(--bg-surface-alt)] cursor-pointer flex items-center justify-between"
                    >
                      <span>Accounting CSV</span>
                      <Badge variant="pass">Free</Badge>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => void triggerExport('iif')}
                      className="w-full text-left px-2.5 py-2 rounded-md text-xs font-medium hover:bg-[var(--bg-surface-alt)] cursor-pointer flex items-center justify-between"
                    >
                      <span>QuickBooks IIF</span>
                      <Badge variant="pass">Free</Badge>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => void triggerExport('backup')}
                      className="w-full text-left px-2.5 py-2 rounded-md text-xs font-medium hover:bg-[var(--bg-surface-alt)] cursor-pointer flex items-center justify-between"
                    >
                      <span>Full JSON Backup</span>
                      <Badge variant="neutral">JSON</Badge>
                    </button>
                  </div>
                )}
              </div>
            </nav>

            <div className="flex items-center gap-2">
              {exportStatus && (
                <Badge variant="pass" size="sm">
                  {exportStatus}
                </Badge>
              )}
              {authChecked && !session && (
                <Link
                  href="/"
                  className="text-xs font-semibold text-[var(--accent-primary)] hover:underline"
                >
                  Sign in required to save changes →
                </Link>
              )}
            </div>
          </div>
        </div>

        {/* Main Counter Surface */}
        <main className="flex-1 w-full max-w-[1600px] mx-auto px-3 sm:px-5 py-4 flex flex-col min-w-0">
          {children}
        </main>

        {/* Persistent 28px Shortcut Hint Footer */}
        <footer className="no-print border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 sm:px-5 py-1.5 text-xs text-[var(--text-muted)]">
          <div className="max-w-[1600px] mx-auto flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span className="inline-flex items-center gap-1">
                <Command className="h-3 w-3" aria-hidden="true" />
                <strong className="mono-code text-[var(--text-secondary)]">
                  [{shortcuts.paletteLabel}]
                </strong>{' '}
                Actions
              </span>
              <span>
                <strong className="mono-code text-[var(--text-secondary)]">
                  [{shortcuts.intakeLabel}]
                </strong>{' '}
                New Intake
              </span>
              <span>
                <strong className="mono-code text-[var(--text-secondary)]">
                  [{shortcuts.dispatchLabel}]
                </strong>{' '}
                Schedule
              </span>
              <span>
                <strong className="mono-code text-[var(--text-secondary)]">[/]</strong>{' '}
                Canned Job
              </span>
              <span className="hidden sm:inline">
                <strong className="mono-code text-[var(--text-secondary)]">[Enter]</strong>{' '}
                Edit Cell ·{' '}
                <strong className="mono-code text-[var(--text-secondary)]">[Tab]</strong>{' '}
                Next Field
              </span>
            </div>
            <span className="hidden md:inline text-[11px]">
              OpenMechanic Service Counter · Zero Seat Taxes
            </span>
          </div>
        </footer>

        <CommandPalette
          open={paletteOpen}
          onClose={() => setPaletteOpen(false)}
          shortcutLabel={shortcuts.paletteLabel}
          intakeLabel={shortcuts.intakeLabel}
          dispatchLabel={shortcuts.dispatchLabel}
          roContext={roContext}
          recentRos={recentRos}
          onNavigate={(href) => router.push(href)}
          onToggleTheme={toggleTheme}
          onDownloadExport={(kind) => void triggerExport(kind)}
        />
      </div>
    </CounterShellContext.Provider>
  );
}
