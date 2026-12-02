'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Check,
  Copy,
  CreditCard,
  ExternalLink,
  FileDown,
  MessageSquare,
  OctagonAlert,
  Share2,
} from 'lucide-react';
import type {
  Invoice,
  Payment,
  PaymentProviderType,
  TenderType,
} from '@openmechanic/contracts';
import { Badge, Button, Input, ModalSheet, Select } from '@/components/ui';
import {
  ApiError,
  formatCents,
  generateIdempotencyKey,
  invoiceApi,
  stripeTerminalApi,
  type CreateRevisionResponse,
  type CustomerApprovalPreviewDto,
} from '@/lib/api-client';
import { formatUsPhoneDisplay } from '@/lib/display-labels';
import {
  buildCrossPlatformSmsUri,
  copyToClipboard,
  shareApprovalLink,
} from '@/lib/platform';
import type { NormalizedRoDetail } from './ro-types';

export interface ApprovalShareModalProps {
  open: boolean;
  onClose: () => void;
  revisionResult: CreateRevisionResponse | null;
  roNumber: number;
  vehicleLabel: string;
  customerPhone: string | null;
}

export function ApprovalShareModal({
  open,
  onClose,
  revisionResult,
  roNumber,
  vehicleLabel,
  customerPhone,
}: ApprovalShareModalProps) {
  const [copied, setCopied] = useState(false);
  const [shareNote, setShareNote] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setCopied(false);
      setShareNote(null);
    }
  }, [open, revisionResult?.portalPath]);

  const origin =
    typeof window !== 'undefined' ? window.location.origin : '';
  const fullApprovalUrl = revisionResult
    ? `${origin}${revisionResult.portalPath}`
    : '';
  const totalLabel = revisionResult
    ? formatCents(revisionResult.revision.grand_total_cents)
    : '$0.00';

  const smsBody = `RO #${roNumber} (${vehicleLabel}) estimate for ${totalLabel} is ready for your review & approval: ${fullApprovalUrl}`;
  const smsHref = buildCrossPlatformSmsUri(customerPhone ?? '', smsBody);

  async function handleCopy() {
    if (!fullApprovalUrl) return;
    const ok = await copyToClipboard(fullApprovalUrl);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    }
  }

  async function handleShare() {
    if (!fullApprovalUrl) return;
    const res = await shareApprovalLink({
      title: `RO #${roNumber} Estimate Approval`,
      text: `Review and authorize estimate for ${vehicleLabel} (${totalLabel})`,
      url: fullApprovalUrl,
      phone: customerPhone ?? undefined,
    });
    if (res.ok) {
      setShareNote(
        res.method === 'web-share'
          ? 'Shared via device share sheet.'
          : res.method === 'sms'
            ? 'Opened SMS app & copied link.'
            : 'Copied approval message to clipboard.',
      );
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title={`Customer Approval Ready · RO #${roNumber}`}
      description={
        revisionResult
          ? `Revision v${revisionResult.revision.revision_number} (${totalLabel}) locked for customer e-signature.`
          : undefined
      }
      size="md"
      testId="approval-share-modal"
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button variant="secondary" size="md" onClick={onClose}>
            Done
          </Button>
          {revisionResult && (
            <Link
              href={revisionResult.portalPath}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="preview-customer-portal-link"
            >
              <Button
                variant="primary"
                size="md"
                rightIcon={<ExternalLink className="h-4 w-4" aria-hidden="true" />}
              >
                Preview Customer Portal
              </Button>
            </Link>
          )}
        </div>
      }
    >
      {revisionResult && (
        <div className="flex flex-col gap-4">
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 flex flex-col gap-2">
            <span className="text-xs font-bold text-[var(--text-secondary)] uppercase">
              Zero-Login Magic Approval Link
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <input
                readOnly
                value={fullApprovalUrl}
                aria-label="Customer approval URL"
                data-testid="approval-magic-url"
                className="flex-1 min-w-[200px] min-h-[38px] px-2.5 rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] mono-code text-xs"
              />
              <Button
                type="button"
                variant={copied ? 'pass' : 'secondary'}
                size="md"
                onClick={() => void handleCopy()}
                leftIcon={
                  copied ? (
                    <Check className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Copy className="h-4 w-4" aria-hidden="true" />
                  )
                }
                data-testid="copy-approval-link"
              >
                {copied ? 'Copied!' : 'Copy'}
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <a
              href={smsHref}
              data-testid="sms-share-link"
              className="inline-flex items-center justify-center gap-2 min-h-[40px] px-3.5 py-2 rounded-lg font-semibold text-sm bg-[var(--accent-solid)] text-[var(--accent-solid-fg)] hover:opacity-95"
            >
              <MessageSquare className="h-4 w-4" aria-hidden="true" />
              <span>Send via SMS ({customerPhone || 'Pick Contact'})</span>
            </a>

            <Button
              type="button"
              variant="secondary"
              size="md"
              onClick={() => void handleShare()}
              leftIcon={<Share2 className="h-4 w-4" aria-hidden="true" />}
            >
              Share Sheet
            </Button>
          </div>

          {shareNote && (
            <Badge variant="pass" size="md">
              {shareNote}
            </Badge>
          )}
        </div>
      )}
    </ModalSheet>
  );
}

export interface ApprovalPreviewModalProps {
  open: boolean;
  onClose: () => void;
  loading: boolean;
  sending: boolean;
  preview: CustomerApprovalPreviewDto | null;
  onConfirmSendAndCopy: () => Promise<void>;
}

export function ApprovalPreviewModal({
  open,
  onClose,
  loading,
  sending,
  preview,
  onConfirmSendAndCopy,
}: ApprovalPreviewModalProps) {
  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title={
        preview
          ? `Review & Send Estimate · RO #${preview.ro_number}`
          : 'Review & Send Customer Approval'
      }
      description="Confirm the customer contact, price breakdown, and text message before sending the approval link."
      size="md"
      testId="z70-approval-preview-modal"
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button type="button" variant="secondary" size="md" onClick={onClose}>
            Cancel
          </Button>
          {preview && (
            <Button
              type="button"
              variant="primary"
              size="md"
              loading={sending}
              onClick={() => void onConfirmSendAndCopy()}
              leftIcon={<Copy className="h-4 w-4" aria-hidden="true" />}
              data-testid="z70-confirm-send-approval-btn"
            >
              Send &amp; Copy Link
            </Button>
          )}
        </div>
      }
    >
      {loading ? (
        <div className="py-6 text-center text-sm text-[var(--text-secondary)]">
          Loading estimate summary...
        </div>
      ) : !preview ? (
        <div className="py-4 text-sm text-[var(--text-secondary)]">
          Ready to issue an approval link for this repair order.
        </div>
      ) : (
        <div className="flex flex-col gap-3.5 text-sm">
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 flex flex-col gap-1">
            <div className="text-xs font-bold uppercase tracking-wide text-[var(--text-muted)]">
              Recipient
            </div>
            <div className="font-bold text-[var(--text-primary)]">
              {preview.customer_name}
            </div>
            <div className="text-xs text-[var(--text-secondary)] flex flex-wrap gap-3">
              {preview.recipient_phone && (
                <span>Phone: {formatUsPhoneDisplay(preview.recipient_phone)}</span>
              )}
              {preview.recipient_email && (
                <span>Email: {preview.recipient_email}</span>
              )}
            </div>
          </div>

          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 flex flex-col gap-1.5 tabular-nums text-xs">
            <div className="text-xs font-bold uppercase tracking-wide text-[var(--text-muted)]">
              Customer Totals ({preview.job_count}{' '}
              {preview.job_count === 1 ? 'job' : 'jobs'})
            </div>
            <div className="flex justify-between">
              <span className="text-[var(--text-secondary)]">Parts</span>
              <span className="font-semibold">
                {formatCents(preview.parts_subtotal_cents)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-[var(--text-secondary)]">Labor</span>
              <span className="font-semibold">
                {formatCents(preview.labor_subtotal_cents)}
              </span>
            </div>
            {preview.fees_subtotal_cents > 0 && (
              <div className="flex justify-between">
                <span className="text-[var(--text-secondary)]">Shop Supplies &amp; Fees</span>
                <span className="font-semibold">
                  {formatCents(preview.fees_subtotal_cents)}
                </span>
              </div>
            )}
            {preview.discount_cents > 0 && (
              <div className="flex justify-between text-[var(--pass-fg)]">
                <span>Discount</span>
                <span className="font-semibold">
                  -{formatCents(preview.discount_cents)}
                </span>
              </div>
            )}
            <div className="flex justify-between">
              <span className="text-[var(--text-secondary)]">Sales Tax</span>
              <span className="font-semibold">{formatCents(preview.tax_cents)}</span>
            </div>
            <div className="flex justify-between pt-1.5 border-t border-[var(--border-subtle)] text-sm font-bold text-[var(--text-primary)]">
              <span>Grand Total</span>
              <span>{formatCents(preview.grand_total_cents)}</span>
            </div>
          </div>

          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-1.5">
            <div className="text-xs font-bold uppercase tracking-wide text-[var(--text-muted)]">
              Text / Link Message Preview
            </div>
            <p className="text-xs text-[var(--text-primary)] leading-relaxed">
              {preview.sms_preview_text}
            </p>
          </div>
        </div>
      )}
    </ModalSheet>
  );
}

export interface FinalizeInvoiceModalProps {
  open: boolean;
  onClose: () => void;
  detail: NormalizedRoDetail;
  onRefreshRo: () => Promise<void>;
  onDownloadExport: (kind: 'csv' | 'iif' | 'backup') => void;
}

export function FinalizeInvoiceModal({
  open,
  onClose,
  detail,
  onRefreshRo,
  onDownloadExport,
}: FinalizeInvoiceModalProps) {
  const { ro, shop } = detail;
  const activeInvoice: Invoice | null = useMemo(
    () => detail.invoices.find((inv) => inv.status !== 'VOIDED') ?? null,
    [detail.invoices],
  );

  const [odometerOut, setOdometerOut] = useState(
    String(ro.odometer_out ?? ro.odometer_in ?? ''),
  );
  const [invoiceState, setInvoiceState] = useState<Invoice | null>(activeInvoice);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Payment entry fields
  const [provider, setProvider] = useState<PaymentProviderType>('CASH');
  const [tenderType, setTenderType] = useState<TenderType>('CASH');
  const [amountDollars, setAmountDollars] = useState('');
  const [tipDollars, setTipDollars] = useState('0.00');
  const [cardLast4, setCardLast4] = useState('');
  const [authCode, setAuthCode] = useState('');
  const [terminalMode, setTerminalMode] = useState<'LIVE' | 'SANDBOX'>('LIVE');
  const [terminalConnected, setTerminalConnected] = useState(false);
  const [terminalReaderLabel, setTerminalReaderLabel] = useState<string | null>(
    null,
  );
  const [terminalAmountDollars, setTerminalAmountDollars] = useState('');
  const [terminalStatusMsg, setTerminalStatusMsg] = useState<string | null>(
    null,
  );
  const [terminalBusy, setTerminalBusy] = useState(false);

  const requiresOdoOut =
    shop.compliance_profile === 'CA_BAR' || shop.compliance_profile === 'FL_559';

  useEffect(() => {
    setInvoiceState(activeInvoice);
    if (activeInvoice) {
      const dueStr = (activeInvoice.balance_due_cents / 100).toFixed(2);
      setAmountDollars(dueStr);
      setTerminalAmountDollars(dueStr);
      invoiceApi
        .get(activeInvoice.id)
        .then((res) => {
          setInvoiceState(res.invoice);
          setPayments(res.payments);
          const refreshedDue = (res.invoice.balance_due_cents / 100).toFixed(2);
          setAmountDollars(refreshedDue);
          setTerminalAmountDollars(refreshedDue);
        })
        .catch(() => undefined);
    }
  }, [activeInvoice, open]);

  useEffect(() => {
    if (open) {
      setErrorMsg(null);
      setTerminalConnected(false);
      setTerminalReaderLabel(null);
      setTerminalStatusMsg(null);
      setOdometerOut(String(ro.odometer_out ?? ro.odometer_in ?? ''));
    }
  }, [open, ro.odometer_out, ro.odometer_in]);

  function handleProviderChange(next: PaymentProviderType) {
    setProvider(next);
    switch (next) {
      case 'CASH':
        setTenderType('CASH');
        break;
      case 'CHECK':
        setTenderType('CHECK');
        break;
      case 'ACH':
        setTenderType('ACH');
        break;
      case 'FLEET_AR':
        setTenderType('FLEET_ON_ACCOUNT');
        break;
      default:
        setTenderType('CARD');
        break;
    }
  }

  async function handleFinalize() {
    setErrorMsg(null);
    const parsedOdo = odometerOut.trim()
      ? Number.parseInt(odometerOut.trim(), 10)
      : null;

    if (requiresOdoOut && (parsedOdo === null || !Number.isFinite(parsedOdo) || parsedOdo < 0)) {
      setErrorMsg(
        `Odometer Out is mandatory under ${shop.compliance_profile} before finalizing invoice.`,
      );
      return;
    }

    setBusy(true);
    try {
      const res = await invoiceApi.finalizeForRo(ro.id, {
        odometer_out: parsedOdo,
      });
      setInvoiceState(res.invoice);
      setAmountDollars((res.invoice.balance_due_cents / 100).toFixed(2));
      await onRefreshRo();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to finalize invoice. Verify customer authorization.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleRecordPayment(e: React.FormEvent) {
    e.preventDefault();
    if (!invoiceState) return;
    setErrorMsg(null);

    const amountCents = Math.round((Number.parseFloat(amountDollars) || 0) * 100);
    const tipCents = Math.round((Number.parseFloat(tipDollars) || 0) * 100);
    if (amountCents <= 0) {
      setErrorMsg('Payment amount must be greater than $0.00.');
      return;
    }

    setBusy(true);
    try {
      const res = await invoiceApi.recordPayment(
        invoiceState.id,
        {
          provider,
          tender_type: tenderType,
          amount_cents: amountCents,
          tip_cents: tipCents > 0 ? tipCents : 0,
          card_last4:
            tenderType === 'CARD' && cardLast4.trim().length === 4
              ? cardLast4.trim()
              : null,
          auth_code: authCode.trim() || null,
        },
        generateIdempotencyKey(),
      );
      setInvoiceState(res.invoice);
      setPayments((prev) => [...prev, res.payment]);
      const nextDue = (res.invoice.balance_due_cents / 100).toFixed(2);
      setAmountDollars(nextDue);
      setTerminalAmountDollars(nextDue);
      setCardLast4('');
      setAuthCode('');
      await onRefreshRo();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to record payment.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleTerminalConnect() {
    setErrorMsg(null);
    setTerminalBusy(true);
    try {
      const res = await stripeTerminalApi.createConnectionToken({
        mode: terminalMode,
      });
      const label = res.location_id
        ? `Terminal @ ${res.location_id}`
        : 'Counter Tap-to-Pay Reader';
      setTerminalConnected(true);
      setTerminalReaderLabel(label);
      setTerminalStatusMsg(
        res.mode === 'SANDBOX'
          ? `Paired ${label} (SANDBOX)`
          : `Paired ${label}`,
      );
    } catch (err) {
      setTerminalConnected(false);
      setTerminalStatusMsg('Terminal connection blocked');
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Failed to pair Stripe Terminal reader.',
      );
    } finally {
      setTerminalBusy(false);
    }
  }

  async function handleTerminalCollect() {
    if (!invoiceState) return;
    setErrorMsg(null);
    const amountCents = Math.round(
      (Number.parseFloat(terminalAmountDollars) || 0) * 100,
    );
    if (amountCents <= 0) {
      setErrorMsg('Terminal tap-to-pay amount must be greater than $0.00.');
      return;
    }

    setTerminalBusy(true);
    try {
      const intentRes = await stripeTerminalApi.createPaymentIntent(
        invoiceState.id,
        {
          amount_cents: amountCents,
          tip_cents: 0,
          mode: terminalMode,
        },
      );
      const collectRes = await stripeTerminalApi.collectPayment(
        invoiceState.id,
        {
          payment_intent_id: intentRes.payment_intent_id,
          mode: terminalMode,
          tip_cents: 0,
          card_last4: '4242',
          auth_code: 'TAP001',
        },
      );
      setInvoiceState(collectRes.invoice);
      setPayments((prev) => [...prev, collectRes.payment]);
      const nextDue = (collectRes.invoice.balance_due_cents / 100).toFixed(2);
      setAmountDollars(nextDue);
      setTerminalAmountDollars(nextDue);
      setTerminalStatusMsg(
        terminalMode === 'SANDBOX' || Boolean(collectRes.sandbox_warning)
          ? `Collected ${formatCents(collectRes.payment.amount_cents)} (SANDBOX PREVIEW)`
          : `Captured ${formatCents(collectRes.payment.amount_cents)} via ${terminalReaderLabel ?? 'Terminal'}`,
      );
      await onRefreshRo();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Stripe Terminal tap-to-pay collection failed.',
      );
    } finally {
      setTerminalBusy(false);
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title={
        invoiceState
          ? `Invoice #${invoiceState.invoice_number} · Payments & Exports`
          : `Finalize Invoice · RO #${ro.ro_number}`
      }
      description={`Compliance Profile: ${shop.compliance_profile ?? 'CA_BAR'} · Old Parts: ${ro.old_parts_return_pref}`}
      size="lg"
      testId="finalize-invoice-modal"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="secondary"
              size="compact"
              onClick={() => onDownloadExport('csv')}
              leftIcon={<FileDown className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="export-csv-btn"
            >
              CSV
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="compact"
              onClick={() => onDownloadExport('iif')}
              leftIcon={<FileDown className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="export-iif-btn"
            >
              QuickBooks IIF
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="compact"
              onClick={() => onDownloadExport('backup')}
              leftIcon={<FileDown className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="export-json-btn"
            >
              JSON Backup
            </Button>
          </div>
          <Button type="button" variant="secondary" size="md" onClick={onClose}>
            Close
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        {errorMsg && (
          <div
            role="alert"
            className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs sm:text-sm font-medium flex items-center gap-2"
          >
            <OctagonAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
        )}

        {!invoiceState ? (
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-sm font-bold text-[var(--text-primary)]">
                  Step 1: Finalize Immutable Invoice
                </div>
                <p className="text-xs text-[var(--text-secondary)]">
                  Freezes line items, authorization audit trail, and statutory shop disclosures.
                </p>
              </div>
              <div className="text-right">
                <div className="text-xs text-[var(--text-muted)] uppercase">
                  Invoice Total
                </div>
                <div className="tabular-nums text-lg font-bold">
                  {formatCents(detail.financials.grand_total_cents)}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
              <Input
                label={`Odometer Out ${requiresOdoOut ? '(Required)' : '(Optional)'}`}
                type="number"
                min={0}
                required={requiresOdoOut}
                className="tabular-nums"
                value={odometerOut}
                onChange={(e) => setOdometerOut(e.target.value)}
                placeholder="68425"
                data-testid="finalize-odometer-out"
              />
              <Button
                type="button"
                variant="primary"
                size="md"
                loading={busy}
                onClick={() => void handleFinalize()}
                data-testid="confirm-finalize-invoice"
              >
                Finalize Invoice Now
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {/* Balance Strip */}
            <div className="grid grid-cols-3 gap-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
              <div>
                <div className="text-xs text-[var(--text-muted)] uppercase">
                  Grand Total
                </div>
                <div className="tabular-nums text-base font-bold">
                  {formatCents(invoiceState.grand_total_cents)}
                </div>
              </div>
              <div>
                <div className="text-xs text-[var(--text-muted)] uppercase">
                  Amount Paid
                </div>
                <div className="tabular-nums text-base font-bold text-[var(--pass-fg)]">
                  {formatCents(invoiceState.amount_paid_cents)}
                </div>
              </div>
              <div className="text-right">
                <div className="text-xs text-[var(--text-muted)] uppercase">
                  Balance Due
                </div>
                <div
                  data-testid="invoice-balance-due"
                  className="tabular-nums text-base font-bold"
                >
                  {formatCents(invoiceState.balance_due_cents)}
                </div>
              </div>
            </div>

            {/* Split-Tender Payment Form */}
            {invoiceState.balance_due_cents > 0 ? (
              <form
                onSubmit={(e) => void handleRecordPayment(e)}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-3"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wide flex items-center gap-1.5">
                    <CreditCard className="h-4 w-4 text-[var(--accent-primary)]" />
                    Record Split-Tender Payment (Zero Captive Spread)
                  </span>
                  <Badge variant="neutral">{invoiceState.status}</Badge>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <Select
                    label="Payment Method"
                    value={provider}
                    onChange={(e) =>
                      handleProviderChange(e.target.value as PaymentProviderType)
                    }
                    data-testid="payment-provider-select"
                    options={[
                      { value: 'CASH', label: 'Cash' },
                      { value: 'MANUAL_TERMINAL', label: 'External Card Terminal' },
                      { value: 'STRIPE', label: 'Card (BYO Stripe)' },
                      { value: 'CHECK', label: 'Check' },
                      { value: 'ACH', label: 'ACH / Bank Transfer' },
                      { value: 'FLEET_AR', label: 'Fleet Net-30 A/R' },
                    ]}
                  />
                  <Input
                    label="Amount ($)"
                    type="number"
                    step="0.01"
                    min="0.01"
                    className="tabular-nums"
                    value={amountDollars}
                    onChange={(e) => setAmountDollars(e.target.value)}
                    data-testid="payment-amount-input"
                  />
                  <Input
                    label="Tip ($)"
                    type="number"
                    step="0.01"
                    min="0"
                    className="tabular-nums"
                    value={tipDollars}
                    onChange={(e) => setTipDollars(e.target.value)}
                  />
                </div>

                {tenderType === 'CARD' && (
                  <div className="grid grid-cols-2 gap-2.5">
                    <Input
                      label="Card Last 4"
                      mono
                      maxLength={4}
                      value={cardLast4}
                      onChange={(e) =>
                        setCardLast4(e.target.value.replace(/\D/g, '').slice(0, 4))
                      }
                      placeholder="4242"
                    />
                    <Input
                      label="Terminal Auth Code"
                      mono
                      value={authCode}
                      onChange={(e) => setAuthCode(e.target.value)}
                      placeholder="AUTH884"
                    />
                  </div>
                )}

                <div className="flex justify-end">
                  <Button
                    type="submit"
                    variant="primary"
                    size="md"
                    loading={busy}
                    data-testid="record-payment-submit"
                  >
                    Record Payment
                  </Button>
                </div>
              </form>
            ) : (
              <Badge variant="pass" size="md">
                Invoice Paid in Full
              </Badge>
            )}

            {/* Stripe Terminal Tap-to-Pay Drawer */}
            <div
              data-testid="z55-stripe-terminal-drawer"
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-bold uppercase tracking-wide flex items-center gap-1.5">
                    <CreditCard className="h-4 w-4 text-[var(--accent-primary)]" />
                    Stripe Terminal Reader / Tap-to-Pay
                  </span>
                  {terminalMode === 'SANDBOX' && (
                    <Badge
                      variant="warn"
                      size="sm"
                      mono
                      data-testid="terminal-sandbox-badge"
                    >
                      SANDBOX PREVIEW — NOT LIVE TERMINAL
                    </Badge>
                  )}
                </div>
                <Badge
                  variant={terminalConnected ? 'pass' : 'neutral'}
                  size="sm"
                  mono
                  data-testid="terminal-status-badge"
                >
                  {terminalStatusMsg ??
                    (terminalConnected
                      ? `CONNECTED · ${terminalReaderLabel ?? 'READER'}`
                      : 'DISCONNECTED')}
                </Badge>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-end">
                <Select
                  label="Terminal Mode"
                  value={terminalMode}
                  onChange={(e) =>
                    setTerminalMode(e.target.value as 'LIVE' | 'SANDBOX')
                  }
                  data-testid="terminal-mode-select"
                  options={[
                    { value: 'LIVE', label: 'LIVE (BYO Stripe)' },
                    { value: 'SANDBOX', label: 'SANDBOX (Preview)' },
                  ]}
                />
                <Input
                  label="Tap Amount ($)"
                  type="number"
                  step="0.01"
                  min="0.01"
                  className="tabular-nums"
                  value={terminalAmountDollars}
                  onChange={(e) => setTerminalAmountDollars(e.target.value)}
                  data-testid="terminal-amount-input"
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="compact"
                  loading={terminalBusy}
                  onClick={() => void handleTerminalConnect()}
                  data-testid="terminal-connect-btn"
                >
                  {terminalConnected ? 'Re-pair Reader' : 'Connect Reader'}
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="compact"
                  loading={terminalBusy}
                  disabled={invoiceState.balance_due_cents <= 0}
                  onClick={() => void handleTerminalCollect()}
                  data-testid="terminal-collect-btn"
                >
                  Collect Tap Payment
                </Button>
              </div>
            </div>

            {/* Recorded Payments Ledger */}
            {payments.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-bold uppercase text-[var(--text-secondary)]">
                  Payment Ledger
                </span>
                {payments.map((p) => (
                  <div
                    key={p.id}
                    className="rounded border border-[var(--border-subtle)] px-3 py-2 flex items-center justify-between text-xs"
                  >
                    <div className="flex items-center gap-2">
                      <Badge variant="pass">{p.provider}</Badge>
                      <span>{p.tender_type}</span>
                      {p.card_last4 && (
                        <span className="mono-code">····{p.card_last4}</span>
                      )}
                    </div>
                    <span className="tabular-nums font-bold">
                      {formatCents(p.amount_cents)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </ModalSheet>
  );
}
