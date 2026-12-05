'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { LogIn, Wrench } from 'lucide-react';
import { AppTopBar, Card } from '@/components/ui';
import { authApi } from '@/lib/api-client';
import {
  BayPinSignInCard,
  type BayAuthSession,
} from '@/components/bay/BayPinSignInCard';
import { OfflineOutboxProvider } from '@/components/bay/OfflineOutboxContext';
import {
  OfflineOutboxBar,
  OutboxHeaderButton,
} from '@/components/bay/OfflineOutboxBar';

function BayLayoutShell({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<BayAuthSession | null>(null);
  const [authChecked, setAuthChecked] = useState(false);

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

  useEffect(() => {
    const handleSessionEvent = (event: Event) => {
      const custom = event as CustomEvent<BayAuthSession | undefined>;
      if (custom.detail?.user && custom.detail?.activeShop) {
        setSession(custom.detail);
      }
      void refreshSession();
    };
    window.addEventListener('om:bay-session-updated', handleSessionEvent);
    return () => {
      window.removeEventListener('om:bay-session-updated', handleSessionEvent);
    };
  }, [refreshSession]);

  async function handleLogout() {
    await authApi.logout().catch(() => undefined);
    setSession(null);
  }

  const mustChangePassword = Boolean(
    (session?.user as { must_change_password?: boolean } | undefined)
      ?.must_change_password,
  );

  return (
    <div className="density-touch min-h-safe-screen flex flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <AppTopBar
        activeSurface="bay"
        touchMode={true}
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
        rightSlot={<OutboxHeaderButton />}
      />

      <OfflineOutboxBar />

      {!authChecked ? (
        <main className="flex-1 max-w-5xl w-full mx-auto px-3 sm:px-5 py-6">
          <Card density="touch" padding="lg">
            <div className="flex items-center gap-3 text-base font-semibold text-[var(--text-secondary)]">
              <Wrench className="h-5 w-5 animate-pulse" aria-hidden="true" />
              <span>Loading Shop Bay PWA...</span>
            </div>
          </Card>
        </main>
      ) : !session || mustChangePassword ? (
        <main className="flex-1 max-w-xl w-full mx-auto px-3 sm:px-5 py-6 sm:py-8 flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <h1 className="text-xl sm:text-2xl font-extrabold text-[var(--text-primary)] tracking-tight">
              Sign in to access Shop Bay
            </h1>
            <p className="text-sm sm:text-base text-[var(--text-secondary)]">
              Enter your work email and 4–6 digit Bay PIN to clock in, run inspections, and view your bay queue.
            </p>
          </div>

          <BayPinSignInCard
            mode="standalone"
            initialForcedPasswordSession={mustChangePassword ? session : null}
            onCancelForcedPassword={() => setSession(null)}
            onSuccess={(newSession) => {
              setSession(newSession);
              void refreshSession();
            }}
          />

          <Link
            href="/"
            data-testid="bay-full-signin-link"
            className="min-h-[48px] px-4 py-2.5 rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-alt)] text-sm sm:text-base font-bold text-[var(--text-primary)] inline-flex items-center justify-center gap-2 w-full"
          >
            <LogIn className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Use Full Email &amp; Password Sign-In</span>
          </Link>
        </main>
      ) : (
        <main className="flex-1 w-full max-w-5xl mx-auto px-3 sm:px-5 py-4 flex flex-col gap-4">
          {children}
        </main>
      )}
    </div>
  );
}

export default function BayLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <OfflineOutboxProvider>
      <BayLayoutShell>{children}</BayLayoutShell>
    </OfflineOutboxProvider>
  );
}
