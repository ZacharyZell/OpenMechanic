'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import {
  ArrowLeft,
  Building2,
  CheckCircle2,
  CreditCard,
  Printer,
  RefreshCw,
} from 'lucide-react';
import type { TenderType } from '@openmechanic/contracts';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  CardTitle,
  Input,
  Select,
} from '@/components/ui';
import {
  ApiError,
  crmApi,
  formatCents,
  generateIdempotencyKey,
  type BatchPaymentInput,
  type BatchPaymentResponse,
  type CustomerStatementResponse,
} from '@/lib/api-client';

export default function FleetCustomerStatementPage() {
  const params = useParams<{ id: string }>();
  const customerId = params.id;

  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statement, setStatement] =
    useState<CustomerStatementResponse | null>(null);
  const [batchResult, setBatchResult] = useState<BatchPaymentResponse | null>(
    null,
  );

  // Batch FIFO payment form state
  const [payDollars, setPayDollars] = useState('');
  const [tenderType, setTenderType] = useState<TenderType>('CHECK');
  const [reference, setReference] = useState('');
  const [authCode, setAuthCode] = useState('');

  const loadStatement = useCallback(async () => {
    if (!customerId) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await crmApi.customerStatement(customerId);
      setStatement(res);
      if (res.total_ar_cents > 0) {
        setPayDollars((res.total_ar_cents / 100).toFixed(2));
      } else {
        setPayDollars('');
      }
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to load customer AR statement.',
      );
    } finally {
      setLoading(false);
    }
  }, [customerId]);

  useEffect(() => {
    void loadStatement();
  }, [loadStatement]);

  async function handleBatchPayment(e: React.FormEvent) {
    e.preventDefault();
    if (!customerId) return;
    const cents = Math.round((Number.parseFloat(payDollars) || 0) * 100);
    if (!Number.isFinite(cents) || cents <= 0) {
      setErrorMsg('Enter a payment amount greater than $0.00.');
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    setBatchResult(null);
    try {
      const providerByTender: Record<TenderType, NonNullable<BatchPaymentInput['provider']>> = {
        CHECK: 'CHECK',
        ACH: 'ACH',
        CASH: 'CASH',
        CARD: 'MANUAL_TERMINAL',
        FLEET_ON_ACCOUNT: 'FLEET_AR',
        WARRANTY_ESC: 'MANUAL_TERMINAL',
      };
      const res = await crmApi.batchPayment(
        customerId,
        {
          amount_cents: cents,
          tender_type: tenderType,
          provider: providerByTender[tenderType],
          reference: reference.trim() || null,
          auth_code: authCode.trim() || null,
        },
        generateIdempotencyKey(),
      );
      setBatchResult(res);
      setReference('');
      setAuthCode('');
      await loadStatement();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Failed to apply FIFO batch payment.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      data-testid="z41-fleet-statement"
      className="flex flex-col gap-4 max-w-5xl mx-auto w-full min-w-0"
    >
      {/* Screen-only Action Toolbar */}
      <div className="no-print flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--border-subtle)]">
        <div className="flex items-center gap-2">
          <Link
            href="/counter/customers"
            className="min-h-[36px] px-3 inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-alt)] text-xs font-semibold text-[var(--text-primary)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back to CRM &amp; Fleet</span>
          </Link>
          <Link
            href={`/counter/fleet?customerId=${encodeURIComponent(customerId)}`}
            data-testid="statement-back-to-fleet-link"
            className="min-h-[36px] px-3 inline-flex items-center gap-1.5 rounded-lg border border-[var(--accent-primary)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-alt)] text-xs font-semibold text-[var(--accent-primary)]"
          >
            <span>Back to Fleet Hub</span>
          </Link>
          <Button
            type="button"
            variant="secondary"
            size="compact"
            loading={loading}
            onClick={() => void loadStatement()}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            Refresh
          </Button>
        </div>

        <Button
          type="button"
          variant="primary"
          size="compact"
          disabled={!statement}
          onClick={() => window.print()}
          leftIcon={<Printer className="h-3.5 w-3.5" aria-hidden="true" />}
          data-testid="print-fleet-statement-btn"
        >
          Print / Save PDF Statement
        </Button>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="no-print rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3.5 py-2 text-xs sm:text-sm font-semibold"
        >
          {errorMsg}
        </div>
      )}

      {batchResult && (
        <div
          data-testid="batch-payment-result"
          className="no-print rounded-lg border-2 border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] p-3 text-xs flex flex-col gap-1.5"
        >
          <div className="flex items-center gap-2 font-bold text-sm">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="tabular-nums">
              Applied {formatCents(batchResult.total_applied_cents)} across{' '}
              {batchResult.allocations.length} invoice(s) via FIFO
            </span>
          </div>
          <div className="flex flex-wrap gap-2 tabular-nums">
            {batchResult.allocations.map((a) => (
              <Badge key={a.invoice_id} variant="pass" size="sm">
                INV #{a.invoice_number}: -{formatCents(a.applied_cents)} (Bal{' '}
                {formatCents(a.remaining_balance_cents)})
              </Badge>
            ))}
          </div>
        </div>
      )}

      {loading && !statement ? (
        <Card density="compact" padding="lg">
          <div className="text-xs text-[var(--text-muted)]">
            Loading printable Fleet A/R Statement...
          </div>
        </Card>
      ) : statement ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* Printable Statement Article */}
          <article className="print-paper lg:col-span-8 rounded-lg border border-[var(--border-strong)] bg-white text-slate-900 p-5 sm:p-6 shadow-sm flex flex-col gap-5">
            <header className="flex flex-wrap items-start justify-between gap-4 border-b-2 border-slate-900 pb-3">
              <div>
                <div className="flex items-center gap-2">
                  <Building2 className="h-5 w-5 text-slate-800" aria-hidden="true" />
                  <h1 className="text-lg sm:text-xl font-bold text-slate-900">
                    Account Statement — {statement.customer.display_name}
                  </h1>
                </div>
                <div className="text-xs text-slate-700 mt-1 flex flex-wrap gap-x-3 gap-y-0.5">
                  {statement.customer.account_code && (
                    <span className="mono-code">
                      Acct: {statement.customer.account_code}
                    </span>
                  )}
                  <span>
                    Terms:{' '}
                    {(statement.customer.net_terms_days ??
                      statement.customer.payment_terms_days) > 0
                      ? `Net ${
                          statement.customer.net_terms_days ??
                          statement.customer.payment_terms_days
                        }`
                      : 'Due on Receipt'}
                  </span>
                  {statement.customer.billing_email && (
                    <span>{statement.customer.billing_email}</span>
                  )}
                </div>
              </div>

              <div className="text-right tabular-nums">
                <div className="text-[11px] font-bold uppercase text-slate-600">
                  Total Balance Due
                </div>
                <div
                  className="text-2xl font-black text-slate-900"
                  data-testid="statement-total-ar"
                >
                  {formatCents(statement.total_ar_cents)}
                </div>
                <div className="text-[11px] text-slate-600">
                  As of {new Date(statement.as_of).toLocaleDateString()}
                </div>
              </div>
            </header>

            {/* 5-Bucket Aging Strip */}
            <section aria-label="Aging Buckets" className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {[
                { label: 'Current', cents: statement.aging.current_cents },
                { label: '1–30 Days', cents: statement.aging.days_1_30_cents },
                { label: '31–60 Days', cents: statement.aging.days_31_60_cents },
                { label: '61–90 Days', cents: statement.aging.days_61_90_cents },
                { label: '90+ Days', cents: statement.aging.days_90_plus_cents },
              ].map((b) => (
                <div
                  key={b.label}
                  className="rounded border border-slate-300 bg-slate-50 px-2.5 py-2 text-xs tabular-nums"
                >
                  <div className="text-[10px] font-bold uppercase text-slate-600">
                    {b.label}
                  </div>
                  <div className="text-sm font-bold text-slate-900 mt-0.5">
                    {formatCents(b.cents)}
                  </div>
                </div>
              ))}
            </section>

            {/* Open Invoices (FIFO Order) */}
            <section className="flex flex-col gap-2">
              <h2 className="text-xs font-bold uppercase tracking-wide text-slate-700">
                Open Invoices (FIFO Order — {statement.open_invoices.length})
              </h2>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-400 text-slate-700">
                      <th className="py-1.5 pr-2">Invoice #</th>
                      <th className="py-1.5 px-2">RO #</th>
                      <th className="py-1.5 px-2">Date</th>
                      <th className="py-1.5 px-2 text-right">Total</th>
                      <th className="py-1.5 px-2 text-right">Paid</th>
                      <th className="py-1.5 pl-2 text-right">Balance Due</th>
                    </tr>
                  </thead>
                  <tbody>
                    {statement.open_invoices.length === 0 ? (
                      <tr>
                        <td
                          colSpan={6}
                          className="py-4 text-center text-slate-500"
                        >
                          All invoices for this account are paid in full.
                        </td>
                      </tr>
                    ) : (
                      statement.open_invoices.map((inv) => (
                        <tr
                          key={inv.invoice_id}
                          data-testid={`statement-inv-${inv.invoice_number}`}
                          className="border-b border-slate-200 tabular-nums"
                        >
                          <td className="py-1.5 pr-2 mono-code font-bold">
                            #{inv.invoice_number}
                          </td>
                          <td className="py-1.5 px-2 mono-code">
                            #{inv.ro_number}
                          </td>
                          <td className="py-1.5 px-2">
                            {new Date(inv.finalized_at).toLocaleDateString()}
                            {inv.days_past_due > 0 && (
                              <span className="ml-1 text-[10px] font-bold text-red-700">
                                ({inv.days_past_due}d past due)
                              </span>
                            )}
                          </td>
                          <td className="py-1.5 px-2 text-right">
                            {formatCents(inv.grand_total_cents)}
                          </td>
                          <td className="py-1.5 px-2 text-right">
                            {formatCents(inv.amount_paid_cents)}
                          </td>
                          <td className="py-1.5 pl-2 text-right font-bold">
                            {formatCents(inv.balance_due_cents)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Recent Payments */}
            {statement.recent_payments.length > 0 && (
              <section className="flex flex-col gap-1.5">
                <h2 className="text-xs font-bold uppercase tracking-wide text-slate-700">
                  Recent Payments Applied
                </h2>
                <div className="flex flex-col gap-1 text-xs tabular-nums">
                  {statement.recent_payments.map((p) => (
                    <div
                      key={p.id}
                      className="flex items-center justify-between border-b border-slate-200 py-1"
                    >
                      <span>
                        {p.tender_type}
                        {p.invoice_number ? ` · INV #${p.invoice_number}` : ''}
                        {p.auth_code ? ` · Ref ${p.auth_code}` : ''}
                      </span>
                      <span className="font-bold">
                        {formatCents(p.amount_cents)}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </article>

          {/* FIFO Batch Payment Form (hidden on print) */}
          <Card
            density="compact"
            padding="md"
            className="no-print lg:col-span-4 flex flex-col gap-3"
          >
            <CardHeader className="mb-0">
              <div className="flex items-center gap-2">
                <CreditCard
                  className="h-4 w-4 text-[var(--accent-primary)]"
                  aria-hidden="true"
                />
                <CardTitle>Record Batch Payment (FIFO)</CardTitle>
              </div>
            </CardHeader>
            <p className="text-xs text-[var(--text-secondary)]">
              Applies one check, ACH, or card batch payment across the oldest open invoices in strict FIFO order.
            </p>

            <form
              onSubmit={(e) => void handleBatchPayment(e)}
              data-testid="batch-payment-form"
              className="flex flex-col gap-3"
            >
              <Input
                label="Payment Amount ($)"
                type="number"
                step="0.01"
                min="0.01"
                required
                className="tabular-nums"
                value={payDollars}
                onChange={(e) => setPayDollars(e.target.value)}
                data-testid="batch-payment-amount"
              />

              <Select
                label="Tender Method"
                value={tenderType}
                onChange={(e) => setTenderType(e.target.value as TenderType)}
                options={[
                  { value: 'CHECK', label: 'Check' },
                  { value: 'ACH', label: 'ACH Bank Transfer' },
                  { value: 'FLEET_ON_ACCOUNT', label: 'Fleet A/R Credit Settlement' },
                  { value: 'CASH', label: 'Cash' },
                  { value: 'CARD', label: 'Card / External Terminal' },
                ]}
              />

              <Input
                label="Check / ACH / Reference #"
                mono
                value={reference}
                onChange={(e) => setReference(e.target.value)}
                placeholder="CHK-4410"
                data-testid="batch-payment-ref"
              />

              <Input
                label="Auth Code (optional)"
                mono
                value={authCode}
                onChange={(e) => setAuthCode(e.target.value)}
                placeholder="Optional approval code"
              />

              <Button
                type="submit"
                variant="primary"
                size="md"
                fullWidth
                loading={submitting}
                disabled={statement.open_invoices.length === 0}
                data-testid="submit-batch-payment-btn"
              >
                Apply FIFO Batch Payment
              </Button>
            </form>
          </Card>
        </div>
      ) : null}
    </div>
  );
}
