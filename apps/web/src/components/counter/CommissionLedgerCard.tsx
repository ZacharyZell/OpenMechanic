'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { DollarSign, RefreshCw } from 'lucide-react';
import { Badge, Button, Card, CardHeader, CardTitle } from '@/components/ui';
import {
  formatCents,
  wholesalerApi,
  type WholesalerCommissionLedgerResponse,
} from '@/lib/api-client';

export function CommissionLedgerCard() {
  const [ledger, setLedger] =
    useState<WholesalerCommissionLedgerResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const loadLedger = useCallback(async () => {
    setLoading(true);
    try {
      const res = await wholesalerApi.listCommissions();
      setLedger(res);
    } catch {
      // Handled at hub level
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadLedger();
  }, [loadLedger]);

  return (
    <div
      data-testid="z53-commission-ledger"
      className="flex flex-col gap-4 min-w-0"
    >
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Card density="compact" padding="md">
          <div className="text-[11px] font-semibold uppercase text-[var(--text-muted)]">
            Live Attributable Spend
          </div>
          <div className="text-lg font-bold tabular-nums text-[var(--text-primary)] mt-1">
            {formatCents(ledger?.summary.live_parts_spend_cents ?? 0)}
          </div>
        </Card>
        <Card density="compact" padding="md">
          <div className="text-[11px] font-semibold uppercase text-[var(--text-muted)]">
            Live Est. Rebate / Fee
          </div>
          <div className="text-lg font-bold tabular-nums text-[var(--pass-fg)] mt-1">
            {formatCents(ledger?.summary.live_estimated_fee_cents ?? 0)}
          </div>
        </Card>
        <Card density="compact" padding="md">
          <div className="text-[11px] font-semibold uppercase text-[var(--text-muted)]">
            Sandbox Preview Spend
          </div>
          <div className="text-lg font-bold tabular-nums text-[var(--monitor-fg)] mt-1">
            {formatCents(ledger?.summary.sandbox_parts_spend_cents ?? 0)}
          </div>
        </Card>
        <Card density="compact" padding="md">
          <div className="text-[11px] font-semibold uppercase text-[var(--text-muted)]">
            Attributed PO Count
          </div>
          <div className="text-lg font-bold tabular-nums text-[var(--accent-primary)] mt-1">
            {ledger?.summary.total_po_count ?? 0}
          </div>
        </Card>
      </div>

      <Card density="compact" padding="md" className="flex flex-col gap-3">
        <CardHeader className="mb-0">
          <CardTitle className="flex items-center gap-2">
            <DollarSign
              className="h-4 w-4 text-[var(--accent-primary)]"
              aria-hidden="true"
            />
            <span>Wholesaler &amp; Marketplace PO Commission Ledger</span>
          </CardTitle>
          <Button
            type="button"
            variant="secondary"
            size="compact"
            loading={loading}
            onClick={() => void loadLedger()}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            Refresh Ledger
          </Button>
        </CardHeader>

        {!ledger || ledger.rows.length === 0 ? (
          <p className="text-xs text-[var(--text-muted)] py-4 text-center">
            No wholesaler punchout or marketplace purchase orders recorded yet.
          </p>
        ) : (
          <div className="overflow-x-auto border border-[var(--border-subtle)] rounded-lg">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[var(--bg-surface-alt)] border-b border-[var(--border-strong)]">
                  <th className="py-2 px-3">PO #</th>
                  <th className="py-2 px-3">Source</th>
                  <th className="py-2 px-3">Vendor</th>
                  <th className="py-2 px-3 text-right">Parts Subtotal</th>
                  <th className="py-2 px-3 text-right">Core Pass-Through</th>
                  <th className="py-2 px-3 text-right">Est. Fee / Rebate</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {ledger.rows.map((row) => (
                  <tr
                    key={row.po_id}
                    data-testid={`commission-row-${row.po_number}`}
                    className="bg-[var(--bg-canvas)]"
                  >
                    <td className="py-2 px-3 mono-code font-bold">
                      {row.po_number}
                    </td>
                    <td className="py-2 px-3">
                      <div className="flex flex-wrap items-center gap-1">
                        <Badge variant="accent" mono size="sm">
                          {row.po_source}
                        </Badge>
                        {row.is_sandbox && (
                          <Badge variant="urgent" size="sm">
                            SANDBOX
                          </Badge>
                        )}
                      </div>
                    </td>
                    <td className="py-2 px-3">{row.vendor_name}</td>
                    <td className="py-2 px-3 text-right tabular-nums font-semibold">
                      {formatCents(row.parts_subtotal_cents)}
                    </td>
                    <td className="py-2 px-3 text-right tabular-nums">
                      {formatCents(row.core_total_cents)}
                    </td>
                    <td className="py-2 px-3 text-right tabular-nums font-bold text-[var(--pass-fg)]">
                      {formatCents(row.estimated_marketplace_fee_cents)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
