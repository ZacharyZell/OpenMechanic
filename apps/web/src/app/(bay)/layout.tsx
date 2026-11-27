'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { LogIn, Wrench } from 'lucide-react';
import { AppTopBar, Button, Card } from '@/components/ui';
import { authApi, type AuthSessionResponse } from '@/lib/api-client';
import { OfflineOutboxProvider } from '@/components/bay/OfflineOutboxContext';
import {
  OfflineOutboxBar,
  OutboxHeaderButton,
} from '@/components/bay/OfflineOutboxBar';

function BayLayoutShell({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<AuthSessionResponse | null>(null);
  const [authChecked, setAuthChecked] = useState(false);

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

  async function handleLogout() {
    await authApi.logout().catch(() => undefined);
    setSession(null);
  }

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
      ) : !session ? (
        <main className="flex-1 max-w-xl w-full mx-auto px-3 sm:px-5 py-8">
          <Card density="touch" padding="lg" className="flex flex-col gap-4">
            <h1 className="text-xl font-bold text-[var(--text-primary)]">
              Sign in to access Shop Bay
            </h1>
            <p className="text-base text-[var(--text-secondary)]">
              Your technician bay session is not signed in. Sign in with your shop account or demo credentials to view your bay queue and DVI inspections.
            </p>
            <Link href="/" className="inline-flex">
              <Button
                variant="primary"
                size="touch-lg"
                fullWidth
                leftIcon={<LogIn className="h-5 w-5" aria-hidden="true" />}
              >
                Go to Sign In
              </Button>
            </Link>
          </Card>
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
