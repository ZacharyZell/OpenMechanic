'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, Receipt, ShieldCheck, Wrench } from 'lucide-react';
import type { Invoice } from '@openmechanic/contracts';
import { Badge, Button, Card, CardHeader, CardTitle } from '@/components/ui';
import {
  warrantyHubApi,
  type RoWarrantySubletSummaryDto,
  type WarrantyClaimDto,
} from '@/lib/api-client';
import { formatBpsAsPercentBigInt, formatCentsBigInt } from '@/lib/payroll-format';
import { formatEnumDisplayLabel, PARTS_RMA_STATUS_LABELS } from '@/lib/display-labels';
import {
  CORE_AGING_META,
  SUBLET_STATUS_META,
  WARRANTY_STATUS_META,
} from '@/lib/warranty-format';
import { WarrantySplitPayModal } from '@/components/counter/warranties/WarrantyHubModals';

export interface RoWarrantySubletSummaryProps {
  roId: string;
  activeInvoice?: Invoice | null;
  onRefreshRo?: () => Promise<void> | void;
}

export function RoWarrantySubletSummary({
  roId,
  activeInvoice,
  onRefreshRo,
}: RoWarrantySubletSummaryProps) {
  const [summary, setSummary] = useState<RoWarrantySubletSummaryDto | null>(null);
  const [splitPayClaim, setSplitPayClaim] = useState<WarrantyClaimDto | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadSummary = useCallback(async () => {
    try {
      const res = await warrantyHubApi.getRoSummary(roId);
      setSummary(res);
    } catch {
      setSummary(null);
    }
  }, [roId]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  const claims = summary?.warranty_claims ?? [];
  const sublets = summary?.sublets ?? [];
  const cores = summary?.cores ?? [];
  const rmas = summary?.rmas ?? [];
  const totalCount = claims.length + sublets.length + cores.length + rmas.length;

  return (
    <Card
      density="compact"
      padding="md"
      data-testid="z66-ro-warranty-sublet-summary"
      className="flex flex-col gap-2.5 min-w-0 w-full max-w-full"
    >
      <CardHeader className="mb-0 flex-wrap">
        <div className="flex items-center gap-2 min-w-0">
          <ShieldCheck
            className="h-4 w-4 text-[var(--accent-primary)] shrink-0"
            aria-hidden="true"
          />
          <CardTitle className="truncate">
            Warranty Split, Sublets, Cores &amp; RMAs ({totalCount})
          </CardTitle>
        </div>
        <Link
          href={`/counter/warranties?ro_id=${encodeURIComponent(roId)}`}
          data-testid="ro-open-warranty-hub-link"
          className="min-h-[30px] px-2.5 py-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-alt)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1 shrink-0"
        >
          <span>Manage in Hub</span>
          <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
      </CardHeader>

      {notice && (
        <div className="rounded-md border border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] px-2.5 py-1.5 text-xs font-semibold">
          {notice}
        </div>
      )}

      {totalCount === 0 ? (
        <p className="text-xs text-[var(--text-muted)]">
          No extended warranty claims, sublet POs, core returns, or defective RMAs linked to this RO yet.
        </p>
      ) : (
        <div className="flex flex-col gap-2 text-xs">
          {claims.map((claim) => {
            const meta = WARRANTY_STATUS_META[claim.status];
            const canSplitPay =
              Boolean(activeInvoice && activeInvoice.status !== 'VOIDED' && activeInvoice.balance_due_cents > 0) &&
              claim.status !== 'SPLIT_PAID' &&
              claim.status !== 'DENIED' &&
              claim.status !== 'CLOSED';
            return (
              <div
                key={claim.id}
                className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 tabular-nums"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-bold text-[var(--text-primary)]">
                      {claim.provider_name}
                    </span>
                    <span className="mono-code text-xs text-[var(--text-secondary)]">
                      #{claim.contract_number}
                    </span>
                    <Badge variant={meta.variant} size="sm">
                      {meta.label}
                    </Badge>
                  </div>
                  <div className="text-xs text-[var(--text-secondary)] mt-0.5">
                    Warranty: <strong>{formatCentsBigInt(claim.warranty_payable_cents)}</strong> ·
                    Customer: <strong>{formatCentsBigInt(claim.customer_responsibility_cents)}</strong>{' '}
                    (Deductible {formatCentsBigInt(claim.deductible_cents)})
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  {canSplitPay && (
                    <Button
                      type="button"
                      size="compact"
                      variant="pass"
                      onClick={() => setSplitPayClaim(claim)}
                      leftIcon={<Receipt className="h-3.5 w-3.5" aria-hidden="true" />}
                      data-testid={`ro-warranty-split-pay-${claim.id}`}
                    >
                      Post Split Pay
                    </Button>
                  )}
                  <Link
                    href={`/counter/warranties?tab=warranties&ro_id=${encodeURIComponent(roId)}`}
                    className="underline font-semibold text-[var(--accent-primary)]"
                  >
                    Manage Claim →
                  </Link>
                </div>
              </div>
            );
          })}

          {sublets.map((sub) => {
            const sMeta = SUBLET_STATUS_META[sub.status];
            return (
              <div
                key={sub.id}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 flex flex-wrap items-center justify-between gap-2 tabular-nums"
              >
                <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                  <Wrench className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" aria-hidden="true" />
                  <span className="mono-code font-bold">{sub.sublet_po_number}</span>
                  <span className="truncate text-[var(--text-primary)]">{sub.description}</span>
                  <Badge variant={sMeta.variant} size="sm">
                    {sMeta.label}
                  </Badge>
                </div>
                <div className="text-xs text-[var(--text-secondary)]">
                  Cost {formatCentsBigInt(sub.vendor_cost_cents)} → Price{' '}
                  {formatCentsBigInt(sub.customer_price_cents)} (
                  {formatBpsAsPercentBigInt(sub.gp_bps)})
                </div>
              </div>
            );
          })}

          {cores.map((core) => {
            const aMeta = CORE_AGING_META[core.aging_status];
            return (
              <div
                key={core.id}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 flex flex-wrap items-center justify-between gap-2 tabular-nums"
              >
                <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                  <Badge variant={aMeta.variant} size="sm">
                    Core: {aMeta.label}
                  </Badge>
                  <span className="font-semibold text-[var(--text-primary)] truncate">
                    {core.part_description}
                  </span>
                </div>
                <div className="text-xs text-[var(--text-secondary)]">
                  Vendor Core {formatCentsBigInt(core.vendor_core_cents)} · Due{' '}
                  {core.return_deadline_date}
                </div>
              </div>
            );
          })}

          {rmas.map((rma) => (
            <div
              key={rma.id}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 flex flex-wrap items-center justify-between gap-2 tabular-nums"
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="accent" size="sm">
                  {rma.claim_number}
                </Badge>
                <span className="font-semibold">{rma.part_description}</span>
              </div>
              <span className="text-xs text-[var(--text-secondary)]">
                Claim {formatCentsBigInt(rma.total_claim_cents)} ·{' '}
                {formatEnumDisplayLabel(PARTS_RMA_STATUS_LABELS, rma.status)}
              </span>
            </div>
          ))}
        </div>
      )}

      <WarrantySplitPayModal
        open={Boolean(splitPayClaim)}
        onClose={() => setSplitPayClaim(null)}
        claim={splitPayClaim}
        onSubmit={async (claimId, body, idempotencyKey) => {
          await warrantyHubApi.splitPayWarrantyClaim(claimId, body, idempotencyKey);
          setNotice('Warranty split payment recorded cleanly.');
          await loadSummary();
          await onRefreshRo?.();
        }}
      />
    </Card>
  );
}
