'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import {
  BarChart3,
  CalendarClock,
  ClipboardList,
  LogIn,
  LogOut,
  Menu,
  Package,
  Settings,
  Upload,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import { resolveApiAssetUrl } from '@/lib/api-client';
import { ThemeToggle } from './ThemeToggle';

export interface AppTopBarUser {
  fullName: string;
  roleCode?: string;
  shopName?: string;
  logoUrl?: string | null;
}

export interface AppTopBarProps {
  activeSurface?:
    | 'home'
    | 'counter'
    | 'schedule'
    | 'customers'
    | 'parts'
    | 'reports'
    | 'bay'
    | 'import'
    | 'settings';
  user?: AppTopBarUser | null;
  shopName?: string;
  logoUrl?: string | null;
  onLogout?: () => void | Promise<void>;
  rightSlot?: React.ReactNode;
  touchMode?: boolean;
  hideModuleNavWhenLoggedOut?: boolean;
  className?: string;
}

const NAV_ITEMS = [
  {
    key: 'counter' as const,
    label: 'Counter',
    href: '/counter',
    Icon: ClipboardList,
  },
  {
    key: 'schedule' as const,
    label: 'Schedule',
    href: '/counter/schedule',
    Icon: CalendarClock,
  },
  {
    key: 'customers' as const,
    label: 'CRM',
    href: '/counter/customers',
    Icon: Users,
  },
  {
    key: 'parts' as const,
    label: 'Parts',
    href: '/counter/parts',
    Icon: Package,
  },
  {
    key: 'reports' as const,
    label: 'Reports',
    href: '/counter/reports',
    Icon: BarChart3,
  },
  {
    key: 'bay' as const,
    label: 'Bay',
    href: '/bay',
    Icon: Wrench,
  },
  {
    key: 'import' as const,
    label: 'Import',
    href: '/counter/import',
    Icon: Upload,
  },
  {
    key: 'settings' as const,
    label: 'Settings',
    href: '/counter/settings',
    Icon: Settings,
  },
];

/**
 * Cross-platform responsive application top bar.
 * Switches cleanly across Counter, Schedule, CRM, Parts, Reports, Bay, Import,
 * Settings, and Login/Logout without header collision or horizontal overflow at 344px, 720px, and 1024px.
 */
export function AppTopBar({
  activeSurface,
  user,
  shopName,
  logoUrl,
  onLogout,
  rightSlot,
  touchMode = false,
  hideModuleNavWhenLoggedOut = true,
  className = '',
}: AppTopBarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const desktopInlineClass = 'hidden xl:flex';
  const mobileDrawerClass = 'xl:hidden';
  const showModuleNav = Boolean(user) || !hideModuleNavWhenLoggedOut;
  const resolvedShopName = shopName ?? user?.shopName;
  const resolvedLogoUrl = resolveApiAssetUrl(logoUrl ?? user?.logoUrl);

  return (
    <header
      className={[
        'no-print w-full border-b bg-[var(--bg-surface)] text-[var(--text-primary)] safe-pt',
        touchMode
          ? 'border-b-2 border-[var(--border-strong)]'
          : 'border-[var(--border-subtle)]',
        className,
      ].join(' ')}
    >
      <div className="max-w-7xl mx-auto px-3 sm:px-5 safe-px py-2 flex items-center justify-between gap-2 min-w-0">
        {/* Brand + Shop Context */}
        <div className="flex items-center gap-2 min-w-0 flex-1 xl:flex-initial">
          <Link
            href="/"
            className="inline-flex items-center gap-2 font-bold text-sm sm:text-base text-[var(--text-primary)] hover:opacity-90 min-h-[40px] min-w-0 max-w-full"
          >
            {resolvedLogoUrl ? (
              <img
                src={resolvedLogoUrl}
                alt={resolvedShopName ? `${resolvedShopName} logo` : 'Shop logo'}
                className="h-7 w-7 rounded-md object-contain bg-white border border-[var(--border-subtle)] shrink-0"
              />
            ) : (
              <span className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-[var(--accent-solid)] text-[var(--accent-solid-fg)] shrink-0">
                <Wrench className="h-4 w-4" aria-hidden="true" />
              </span>
            )}
            <span className="leading-tight line-clamp-2 sm:truncate text-[13px] sm:text-base">
              {resolvedShopName || 'OpenMechanic'}
            </span>
          </Link>
          {resolvedShopName && (
            <span className="hidden 2xl:inline-block text-xs font-medium text-[var(--text-muted)] truncate max-w-[140px] border-l border-[var(--border-subtle)] pl-2">
              OpenMechanic
            </span>
          )}
        </div>

        {/* Desktop Primary Surface Switcher (1280px+ prevents collision at 1024px & 720px) */}
        {showModuleNav && (
          <nav
            aria-label="Primary surfaces"
            className={`${desktopInlineClass} items-center gap-1 shrink-0`}
          >
            {NAV_ITEMS.map(({ key, label, href, Icon }) => {
              const active = activeSurface === key;
              return (
                <Link
                  key={key}
                  href={href}
                  aria-current={active ? 'page' : undefined}
                  className={[
                    'inline-flex items-center gap-1 rounded-lg font-semibold transition-colors whitespace-nowrap',
                    touchMode
                      ? 'min-h-[48px] px-2.5 text-[13px]'
                      : 'min-h-[34px] px-2 text-[13px]',
                    active
                      ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-alt)] hover:text-[var(--text-primary)]',
                  ].join(' ')}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{label}</span>
                </Link>
              );
            })}
          </nav>
        )}

        {/* Right Controls */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {rightSlot}
          <ThemeToggle
            size={touchMode ? 'touch' : 'compact'}
            compactLabel={true}
          />
          {user ? (
            <div className={`${desktopInlineClass} items-center gap-2`}>
              <span className="hidden 2xl:inline-block text-xs font-medium text-[var(--text-secondary)] truncate max-w-[130px]">
                {user.fullName}
              </span>
              {onLogout && (
                <button
                  type="button"
                  onClick={() => void onLogout()}
                  className={[
                    'inline-flex items-center gap-1.5 rounded-lg font-semibold border border-[var(--border-strong)]',
                    'bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)] cursor-pointer whitespace-nowrap',
                    touchMode
                      ? 'min-h-[48px] px-3 text-sm'
                      : 'min-h-[34px] px-2.5 text-xs',
                  ].join(' ')}
                >
                  <LogOut className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Logout</span>
                </button>
              )}
            </div>
          ) : activeSurface !== 'home' ? (
            <Link
              href="/"
              className={[
                desktopInlineClass,
                'items-center gap-1.5 rounded-lg font-semibold border border-[var(--border-strong)]',
                'bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)] whitespace-nowrap',
                touchMode
                  ? 'min-h-[48px] px-3 text-sm'
                  : 'min-h-[34px] px-2.5 text-xs',
              ].join(' ')}
            >
              <LogIn className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Sign In</span>
            </Link>
          ) : null}

          {/* Responsive Drawer Menu Toggle (only when module nav is visible) */}
          {showModuleNav && (
            <button
              type="button"
              onClick={() => setMenuOpen((prev) => !prev)}
              aria-expanded={menuOpen}
              aria-label={menuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              className={[
                mobileDrawerClass,
                'inline-flex items-center justify-center rounded-lg border-2 border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] cursor-pointer shrink-0',
                touchMode ? 'min-h-[48px] min-w-[48px]' : 'min-h-[44px] min-w-[44px]',
              ].join(' ')}
            >
              {menuOpen ? (
                <X className="h-5 w-5" aria-hidden="true" />
              ) : (
                <Menu className="h-5 w-5" aria-hidden="true" />
              )}
            </button>
          )}
        </div>
      </div>

      {/* Tablet / Mobile 2-Column Drawer (0 horizontal overflow at 344px, 720px, 1024px) */}
      {showModuleNav && menuOpen && (
        <div
          className={`${mobileDrawerClass} border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 safe-pb flex flex-col gap-2`}
        >
          <nav
            aria-label="Mobile surfaces"
            className="grid grid-cols-2 sm:grid-cols-4 gap-2"
          >
            {NAV_ITEMS.map(({ key, label, href, Icon }) => {
              const active = activeSurface === key;
              return (
                <Link
                  key={key}
                  href={href}
                  onClick={() => setMenuOpen(false)}
                  aria-current={active ? 'page' : undefined}
                  className={[
                    'min-h-[48px] px-2 py-2 rounded-lg font-semibold text-xs flex flex-col items-center justify-center gap-1 border-2',
                    active
                      ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)] border-[var(--accent-solid)]'
                      : 'bg-[var(--bg-surface)] text-[var(--text-primary)] border-[var(--border-strong)]',
                  ].join(' ')}
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{label}</span>
                </Link>
              );
            })}
          </nav>

          <div className="flex items-center justify-between gap-2 pt-1 border-t border-[var(--border-subtle)]">
            <span className="text-xs text-[var(--text-secondary)] truncate">
              {user ? `${user.fullName}${user.shopName ? ` · ${user.shopName}` : ''}` : 'Not signed in'}
            </span>
            {user && onLogout ? (
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  void onLogout();
                }}
                className="min-h-[44px] px-3 rounded-lg text-xs font-semibold border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] inline-flex items-center gap-1.5 cursor-pointer shrink-0"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Logout</span>
              </button>
            ) : (
              <Link
                href="/"
                onClick={() => setMenuOpen(false)}
                className="min-h-[44px] px-3 rounded-lg text-xs font-semibold border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] inline-flex items-center gap-1.5 shrink-0"
              >
                <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Sign In</span>
              </Link>
            )}
          </div>
        </div>
      )}
    </header>
  );
}
