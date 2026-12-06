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
  Banknote,
  BarChart3,
  BellRing,
  BookOpenCheck,
  Boxes,
  Building2,
  CalendarClock,
  CalendarRange,
  CarFront,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Command,
  Database,
  FileDown,
  FilePlus2,
  KeyRound,
  Landmark,
  LayoutGrid,
  ListChecks,
  LogIn,
  LogOut,
  Megaphone,
  Menu,
  MessageSquare,
  Package,
  Rocket,
  Search,
  Settings,
  ShieldCheck,
  Truck,
  Upload,
  Users,
  Wrench,
  X,
  type LucideIcon,
} from 'lucide-react';
import { Badge, Button, Input, ModalSheet, ThemeToggle } from '@/components/ui';
import { AccountSecurityModal } from '@/components/counter/team/AccountSecurityModal';
import {
  ApiError,
  authApi,
  dispatchApi,
  exportApi,
  getEventsStreamUrl,
  inboxApi,
  resolveApiAssetUrl,
  setupApi,
  type AuthSessionResponse,
} from '@/lib/api-client';
import {
  ROLE_DISPLAY_LABELS,
  formatEnumDisplayLabel,
} from '@/lib/display-labels';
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

export type CounterUiMode = 'simple' | 'pro';

interface CounterShellContextValue {
  session: AuthSessionResponse | null;
  authChecked: boolean;
  uiMode: CounterUiMode;
  setUiMode: (mode: CounterUiMode) => void;
  refreshSession: () => Promise<void>;
  setRoCommandContext: (ctx: ScopedRoCommandContext | null) => void;
  setSlashHandler: (fn: (() => void) | null) => void;
  openPalette: () => void;
  shortcutLabel: string;
  intakeLabel: string;
  dispatchLabel: string;
  triggerExport: (kind: 'csv' | 'iif' | 'backup') => void;
}

const CounterShellContext = createContext<CounterShellContextValue | null>(null);

const UI_MODE_STORAGE_KEY = 'om.counter.uiMode';
const SIDEBAR_STORAGE_KEY = 'om.counter.sidebarCollapsed';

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
  const [uiMode, setUiModeState] = useState<CounterUiMode>('simple');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [exportsOpen, setExportsOpen] = useState(false);
  const [moreToolsOpen, setMoreToolsOpen] = useState(false);
  const [recentRos, setRecentRos] = useState<NormalizedDispatchCard[]>([]);
  const [roContext, setRoContext] = useState<ScopedRoCommandContext | null>(null);
  const [slashHandler, setSlashHandlerState] = useState<(() => void) | null>(null);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [addShopOpen, setAddShopOpen] = useState(false);
  const [newShopName, setNewShopName] = useState('');
  const [newShopSlug, setNewShopSlug] = useState('');
  const [addingShop, setAddingShop] = useState(false);
  const [addShopError, setAddShopError] = useState<string | null>(null);
  const [unreadInboxCount, setUnreadInboxCount] = useState<number>(0);
  const [securityModalOpen, setSecurityModalOpen] = useState(false);

  const setSlashHandler = useCallback((fn: (() => void) | null) => {
    setSlashHandlerState(() => fn);
  }, []);

  // Load persisted Simple/Pro mode & collapsed sidebar state
  useEffect(() => {
    try {
      const savedMode = window.localStorage.getItem(UI_MODE_STORAGE_KEY);
      if (savedMode === 'simple' || savedMode === 'pro') {
        setUiModeState(savedMode);
      }
      const savedCollapsed = window.localStorage.getItem(SIDEBAR_STORAGE_KEY);
      if (savedCollapsed === 'true') {
        setSidebarCollapsed(true);
      }
    } catch {
      // Ignore storage access restrictions
    }
  }, []);

  const setUiMode = useCallback((mode: CounterUiMode) => {
    setUiModeState(mode);
    try {
      window.localStorage.setItem(UI_MODE_STORAGE_KEY, mode);
    } catch {
      // Ignore storage failures
    }
  }, []);

  const toggleSidebarCollapsed = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SIDEBAR_STORAGE_KEY, String(next));
      } catch {
        // Ignore storage failures
      }
      return next;
    });
  }, []);

  const refreshSession = useCallback(async () => {
    try {
      const res = await authApi.me();
      setSession(res);
    } catch {
      setSession(null);
    } finally {
      setAuthChecked(true);
    }
  }, []);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  // Load SMS Inbox unread badge and refresh on incoming/read SSE messages
  const refreshUnreadInbox = useCallback(async () => {
    if (!session) {
      setUnreadInboxCount(0);
      return;
    }
    try {
      const res = await inboxApi.listThreads();
      setUnreadInboxCount(res.total_unread);
    } catch {
      // Ignore if unauthenticated or inbox unavailable
    }
  }, [session]);

  useEffect(() => {
    void refreshUnreadInbox();
  }, [refreshUnreadInbox, pathname]);

  useEffect(() => {
    if (!session) return undefined;
    let es: EventSource | null = null;
    try {
      es = new EventSource(getEventsStreamUrl(), { withCredentials: true });
      const onMsg = () => {
        void refreshUnreadInbox();
      };
      es.addEventListener('comms.message_created', onMsg);
      return () => {
        es?.removeEventListener('comms.message_created', onMsg);
        es?.close();
      };
    } catch {
      return undefined;
    }
  }, [session, refreshUnreadInbox]);

  // Listen for live shop logo / branding updates from Settings
  useEffect(() => {
    const onLogoUpdated = () => {
      void refreshSession();
    };
    window.addEventListener('om:shop-logo-updated', onLogoUpdated);
    return () => {
      window.removeEventListener('om:shop-logo-updated', onLogoUpdated);
    };
  }, [refreshSession]);

  // Close mobile drawer on route change
  useEffect(() => {
    setMobileNavOpen(false);
    setExportsOpen(false);
  }, [pathname]);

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

  async function handleCreateShopFromShell(e: React.FormEvent) {
    e.preventDefault();
    if (!newShopName.trim()) return;
    setAddingShop(true);
    setAddShopError(null);
    try {
      const res = await setupApi.createShop({
        name: newShopName.trim(),
        public_slug: newShopSlug.trim() || undefined,
      });
      setAddShopOpen(false);
      setNewShopName('');
      setNewShopSlug('');
      setExportStatus(`Added shop: ${res.shop.name}`);
      setTimeout(() => setExportStatus(null), 3500);
      await refreshSession();
    } catch (err) {
      setAddShopError(
        err instanceof ApiError ? err.message : 'Unable to create shop location.',
      );
    } finally {
      setAddingShop(false);
    }
  }

  const contextValue = useMemo<CounterShellContextValue>(
    () => ({
      session,
      authChecked,
      uiMode,
      setUiMode,
      refreshSession,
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
      uiMode,
      setUiMode,
      refreshSession,
      setSlashHandler,
      shortcuts.paletteLabel,
      shortcuts.intakeLabel,
      shortcuts.dispatchLabel,
      triggerExport,
    ],
  );

  const sectionLabel = pathname.startsWith('/counter/intake')
    ? 'New Vehicle Check-In'
    : pathname.startsWith('/counter/ro/')
      ? 'Service Order Builder'
      : pathname.startsWith('/counter/scheduler')
        ? 'Shop Hours & Staff Roster'
        : pathname.startsWith('/counter/campaigns')
          ? 'Specials, Retention & Campaigns'
          : pathname.startsWith('/counter/inbox')
            ? 'SMS Inbox'
            : pathname.startsWith('/counter/repair-info')
              ? 'Repair Information'
              : pathname.startsWith('/counter/data-hub')
            ? 'Recall & Spec Lookup'
            : pathname.startsWith('/counter/schedule')
            ? 'Appointments & Messages'
            : pathname.startsWith('/counter/loaners')
              ? 'Kiosk, Loaners & Shuttle'
        : pathname.startsWith('/counter/followups')
          ? 'Follow-Up Calls'
          : pathname.startsWith('/counter/customers')
            ? 'Customers & Cars'
            : pathname.startsWith('/counter/fleet')
              ? 'Commercial Fleet Hub'
              : pathname.startsWith('/counter/inventory')
              ? 'Inventory & Tires'
              : pathname.startsWith('/counter/parts')
              ? 'Parts & Orders'
              : pathname.startsWith('/counter/warranties')
                ? 'Warranty, Cores & Sublets'
                : pathname.startsWith('/counter/payroll')
                  ? 'Weekly Payroll & Pay Plans'
                  : pathname.startsWith('/counter/closeout')
                    ? 'Daily Closeout & Bank Deposits'
                    : pathname.startsWith('/counter/reports')
                ? 'Money & Sales Tax'
                : pathname.startsWith('/counter/enterprise')
                  ? 'Multi-Location Rollup & Transfers'
                : pathname.startsWith('/counter/go-live')
                  ? 'Launch Checklist'
                : pathname.startsWith('/counter/import')
                  ? 'Import Old Data'
                  : pathname.startsWith('/counter/onboarding')
                    ? 'Shop Setup Wizard'
                    : pathname.startsWith('/counter/settings')
                    ? 'Shop Settings'
                    : 'Cars in Shop';

  const canSeeEnterpriseNav = Boolean(
    session?.activeShop.role_code &&
      (session.activeShop.role_code === 'OWNER' ||
        session.activeShop.role_code === 'MANAGER' ||
        session.activeShop.role_code === 'BOOKKEEPER' ||
        session.activeShop.role_code === 'PARTS_MANAGER'),
  );

  const canSeeGoLiveNav = Boolean(
    session?.activeShop.role_code && session.activeShop.role_code !== 'TECH',
  );

  const effectivePermSet = useMemo(() => {
    const list = session?.activeShop.effective_permissions;
    return Array.isArray(list) ? new Set<string>(list) : null;
  }, [session]);

  const canSeeCloseoutNav = Boolean(
    !session ||
      (session.activeShop.role_code !== 'TECH' &&
        (effectivePermSet
          ? effectivePermSet.has('accounting.closeout_tax')
          : session.activeShop.role_code === 'OWNER' ||
            session.activeShop.role_code === 'MANAGER' ||
            session.activeShop.role_code === 'BOOKKEEPER')),
  );

  const isTechUser = Boolean(
    authChecked && session?.activeShop.role_code === 'TECH',
  );
  const isTechBlockedFromCounter = Boolean(
    isTechUser &&
      !pathname.startsWith('/counter/repair-info') &&
      !pathname.startsWith('/counter/enterprise') &&
      !pathname.startsWith('/counter/go-live') &&
      !pathname.startsWith('/counter/onboarding') &&
      !pathname.startsWith('/counter/payroll'),
  );

  type NavLinkEntry = {
    href: string;
    label: string;
    shortcut: string | null;
    active: boolean;
    Icon: LucideIcon;
    testId?: string;
    badgeCount?: number;
  };

  const frontDeskLinks: NavLinkEntry[] = [
    {
      href: '/counter',
      label: 'Cars in Shop',
      shortcut: null,
      active: pathname === '/counter',
      Icon: LayoutGrid,
    },
    {
      href: '/counter/schedule',
      label: 'Appointments',
      shortcut: shortcuts.dispatchLabel,
      active: pathname.startsWith('/counter/schedule'),
      Icon: CalendarClock,
    },
    {
      href: '/counter/customers',
      label: 'Customers & Fleet',
      shortcut: null,
      active: pathname.startsWith('/counter/customers'),
      Icon: Users,
    },
    {
      href: '/counter/parts',
      label: 'Parts & Cores',
      shortcut: null,
      active: pathname.startsWith('/counter/parts'),
      Icon: Package,
    },
    {
      href: '/counter/inbox',
      label: 'SMS Inbox',
      shortcut: null,
      active: pathname.startsWith('/counter/inbox'),
      Icon: MessageSquare,
      testId: 'nav-inbox',
      badgeCount: unreadInboxCount,
    },
  ];

  const officeLinks: NavLinkEntry[] = [
    ...(canSeeCloseoutNav
      ? [
          {
            href: '/counter/closeout',
            label: 'Daily Closeout',
            shortcut: null,
            active: pathname.startsWith('/counter/closeout'),
            Icon: Landmark,
            testId: 'nav-closeout',
          },
        ]
      : []),
    {
      href: '/counter/payroll',
      label: 'Weekly Payroll',
      shortcut: null,
      active: pathname.startsWith('/counter/payroll'),
      Icon: Banknote,
      testId: 'nav-payroll',
    },
    {
      href: '/counter/reports',
      label: 'Money & Sales Tax',
      shortcut: null,
      active: pathname.startsWith('/counter/reports'),
      Icon: BarChart3,
    },
    ...(canSeeEnterpriseNav
      ? [
          {
            href: '/counter/enterprise',
            label: 'Multi-Location',
            shortcut: null,
            active: pathname.startsWith('/counter/enterprise'),
            Icon: Building2,
            testId: 'nav-enterprise',
          },
        ]
      : []),
    {
      href: '/counter/settings',
      label: 'Shop Settings',
      shortcut: null,
      active: pathname.startsWith('/counter/settings'),
      Icon: Settings,
    },
  ];

  const secondaryToolsLinks: NavLinkEntry[] = [
    {
      href: '/counter/reports?section=sales-tax',
      label: 'Monthly Sales Tax',
      shortcut: null,
      active: false,
      Icon: Landmark,
      testId: 'nav-sales-tax',
    },
    {
      href: '/counter/scheduler',
      label: 'Hours & Staff',
      shortcut: null,
      active: pathname.startsWith('/counter/scheduler'),
      Icon: CalendarRange,
      testId: 'nav-scheduler',
    },
    {
      href: '/counter/fleet',
      label: 'Fleet Accounts',
      shortcut: null,
      active: pathname.startsWith('/counter/fleet'),
      Icon: Truck,
      testId: 'nav-fleet',
    },
    {
      href: '/counter/loaners',
      label: 'Kiosk, Loaners & Shuttle',
      shortcut: null,
      active: pathname.startsWith('/counter/loaners'),
      Icon: CarFront,
      testId: 'nav-loaners',
    },
    {
      href: '/counter/warranties',
      label: 'Warranty, Cores & Sublets',
      shortcut: null,
      active: pathname.startsWith('/counter/warranties'),
      Icon: ShieldCheck,
      testId: 'nav-warranties',
    },
    {
      href: '/counter/inventory',
      label: 'Inventory & Tires',
      shortcut: null,
      active: pathname.startsWith('/counter/inventory'),
      Icon: Boxes,
      testId: 'nav-inventory',
    },
    {
      href: '/counter/repair-info',
      label: 'Repair Info',
      shortcut: null,
      active: pathname.startsWith('/counter/repair-info'),
      Icon: BookOpenCheck,
      testId: 'nav-repair-info',
    },
    {
      href: '/counter/followups',
      label: 'Follow-Up Calls',
      shortcut: null,
      active: pathname.startsWith('/counter/followups'),
      Icon: BellRing,
    },
    {
      href: '/counter/campaigns',
      label: 'Specials & Campaigns',
      shortcut: null,
      active: pathname.startsWith('/counter/campaigns'),
      Icon: Megaphone,
      testId: 'nav-campaigns',
    },
    {
      href: '/counter/data-hub',
      label: 'Data Hub',
      shortcut: null,
      active: pathname.startsWith('/counter/data-hub'),
      Icon: Database,
      testId: 'nav-data-hub',
    },
    ...(canSeeGoLiveNav
      ? [
          {
            href: '/counter/go-live',
            label: 'Go-Live Readiness',
            shortcut: null,
            active: pathname.startsWith('/counter/go-live'),
            Icon: Rocket,
            testId: 'nav-golive',
          },
        ]
      : []),
    {
      href: '/counter/import',
      label: 'Import Old Data',
      shortcut: null,
      active: pathname.startsWith('/counter/import'),
      Icon: Upload,
    },
    {
      href: '/counter/onboarding',
      label: 'Setup Wizard',
      shortcut: null,
      active: pathname.startsWith('/counter/onboarding'),
      Icon: ListChecks,
      testId: 'nav-onboarding',
    },
  ];

  const isActiveInSecondaryTools = secondaryToolsLinks.some((l) => l.active);
  const showMoreTools =
    uiMode === 'pro' || moreToolsOpen || isActiveInSecondaryTools;

  const shopName = session?.activeShop.shop_name ?? 'OpenMechanic';
  const shopLogoUrl = resolveApiAssetUrl(session?.activeShop.logo_url);

  const renderSidebarBody = (isMobileDrawer: boolean) => {
    const isCollapsed = !isMobileDrawer && sidebarCollapsed;
    return (
      <div className="flex flex-col h-full">
        {/* Brand / Shop Logo Header */}
        <div
          className={[
            'h-[52px] px-3 border-b border-[var(--border-subtle)] flex items-center gap-2.5 shrink-0',
            isCollapsed ? 'justify-center' : 'justify-between',
          ].join(' ')}
        >
          <Link
            href="/counter"
            className="flex items-center gap-2 min-w-0 font-bold text-sm text-[var(--text-primary)]"
          >
            {shopLogoUrl ? (
              <img
                src={shopLogoUrl}
                alt={`${shopName} logo`}
                data-testid="sidebar-shop-logo"
                className="h-8 w-8 rounded-md object-contain bg-white border border-[var(--border-subtle)] shrink-0"
              />
            ) : (
              <span className="h-8 w-8 rounded-md bg-[var(--accent-solid)] text-[var(--accent-solid-fg)] inline-flex items-center justify-center shrink-0">
                <Wrench className="h-4 w-4" aria-hidden="true" />
              </span>
            )}
            {!isCollapsed && <span className="truncate">{shopName}</span>}
          </Link>

          {isMobileDrawer && (
            <button
              type="button"
              onClick={() => setMobileNavOpen(false)}
              aria-label="Close navigation drawer"
              className="min-h-[34px] min-w-[34px] inline-flex items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] cursor-pointer"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Top Primary Action: + Check In Car */}
        <div className="p-2.5 border-b border-[var(--border-subtle)]">
          <Link
            href="/counter/intake"
            data-testid="sidebar-checkin-cta"
            title="Check In Car"
            className={[
              'min-h-[40px] rounded-lg bg-[var(--accent-solid)] text-[var(--accent-solid-fg)] font-bold text-xs flex items-center justify-center gap-1.5 hover:opacity-95 transition-opacity px-2.5',
              isCollapsed ? 'w-full px-0' : 'w-full',
            ].join(' ')}
          >
            <FilePlus2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            {!isCollapsed && <span>+ Check In Car</span>}
            {!isCollapsed && uiMode === 'pro' && (
              <span className="mono-code text-xs px-1 rounded bg-black/20 text-white">
                {shortcuts.intakeLabel}
              </span>
            )}
          </Link>
        </div>

        {/* Grouped Navigation */}
        <nav
          aria-label="Service Counter navigation"
          className="flex-1 overflow-y-auto px-2 py-1.5 flex flex-col gap-2"
        >
          <div className="flex flex-col gap-0.5">
            {!isCollapsed && (
              <div
                data-testid="sidebar-group-front-desk"
                className="px-2.5 pt-0.5 pb-0.5 text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]"
              >
                FRONT DESK
              </div>
            )}
            {frontDeskLinks.map(({ href, label, shortcut, active, Icon, testId, badgeCount }) => (
              <Link
                key={href}
                href={href}
                data-testid={testId}
                aria-current={active ? 'page' : undefined}
                title={isCollapsed ? label : undefined}
                className={[
                  'min-h-[30px] rounded-md px-2.5 py-0.5 text-[13px] font-semibold flex items-center gap-2 transition-colors',
                  isCollapsed ? 'justify-center px-1' : 'justify-between',
                  active
                    ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                    : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)]',
                ].join(' ')}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  {!isCollapsed && <span className="truncate">{label}</span>}
                </span>
                {!isCollapsed && (
                  <span className="flex items-center gap-1 shrink-0">
                    {badgeCount && badgeCount > 0 ? (
                      <Badge
                        variant={active ? 'neutral' : 'urgent'}
                        size="sm"
                        mono
                        data-testid="nav-inbox-unread-badge"
                      >
                        {badgeCount}
                      </Badge>
                    ) : null}
                    {uiMode === 'pro' && shortcut && (
                      <span
                        className={[
                          'mono-code text-xs px-1 rounded shrink-0',
                          active
                            ? 'bg-black/20 text-white'
                            : 'bg-[var(--bg-surface-alt)] text-[var(--text-muted)]',
                        ].join(' ')}
                      >
                        {shortcut}
                      </span>
                    )}
                  </span>
                )}
              </Link>
            ))}

            {!isCollapsed && (
              <div
                data-testid="sidebar-group-books-office"
                className="px-2.5 pt-2 pb-0.5 mt-0.5 border-t border-[var(--border-subtle)] text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]"
              >
                BOOKS &amp; OFFICE
              </div>
            )}
            {officeLinks.map(({ href, label, shortcut, active, Icon, testId, badgeCount }) => (
              <Link
                key={href}
                href={href}
                data-testid={testId}
                aria-current={active ? 'page' : undefined}
                title={isCollapsed ? label : undefined}
                className={[
                  'min-h-[30px] rounded-md px-2.5 py-0.5 text-[13px] font-semibold flex items-center gap-2 transition-colors',
                  isCollapsed ? 'justify-center px-1' : 'justify-between',
                  active
                    ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                    : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)]',
                ].join(' ')}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  {!isCollapsed && <span className="truncate">{label}</span>}
                </span>
                {!isCollapsed && (
                  <span className="flex items-center gap-1 shrink-0">
                    {badgeCount && badgeCount > 0 ? (
                      <Badge
                        variant={active ? 'neutral' : 'urgent'}
                        size="sm"
                        mono
                        data-testid="nav-inbox-unread-badge"
                      >
                        {badgeCount}
                      </Badge>
                    ) : null}
                    {uiMode === 'pro' && shortcut && (
                      <span
                        className={[
                          'mono-code text-xs px-1 rounded shrink-0',
                          active
                            ? 'bg-black/20 text-white'
                            : 'bg-[var(--bg-surface-alt)] text-[var(--text-muted)]',
                        ].join(' ')}
                      >
                        {shortcut}
                      </span>
                    )}
                  </span>
                )}
              </Link>
            ))}
          </div>

          <div className="flex flex-col gap-0.5 pt-1 border-t border-[var(--border-subtle)]">
            {!isCollapsed ? (
              <button
                type="button"
                onClick={() => setMoreToolsOpen((prev) => !prev)}
                aria-expanded={showMoreTools}
                data-testid="sidebar-more-tools-toggle"
                className="w-full min-h-[38px] rounded-md px-2.5 py-1.5 text-[13px] font-semibold flex items-center justify-between gap-2 text-[var(--text-secondary)] hover:bg-[var(--bg-surface-alt)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
              >
                <span>More Shop Tools</span>
                <ChevronDown
                  className={[
                    'h-4 w-4 shrink-0 transition-transform',
                    showMoreTools ? 'rotate-180' : '',
                  ].join(' ')}
                  aria-hidden="true"
                />
              </button>
            ) : null}

            {(showMoreTools || isCollapsed) && (
              <div className="flex flex-col gap-0.5">
                {secondaryToolsLinks.map(({ href, label, active, Icon, testId }) => (
                  <Link
                    key={href}
                    href={href}
                    data-testid={testId}
                    aria-current={active ? 'page' : undefined}
                    title={isCollapsed ? label : undefined}
                    className={[
                      'min-h-[36px] rounded-md px-2.5 py-1.5 text-[13px] font-semibold flex items-center gap-2 transition-colors',
                      isCollapsed ? 'justify-center px-1' : 'justify-start',
                      active
                        ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                        : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)]',
                    ].join(' ')}
                  >
                    <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                    {!isCollapsed && <span className="truncate">{label}</span>}
                  </Link>
                ))}

                {session?.activeShop.role_code === 'OWNER' && (
                  <button
                    type="button"
                    onClick={() => setAddShopOpen(true)}
                    data-testid="sidebar-add-shop-btn"
                    title={isCollapsed ? 'Add Shop Location' : undefined}
                    className={[
                      'w-full min-h-[36px] rounded-md px-2.5 py-1.5 text-[13px] font-semibold flex items-center gap-2 text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)] cursor-pointer transition-colors',
                      isCollapsed ? 'justify-center px-1' : 'justify-start',
                    ].join(' ')}
                  >
                    <Building2 className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" aria-hidden="true" />
                    {!isCollapsed && <span className="truncate">+ Add Shop</span>}
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="flex flex-col gap-0.5 pt-1 border-t border-[var(--border-subtle)] mt-auto">
            {!isCollapsed && (
              <div className="px-2 py-0.5 text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
                Switch To
              </div>
            )}
            <Link
              href="/bay"
              title={isCollapsed ? 'Mechanic Bay Mode' : undefined}
              className={[
                'min-h-[38px] rounded-md px-2.5 py-1.5 text-[13px] font-semibold flex items-center gap-2 text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)] transition-colors',
                isCollapsed ? 'justify-center px-1' : 'justify-start',
              ].join(' ')}
            >
              <Wrench className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" aria-hidden="true" />
              {!isCollapsed && <span className="truncate">Mechanic Bay Mode</span>}
            </Link>

            <div className="relative">
              <button
                type="button"
                onClick={() => setExportsOpen((prev) => !prev)}
                aria-expanded={exportsOpen}
                data-testid="counter-exports-menu"
                title={isCollapsed ? 'Backups & Exports' : undefined}
                className={[
                  'w-full min-h-[38px] rounded-md px-2.5 py-1.5 text-[13px] font-semibold flex items-center gap-2 text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)] cursor-pointer transition-colors',
                  isCollapsed ? 'justify-center px-1' : 'justify-between',
                ].join(' ')}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <FileDown className="h-4 w-4 shrink-0" aria-hidden="true" />
                  {!isCollapsed && (
                    <span className="truncate">Backups &amp; Exports</span>
                  )}
                </span>
                {!isCollapsed && (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                )}
              </button>

              {exportsOpen && (
                <div
                  role="menu"
                  className="mt-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] shadow-lg p-1.5 flex flex-col gap-1 z-40"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void triggerExport('csv')}
                    className="w-full text-left px-2.5 py-2 rounded-md text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)] cursor-pointer flex items-center justify-between"
                  >
                    <span>Accounting Spreadsheet (.csv)</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void triggerExport('iif')}
                    className="w-full text-left px-2.5 py-2 rounded-md text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)] cursor-pointer flex items-center justify-between"
                  >
                    <span>QuickBooks Desktop (.iif)</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void triggerExport('backup')}
                    className="w-full text-left px-2.5 py-2 rounded-md text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)] cursor-pointer flex items-center justify-between"
                  >
                    <span>Full Shop Backup File</span>
                  </button>
                  <Link
                    href="/counter/settings?tab=backups"
                    role="menuitem"
                    onClick={() => setExportsOpen(false)}
                    className="w-full text-left px-2.5 py-2 rounded-md text-[13px] font-semibold text-[var(--accent-primary)] hover:bg-[var(--bg-surface-alt)] border-t border-[var(--border-subtle)] mt-0.5 pt-2"
                  >
                    Shop Backups &amp; History →
                  </Link>
                </div>
              )}
            </div>
          </div>
        </nav>
      </div>
    );
  };

  return (
    <CounterShellContext.Provider value={contextValue}>
      <div className="density-compact min-h-safe-screen flex bg-[var(--bg-canvas)] text-[var(--text-primary)]">
        {/* Desktop Collapsible Left Sidebar Rail (hidden for TECH role) */}
        {!isTechUser && (
          <aside
            data-testid="counter-sidebar"
            aria-label="Counter Workspace Sidebar"
            className={[
              'no-print hidden lg:flex lg:h-dvh lg:sticky lg:top-0 flex-col shrink-0 border-r border-[var(--border-subtle)] bg-[var(--bg-surface)] safe-pb transition-all duration-150',
              sidebarCollapsed ? 'w-[64px]' : 'w-[228px]',
            ].join(' ')}
          >
            {renderSidebarBody(false)}
          </aside>
        )}

        {/* Mobile / Tablet Slide-Over Drawer */}
        {!isTechUser && mobileNavOpen && (
          <div className="no-print lg:hidden fixed inset-0 z-50 flex">
            <div
              className="fixed inset-0 bg-black/50"
              aria-hidden="true"
              onClick={() => setMobileNavOpen(false)}
            />
            <aside
              aria-label="Mobile Counter Sidebar"
              className="relative z-10 w-[256px] max-w-[82vw] h-full border-r border-[var(--border-strong)] bg-[var(--bg-surface)] safe-pt safe-pb shadow-xl flex flex-col"
            >
              {renderSidebarBody(true)}
            </aside>
          </div>
        )}

        {/* Right Workspace Column: Single Slim Topbar + Main Content + Footer */}
        <div className="flex-1 flex flex-col min-w-0 max-w-full overflow-x-clip">
          <header
            data-testid="counter-topbar"
            className="no-print min-h-[52px] safe-pt py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 sm:px-5 flex items-center justify-between gap-2 shrink-0"
          >
            <div className="flex items-center gap-2 min-w-0">
              {/* Mobile Sidebar Drawer Trigger (hidden for TECH role) */}
              {!isTechUser && (
                <button
                  type="button"
                  onClick={() => setMobileNavOpen(true)}
                  aria-label="Open navigation menu"
                  className="lg:hidden shrink-0 min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)] cursor-pointer"
                >
                  <Menu className="h-4 w-4" aria-hidden="true" />
                </button>
              )}

              {/* Desktop Sidebar Collapse Toggle */}
              {!isTechUser && (
                <button
                  type="button"
                  onClick={toggleSidebarCollapsed}
                  data-testid="counter-sidebar-toggle"
                  aria-label={
                    sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'
                  }
                  aria-expanded={!sidebarCollapsed}
                  className="hidden lg:inline-flex min-h-[34px] min-w-[34px] items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)] cursor-pointer"
                >
                  {sidebarCollapsed ? (
                    <ChevronRight className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              )}

              <div className="min-w-0 flex items-center gap-2">
                <span className="text-sm font-bold text-[var(--text-primary)] truncate">
                  {sectionLabel}
                </span>
                {exportStatus && (
                  <Badge variant="pass" size="sm">
                    {exportStatus}
                  </Badge>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {/* Simple / Pro Mode Toggle */}
              <div
                data-testid="ui-mode-toggle"
                role="group"
                aria-label="Counter Interface Mode"
                className="inline-flex rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-0.5"
              >
                <button
                  type="button"
                  onClick={() => setUiMode('simple')}
                  aria-pressed={uiMode === 'simple'}
                  title="Simple Mode: Plain-English everyday view"
                  aria-label="Simple Mode: Plain-English everyday view"
                  data-testid="ui-mode-simple"
                  className={[
                    'min-h-[28px] px-2 rounded-md text-xs font-bold cursor-pointer transition-colors',
                    uiMode === 'simple'
                      ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                      : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)]',
                  ].join(' ')}
                >
                  Simple
                </button>
                <button
                  type="button"
                  onClick={() => setUiMode('pro')}
                  aria-pressed={uiMode === 'pro'}
                  title="Pro Mode: Shows keyboard shortcuts, all shop tools & profit details"
                  aria-label="Pro Mode: Shows keyboard shortcuts, all shop tools & profit details"
                  data-testid="ui-mode-pro"
                  className={[
                    'min-h-[28px] px-2 rounded-md text-xs font-bold cursor-pointer transition-colors',
                    uiMode === 'pro'
                      ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                      : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)]',
                  ].join(' ')}
                >
                  Pro
                </button>
              </div>

              {/* Quick Search / Command Palette */}
              <button
                type="button"
                onClick={() => setPaletteOpen(true)}
                data-testid="cmd-palette-trigger"
                aria-label={`${uiMode === 'simple' ? 'Quick Search' : 'Actions'} (${shortcuts.paletteLabel})`}
                className="inline-flex items-center gap-1.5 min-h-[34px] px-2.5 py-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)] text-[13px] font-semibold cursor-pointer whitespace-nowrap"
              >
                <Search
                  className="h-3.5 w-3.5 text-[var(--text-secondary)]"
                  aria-hidden="true"
                />
                <span className="hidden sm:inline">
                  {uiMode === 'simple' ? 'Quick Search' : 'Actions'}
                </span>
                {uiMode === 'pro' && (
                  <span className="mono-code text-xs px-1.5 py-0.5 rounded bg-[var(--bg-surface-alt)] border border-[var(--border-subtle)]">
                    {shortcuts.paletteLabel}
                  </span>
                )}
              </button>

              <ThemeToggle size="compact" compactLabel />

              {session ? (
                <div className="flex items-center gap-1.5">
                  <span className="hidden xl:inline text-xs font-semibold text-[var(--text-secondary)] truncate max-w-[140px]">
                    {session.user.full_name}
                  </span>
                  <span className="hidden sm:inline-flex shrink-0">
                    <Badge
                      variant="outline"
                      size="sm"
                      data-testid="counter-topbar-role-badge"
                      className="whitespace-nowrap"
                    >
                      {formatEnumDisplayLabel(
                        ROLE_DISPLAY_LABELS,
                        session.activeShop.role_code,
                      )}
                    </Badge>
                  </span>
                  <button
                    type="button"
                    onClick={() => setSecurityModalOpen(true)}
                    aria-label="Password & PIN"
                    title="Password & PIN"
                    data-testid="counter-account-security-btn"
                    className="min-h-[34px] px-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)] text-xs font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                    <span className="hidden lg:inline">Password &amp; PIN</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleLogout()}
                    aria-label="Sign out"
                    title="Sign out"
                    className="min-h-[34px] px-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)] text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                  >
                    <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                    <span className="hidden md:inline">Sign Out</span>
                  </button>
                </div>
              ) : authChecked ? (
                <Link
                  href="/"
                  className="min-h-[34px] px-2.5 rounded-lg bg-[var(--accent-solid)] text-[var(--accent-solid-fg)] text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Sign In</span>
                </Link>
              ) : null}
            </div>
          </header>

          {/* Main Counter Surface (with logged-out Auth Gate + TECH role route guard) */}
          <main className="flex-1 w-full max-w-[1600px] mx-auto px-3 sm:px-5 py-4 flex flex-col min-w-0">
            {!authChecked ? (
              <div
                data-testid="counter-auth-loading"
                className="max-w-lg mx-auto my-8 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 flex items-center gap-3 text-sm font-semibold text-[var(--text-secondary)]"
              >
                <Wrench
                  className="h-5 w-5 animate-pulse shrink-0"
                  aria-hidden="true"
                />
                <span>Checking shop session...</span>
              </div>
            ) : !session ? (
              <div
                data-testid="counter-auth-required"
                className="max-w-lg mx-auto my-8 rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] p-6 flex flex-col gap-4"
              >
                <div className="flex flex-col gap-1.5">
                  <Badge variant="accent" size="sm" className="self-start">
                    Shop Staff Sign-In Required
                  </Badge>
                  <h1 className="text-xl font-extrabold text-[var(--text-primary)]">
                    Sign in to open the Service Counter
                  </h1>
                  <p className="text-sm text-[var(--text-secondary)]">
                    Sign in with your shop account to view cars in the shop,
                    create estimates, run daily closeout or payroll, and adjust
                    shop settings.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2.5 pt-1">
                  <Link href="/?mode=staff">
                    <Button
                      variant="primary"
                      size="touch"
                      data-testid="counter-signin-cta"
                    >
                      Sign In to Shop
                    </Button>
                  </Link>
                  <Link href="/?mode=driver">
                    <Button
                      variant="secondary"
                      size="touch"
                      data-testid="counter-driver-portal-cta"
                    >
                      Customer / Driver Portal
                    </Button>
                  </Link>
                </div>
              </div>
            ) : isTechBlockedFromCounter ? (
              <div
                data-testid="counter-tech-forbidden"
                className="max-w-lg mx-auto my-8 rounded-xl border-2 border-[var(--urgent-solid)] bg-[var(--bg-surface)] p-6 flex flex-col gap-3"
              >
                <div>
                  <Badge variant="urgent" size="sm">
                    Technician Bay Role
                  </Badge>
                  <h1 className="text-lg font-extrabold text-[var(--text-primary)] mt-2">
                    Access Restricted — Technician Bay Role
                  </h1>
                  <p className="text-[13px] text-[var(--text-secondary)] mt-1">
                    Counter desk, pricing, billing, and shop settings are reserved for Service Advisors and Managers. Open your Bay Workbench to view assigned cars, inspections, torque specs, and your pay summary.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2 pt-1">
                  <Link href="/bay">
                    <Button variant="primary" size="touch" data-testid="counter-tech-return-bay-btn">
                      Return to Bay Workbench
                    </Button>
                  </Link>
                  <Link href="/counter/repair-info">
                    <Button variant="secondary" size="touch">
                      Open Repair Info
                    </Button>
                  </Link>
                </div>
              </div>
            ) : (
              children
            )}
          </main>

          {/* Persistent Footer (shows shortcut hints only in Pro Mode) */}
          <footer className="no-print border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 sm:px-5 py-1.5 safe-pb text-xs text-[var(--text-muted)]">
            <div className="max-w-[1600px] mx-auto flex flex-wrap items-center justify-between gap-2">
              {uiMode === 'pro' ? (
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
                    <strong className="mono-code text-[var(--text-secondary)]">
                      [/]
                    </strong>{' '}
                    Canned Job
                  </span>
                </div>
              ) : (
                <span className="text-xs text-[var(--text-secondary)]">
                  Simple Mode · Everyday plain-English view (switch to Pro for
                  keyboard shortcuts &amp; extra tools)
                </span>
              )}
              <span className="hidden md:inline text-xs">
                {shopName}
              </span>
            </div>
          </footer>
        </div>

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

        <ModalSheet
          open={addShopOpen}
          onClose={() => setAddShopOpen(false)}
          title="Add New Shop Location"
          description="Create another shop location under your organization."
        >
          <form
            onSubmit={(e) => void handleCreateShopFromShell(e)}
            className="flex flex-col gap-3"
          >
            {addShopError && (
              <div
                role="alert"
                className="rounded border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-2.5 py-1.5 text-xs font-semibold"
              >
                {addShopError}
              </div>
            )}
            <Input
              label="Shop Name *"
              required
              value={newShopName}
              onChange={(e) => setNewShopName(e.target.value)}
              placeholder="Westside Tire & Auto"
            />
            <Input
              label="Public Booking Slug (optional)"
              mono
              value={newShopSlug}
              onChange={(e) =>
                setNewShopSlug(
                  e.target.value
                    .toLowerCase()
                    .replace(/[^a-z0-9-]+/g, '-')
                    .replace(/^-+|-+$/g, ''),
                )
              }
              placeholder="westside-auto"
            />
            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="secondary"
                size="md"
                onClick={() => setAddShopOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="md"
                loading={addingShop}
              >
                Create Shop
              </Button>
            </div>
          </form>
        </ModalSheet>

        <AccountSecurityModal
          open={securityModalOpen || Boolean(session?.user.must_change_password)}
          forced={Boolean(session?.user.must_change_password)}
          session={session}
          onClose={() => setSecurityModalOpen(false)}
          onSessionRefresh={refreshSession}
        />
      </div>
    </CounterShellContext.Provider>
  );
}
