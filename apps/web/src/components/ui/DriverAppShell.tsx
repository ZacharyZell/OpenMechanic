'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Car,
  Compass,
  Download,
  Share,
  ShieldAlert,
  Stethoscope,
  Wrench,
  X,
} from 'lucide-react';
import { detectPlatform, type PlatformKind } from '@/lib/platform';
import { ThemeToggle } from './ThemeToggle';

interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{
    outcome: 'accepted' | 'dismissed';
    platform: string;
  }>;
  prompt(): Promise<void>;
}

const DISMISS_STORAGE_KEY = 'om-driver-install-dismissed-until';
const FOURTEEN_DAYS_MS = 14 * 24 * 60 * 60 * 1000;

export interface DriverAppShellProps {
  activeTab?: 'directory' | 'diagnose' | 'shop';
  activeShopSlug?: string | null;
  children: React.ReactNode;
  className?: string;
}

/**
 * Mobile-first PWA shell for the zero-login Customer Companion App (`/drivers`),
 * supporting Android/Chrome `beforeinstallprompt`, iOS Add-to-Home-Screen guidance,
 * persistent Daylight/Under-Lift theme switching, and 344px+ responsive navigation.
 */
export function DriverAppShell({
  activeTab = 'directory',
  activeShopSlug,
  children,
  className = '',
}: DriverAppShellProps) {
  const [platform, setPlatform] = useState<PlatformKind>('other');
  const [deferredPrompt, setDeferredPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalone, setIsStandalone] = useState(false);
  const [dismissed, setDismissed] = useState(true);

  useEffect(() => {
    setPlatform(detectPlatform());

    if (typeof window === 'undefined') return;

    const standaloneMatch =
      window.matchMedia?.('(display-mode: standalone)').matches ||
      Boolean((window.navigator as { standalone?: boolean }).standalone);
    setIsStandalone(standaloneMatch);

    let isDismissed = false;
    try {
      const rawUntil = window.localStorage.getItem(DISMISS_STORAGE_KEY);
      if (rawUntil && Number(rawUntil) > Date.now()) {
        isDismissed = true;
      }
    } catch {
      // Ignore storage access restrictions
    }
    setDismissed(isDismissed);

    const handleBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      setDeferredPrompt(event as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setDeferredPrompt(null);
      setIsStandalone(true);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);
    return () => {
      window.removeEventListener(
        'beforeinstallprompt',
        handleBeforeInstallPrompt,
      );
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, []);

  async function handleInstallClick() {
    if (!deferredPrompt) return;
    try {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      if (choice.outcome === 'accepted') {
        setDeferredPrompt(null);
        setIsStandalone(true);
      }
    } catch {
      setDeferredPrompt(null);
    }
  }

  function handleDismissInstall() {
    setDismissed(true);
    try {
      window.localStorage.setItem(
        DISMISS_STORAGE_KEY,
        String(Date.now() + FOURTEEN_DAYS_MS),
      );
    } catch {
      // Ignore storage write issues
    }
  }

  const showInstallBanner =
    !isStandalone && !dismissed && (Boolean(deferredPrompt) || platform === 'ios');

  const navTabClass = (tab: 'directory' | 'diagnose' | 'shop') =>
    [
      'inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 sm:px-3 min-h-[44px] text-xs sm:text-sm font-semibold whitespace-nowrap transition-colors',
      activeTab === tab
        ? 'bg-[var(--accent-solid)] text-white shadow-sm'
        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-alt)] hover:text-[var(--text-primary)]',
    ].join(' ');

  return (
    <div
      className={[
        'density-portal min-h-safe-screen flex flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)] w-full max-w-full overflow-x-clip',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {/* Sticky Driver Companion Top Bar */}
      <header className="sticky top-0 z-30 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 backdrop-blur supports-[backdrop-filter]:bg-[var(--bg-surface)]/85 pt-[env(safe-area-inset-top)]">
        <div className="max-w-6xl mx-auto px-3 sm:px-6 min-h-[56px] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Link
              href="/drivers"
              className="inline-flex items-center gap-2 font-bold text-sm sm:text-base text-[var(--text-primary)] hover:opacity-85 min-w-0 min-h-[44px]"
            >
              <span className="h-8 w-8 rounded-lg bg-[var(--accent-solid)] text-[var(--accent-solid-fg)] flex items-center justify-center shrink-0">
                <Car className="h-4 w-4" aria-hidden="true" />
              </span>
              <span className="truncate">OpenMechanic Drivers</span>
            </Link>
          </div>

          <nav
            aria-label="Driver Companion navigation"
            className="hidden sm:flex items-center gap-1.5"
          >
            <Link href="/drivers" className={navTabClass('directory')}>
              <Compass className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Find a Shop</span>
            </Link>
            <Link href="/drivers/diagnose" className={navTabClass('diagnose')}>
              <Stethoscope className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Virtual Estimate</span>
            </Link>
            {activeShopSlug && (
              <Link
                href={`/drivers/${encodeURIComponent(activeShopSlug)}`}
                className={navTabClass('shop')}
              >
                <Wrench className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Shop Storefront</span>
              </Link>
            )}
          </nav>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <ThemeToggle size="compact" compactLabel />
            <Link
              href="/?mode=staff"
              data-testid="driver-switch-to-staff"
              className="inline-flex items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-alt)] px-2.5 min-h-[36px] text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface)] whitespace-nowrap"
            >
              <span className="sm:hidden">Staff</span>
              <span className="hidden sm:inline">Shop Staff Sign-In</span>
            </Link>
          </div>
        </div>
      </header>

      {/* Non-blocking PWA Install Prompt */}
      {showInstallBanner && (
        <div
          data-testid="driver-install-banner"
          className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface-alt)]"
        >
          <div className="max-w-6xl mx-auto px-3 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5 min-w-0 text-xs sm:text-sm text-[var(--text-primary)]">
              {deferredPrompt ? (
                <Download
                  className="h-4 w-4 shrink-0 text-[var(--accent-primary)]"
                  aria-hidden="true"
                />
              ) : (
                <Share
                  className="h-4 w-4 shrink-0 text-[var(--accent-primary)]"
                  aria-hidden="true"
                />
              )}
              <span className="font-medium">
                {deferredPrompt ? (
                  'Install OpenMechanic Drivers on your home screen for fast repair estimates & appointment tracking.'
                ) : (
                  <>
                    Install on iPhone/iPad: tap <strong>Share</strong> then{' '}
                    <strong>Add to Home Screen</strong>.
                  </>
                )}
              </span>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {deferredPrompt && (
                <ButtonInstall
                  onClick={() => void handleInstallClick()}
                />
              )}
              <button
                type="button"
                onClick={handleDismissInstall}
                aria-label="Dismiss install banner"
                data-testid="driver-install-dismiss"
                className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 w-full max-w-6xl mx-auto px-3 sm:px-6 py-4 sm:py-6 pb-24 sm:pb-8 flex flex-col gap-5">
        {children}
      </main>

      {/* Consumer Legal & Staff Footer */}
      <footer className="border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] mb-[64px] sm:mb-0">
        <div className="max-w-6xl mx-auto px-3 sm:px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs text-[var(--text-secondary)]">
          <div className="flex items-start sm:items-center gap-2">
            <ShieldAlert
              className="h-4 w-4 shrink-0 text-[var(--accent-primary)] mt-0.5 sm:mt-0"
              aria-hidden="true"
            />
            <span>
              Virtual pre-diagnoses provide non-binding ballpark ranges (CA BAR{' '}
              <span className="mono-code">16 CCR § 3353</span> &amp;{' '}
              <span className="mono-code">B&amp;P § 9884.9</span>) pending
              hands-on inspection and written estimate authorization.
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <Link
              href="/drivers/onboarding"
              data-testid="driver-footer-onboarding-launcher"
              className="font-semibold text-[var(--text-primary)] hover:underline whitespace-nowrap"
            >
              Quick Guide
            </Link>
            <Link
              href="/?mode=staff"
              className="font-semibold text-[var(--accent-primary)] hover:underline whitespace-nowrap"
            >
              Shop Staff Portal →
            </Link>
          </div>
        </div>
      </footer>

      {/* Mobile Bottom Tab Bar (< 640px) */}
      <nav
        aria-label="Mobile Driver navigation"
        data-testid="driver-mobile-bottom-nav"
        className="sm:hidden fixed bottom-0 inset-x-0 z-40 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 backdrop-blur pb-[env(safe-area-inset-bottom)]"
      >
        <div className="grid grid-cols-3 gap-1 px-2 py-1.5">
          <Link
            href="/drivers"
            className={[
              'flex flex-col items-center justify-center gap-0.5 rounded-lg min-h-[48px] px-1 text-[11px] font-semibold whitespace-nowrap',
              activeTab === 'directory'
                ? 'bg-[var(--accent-solid)] text-white'
                : 'text-[var(--text-secondary)]',
            ].join(' ')}
          >
            <Compass className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Find a Shop</span>
          </Link>
          <Link
            href="/drivers/diagnose"
            className={[
              'flex flex-col items-center justify-center gap-0.5 rounded-lg min-h-[48px] px-1 text-[11px] font-semibold whitespace-nowrap',
              activeTab === 'diagnose'
                ? 'bg-[var(--accent-solid)] text-white'
                : 'text-[var(--text-secondary)]',
            ].join(' ')}
          >
            <Stethoscope className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Estimate</span>
          </Link>
          <Link
            href="/?mode=staff"
            className="flex flex-col items-center justify-center gap-0.5 rounded-lg min-h-[48px] px-1 text-[11px] font-semibold text-[var(--text-secondary)] whitespace-nowrap"
          >
            <Wrench className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Shop Login</span>
          </Link>
        </div>
      </nav>
    </div>
  );
}

function ButtonInstall({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-testid="driver-install-action"
      className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[var(--accent-solid)] text-white font-semibold text-xs sm:text-sm min-h-[48px] px-3.5 hover:opacity-90 cursor-pointer whitespace-nowrap"
    >
      <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>Install App</span>
    </button>
  );
}
