'use client';

import React, { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  ArrowRight,
  Banknote,
  BarChart3,
  CalendarClock,
  Car,
  CheckCircle2,
  ClipboardList,
  Clock,
  Compass,
  KeyRound,
  Laptop,
  LogIn,
  Package,
  Receipt,
  Settings,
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
  ROLE_DISPLAY_LABELS,
  formatEnumDisplayLabel,
} from '@/lib/display-labels';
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
import {
  IosInstallHint,
  MobileInstallModal,
} from '@/components/mobile/IosInstallHint';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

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
  const [loginMethod, setLoginMethod] = useState<'email' | 'pin'>('email');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [pinEmail, setPinEmail] = useState('');
  const [pinValue, setPinValue] = useState('');
  const [pendingPwSession, setPendingPwSession] =
    useState<AuthSessionResponse | null>(null);
  const [forcedRedirectPath, setForcedRedirectPath] = useState<string | null>(null);
  const [forcedCurrentPw, setForcedCurrentPw] = useState('');
  const [forcedNewPw, setForcedNewPw] = useState('');
  const [forcedConfirmPw, setForcedConfirmPw] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [tokenInput, setTokenInput] = useState('');
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [platform, setPlatform] = useState<PlatformKind>('other');
  const [installModalOpen, setInstallModalOpen] = useState(false);
  const [installOrigin, setInstallOrigin] = useState('https://localhost:3100');
  const [deferredPrompt, setDeferredPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    setMode(urlMode);
  }, [urlMode]);

  useEffect(() => {
    setPlatform(detectPlatform());
    if (typeof window !== 'undefined' && window.location?.origin) {
      setInstallOrigin(window.location.origin);
    }
    const handleBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      setDeferredPrompt(event as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    let cancelled = false;
    Promise.allSettled([authApi.me(), setupApi.bootstrapStatus()])
      .then(([meResult, bootstrapResult]) => {
        if (cancelled) return;
        if (meResult.status === 'fulfilled') {
          if (meResult.value.user.must_change_password) {
            setPendingPwSession(meResult.value);
            setSession(null);
          } else {
            setSession(meResult.value);
          }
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
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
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
      const resolvedDestination =
        redirectPath ??
        (res.activeShop.role_code === 'TECH' ? '/bay' : '/counter');
      if (res.user.must_change_password) {
        setPendingPwSession(res);
        setForcedRedirectPath(resolvedDestination);
        setForcedCurrentPw('');
        setForcedNewPw('');
        setForcedConfirmPw('');
        setSession(null);
        return;
      }
      setSession(res);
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

  async function handlePinSignIn(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    if (!pinEmail.trim()) {
      setErrorMsg('Enter your work email.');
      return;
    }
    if (!/^\d{4,6}$/.test(pinValue)) {
      setErrorMsg('Enter your 4 to 6 digit Bay PIN.');
      return;
    }
    setLoading(true);
    try {
      const res = await authApi.pinLogin({
        email: pinEmail.trim(),
        pin: pinValue,
      });
      const resolvedDestination =
        res.activeShop.role_code === 'TECH' ? '/bay' : '/counter';
      if (res.user.must_change_password) {
        setPendingPwSession(res);
        setForcedRedirectPath(resolvedDestination);
        setForcedCurrentPw('');
        setForcedNewPw('');
        setForcedConfirmPw('');
        setSession(null);
        return;
      }
      setSession(res);
      router.push(resolvedDestination);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to verify Bay PIN right now.',
      );
    } finally {
      setLoading(false);
    }
  }

  async function handleForcedPasswordSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    if (!forcedCurrentPw) {
      setErrorMsg('Enter your temporary or current password.');
      return;
    }
    if (forcedNewPw.length < 8) {
      setErrorMsg('New password must be at least 8 characters.');
      return;
    }
    if (forcedNewPw !== forcedConfirmPw) {
      setErrorMsg('New password and confirmation do not match.');
      return;
    }
    setLoading(true);
    try {
      await authApi.changePassword({
        current_password: forcedCurrentPw,
        new_password: forcedNewPw,
      });
      const updatedMe = await authApi.me();
      setPendingPwSession(null);
      setSession(updatedMe);
      const dest =
        forcedRedirectPath ??
        (updatedMe.activeShop.role_code === 'TECH' ? '/bay' : '/counter');
      router.push(dest);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Unable to update password.',
      );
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

      <main className="flex-1 max-w-6xl w-full mx-auto px-3 sm:px-6 py-4 sm:py-7 flex flex-col gap-4 sm:gap-6">
        {/* Hero Header (kept concise so mobile Sign-In & Role Toggle stay above the fold) */}
        <section className="flex flex-col gap-1.5 sm:gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="accent">
              {displayShopName ?? 'OpenMechanic'}
            </Badge>
            <Badge variant="pass">
              {isDriverMode ? 'No Account Needed' : 'Works Offline in the Bay'}
            </Badge>
          </div>
          <h1 className="text-xl sm:text-3xl font-bold tracking-tight text-[var(--text-primary)] leading-tight">
            {isDriverMode
              ? displayShopName
                ? `Welcome Drivers — ${displayShopName}`
                : 'OpenMechanic Drivers — Vehicle Care Portal'
              : displayShopName
                ? `OpenMechanic — ${displayShopName}`
                : 'OpenMechanic — Auto Shop Software'}
          </h1>
          <div className="flex flex-wrap items-center justify-between gap-2.5 sm:gap-3">
            <p className="text-xs sm:text-base text-[var(--text-secondary)] max-w-2xl">
              {isDriverMode
                ? 'Find trusted local repair shops, run a free symptom & price check, book online, or approve an estimate sent by your shop.'
                : 'Estimates, digital inspections, parts ordering, fleet billing, and text-message customer approvals—all in one place.'}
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
                  size="md"
                  className="min-h-[44px] sm:min-h-[48px]"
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
                    Pick a service below to find nearby repair shops, get a free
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
                      Find Local Shops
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
                    label="Have an Estimate Link or Code from Your Shop?"
                    type="text"
                    placeholder="Paste the link or code your shop texted you"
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
                ) : pendingPwSession ? (
                  <form
                    data-testid="z72-forced-password-gate"
                    onSubmit={(e) => void handleForcedPasswordSubmit(e)}
                    className="flex flex-col gap-3"
                  >
                    <div className="rounded-lg border-2 border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)] px-3 py-2.5 text-xs sm:text-sm font-semibold">
                      Password Change Required for{' '}
                      <strong className="mono-code">
                        {pendingPwSession.user.email}
                      </strong>
                      . Update your temporary password before opening OpenMechanic.
                    </div>
                    <Input
                      label="Current / Temporary Password *"
                      type="password"
                      value={forcedCurrentPw}
                      onChange={(e) => setForcedCurrentPw(e.target.value)}
                      touchSize
                      data-testid="forced-current-password-input"
                      required
                    />
                    <Input
                      label="New Password (8+ chars) *"
                      type="password"
                      value={forcedNewPw}
                      onChange={(e) => setForcedNewPw(e.target.value)}
                      touchSize
                      data-testid="forced-new-password-input"
                      required
                    />
                    <Input
                      label="Confirm New Password *"
                      type="password"
                      value={forcedConfirmPw}
                      onChange={(e) => setForcedConfirmPw(e.target.value)}
                      touchSize
                      data-testid="forced-confirm-password-input"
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
                      data-testid="forced-password-submit-btn"
                    >
                      Save New Password &amp; Continue
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="md"
                      onClick={async () => {
                        await authApi.logout().catch(() => undefined);
                        setPendingPwSession(null);
                        setErrorMsg(null);
                      }}
                    >
                      Cancel &amp; Sign Out
                    </Button>
                  </form>
                ) : session ? (
                  <div className="flex flex-col gap-4">
                    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 flex flex-col gap-1">
                      <div className="text-sm font-bold text-[var(--text-primary)]">
                        {session.activeShop.shop_name}
                      </div>
                      <div className="text-xs sm:text-[13px] font-medium text-[var(--text-secondary)]">
                        {session.user.full_name} ·{' '}
                        {formatEnumDisplayLabel(
                          ROLE_DISPLAY_LABELS,
                          session.activeShop.role_code,
                        )}
                      </div>
                      <div className="text-xs text-[var(--text-muted)]">
                        {session.user.email}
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
                      {session.activeShop.role_code === 'TECH' ? (
                        <>
                          <Link href="/bay" className="flex-1 min-w-[140px]">
                            <Button
                              variant="primary"
                              size="touch"
                              fullWidth
                              rightIcon={<Wrench className="h-4 w-4" />}
                            >
                              Open Bay Workbench
                            </Button>
                          </Link>
                          <Link href="/counter" className="flex-1 min-w-[140px]">
                            <Button
                              variant="secondary"
                              size="touch"
                              fullWidth
                              rightIcon={<ArrowRight className="h-4 w-4" />}
                            >
                              Open Counter
                            </Button>
                          </Link>
                        </>
                      ) : (
                        <>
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
                              Open Shop Bay
                            </Button>
                          </Link>
                        </>
                      )}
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
                    {/* Email & Password vs Quick Bay PIN Toggle */}
                    <div
                      role="group"
                      aria-label="Sign-in method"
                      className="grid grid-cols-2 gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface-alt)] p-1"
                    >
                      <button
                        type="button"
                        aria-pressed={loginMethod === 'email'}
                        onClick={() => {
                          setLoginMethod('email');
                          setErrorMsg(null);
                        }}
                        data-testid="login-method-email"
                        className={[
                          'min-h-[40px] rounded-md px-2.5 text-xs font-bold cursor-pointer transition-colors',
                          loginMethod === 'email'
                            ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                            : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface)]',
                        ].join(' ')}
                      >
                        Email &amp; Password
                      </button>
                      <button
                        type="button"
                        aria-pressed={loginMethod === 'pin'}
                        onClick={() => {
                          setLoginMethod('pin');
                          setErrorMsg(null);
                        }}
                        data-testid="login-method-pin"
                        className={[
                          'min-h-[40px] rounded-md px-2.5 text-xs font-bold cursor-pointer transition-colors',
                          loginMethod === 'pin'
                            ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                            : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface)]',
                        ].join(' ')}
                      >
                        Quick Bay PIN
                      </button>
                    </div>

                    {loginMethod === 'email' ? (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void handleSignIn(email, password);
                        }}
                        className="flex flex-col gap-3"
                      >
                        <Input
                          id="staff-email-input"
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
                    ) : (
                      <form
                        data-testid="z72-quick-pin-login"
                        onSubmit={(e) => void handlePinSignIn(e)}
                        className="flex flex-col gap-3"
                      >
                        <Input
                          label="Work Email"
                          type="email"
                          autoComplete="email"
                          placeholder="tech@shopa.local"
                          value={pinEmail}
                          onChange={(e) => setPinEmail(e.target.value)}
                          touchSize
                          data-testid="pin-login-email-input"
                          required
                        />
                        <Input
                          label="4–6 Digit Bay PIN"
                          type="password"
                          inputMode="numeric"
                          maxLength={6}
                          placeholder="Tap digits below or type PIN"
                          value={pinValue}
                          onChange={(e) =>
                            setPinValue(e.target.value.replace(/\D/g, '').slice(0, 6))
                          }
                          touchSize
                          data-testid="pin-login-pin-input"
                          required
                        />

                        {/* Touch Keypad (>= 44px keys) */}
                        <div
                          role="group"
                          aria-label="Bay PIN numeric keypad"
                          className="grid grid-cols-3 gap-1.5"
                        >
                          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
                            <button
                              key={digit}
                              type="button"
                              onClick={() =>
                                setPinValue((prev) =>
                                  prev.length < 6 ? `${prev}${digit}` : prev,
                                )
                              }
                              data-testid={`home-pin-key-${digit}`}
                              className="min-h-[44px] rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-alt)] text-base font-extrabold text-[var(--text-primary)] cursor-pointer"
                            >
                              {digit}
                            </button>
                          ))}
                          <button
                            type="button"
                            onClick={() => setPinValue('')}
                            className="min-h-[44px] rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-alt)] text-xs font-bold text-[var(--text-secondary)] cursor-pointer"
                          >
                            Clear
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setPinValue((prev) =>
                                prev.length < 6 ? `${prev}0` : prev,
                              )
                            }
                            data-testid="home-pin-key-0"
                            className="min-h-[44px] rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-alt)] text-base font-extrabold text-[var(--text-primary)] cursor-pointer"
                          >
                            0
                          </button>
                          <button
                            type="button"
                            onClick={() => setPinValue((prev) => prev.slice(0, -1))}
                            className="min-h-[44px] rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-alt)] text-xs font-bold text-[var(--text-secondary)] cursor-pointer"
                          >
                            ⌫ Back
                          </button>
                        </div>

                        {errorMsg && (
                          <div
                            role="alert"
                            data-testid="pin-login-error"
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
                          leftIcon={<KeyRound className="h-4 w-4" />}
                          data-testid="pin-login-submit-btn"
                        >
                          Sign In with Bay PIN
                        </Button>
                      </form>
                    )}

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
                            First Time? Set Up Your Shop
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
                          2. Compare Verified Shops:
                        </strong>{' '}
                        Compare shop ASE certifications, verified customer
                        reviews, warranty coverage, and open appointment times.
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
              {session ? (
                <section
                  aria-label="Your Workspace Shortcuts"
                  data-testid="z74-role-launchpad"
                  className="flex flex-col gap-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-base sm:text-lg font-bold text-[var(--text-primary)]">
                      Quick Launch —{' '}
                      {formatEnumDisplayLabel(
                        ROLE_DISPLAY_LABELS,
                        session.activeShop.role_code,
                      )}
                    </h2>
                    <span className="text-xs font-medium text-[var(--text-muted)]">
                      {session.activeShop.shop_name}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    {(['OWNER', 'MANAGER', 'BOOKKEEPER'] as const).includes(
                      session.activeShop.role_code as 'OWNER' | 'MANAGER' | 'BOOKKEEPER',
                    ) ? (
                      <>
                        <Link
                          href="/counter/closeout"
                          data-testid="launchpad-tile-closeout"
                          className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-4 hover:bg-[var(--bg-surface-alt)] transition-colors flex flex-col justify-between gap-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-2 font-bold text-sm sm:text-base text-[var(--text-primary)]">
                              <Banknote className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                              Daily Closeout &amp; Till
                            </span>
                            <ArrowRight className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
                          </div>
                          <p className="text-xs sm:text-[13px] text-[var(--text-secondary)]">
                            End-of-day register count, card totals, and bank deposit.
                          </p>
                        </Link>
                        <Link
                          href="/counter/reports?section=sales-tax"
                          data-testid="launchpad-tile-sales-tax"
                          className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-4 hover:bg-[var(--bg-surface-alt)] transition-colors flex flex-col justify-between gap-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-2 font-bold text-sm sm:text-base text-[var(--text-primary)]">
                              <Receipt className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                              Sales Tax &amp; Payments
                            </span>
                            <ArrowRight className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
                          </div>
                          <p className="text-xs sm:text-[13px] text-[var(--text-secondary)]">
                            Taxable parts &amp; labor breakdowns and payment receipts.
                          </p>
                        </Link>
                        <Link
                          href="/counter/payroll"
                          data-testid="launchpad-tile-payroll"
                          className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-4 hover:bg-[var(--bg-surface-alt)] transition-colors flex flex-col justify-between gap-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-2 font-bold text-sm sm:text-base text-[var(--text-primary)]">
                              <Clock className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                              Weekly Payroll
                            </span>
                            <ArrowRight className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
                          </div>
                          <p className="text-xs sm:text-[13px] text-[var(--text-secondary)]">
                            Clocked vs. flagged hours, pay stubs, and payroll spreadsheets.
                          </p>
                        </Link>
                        <Link
                          href="/counter/reports"
                          data-testid="launchpad-tile-reports"
                          className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-4 hover:bg-[var(--bg-surface-alt)] transition-colors flex flex-col justify-between gap-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-2 font-bold text-sm sm:text-base text-[var(--text-primary)]">
                              <BarChart3 className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                              Shop Reports &amp; A/R
                            </span>
                            <ArrowRight className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
                          </div>
                          <p className="text-xs sm:text-[13px] text-[var(--text-secondary)]">
                            Daily revenue, shop profit, and unpaid fleet balances.
                          </p>
                        </Link>
                        <Link
                          href="/counter/settings?tab=team"
                          data-testid="launchpad-tile-team"
                          className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-4 hover:bg-[var(--bg-surface-alt)] transition-colors flex flex-col justify-between gap-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-2 font-bold text-sm sm:text-base text-[var(--text-primary)]">
                              <Settings className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                              Team &amp; Bay PINs
                            </span>
                            <ArrowRight className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
                          </div>
                          <p className="text-xs sm:text-[13px] text-[var(--text-secondary)]">
                            Add staff, adjust role access, and issue 4–6 digit Bay PINs.
                          </p>
                        </Link>
                        <Link
                          href="/counter"
                          data-testid="launchpad-tile-counter"
                          className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-4 hover:bg-[var(--bg-surface-alt)] transition-colors flex flex-col justify-between gap-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-2 font-bold text-sm sm:text-base text-[var(--text-primary)]">
                              <ClipboardList className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                              Service Counter
                            </span>
                            <ArrowRight className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
                          </div>
                          <p className="text-xs sm:text-[13px] text-[var(--text-secondary)]">
                            Live dispatch board, active repair orders, and approvals.
                          </p>
                        </Link>
                      </>
                    ) : session.activeShop.role_code === 'TECH' ? (
                      <>
                        <Link
                          href="/bay"
                          data-testid="launchpad-tile-bay"
                          className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-4 hover:bg-[var(--bg-surface-alt)] transition-colors flex flex-col justify-between gap-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-2 font-bold text-sm sm:text-base text-[var(--text-primary)]">
                              <Wrench className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                              My Bay Queue
                            </span>
                            <ArrowRight className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
                          </div>
                          <p className="text-xs sm:text-[13px] text-[var(--text-secondary)]">
                            Assigned vehicles, digital inspections, and job timers.
                          </p>
                        </Link>
                        <Link
                          href="/bay/onboarding"
                          data-testid="launchpad-tile-dvi"
                          className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-4 hover:bg-[var(--bg-surface-alt)] transition-colors flex flex-col justify-between gap-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-2 font-bold text-sm sm:text-base text-[var(--text-primary)]">
                              <Compass className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                              Bay &amp; Inspection Guide
                            </span>
                            <ArrowRight className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
                          </div>
                          <p className="text-xs sm:text-[13px] text-[var(--text-secondary)]">
                            Quick walkthrough for lift-bay inspections and photo upload.
                          </p>
                        </Link>
                        <Link
                          href="/drivers"
                          data-testid="launchpad-tile-driver-preview"
                          className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-4 hover:bg-[var(--bg-surface-alt)] transition-colors flex flex-col justify-between gap-2 sm:col-span-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-2 font-bold text-sm sm:text-base text-[var(--text-primary)]">
                              <Car className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                              Public Shop Listing
                            </span>
                            <ArrowRight className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
                          </div>
                          <p className="text-xs sm:text-[13px] text-[var(--text-secondary)]">
                            Preview how drivers see your shop profile and certifications.
                          </p>
                        </Link>
                      </>
                    ) : (
                      <>
                        <Link
                          href="/counter"
                          data-testid="launchpad-tile-counter"
                          className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-4 hover:bg-[var(--bg-surface-alt)] transition-colors flex flex-col justify-between gap-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-2 font-bold text-sm sm:text-base text-[var(--text-primary)]">
                              <ClipboardList className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                              Dispatch Board
                            </span>
                            <ArrowRight className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
                          </div>
                          <p className="text-xs sm:text-[13px] text-[var(--text-secondary)]">
                            Active repair orders, technician assignments, and approvals.
                          </p>
                        </Link>
                        <Link
                          href="/counter/intake"
                          data-testid="launchpad-tile-intake"
                          className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-4 hover:bg-[var(--bg-surface-alt)] transition-colors flex flex-col justify-between gap-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-2 font-bold text-sm sm:text-base text-[var(--text-primary)]">
                              <Car className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                              Check-In Vehicle
                            </span>
                            <ArrowRight className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
                          </div>
                          <p className="text-xs sm:text-[13px] text-[var(--text-secondary)]">
                            30-second VIN check-in, customer details, and concern notes.
                          </p>
                        </Link>
                        <Link
                          href="/counter/parts"
                          data-testid="launchpad-tile-parts"
                          className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-4 hover:bg-[var(--bg-surface-alt)] transition-colors flex flex-col justify-between gap-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-2 font-bold text-sm sm:text-base text-[var(--text-primary)]">
                              <Package className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                              Parts &amp; Cores
                            </span>
                            <ArrowRight className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
                          </div>
                          <p className="text-xs sm:text-[13px] text-[var(--text-secondary)]">
                            Purchase orders, vendor receiving, and refundable core tracking.
                          </p>
                        </Link>
                        <Link
                          href="/counter/schedule"
                          data-testid="launchpad-tile-schedule"
                          className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-4 hover:bg-[var(--bg-surface-alt)] transition-colors flex flex-col justify-between gap-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-2 font-bold text-sm sm:text-base text-[var(--text-primary)]">
                              <CalendarClock className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                              Schedule &amp; Texts
                            </span>
                            <ArrowRight className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
                          </div>
                          <p className="text-xs sm:text-[13px] text-[var(--text-secondary)]">
                            Appointment calendar and 2-way customer text messages.
                          </p>
                        </Link>
                        <Link
                          href="/counter/customers"
                          data-testid="launchpad-tile-customers"
                          className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-4 hover:bg-[var(--bg-surface-alt)] transition-colors flex flex-col justify-between gap-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-2 font-bold text-sm sm:text-base text-[var(--text-primary)]">
                              <Users className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                              Customers &amp; Fleets
                            </span>
                            <ArrowRight className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
                          </div>
                          <p className="text-xs sm:text-[13px] text-[var(--text-secondary)]">
                            Service history, fleet accounts, and declined work follow-ups.
                          </p>
                        </Link>
                        <Link
                          href="/counter/reports"
                          data-testid="launchpad-tile-reports"
                          className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-4 hover:bg-[var(--bg-surface-alt)] transition-colors flex flex-col justify-between gap-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-2 font-bold text-sm sm:text-base text-[var(--text-primary)]">
                              <BarChart3 className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                              Reports &amp; Closeout
                            </span>
                            <ArrowRight className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
                          </div>
                          <p className="text-xs sm:text-[13px] text-[var(--text-secondary)]">
                            Daily revenue, sales tax summaries, and unpaid balances.
                          </p>
                        </Link>
                      </>
                    )}
                  </div>
                </section>
              ) : (
                <section
                  aria-label="Shop Workspaces by Role"
                  data-testid="z74-logged-out-role-overview"
                  className="grid grid-cols-1 sm:grid-cols-3 gap-3.5"
                >
                  <Card
                    density="portal"
                    padding="md"
                    className="flex flex-col justify-between gap-3"
                  >
                    <div className="flex flex-col gap-1.5">
                      <span className="inline-flex items-center gap-1.5 font-bold text-sm text-[var(--text-primary)]">
                        <ClipboardList className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                        Service Counter &amp; Advisors
                      </span>
                      <p className="text-xs text-[var(--text-secondary)]">
                        Check-in vehicles in 30 seconds, write clear estimates,
                        order parts, and send text-message approvals.
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="secondary"
                      size="touch"
                      fullWidth
                      onClick={() => {
                        setLoginMethod('email');
                        setErrorMsg(null);
                        setTimeout(() => {
                          const el = document.getElementById('staff-email-input');
                          el?.focus();
                          el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        }, 20);
                      }}
                    >
                      Sign In for Counter
                    </Button>
                  </Card>

                  <Card
                    density="portal"
                    padding="md"
                    className="flex flex-col justify-between gap-3"
                  >
                    <div className="flex flex-col gap-1.5">
                      <span className="inline-flex items-center gap-1.5 font-bold text-sm text-[var(--text-primary)]">
                        <Wrench className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                        Bay Technicians &amp; Inspections
                      </span>
                      <p className="text-xs text-[var(--text-secondary)]">
                        Glove-friendly vehicle queue, photo &amp; video
                        inspections, and automatic sync when Wi-Fi returns.
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="secondary"
                      size="touch"
                      fullWidth
                      onClick={() => {
                        setLoginMethod('pin');
                        setErrorMsg(null);
                        setTimeout(() => {
                          const el = document.querySelector<HTMLInputElement>(
                            '[data-testid="pin-login-email-input"]',
                          );
                          el?.focus();
                          el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        }, 20);
                      }}
                    >
                      Bay PIN Sign-In
                    </Button>
                  </Card>

                  <Card
                    density="portal"
                    padding="md"
                    className="flex flex-col justify-between gap-3"
                  >
                    <div className="flex flex-col gap-1.5">
                      <span className="inline-flex items-center gap-1.5 font-bold text-sm text-[var(--text-primary)]">
                        <BarChart3 className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                        Owner &amp; Bookkeeper Office
                      </span>
                      <p className="text-xs text-[var(--text-secondary)]">
                        End-of-day cash closeout, sales tax reports, weekly
                        payroll exports, and fleet billing in one place.
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="secondary"
                      size="touch"
                      fullWidth
                      onClick={() => {
                        setLoginMethod('email');
                        setErrorMsg(null);
                        setTimeout(() => {
                          const el = document.getElementById('staff-email-input');
                          el?.focus();
                          el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        }, 20);
                      }}
                    >
                      Sign In as Owner
                    </Button>
                  </Card>
                </section>
              )}

              <Card
                density="portal"
                padding="md"
                className="flex flex-col justify-between gap-3 border-2 border-[var(--accent-primary)]"
                data-testid="driver-app-card"
              >
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-bold text-base text-[var(--text-primary)]">
                      <Car className="h-4 w-4 text-[var(--accent-primary)]" />
                      For Drivers: Find Shops &amp; Book Online
                    </span>
                    <Badge variant="accent">No Login Needed</Badge>
                  </div>
                  <p className="text-xs sm:text-sm text-[var(--text-secondary)]">
                    Drivers can browse trusted local shops, check repair price
                    ranges, read verified customer reviews, and book online.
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

              {/* Cross-Platform App Install Note */}
              <Card density="portal" padding="md" alt>
                <div className="flex items-center justify-between gap-2 mb-2.5">
                  <h2 className="text-sm font-bold text-[var(--text-primary)]">
                    Install as a Full-Screen Shop App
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
                      Android Chrome tap <em>Install app</em>. Inspection photos
                      save offline and upload when Wi-Fi returns.
                    </div>
                  </div>
                </div>
                <div className="mt-2.5 pt-2.5 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
                  <div className="flex items-center gap-2">
                    <Tablet className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      Shop tablets automatically sync inspection photos and timer
                      updates once reconnected to your shop Wi-Fi.
                    </span>
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="compact"
                    className="min-h-[44px]"
                    onClick={() => setInstallModalOpen(true)}
                    leftIcon={<Smartphone className="h-4 w-4" aria-hidden="true" />}
                    data-testid="open-install-guide-btn"
                  >
                    Install on iPhone or Android
                  </Button>
                </div>
              </Card>
            </div>
          )}
        </div>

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

        <IosInstallHint compact onOpenInstallModal={() => setInstallModalOpen(true)} />
      </main>

      <MobileInstallModal
        open={installModalOpen}
        onClose={() => setInstallModalOpen(false)}
        installUrl={installOrigin}
        canPromptInstall={Boolean(deferredPrompt)}
        onPromptInstall={async () => {
          if (!deferredPrompt) return;
          await deferredPrompt.prompt();
          await deferredPrompt.userChoice.catch(() => undefined);
          setDeferredPrompt(null);
        }}
      />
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
