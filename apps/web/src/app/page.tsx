'use client';

import React, { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  ArrowRight,
  BarChart3,
  CalendarClock,
  Car,
  CheckCircle2,
  ClipboardList,
  Compass,
  KeyRound,
  Laptop,
  LogIn,
  Package,
  ShieldCheck,
  Smartphone,
  Stethoscope,
  Tablet,
  Users,
  Wrench,
} from 'lucide-react';
import {
  AppTopBar,
  Badge,
  Button,
  Card,
  CardHeader,
  CardTitle,
  Input,
} from '@/components/ui';
import {
  ApiError,
  authApi,
  setupApi,
  type AuthSessionResponse,
  type BootstrapStatusResponse,
} from '@/lib/api-client';
import {
  detectPlatform,
  getShortcutLabel,
  type PlatformKind,
} from '@/lib/platform';

const DEMO_PASSWORD = 'demo1234';

type PortalEntryMode = 'staff' | 'driver';

function extractApprovalToken(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const approveMatch = trimmed.match(/\/approve\/([^/?#]+)/i);
  if (approveMatch?.[1]) {
    try {
      return decodeURIComponent(approveMatch[1]).trim();
    } catch {
      return approveMatch[1].trim();
    }
  }
  return trimmed.replace(/^\/+/, '');
}

function HomeLoadingFallback() {
  return (
    <div className="min-h-safe-screen flex flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <AppTopBar activeSurface="home" user={null} />
      <main className="flex-1 max-w-6xl w-full mx-auto px-3 sm:px-6 py-5 sm:py-8 flex flex-col gap-6">
        <div className="text-sm text-[var(--text-muted)]">
          Loading OpenMechanic...
        </div>
      </main>
    </div>
  );
}

function HomePageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const urlMode: PortalEntryMode =
    searchParams.get('mode') === 'driver' ? 'driver' : 'staff';

  const [mode, setMode] = useState<PortalEntryMode>(urlMode);
  const [session, setSession] = useState<AuthSessionResponse | null>(null);
  const [bootstrap, setBootstrap] = useState<BootstrapStatusResponse | null>(
    null,
  );
  const [checkingSession, setCheckingSession] = useState(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [tokenInput, setTokenInput] = useState('');
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [platform, setPlatform] = useState<PlatformKind>('other');

  useEffect(() => {
    setMode(urlMode);
  }, [urlMode]);

  useEffect(() => {
    setPlatform(detectPlatform());
    let cancelled = false;
    Promise.allSettled([authApi.me(), setupApi.bootstrapStatus()])
      .then(([meResult, bootstrapResult]) => {
        if (cancelled) return;
        if (meResult.status === 'fulfilled') {
          setSession(meResult.value);
        } else {
          setSession(null);
        }
        if (bootstrapResult.status === 'fulfilled') {
          setBootstrap(bootstrapResult.value);
        }
      })
      .finally(() => {
        if (!cancelled) setCheckingSession(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  function handleModeChange(nextMode: PortalEntryMode) {
    setMode(nextMode);
    setErrorMsg(null);
    setTokenError(null);
    router.replace(nextMode === 'driver' ? '/?mode=driver' : '/?mode=staff', {
      scroll: false,
    });
  }

  async function handleSignIn(
    targetEmail: string,
    targetPassword: string,
    redirectPath?: string,
  ) {
    setErrorMsg(null);
    setLoading(true);
    try {
      const res = await authApi.login({
        email: targetEmail.trim(),
        password: targetPassword,
      });
      setSession(res);
      const resolvedDestination =
        redirectPath ??
        (res.activeShop.role_code === 'TECH' ? '/bay' : '/counter');
      router.push(resolvedDestination);
    } catch (err) {
      if (err instanceof ApiError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg('Unable to sign in right now. Check API connection.');
      }
    } finally {
      setLoading(false);
    }
  }

  async function handleLogout() {
    setLoading(true);
    try {
      await authApi.logout();
      setSession(null);
    } finally {
      setLoading(false);
    }
  }

  async function handleSwitchShop(shopId: string) {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await authApi.switchShop(shopId);
      setSession((prev) =>
        prev
          ? { ...prev, activeShop: res.activeShop, shops: res.shops }
          : prev,
      );
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to switch shop',
      );
    } finally {
      setLoading(false);
    }
  }

  function handleApprovalCodeSubmit(e: React.FormEvent) {
    e.preventDefault();
    const token = extractApprovalToken(tokenInput);
    if (!token) {
      setTokenError('Enter the approval code or link sent by your shop.');
      return;
    }
    setTokenError(null);
    router.push(`/approve/${encodeURIComponent(token)}`);
  }

  const cmdShortcut = getShortcutLabel('K', platform);
  const isInitialized = bootstrap ? bootstrap.initialized : true;
  const displayShopName =
    session?.activeShop.shop_name ??
    bootstrap?.shopName ??
    bootstrap?.shop_name ??
    null;
  const publicSlug = bootstrap?.publicSlug ?? bootstrap?.public_slug ?? null;
  const demoEnabled = bootstrap?.demo_enabled ?? false;
  const isDriverMode = mode === 'driver';
  const bookHref =
    isInitialized && publicSlug
      ? `/book/${encodeURIComponent(publicSlug)}`
      : '/drivers';

  const modeToggleBtnClass = (active: boolean) =>
    [
      'inline-flex items-center justify-center gap-1.5 rounded-lg px-3 min-h-[44px] text-xs sm:text-sm font-bold transition-colors cursor-pointer select-none whitespace-nowrap',
      active
        ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)] shadow-sm'
        : 'bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)]',
    ].join(' ');

  return (
    <div className="min-h-safe-screen flex flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <AppTopBar
        activeSurface="home"
        shopName={displayShopName ?? undefined}
        logoUrl={!isDriverMode ? session?.activeShop.logo_url : undefined}
        user={
          !isDriverMode && session
            ? {
                fullName: session.user.full_name,
                roleCode: session.activeShop.role_code,
                shopName: session.activeShop.shop_name,
                logoUrl: session.activeShop.logo_url,
              }
            : null
        }
        onLogout={handleLogout}
      />

      <main className="flex-1 max-w-6xl w-full mx-auto px-3 sm:px-6 py-5 sm:py-8 flex flex-col gap-6">
        {/* Hero Header */}
        <section className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="accent">
              {displayShopName ?? 'OpenMechanic Shop OS'}
            </Badge>
            <Badge variant="pass">
              {isDriverMode
                ? 'Zero-Login Driver Companion'
                : 'State-Compliant Estimates & DVI'}
            </Badge>
            <Badge variant="neutral">Offline-Ready PWA</Badge>
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-[var(--text-primary)]">
            {isDriverMode
              ? displayShopName
                ? `Welcome Drivers — ${displayShopName}`
                : 'OpenMechanic Drivers — Vehicle Care Portal'
              : displayShopName
                ? `OpenMechanic — ${displayShopName}`
                : 'OpenMechanic — Independent Auto Shop OS'}
          </h1>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm sm:text-base text-[var(--text-secondary)] max-w-2xl">
              {isDriverMode
                ? 'Find trusted local mechanics, run a free virtual symptom check with transparent ballpark pricing, book your appointment online, or review your vehicle inspection.'
                : 'Unified counter estimating, offline bay DVI, parts & core tracking, fleet Net-30 A/R, and zero-login customer approvals.'}
            </p>
            {!isDriverMode && !isInitialized ? (
              <Link href="/setup" className="shrink-0">
                <Button
                  variant="primary"
                  size="touch"
                  leftIcon={<Wrench className="h-4 w-4" />}
                  rightIcon={<ArrowRight className="h-4 w-4" />}
                  data-testid="setup-shop-cta"
                >
                  Set Up Your Shop
                </Button>
              </Link>
            ) : isInitialized && publicSlug ? (
              <Link
                href={`/book/${encodeURIComponent(publicSlug)}`}
                className="shrink-0"
              >
                <Button
                  variant="primary"
                  size="touch"
                  leftIcon={<CalendarClock className="h-4 w-4" />}
                  rightIcon={<ArrowRight className="h-4 w-4" />}
                  data-testid="book-service-online-cta"
                >
                  Book Service Online
                </Button>
              </Link>
            ) : null}
          </div>
        </section>

        {!isDriverMode && !isInitialized && (
          <Card
            density="portal"
            padding="md"
            className="border-2 border-[var(--accent-primary)] bg-[var(--bg-surface)]"
            data-testid="setup-wizard-banner"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex flex-col gap-1">
                <span className="text-sm font-bold text-[var(--text-primary)]">
                  First-Run Setup Required
                </span>
                <p className="text-xs sm:text-sm text-[var(--text-secondary)]">
                  No shop is configured on this instance yet. Launch the guided
                  setup wizard to create your owner account, labor rate, tax
                  profile, and public booking link.
                </p>
              </div>
              <Link href="/setup" className="shrink-0">
                <Button
                  variant="primary"
                  size="touch"
                  rightIcon={<ArrowRight className="h-4 w-4" />}
                >
                  Launch Setup Wizard
                </Button>
              </Link>
            </div>
          </Card>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Primary Entry Card (Mode Toggle + Staff Auth OR Customer/Driver Hub) */}
          <Card
            density="portal"
            padding="lg"
            className={isDriverMode ? 'lg:col-span-7' : 'lg:col-span-5'}
          >
            {/* Boomer-Proof 2-Segment Mode Switch */}
            <div
              role="group"
              aria-label="Portal mode"
              data-testid="login-mode-toggle"
              className="grid grid-cols-2 gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface-alt)] p-1.5 mb-5"
            >
              <button
                type="button"
                aria-pressed={mode === 'staff'}
                onClick={() => handleModeChange('staff')}
                data-testid="login-mode-staff"
                className={modeToggleBtnClass(mode === 'staff')}
              >
                <Wrench className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Shop Staff</span>
              </button>
              <button
                type="button"
                aria-pressed={mode === 'driver'}
                onClick={() => handleModeChange('driver')}
                data-testid="login-mode-driver"
                className={modeToggleBtnClass(mode === 'driver')}
              >
                <Car className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Customer / Driver</span>
              </button>
            </div>

            {isDriverMode ? (
              <div className="flex flex-col gap-5">
                <div>
                  <h2 className="text-lg font-bold text-[var(--text-primary)]">
                    No Account Needed for Drivers
                  </h2>
                  <p className="text-xs sm:text-sm text-[var(--text-secondary)] mt-1">
                    Pick a service below to find nearby mechanics, get a free
                    ballpark estimate range, or view an estimate sent by your
                    shop.
                  </p>
                </div>

                <div className="flex flex-col gap-2.5">
                  <Link href="/drivers" data-testid="driver-mode-directory-btn">
                    <Button
                      type="button"
                      variant="primary"
                      size="touch"
                      fullWidth
                      leftIcon={<Compass className="h-4 w-4" />}
                      rightIcon={<ArrowRight className="h-4 w-4" />}
                    >
                      Find Mechanics
                    </Button>
                  </Link>

                  <Link
                    href="/drivers/diagnose"
                    data-testid="driver-mode-diagnose-btn"
                  >
                    <Button
                      type="button"
                      variant="secondary"
                      size="touch"
                      fullWidth
                      leftIcon={<Stethoscope className="h-4 w-4" />}
                      rightIcon={<ArrowRight className="h-4 w-4" />}
                    >
                      Free Virtual Diagnosis
                    </Button>
                  </Link>

                  <Link href={bookHref} data-testid="driver-mode-book-btn">
                    <Button
                      type="button"
                      variant="secondary"
                      size="touch"
                      fullWidth
                      leftIcon={<CalendarClock className="h-4 w-4" />}
                      rightIcon={<ArrowRight className="h-4 w-4" />}
                    >
                      Book Service
                    </Button>
                  </Link>
                </div>

                <form
                  onSubmit={handleApprovalCodeSubmit}
                  className="border-t border-[var(--border-subtle)] pt-4 flex flex-col gap-3"
                >
                  <Input
                    label="Have an Estimate Approval Link or Code?"
                    type="text"
                    placeholder="Paste your shop approval code or /approve/... link"
                    value={tokenInput}
                    onChange={(e) => {
                      setTokenInput(e.target.value);
                      if (tokenError) setTokenError(null);
                    }}
                    touchSize
                    data-testid="driver-mode-token-input"
                  />
                  {tokenError && (
                    <div
                      role="alert"
                      className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs sm:text-sm font-medium"
                    >
                      {tokenError}
                    </div>
                  )}
                  <Button
                    type="submit"
                    variant="secondary"
                    size="touch"
                    fullWidth
                    leftIcon={<KeyRound className="h-4 w-4" />}
                    data-testid="driver-mode-token-submit"
                  >
                    View Estimate &amp; Approve
                  </Button>
                </form>
              </div>
            ) : (
              <>
                <CardHeader>
                  <div>
                    <CardTitle>
                      {session ? 'Active Shop Session' : 'Sign In to Shop'}
                    </CardTitle>
                    <p className="text-xs sm:text-sm text-[var(--text-secondary)] mt-1">
                      {session
                        ? `Signed in as ${session.user.full_name} (${session.activeShop.role_code})`
                        : demoEnabled
                          ? 'Use your shop credentials or 1-click demo accounts.'
                          : 'Sign in with your shop advisor, technician, or owner account.'}
                    </p>
                  </div>
                </CardHeader>

                {checkingSession ? (
                  <div className="py-6 text-sm text-[var(--text-muted)]">
                    Checking active session...
                  </div>
                ) : session ? (
                  <div className="flex flex-col gap-4">
                    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 flex flex-col gap-1">
                      <div className="text-sm font-bold text-[var(--text-primary)]">
                        {session.activeShop.shop_name}
                      </div>
                      <div className="text-xs text-[var(--text-secondary)]">
                        {session.user.email} · Role:{' '}
                        <span className="mono-code font-semibold">
                          {session.activeShop.role_code}
                        </span>
                      </div>
                    </div>

                    {session.shops.length > 1 && (
                      <div className="flex flex-col gap-1.5">
                        <span className="text-xs font-semibold text-[var(--text-secondary)]">
                          Switch Active Location
                        </span>
                        <div className="flex flex-wrap gap-2">
                          {session.shops.map((s) => (
                            <Button
                              key={s.shop_id}
                              size="compact"
                              variant={
                                s.shop_id === session.activeShop.shop_id
                                  ? 'primary'
                                  : 'secondary'
                              }
                              onClick={() => void handleSwitchShop(s.shop_id)}
                            >
                              {s.shop_name}
                            </Button>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap gap-2 pt-1">
                      <Link href="/counter" className="flex-1 min-w-[140px]">
                        <Button
                          variant="primary"
                          size="touch"
                          fullWidth
                          rightIcon={<ArrowRight className="h-4 w-4" />}
                        >
                          Open Counter
                        </Button>
                      </Link>
                      <Link href="/bay" className="flex-1 min-w-[140px]">
                        <Button
                          variant="secondary"
                          size="touch"
                          fullWidth
                          rightIcon={<Wrench className="h-4 w-4" />}
                        >
                          Open Bay PWA
                        </Button>
                      </Link>
                    </div>

                    <Button
                      variant="ghost"
                      size="md"
                      onClick={() => void handleLogout()}
                      disabled={loading}
                    >
                      Sign Out
                    </Button>
                  </div>
                ) : (
                  <div className="flex flex-col gap-4">
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void handleSignIn(email, password);
                      }}
                      className="flex flex-col gap-3"
                    >
                      <Input
                        label="Work Email"
                        type="email"
                        autoComplete="email"
                        placeholder="advisor@shopa.local"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        touchSize
                        required
                      />
                      <Input
                        label="Password"
                        type="password"
                        autoComplete="current-password"
                        placeholder="Enter password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        touchSize
                        required
                      />
                      {errorMsg && (
                        <div
                          role="alert"
                          className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs sm:text-sm font-medium"
                        >
                          {errorMsg}
                        </div>
                      )}
                      <Button
                        type="submit"
                        variant="primary"
                        size="touch"
                        fullWidth
                        loading={loading}
                        leftIcon={<LogIn className="h-4 w-4" />}
                      >
                        Sign In
                      </Button>
                    </form>

                    {!isInitialized && (
                      <div className="border-t border-[var(--border-subtle)] pt-3.5 flex flex-col gap-2">
                        <Link href="/setup">
                          <Button
                            type="button"
                            variant="secondary"
                            size="touch"
                            fullWidth
                            rightIcon={<ArrowRight className="h-4 w-4" />}
                          >
                            First Time? Initialize Shop (/setup)
                          </Button>
                        </Link>
                      </div>
                    )}

                    {demoEnabled && (
                      <div className="border-t border-[var(--border-subtle)] pt-3.5 flex flex-col gap-2">
                        <div className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                          1-Click Demo Quick Sign-In
                        </div>
                        <Button
                          type="button"
                          variant="secondary"
                          size="touch"
                          fullWidth
                          disabled={loading}
                          onClick={() =>
                            void handleSignIn(
                              'advisor@shopa.local',
                              DEMO_PASSWORD,
                              '/counter',
                            )
                          }
                          data-testid="demo-advisor-login"
                        >
                          Sign in as Demo Service Advisor
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          size="touch"
                          fullWidth
                          disabled={loading}
                          onClick={() =>
                            void handleSignIn(
                              'tech@shopa.local',
                              DEMO_PASSWORD,
                              '/bay',
                            )
                          }
                          data-testid="demo-tech-login"
                        >
                          Sign in as Demo Bay Tech
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          size="touch"
                          fullWidth
                          disabled={loading}
                          onClick={() =>
                            void handleSignIn(
                              'owner@multishop.local',
                              DEMO_PASSWORD,
                              '/counter',
                            )
                          }
                          data-testid="demo-owner-login"
                        >
                          Sign in as Demo Multi-Shop Owner
                        </Button>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </Card>

          {/* Right Column: Consumer Guide in Driver Mode OR Staff Surface Grid in Staff Mode */}
          {isDriverMode ? (
            <div className="lg:col-span-5 flex flex-col gap-5">
              <Card density="portal" padding="lg" alt>
                <div className="flex flex-col gap-4">
                  <div>
                    <h2 className="text-base font-bold text-[var(--text-primary)]">
                      How OpenMechanic Drivers Works
                    </h2>
                    <p className="text-xs sm:text-sm text-[var(--text-secondary)] mt-1">
                      Transparent vehicle care from symptom check to pickup.
                    </p>
                  </div>

                  <ol className="flex flex-col gap-3 text-xs sm:text-sm text-[var(--text-secondary)]">
                    <li className="flex items-start gap-2.5">
                      <CheckCircle2
                        className="h-4 w-4 shrink-0 text-[var(--pass-fg)] mt-0.5"
                        aria-hidden="true"
                      />
                      <div>
                        <strong className="text-[var(--text-primary)]">
                          1. Check Symptoms &amp; Safety First:
                        </strong>{' '}
                        Get plain-English guidance and Good / Better / Best
                        ballpark price ranges before visiting.
                      </div>
                    </li>
                    <li className="flex items-start gap-2.5">
                      <CheckCircle2
                        className="h-4 w-4 shrink-0 text-[var(--pass-fg)] mt-0.5"
                        aria-hidden="true"
                      />
                      <div>
                        <strong className="text-[var(--text-primary)]">
                          2. Pick Verified Mechanics:
                        </strong>{' '}
                        Compare ASE certifications, verified customer reviews,
                        warranty coverage, and live appointment times.
                      </div>
                    </li>
                    <li className="flex items-start gap-2.5">
                      <CheckCircle2
                        className="h-4 w-4 shrink-0 text-[var(--pass-fg)] mt-0.5"
                        aria-hidden="true"
                      />
                      <div>
                        <strong className="text-[var(--text-primary)]">
                          3. Review Photos &amp; Approve Online:
                        </strong>{' '}
                        See technician inspection photos and written shop
                        estimates directly from your phone—no login required.
                      </div>
                    </li>
                  </ol>
                </div>
              </Card>
            </div>
          ) : (
            <div className="lg:col-span-7 flex flex-col gap-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Card
                  density="portal"
                  padding="md"
                  className="flex flex-col justify-between gap-3"
                >
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-bold text-base text-[var(--text-primary)]">
                        <ClipboardList className="h-4 w-4 text-[var(--accent-primary)]" />
                        Service Counter
                      </span>
                      <Badge variant="neutral" mono>
                        {cmdShortcut}
                      </Badge>
                    </div>
                    <p className="text-xs sm:text-sm text-[var(--text-secondary)]">
                      Keyboard-first dispatch board, 30s VIN intake, RO builder
                      with live GP%, and BAR revision locks.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Link href="/counter" className="flex-1">
                      <Button variant="primary" size="touch" fullWidth>
                        Dispatch Board
                      </Button>
                    </Link>
                    <Link href="/counter/intake">
                      <Button variant="secondary" size="touch">
                        Intake
                      </Button>
                    </Link>
                  </div>
                </Card>

                <Card
                  density="portal"
                  padding="md"
                  className="flex flex-col justify-between gap-3"
                >
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-bold text-base text-[var(--text-primary)]">
                        <Wrench className="h-4 w-4 text-[var(--accent-primary)]" />
                        Shop Bay PWA
                      </span>
                      <Badge variant="pass">Glove-Ready</Badge>
                    </div>
                    <p className="text-xs sm:text-sm text-[var(--text-secondary)]">
                      48–60px touch targets, single-active-job timer mutex, and
                      offline IndexedDB DVI photo outbox.
                    </p>
                  </div>
                  <Link href="/bay">
                    <Button variant="primary" size="touch" fullWidth>
                      Launch Bay Workbench
                    </Button>
                  </Link>
                </Card>

                <Card
                  density="portal"
                  padding="md"
                  className="flex flex-col justify-between gap-3"
                >
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-bold text-base text-[var(--text-primary)]">
                        <Package className="h-4 w-4 text-[var(--accent-primary)]" />
                        Parts &amp; Core Ledger
                      </span>
                      <Badge variant="monitor">PO + RMA</Badge>
                    </div>
                    <p className="text-xs sm:text-sm text-[var(--text-secondary)]">
                      Idempotent PO submission, receiving check-in, and
                      decoupled vendor/customer core return tracking.
                    </p>
                  </div>
                  <Link href="/counter/parts">
                    <Button variant="secondary" size="touch" fullWidth>
                      Open Parts Hub
                    </Button>
                  </Link>
                </Card>

                <Card
                  density="portal"
                  padding="md"
                  className="flex flex-col justify-between gap-3"
                >
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-bold text-base text-[var(--text-primary)]">
                        <CalendarClock className="h-4 w-4 text-[var(--accent-primary)]" />
                        Schedule &amp; Comms
                      </span>
                      <Badge variant="accent">Bay Capacity</Badge>
                    </div>
                    <p className="text-xs sm:text-sm text-[var(--text-secondary)]">
                      Bay appointment scheduler, 1-click check-in to RO, and
                      advisor-routed 2-way SMS inbox.
                    </p>
                  </div>
                  <Link href="/counter/schedule">
                    <Button variant="secondary" size="touch" fullWidth>
                      Open Schedule &amp; Inbox
                    </Button>
                  </Link>
                </Card>

                <Card
                  density="portal"
                  padding="md"
                  className="flex flex-col justify-between gap-3"
                >
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-bold text-base text-[var(--text-primary)]">
                        <Users className="h-4 w-4 text-[var(--accent-primary)]" />
                        CRM &amp; Fleet History
                      </span>
                      <Badge variant="neutral">Re-Quote</Badge>
                    </div>
                    <p className="text-xs sm:text-sm text-[var(--text-secondary)]">
                      Search customers &amp; fleets, set vehicle labor
                      overrides, and 1-click re-quote declined work.
                    </p>
                  </div>
                  <Link href="/counter/customers">
                    <Button variant="secondary" size="touch" fullWidth>
                      Open CRM &amp; Fleet
                    </Button>
                  </Link>
                </Card>

                <Card
                  density="portal"
                  padding="md"
                  className="flex flex-col justify-between gap-3"
                >
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-bold text-base text-[var(--text-primary)]">
                        <BarChart3 className="h-4 w-4 text-[var(--accent-primary)]" />
                        Owner Reports
                      </span>
                      <Badge variant="pass">KPIs &amp; AR</Badge>
                    </div>
                    <p className="text-xs sm:text-sm text-[var(--text-secondary)]">
                      ARO, GP%, tech flat-rate vs. clocked payroll CSV, sales
                      tax, and Fleet Net-30 A/R aging.
                    </p>
                  </div>
                  <Link href="/counter/reports">
                    <Button variant="secondary" size="touch" fullWidth>
                      Open Owner Reports
                    </Button>
                  </Link>
                </Card>

                <Card
                  density="portal"
                  padding="md"
                  className="flex flex-col justify-between gap-3"
                >
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-bold text-base text-[var(--text-primary)]">
                        <ShieldCheck className="h-4 w-4 text-[var(--pass-fg)]" />
                        Zero-Login Portal
                      </span>
                      <Badge variant="neutral">SMS Magic Link</Badge>
                    </div>
                    <p className="text-xs sm:text-sm text-[var(--text-secondary)]">
                      Customers approve Good/Better/Best options with thumb
                      e-signature via{' '}
                      <span className="mono-code">/approve/:token</span>.
                    </p>
                  </div>
                  {demoEnabled ? (
                    <Link href="/approve/shopA_valid_portal_token_256bit_entropy_seed_value">
                      <Button variant="secondary" size="touch" fullWidth>
                        Preview Customer Approval Portal
                      </Button>
                    </Link>
                  ) : (
                    <Link href={isInitialized ? '/counter' : '/setup'}>
                      <Button variant="secondary" size="touch" fullWidth>
                        {isInitialized
                          ? 'Send Portal Links from Counter'
                          : 'Set Up Shop First'}
                      </Button>
                    </Link>
                  )}
                </Card>

                <Card
                  density="portal"
                  padding="md"
                  className="flex flex-col justify-between gap-3 sm:col-span-2 border-2 border-[var(--accent-primary)]"
                  data-testid="driver-app-card"
                >
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-bold text-base text-[var(--text-primary)]">
                        <Car className="h-4 w-4 text-[var(--accent-primary)]" />
                        Customer Companion App (/drivers)
                      </span>
                      <Badge variant="accent">Zero-Login PWA</Badge>
                    </div>
                    <p className="text-xs sm:text-sm text-[var(--text-secondary)]">
                      Drivers discover local shops, run free symptom triage with
                      CA BAR Good/Better/Best ballpark ranges, check ASE
                      mechanic profiles, and book live bay slots.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Link
                      href="/drivers"
                      className="flex-1 min-w-[160px]"
                      data-testid="driver-app-cta"
                    >
                      <Button
                        variant="primary"
                        size="touch"
                        fullWidth
                        rightIcon={<ArrowRight className="h-4 w-4" />}
                      >
                        Explore Shops &amp; Book
                      </Button>
                    </Link>
                    <Link
                      href="/drivers/diagnose"
                      className="flex-1 min-w-[160px]"
                    >
                      <Button variant="secondary" size="touch" fullWidth>
                        Virtual Pre-Diagnosis
                      </Button>
                    </Link>
                  </div>
                </Card>
              </div>

              {/* Cross-Platform PWA Install Note */}
              <Card density="portal" padding="md" alt>
                <div className="flex items-center justify-between gap-2 mb-2.5">
                  <h2 className="text-sm font-bold text-[var(--text-primary)]">
                    Install as Cross-Platform App (PWA)
                  </h2>
                  <Badge variant="accent" mono>
                    {platform.toUpperCase()}
                  </Badge>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs text-[var(--text-secondary)]">
                  <div className="flex items-start gap-2">
                    <Laptop className="h-4 w-4 shrink-0 mt-0.5 text-[var(--accent-primary)]" />
                    <div>
                      <strong className="text-[var(--text-primary)]">
                        macOS &amp; Windows:
                      </strong>{' '}
                      Click <em>Install app</em> in Chrome/Edge or{' '}
                      <em>File → Add to Dock</em> in Safari. Shortcuts:{' '}
                      <span className="mono-code font-semibold">
                        {cmdShortcut}
                      </span>
                      , <span className="mono-code font-semibold">F9</span>,{' '}
                      <span className="mono-code font-semibold">F10</span>.
                    </div>
                  </div>
                  <div className="flex items-start gap-2">
                    <Smartphone className="h-4 w-4 shrink-0 mt-0.5 text-[var(--accent-primary)]" />
                    <div>
                      <strong className="text-[var(--text-primary)]">
                        iOS &amp; Android:
                      </strong>{' '}
                      In Safari tap <em>Share → Add to Home Screen</em>; in
                      Android Chrome tap <em>Install app</em>. Offline DVI media
                      syncs on reconnect.
                    </div>
                  </div>
                </div>
                <div className="mt-2.5 pt-2.5 border-t border-[var(--border-subtle)] flex items-center gap-2 text-xs text-[var(--text-muted)]">
                  <Tablet className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    Shop LAN tablets require HTTPS (auto-provisioned by Caddy 2
                    in <span className="mono-code">deploy/compose.yaml</span>)
                    for camera capture &amp; Service Worker caching.
                  </span>
                </div>
              </Card>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

export default function HomePage() {
  return (
    <Suspense fallback={<HomeLoadingFallback />}>
      <HomePageContent />
    </Suspense>
  );
}
