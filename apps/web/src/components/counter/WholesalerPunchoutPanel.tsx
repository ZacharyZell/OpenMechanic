'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  FlaskConical,
  Link2,
  PackageCheck,
  ShieldAlert,
  ShoppingBag,
} from 'lucide-react';
import type { DeliveryMethod, WholesalerProvider } from '@openmechanic/contracts';
import { Badge, Button, Card, CardHeader, CardTitle, Input, Select } from '@/components/ui';
import {
  ApiError,
  dispatchApi,
  formatCents,
  generateIdempotencyKey,
  roApi,
  wholesalerApi,
  type ImportWholesalerCartResponse,
  type WholesalerCartItemInput,
  type WholesalerProviderStatusSummary,
  type WholesalerPunchoutSessionDto,
} from '@/lib/api-client';
import {
  normalizeDispatchCards,
  type NormalizedDispatchCard,
} from '@/components/counter/ro-types';

const PROVIDER_TITLES: Record<WholesalerProvider, string> = {
  partstech: 'PartsTech Wholesale Punchout',
  nexpart: 'WHI Nexpart Multi-Seller',
  worldpac: 'Worldpac speedDIAL',
};

function isSafeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  try {
    const u = new URL(raw.trim());
    const host = u.hostname.toLowerCase();
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.username !== '' || u.password !== '') return null;
    if (
      host === '0.0.0.0' ||
      host === '169.254.169.254' ||
      host.startsWith('169.254.') ||
      host === 'metadata.google.internal'
    ) {
      return null;
    }
    return u.toString();
  } catch {
    return null;
  }
}

export interface WholesalerPunchoutPanelProps {
  onImported?: () => void;
}

export function WholesalerPunchoutPanel({
  onImported,
}: WholesalerPunchoutPanelProps) {
  const [providers, setProviders] = useState<WholesalerProviderStatusSummary[]>(
    [],
  );
  const [recentSessions, setRecentSessions] = useState<
    WholesalerPunchoutSessionDto[]
  >([]);
  const [activeSession, setActiveSession] =
    useState<WholesalerPunchoutSessionDto | null>(null);
  const [sandboxWarning, setSandboxWarning] = useState<string | null>(null);
  const [activeRos, setActiveRos] = useState<NormalizedDispatchCard[]>([]);
  const [roJobs, setRoJobs] = useState<Array<{ id: string; title: string }>>(
    [],
  );

  const [targetRoId, setTargetRoId] = useState('');
  const [targetJobId, setTargetJobId] = useState('');
  const [deliveryMethod, setDeliveryMethod] =
    useState<DeliveryMethod>('HOTSHOT_VAN');
  const [year, setYear] = useState('2019');
  const [make, setMake] = useState('Honda');
  const [model, setModel] = useState('Accord');

  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [missingCredsProvider, setMissingCredsProvider] =
    useState<WholesalerProvider | null>(null);
  const [importResult, setImportResult] =
    useState<ImportWholesalerCartResponse | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      const [statusRes, dispatchRes] = await Promise.all([
        wholesalerApi.getStatus(),
        dispatchApi.list(),
      ]);
      setProviders(statusRes.providers);
      setRecentSessions(statusRes.recent_sessions ?? []);
      setActiveRos(normalizeDispatchCards(dispatchRes));
    } catch {
      // Handled at page shell
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    if (!targetRoId) {
      setRoJobs([]);
      setTargetJobId('');
      return;
    }
    roApi
      .get(targetRoId)
      .then((res) => {
        const jobs = (res.jobs ?? []).map((j) => ({
          id: j.id,
          title: j.title,
        }));
        setRoJobs(jobs);
        setTargetJobId(jobs[0]?.id ?? '');
      })
      .catch(() => {
        setRoJobs([]);
        setTargetJobId('');
      });
  }, [targetRoId]);

  async function handleCreateSession(
    provider: WholesalerProvider,
    mode: 'LIVE' | 'SANDBOX',
  ) {
    setBusy(true);
    setErrorMsg(null);
    setMissingCredsProvider(null);
    setImportResult(null);
    setSandboxWarning(null);
    try {
      const parsedYear = year.trim() ? Number.parseInt(year.trim(), 10) : null;
      const res = await wholesalerApi.createSession({
        provider,
        mode,
        ro_id: targetRoId || null,
        job_id: targetJobId || null,
        year: parsedYear && !Number.isNaN(parsedYear) ? parsedYear : null,
        make: make.trim() || null,
        model: model.trim() || null,
      });
      setActiveSession(res.session);
      setSandboxWarning(res.sandbox_warning ?? null);
      await loadStatus();
    } catch (err) {
      if (err instanceof ApiError && err.status === 428) {
        setMissingCredsProvider(provider);
      }
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to launch wholesaler punchout session.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleImportActiveCart() {
    if (!activeSession) return;
    const rawItems = Array.isArray(activeSession.cart_items_jsonb)
      ? activeSession.cart_items_jsonb
      : [];
    const items: WholesalerCartItemInput[] = rawItems.map((raw) => ({
      sku: String(raw.sku ?? 'WHS-PART'),
      part_number: raw.part_number ? String(raw.part_number) : null,
      brand: raw.brand ? String(raw.brand) : null,
      description: String(raw.description ?? 'Wholesaler Part'),
      part_condition:
        (raw.part_condition as WholesalerCartItemInput['part_condition']) ??
        'NEW',
      qty: Number(raw.qty ?? 1),
      unit_cost_cents: Number(raw.unit_cost_cents ?? 0),
      core_cost_cents: Number(raw.core_cost_cents ?? 0),
      list_price_cents:
        raw.list_price_cents !== null && raw.list_price_cents !== undefined
          ? Number(raw.list_price_cents)
          : null,
      bin_location: raw.bin_location ? String(raw.bin_location) : null,
    }));

    if (items.length === 0) {
      setErrorMsg('No cart items found inside this punchout session.');
      return;
    }

    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await wholesalerApi.importCart(
        activeSession.id,
        {
          ro_id: targetRoId || activeSession.ro_id || null,
          job_id: targetJobId || activeSession.job_id || null,
          delivery_method: deliveryMethod,
          auto_submit_po: true,
          items,
        },
        generateIdempotencyKey(),
      );
      setActiveSession(res.session);
      setImportResult(res);
      await loadStatus();
      onImported?.();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Failed to import wholesaler cart.',
      );
    } finally {
      setBusy(false);
    }
  }

  const safeLaunchUrl = isSafeHttpUrl(activeSession?.launch_url);

  return (
    <div
      data-testid="z53-wholesaler-punchout"
      className="flex flex-col gap-4 min-w-0"
    >
      {/* Partner API Firewall Banner */}
      <Card density="compact" padding="md">
        <CardHeader className="mb-2">
          <div>
            <CardTitle className="flex items-center gap-2">
              <ShoppingBag
                className="h-4 w-4 text-[var(--accent-primary)]"
                aria-hidden="true"
              />
              <span>Official Wholesaler Punchout &amp; Cart Import</span>
            </CardTitle>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Connect official PartsTech, WHI Nexpart, or Worldpac speedDIAL API
              accounts for Live ordering, or test the Parts Matrix &amp; Core
              Pass-Through pipeline in clearly badged Sandbox Preview mode.
            </p>
          </div>
          <Badge variant="pass" size="sm">
            Zero Scraping · Official API Only
          </Badge>
        </CardHeader>

        {/* Vehicle & Target RO Context */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 items-end pt-2 border-t border-[var(--border-subtle)]">
          <div className="lg:col-span-2">
            <Select
              label="Target Repair Order (optional)"
              value={targetRoId}
              onChange={(e) => setTargetRoId(e.target.value)}
              options={[
                { value: '', label: 'Stock PO Only (No RO Link)' },
                ...activeRos.map((ro) => ({
                  value: ro.id,
                  label: `RO #${ro.ro_number} · ${ro.vehicle_label}`,
                })),
              ]}
              data-testid="punchout-target-ro-select"
            />
          </div>
          {targetRoId && (
            <Select
              label="Target Job"
              value={targetJobId}
              onChange={(e) => setTargetJobId(e.target.value)}
              options={roJobs.map((j) => ({ value: j.id, label: j.title }))}
              data-testid="punchout-target-job-select"
            />
          )}
          <Input
            label="Year"
            type="number"
            mono
            value={year}
            onChange={(e) => setYear(e.target.value)}
          />
          <Input
            label="Make"
            value={make}
            onChange={(e) => setMake(e.target.value)}
          />
          <Input
            label="Model"
            value={model}
            onChange={(e) => setModel(e.target.value)}
          />
        </div>
      </Card>

      {errorMsg && (
        <div
          role="alert"
          data-testid="punchout-error-banner"
          className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3.5 py-2.5 text-xs sm:text-sm font-semibold flex flex-wrap items-center justify-between gap-2"
        >
          <span>{errorMsg}</span>
          {missingCredsProvider && (
            <Link
              href="/counter/settings?tab=byo_integrations"
              className="underline font-bold"
            >
              Configure {missingCredsProvider} Partner Keys →
            </Link>
          )}
        </div>
      )}

      {/* Provider Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {providers.map((p) => (
          <Card
            key={p.provider}
            density="compact"
            padding="md"
            data-testid={`wholesaler-card-${p.provider}`}
            className="flex flex-col justify-between gap-3"
          >
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="text-sm">
                  {PROVIDER_TITLES[p.provider] ?? p.provider}
                </CardTitle>
                <Badge
                  variant={p.configured ? 'pass' : 'monitor'}
                  size="sm"
                >
                  {p.configured ? 'Live Connected' : 'Keys Required'}
                </Badge>
              </div>
              {p.masked_preview && (
                <div className="text-[11px] mono-code text-[var(--text-muted)]">
                  Key: {p.masked_preview}
                </div>
              )}
              {!p.configured && (
                <Link
                  href="/counter/settings?tab=byo_integrations"
                  className="text-[11px] font-semibold text-[var(--accent-primary)] hover:underline"
                >
                  Add {p.provider} BYO credentials →
                </Link>
              )}
            </div>

            <div className="flex flex-col gap-2 pt-2 border-t border-[var(--border-subtle)]">
              <Button
                type="button"
                variant="primary"
                size="compact"
                loading={busy}
                onClick={() => void handleCreateSession(p.provider, 'LIVE')}
                leftIcon={<Link2 className="h-3.5 w-3.5" aria-hidden="true" />}
                data-testid={`punchout-live-${p.provider}`}
              >
                Launch Live Punchout
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="compact"
                loading={busy}
                onClick={() => void handleCreateSession(p.provider, 'SANDBOX')}
                leftIcon={
                  <FlaskConical className="h-3.5 w-3.5" aria-hidden="true" />
                }
                data-testid={`punchout-sandbox-${p.provider}`}
              >
                Launch Sandbox Preview
              </Button>
            </div>
          </Card>
        ))}
      </div>

      {/* Active Cart Review & Import Drawer */}
      {activeSession && (
        <Card
          density="compact"
          padding="md"
          data-testid="punchout-cart-panel"
          className="border-2 border-[var(--accent-solid)] flex flex-col gap-3"
        >
          <CardHeader className="mb-0">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle>
                Cart Session · {activeSession.provider.toUpperCase()}
              </CardTitle>
              <Badge
                variant={activeSession.mode === 'SANDBOX' ? 'urgent' : 'pass'}
                solid={activeSession.mode === 'SANDBOX'}
                size="sm"
                data-testid={
                  activeSession.mode === 'SANDBOX'
                    ? 'punchout-sandbox-badge'
                    : 'punchout-live-badge'
                }
              >
                {activeSession.mode === 'SANDBOX'
                  ? 'SANDBOX PREVIEW — NOT A LIVE DISTRIBUTOR ORDER'
                  : 'LIVE DISTRIBUTOR SESSION'}
              </Badge>
              <Badge variant="outline" size="sm" mono>
                {activeSession.status}
              </Badge>
            </div>

            {safeLaunchUrl && (
              <a
                href={safeLaunchUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="punchout-external-launch-link"
                className="inline-flex items-center gap-1 text-xs font-bold text-[var(--accent-primary)] hover:underline"
              >
                <span>Open Distributor Portal</span>
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            )}
          </CardHeader>

          {sandboxWarning && (
            <div className="rounded-lg border border-[var(--dispatch-waitparts-rail)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)] px-3 py-2 text-xs font-semibold flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{sandboxWarning}</span>
            </div>
          )}

          {importResult && (
            <div
              data-testid="punchout-import-success"
              className="rounded-lg border-2 border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] px-3.5 py-2.5 text-xs sm:text-sm font-semibold flex items-center gap-2"
            >
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                Imported {importResult.imported_lines.length} part line(s) into{' '}
                PO{' '}
                <strong className="mono-code">
                  {String(importResult.purchase_order.po_number ?? '')}
                </strong>
                {importResult.ro_updated
                  ? ' and updated RO retail lines (core pass-through excluded from markup).'
                  : '.'}
              </span>
            </div>
          )}

          <div className="overflow-x-auto border border-[var(--border-subtle)] rounded-lg">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[var(--bg-surface-alt)] border-b border-[var(--border-strong)]">
                  <th className="py-2 px-3">SKU / Brand</th>
                  <th className="py-2 px-3">Part Description</th>
                  <th className="py-2 px-3 text-right">Qty</th>
                  <th className="py-2 px-3 text-right">Wholesale Cost</th>
                  <th className="py-2 px-3 text-right">Core (Pass-Through)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {activeSession.cart_items_jsonb.map((item, idx) => (
                  <tr key={`${String(item.sku ?? idx)}-${idx}`} className="bg-[var(--bg-canvas)]">
                    <td className="py-2 px-3 mono-code font-bold">
                      {String(item.sku ?? '')}
                      {item.brand ? ` · ${String(item.brand)}` : ''}
                    </td>
                    <td className="py-2 px-3 font-medium">
                      {String(item.description ?? '')}
                    </td>
                    <td className="py-2 px-3 text-right tabular-nums">
                      {Number(item.qty ?? 1)}
                    </td>
                    <td className="py-2 px-3 text-right tabular-nums font-semibold">
                      {formatCents(Number(item.unit_cost_cents ?? 0))}
                    </td>
                    <td className="py-2 px-3 text-right tabular-nums">
                      {Number(item.core_cost_cents ?? 0) > 0 ? (
                        <Badge variant="monitor" size="sm" mono>
                          {formatCents(Number(item.core_cost_cents ?? 0))} (No
                          Markup)
                        </Badge>
                      ) : (
                        '$0.00'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <Select
              label="Delivery Method"
              value={deliveryMethod}
              onChange={(e) =>
                setDeliveryMethod(e.target.value as DeliveryMethod)
              }
              options={[
                { value: 'HOTSHOT_VAN', label: 'Hotshot Van' },
                { value: 'COUNTER_PICKUP', label: 'Counter Pickup' },
                { value: 'OVERNIGHT_CARRIER', label: 'Overnight Carrier' },
              ]}
            />

            <Button
              type="button"
              variant="pass"
              size="md"
              loading={busy}
              disabled={activeSession.status === 'IMPORTED'}
              onClick={() => void handleImportActiveCart()}
              leftIcon={
                <PackageCheck className="h-4 w-4" aria-hidden="true" />
              }
              data-testid="punchout-import-btn"
            >
              {activeSession.status === 'IMPORTED'
                ? 'Cart Already Imported'
                : 'Import Cart & Create PO'}
            </Button>
          </div>
        </Card>
      )}

      {recentSessions.length > 0 && (
        <Card density="compact" padding="md">
          <CardHeader className="mb-2">
            <CardTitle className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
              Recent Punchout Sessions ({recentSessions.length})
            </CardTitle>
          </CardHeader>
          <div className="flex flex-wrap gap-2">
            {recentSessions.slice(0, 6).map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => {
                  setActiveSession(s);
                  setImportResult(null);
                  setSandboxWarning(
                    s.mode === 'SANDBOX'
                      ? 'SANDBOX PREVIEW — NOT A LIVE DISTRIBUTOR ORDER'
                      : null,
                  );
                }}
                className="min-h-[34px] px-2.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-alt)] text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <span className="uppercase">{s.provider}</span>
                <Badge
                  variant={s.mode === 'SANDBOX' ? 'monitor' : 'pass'}
                  size="sm"
                >
                  {s.mode}
                </Badge>
                <Badge variant="outline" size="sm">
                  {s.status}
                </Badge>
              </button>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
