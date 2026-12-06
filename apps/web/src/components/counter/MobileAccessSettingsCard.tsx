'use client';

import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  QrCode,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { Badge, Button, Card, CardHeader, CardTitle, QrCodeSvg } from '@/components/ui';
import type { ShopNetworkInfoResponse } from '@/lib/api-client';
import { copyToClipboard } from '@/lib/platform';

export interface MobileAccessSettingsCardProps {
  networkInfo: ShopNetworkInfoResponse | null;
  publicSlug?: string | null;
  onNotify?: (message: string) => void;
  onOpenBayQrTab?: () => void;
}

function extractOrigin(url: string | null | undefined): string {
  if (!url) return '';
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

export function MobileAccessSettingsCard({
  networkInfo,
  publicSlug,
  onNotify,
  onOpenBayQrTab,
}: MobileAccessSettingsCardProps) {
  const [browserOrigin, setBrowserOrigin] = useState<string>('');
  const [selectedOrigin, setSelectedOrigin] = useState<string>('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window !== 'undefined' && window.location?.origin) {
      setBrowserOrigin(window.location.origin);
    }
  }, []);

  const configuredHttpsOrigin = networkInfo?.app_origin?.startsWith('https://')
    ? networkInfo.app_origin
    : browserOrigin.startsWith('https://')
      ? browserOrigin
      : null;

  const primaryDefaultOrigin =
    configuredHttpsOrigin ||
    browserOrigin ||
    networkInfo?.app_origin ||
    extractOrigin(networkInfo?.primary_urls?.bay_url) ||
    'http://127.0.0.1:3100';

  const lanOrigins = (networkInfo?.lan_urls ?? [])
    .map((entry) => extractOrigin(entry.bay_url) || extractOrigin(entry.counter_url))
    .filter((o, idx, arr) => Boolean(o) && o !== primaryDefaultOrigin && arr.indexOf(o) === idx);

  const activeOrigin = selectedOrigin || primaryDefaultOrigin;
  const isHttpsActive = activeOrigin.startsWith('https://');
  const resolvedSlug = networkInfo?.public_slug || publicSlug || '';

  const staffUrl = `${activeOrigin}/`;
  const bayUrl = `${activeOrigin}/bay`;
  const bookingUrl = resolvedSlug
    ? `${activeOrigin}/book/${encodeURIComponent(resolvedSlug)}`
    : `${activeOrigin}/drivers`;

  async function handleCopy(key: string, url: string, label: string) {
    const ok = await copyToClipboard(url);
    if (ok) {
      setCopiedKey(key);
      onNotify?.(`Copied ${label} link (${url})`);
      window.setTimeout(() => setCopiedKey(null), 2000);
    }
  }

  const qrTargets = [
    {
      key: 'staff',
      title: 'Staff & Phone Login',
      url: staffUrl,
      qrTestId: 'mobile-access-qr-staff',
      copyTestId: 'mobile-access-copy-staff',
    },
    {
      key: 'bay',
      title: 'Shop Bay Tablet / Phone',
      url: bayUrl,
      qrTestId: 'mobile-access-qr-bay',
      copyTestId: 'mobile-access-copy-bay',
    },
    {
      key: 'booking',
      title: 'Customer Online Booking',
      url: bookingUrl,
      qrTestId: 'mobile-access-qr-booking',
      copyTestId: 'mobile-access-copy-booking',
    },
  ] as const;

  return (
    <Card
      density="compact"
      padding="md"
      data-testid="mobile-access-settings-card"
      className="flex flex-col gap-4"
    >
      <div data-testid="z73-mobile-access-card" className="flex flex-col gap-4 min-w-0">
        <CardHeader className="mb-0 flex-wrap">
          <div className="min-w-0">
            <CardTitle className="flex items-center gap-2">
              <Smartphone
                className="h-4 w-4 text-[var(--accent-primary)] shrink-0"
                aria-hidden="true"
              />
              <span>Mobile Access (iPhone &amp; Android)</span>
            </CardTitle>
            <p className="text-xs sm:text-sm text-[var(--text-secondary)] mt-0.5">
              Scan a QR code with your phone camera to open OpenMechanic directly, or install it to your iPhone Home Screen in Safari.
            </p>
          </div>
          <Badge variant={isHttpsActive ? 'pass' : 'monitor'} size="sm">
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              {isHttpsActive ? 'Secure Web Link Active' : 'Shop Wi-Fi Mode (Local)'}
            </span>
          </Badge>
        </CardHeader>

        {/* Active Origin & Optional Same-Wi-Fi Backup Link Selector */}
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold uppercase tracking-wide text-[var(--text-secondary)]">
              Active Shop Web Address
            </span>
            <span className="mono-code text-xs font-bold text-[var(--text-primary)] break-all">
              {activeOrigin}
            </span>
          </div>

          {lanOrigins.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button
                type="button"
                variant={activeOrigin === primaryDefaultOrigin ? 'primary' : 'secondary'}
                size="compact"
                className="min-h-[44px]"
                onClick={() => setSelectedOrigin(primaryDefaultOrigin)}
              >
                {configuredHttpsOrigin ? 'Secure Web Link' : 'Current Web Address'}
              </Button>
              {lanOrigins.map((origin) => (
                <Button
                  key={origin}
                  type="button"
                  variant={activeOrigin === origin ? 'primary' : 'secondary'}
                  size="compact"
                  className="min-h-[44px]"
                  onClick={() => setSelectedOrigin(origin)}
                >
                  Same-Wi-Fi Backup Link ({origin})
                </Button>
              ))}
            </div>
          )}

          {!isHttpsActive && (
            <p className="text-xs text-[var(--text-secondary)]">
              Tip: Your secure web link lets phones use the camera for VIN/inspection photos and stay signed in.
            </p>
          )}
        </div>

        {/* 3 Responsive Offline SVG QR Cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {qrTargets.map((item) => {
            const isCopied = copiedKey === item.key;
            return (
              <div
                key={item.key}
                className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 flex flex-col items-center text-center gap-2.5"
              >
                <div className="text-sm font-bold text-[var(--text-primary)]">
                  {item.title}
                </div>
                <QrCodeSvg
                  value={item.url}
                  size={140}
                  label={`${item.title} QR code`}
                  testId={item.qrTestId}
                />
                <div className="mono-code text-xs text-[var(--text-secondary)] break-all">
                  {item.url}
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="md"
                  fullWidth
                  className="min-h-[44px] mt-auto"
                  onClick={() => void handleCopy(item.key, item.url, item.title)}
                  leftIcon={
                    isCopied ? (
                      <Check className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Copy className="h-4 w-4" aria-hidden="true" />
                    )
                  }
                  data-testid={item.copyTestId}
                >
                  {isCopied ? 'Copied' : 'Copy Link'}
                </Button>
              </div>
            );
          })}
        </div>

        {/* Quick Setup Callout + Link to Legacy Bay QR / LAN Hosts Tab */}
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-alt)] px-3.5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-xs text-[var(--text-secondary)] flex flex-col gap-1">
            <div>
              <strong className="text-[var(--text-primary)]">iPhone &amp; iPad:</strong>{' '}
              Open link in Safari → tap <strong>Share</strong> →{' '}
              <strong>Add to Home Screen</strong>.
            </div>
            <div>
              <strong className="text-[var(--text-primary)]">Android:</strong>{' '}
              Install the OpenMechanic Shop Companion APK or tap Chrome{' '}
              <strong>⋮ → Install app</strong>.
            </div>
          </div>

          {onOpenBayQrTab && (
            <Button
              type="button"
              variant="secondary"
              size="md"
              className="min-h-[44px] shrink-0"
              onClick={onOpenBayQrTab}
              leftIcon={<QrCode className="h-4 w-4" aria-hidden="true" />}
              rightIcon={<ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="mobile-access-open-bay-qr-btn"
            >
              Open Full Bay QR &amp; LAN Hosts →
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}
