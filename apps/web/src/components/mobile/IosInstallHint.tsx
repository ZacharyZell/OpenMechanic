'use client';

import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Share,
  Smartphone,
  X,
} from 'lucide-react';
import { Button, ModalSheet, QrCodeSvg } from '@/components/ui';
import { copyToClipboard, detectPlatform } from '@/lib/platform';

const IOS_HINT_DISMISSED_KEY = 'om.iosInstallHint.dismissed';

export interface IosInstallHintProps {
  forceVisible?: boolean;
  onOpenInstallModal?: () => void;
  compact?: boolean;
  className?: string;
  testId?: string;
}

export function IosInstallHint({
  forceVisible = false,
  onOpenInstallModal,
  compact = false,
  className = '',
  testId = 'ios-install-hint',
}: IosInstallHintProps) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (forceVisible) {
      setVisible(true);
      return;
    }
    try {
      const platform = detectPlatform();
      if (platform !== 'ios') return;

      const isStandalone =
        Boolean(window.matchMedia?.('(display-mode: standalone)').matches) ||
        Boolean((window.navigator as { standalone?: boolean }).standalone);
      if (isStandalone) return;

      const dismissed =
        window.localStorage.getItem(IOS_HINT_DISMISSED_KEY) === '1';
      if (!dismissed) {
        setVisible(true);
      }
    } catch {
      // Ignore storage or matchMedia access failures
    }
  }, [forceVisible]);

  if (!visible) return null;

  function handleDismiss() {
    try {
      window.localStorage.setItem(IOS_HINT_DISMISSED_KEY, '1');
    } catch {
      // Ignore storage restrictions
    }
    setVisible(false);
  }

  return (
    <section
      data-testid={testId}
      aria-label="Add OpenMechanic to your iPhone or iPad Home Screen"
      className={[
        'rounded-xl border-2 border-[var(--accent-primary)] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm flex flex-col sm:flex-row sm:items-center justify-between',
        compact ? 'p-2.5 sm:p-3 gap-2' : 'p-3.5 sm:p-4 gap-3',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <div className="flex items-start gap-3 min-w-0">
        <span
          className={[
            'inline-flex items-center justify-center rounded-lg bg-[var(--accent-solid)] text-[var(--accent-solid-fg)] shrink-0',
            compact ? 'h-8 w-8' : 'h-10 w-10',
          ].join(' ')}
        >
          <Share className={compact ? 'h-4 w-4' : 'h-5 w-5'} aria-hidden="true" />
        </span>
        <div className="flex flex-col gap-0.5 min-w-0">
          <h2 className="text-sm font-extrabold text-[var(--text-primary)]">
            Add OpenMechanic to Your iPhone / iPad Home Screen
          </h2>
          <p className="text-xs sm:text-sm text-[var(--text-secondary)]">
            1. Open in <strong>Safari</strong> · 2. Tap{' '}
            <strong>Share (↑)</strong> · 3. Tap{' '}
            <strong>Add to Home Screen</strong> → Open as a full-screen shop app on your iPhone or iPad.
          </p>
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
        {onOpenInstallModal && (
          <Button
            type="button"
            variant="secondary"
            size="md"
            className="min-h-[44px]"
            onClick={onOpenInstallModal}
            data-testid="ios-install-hint-guide-btn"
          >
            Full Install Guide
          </Button>
        )}
        <button
          type="button"
          onClick={handleDismiss}
          aria-label="Dismiss iPhone install hint"
          data-testid="ios-install-hint-dismiss"
          className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)] cursor-pointer"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}

export interface MobileInstallModalProps {
  open: boolean;
  onClose: () => void;
  installUrl: string;
  canPromptInstall?: boolean;
  onPromptInstall?: () => Promise<void> | void;
}

export function MobileInstallModal({
  open,
  onClose,
  installUrl,
  canPromptInstall = false,
  onPromptInstall,
}: MobileInstallModalProps) {
  const [copied, setCopied] = useState(false);

  async function handleCopyLink() {
    const ok = await copyToClipboard(installUrl);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title="Install on iPhone or Android"
      description="Open OpenMechanic as a full-screen Home Screen app with instant Bay PIN login and offline inspection sync."
      size="lg"
      testId="mobile-install-guide-modal"
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="primary" className="min-h-[44px]" onClick={onClose}>
            Done
          </Button>
        </div>
      }
    >
      <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-start">
        <div className="md:col-span-7 flex flex-col gap-3">
          {/* Section 1: iPhone & iPad */}
          <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3.5 flex flex-col gap-2">
            <div className="flex items-center gap-2 text-sm font-extrabold text-[var(--text-primary)]">
              <Share className="h-4 w-4 text-[var(--accent-primary)] shrink-0" aria-hidden="true" />
              <span>iPhone &amp; iPad (Safari)</span>
            </div>
            <ol className="text-xs sm:text-sm text-[var(--text-secondary)] flex flex-col gap-1.5 list-decimal list-inside">
              <li>
                Open this page in <strong>Safari</strong> (not inside an in-app browser).
              </li>
              <li>
                Tap the <strong>Share (↑)</strong> icon at the bottom or top toolbar.
              </li>
              <li>
                Scroll down and tap <strong>Add to Home Screen</strong>, then tap <strong>Add</strong>.
              </li>
            </ol>
            <p className="text-xs text-[var(--text-muted)]">
              Tip: Your 4–6 digit Bay PIN and iPhone Face ID keep Home Screen sign-in instant.
            </p>
          </div>

          {/* Section 2: Android */}
          <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3.5 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-extrabold text-[var(--text-primary)]">
                <Smartphone className="h-4 w-4 text-[var(--accent-primary)] shrink-0" aria-hidden="true" />
                <span>Android (Phone &amp; Shop Tablet)</span>
              </div>
              {canPromptInstall && onPromptInstall && (
                <Button
                  type="button"
                  variant="primary"
                  size="compact"
                  className="min-h-[44px]"
                  onClick={() => void onPromptInstall()}
                  leftIcon={<Download className="h-4 w-4" aria-hidden="true" />}
                  data-testid="android-pwa-install-btn"
                >
                  Install Web App
                </Button>
              )}
            </div>
            <ol className="text-xs sm:text-sm text-[var(--text-secondary)] flex flex-col gap-1.5 list-decimal list-inside">
              <li>
                In <strong>Chrome</strong>, tap the <strong>⋮ Menu</strong> and select{' '}
                <strong>Install app</strong> (or <strong>Add to Home screen</strong>).
              </li>
              <li>
                Or install the <strong>OpenMechanic Android APK</strong> for native Bluetooth OBD-II &amp; hardware barcode scanning.
              </li>
            </ol>
          </div>
        </div>

        {/* Section 3: Scan from Desktop to Phone */}
        <div className="md:col-span-5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-4 flex flex-col items-center text-center gap-3">
          <div className="text-xs font-extrabold uppercase tracking-wide text-[var(--text-secondary)]">
            Scan from Desktop to Phone
          </div>
          <QrCodeSvg
            value={installUrl}
            size={148}
            label="QR code to open OpenMechanic on iPhone or Android"
            testId="install-guide-qr"
          />
          <div className="mono-code text-xs text-[var(--text-secondary)] break-all">
            {installUrl}
          </div>
          <Button
            type="button"
            variant="secondary"
            size="md"
            fullWidth
            className="min-h-[44px]"
            onClick={() => void handleCopyLink()}
            leftIcon={
              copied ? (
                <Check className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Copy className="h-4 w-4" aria-hidden="true" />
              )
            }
            data-testid="install-guide-copy-btn"
          >
            {copied ? 'Copied Link' : 'Copy Link'}
          </Button>
        </div>
      </div>
    </ModalSheet>
  );
}
