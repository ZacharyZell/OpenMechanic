'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft, Printer } from 'lucide-react';
import { Button, Card } from '@/components/ui';
import { ApiError, apiFetch, formatCents, resolveApiAssetUrl } from '@/lib/api-client';
import {
  APPROVAL_STATUS_LABELS,
  JOB_TIER_LABELS,
  LINE_TYPE_LABELS,
  OLD_PARTS_PREF_LABELS,
  formatEnumDisplayLabel,
} from '@/lib/display-labels';

interface NormalizedPrintDoc {
  documentType: 'ESTIMATE' | 'FINAL_INVOICE';
  generatedAt: string;
  shop: {
    name: string;
    phone: string | null;
    address: string | null;
    state_code: string;
    compliance_profile: string;
    state_reg_label: string | null;
    state_reg_number: string | null;
    epa_number: string | null;
    warranty_terms_text: string | null;
    shop_supplies_disclosure_text: string | null;
    logo_url: string | null;
  };
  customer: {
    display_name: string;
    phone_e164: string | null;
    email: string | null;
  };
  vehicle: {
    year: number | null;
    make: string | null;
    model: string | null;
    trim: string | null;
    vin: string | null;
    license_plate: string | null;
    plate_state: string | null;
    odometer_unit: string;
  };
  ro: {
    id: string;
    ro_number: number;
    odometer_in: number | null;
    odometer_out: number | null;
    customer_concern: string | null;
    old_parts_return_pref: string;
    is_teardown: boolean;
    teardown_meta: {
      teardown_cost_cents: number;
      reassembly_cost_cents: number;
      destroyed_parts_cents: number;
      max_reassembly_hours: number;
      non_restorable_ack: boolean;
    } | null;
  };
  jobs: Array<{
    id: string;
    title: string;
    customer_description: string | null;
    approval_status: string;
    option_tier: string;
    line_items: Array<{
      id: string;
      line_type: string;
      part_condition: string;
      description: string;
      sku: string | null;
      qty: number;
      billed_hours: number;
      unit_price_cents: number;
      core_price_cents: number;
      line_subtotal_cents: number;
      is_taxable: boolean;
    }>;
  }>;
  totals: {
    parts_subtotal_cents: number;
    labor_subtotal_cents: number;
    sublet_subtotal_cents: number;
    fees_subtotal_cents: number;
    cores_subtotal_cents: number;
    discount_cents: number;
    tax_cents: number;
    grand_total_cents: number;
    amount_paid_cents: number;
    balance_due_cents: number;
  };
  authorizations: Array<{
    id: string;
    channel: string;
    authorizer_name: string;
    authorizer_contact: string;
    authorized_total_cents: number;
    authorized_at: string;
  }>;
  invoice: {
    invoice_number: number;
    status: string;
    finalized_at: string;
  } | null;
  payments: Array<{
    id: string;
    provider: string;
    tender_type: string;
    amount_cents: number;
    card_last4: string | null;
    auth_code: string | null;
  }>;
}

function normalizePrintPayload(raw: Record<string, unknown>): NormalizedPrintDoc {
  const docKind =
    raw.document_type === 'FINAL_INVOICE' || raw.document_kind === 'INVOICE'
      ? 'FINAL_INVOICE'
      : 'ESTIMATE';
  const shop = (raw.shop ?? {}) as NormalizedPrintDoc['shop'];
  const customer = (raw.customer ?? {}) as NormalizedPrintDoc['customer'];
  const vehRaw = (raw.vehicle ?? {}) as Record<string, unknown>;
  const roRaw = (raw.ro ?? {}) as Record<string, unknown>;
  const invRaw = (raw.invoice ?? null) as Record<string, unknown> | null;
  const totRaw = (raw.totals ?? {}) as Record<string, unknown>;

  return {
    documentType: docKind,
    generatedAt: String(raw.generated_at ?? new Date().toISOString()),
    shop,
    customer,
    vehicle: {
      year: (vehRaw.year as number | null) ?? null,
      make: (vehRaw.make as string | null) ?? null,
      model: (vehRaw.model as string | null) ?? null,
      trim: (vehRaw.trim as string | null) ?? null,
      vin: (vehRaw.vin as string | null) ?? null,
      license_plate: (vehRaw.license_plate as string | null) ?? null,
      plate_state: (vehRaw.plate_state as string | null) ?? null,
      odometer_unit: String(vehRaw.odometer_unit ?? 'MI'),
    },
    ro: {
      id: String(roRaw.id ?? ''),
      ro_number: Number(roRaw.ro_number ?? 0),
      odometer_in: (roRaw.odometer_in ?? vehRaw.odometer_in ?? null) as number | null,
      odometer_out: (roRaw.odometer_out ?? vehRaw.odometer_out ?? null) as number | null,
      customer_concern: (roRaw.customer_concern as string | null) ?? null,
      old_parts_return_pref: String(roRaw.old_parts_return_pref ?? 'NOT_REQUESTED'),
      is_teardown: Boolean(roRaw.is_teardown),
      teardown_meta: (roRaw.teardown_meta as NormalizedPrintDoc['ro']['teardown_meta']) ?? null,
    },
    jobs: Array.isArray(raw.jobs) ? (raw.jobs as NormalizedPrintDoc['jobs']) : [],
    totals: {
      parts_subtotal_cents: Number(totRaw.parts_subtotal_cents ?? 0),
      labor_subtotal_cents: Number(totRaw.labor_subtotal_cents ?? 0),
      sublet_subtotal_cents: Number(totRaw.sublet_subtotal_cents ?? 0),
      fees_subtotal_cents: Number(totRaw.fees_subtotal_cents ?? 0),
      cores_subtotal_cents: Number(totRaw.cores_subtotal_cents ?? 0),
      discount_cents: Number(totRaw.discount_cents ?? 0),
      tax_cents: Number(totRaw.tax_cents ?? 0),
      grand_total_cents: Number(totRaw.grand_total_cents ?? 0),
      amount_paid_cents: Number(
        invRaw?.amount_paid_cents ?? totRaw.amount_paid_cents ?? 0,
      ),
      balance_due_cents: Number(
        invRaw?.balance_due_cents ?? totRaw.balance_due_cents ?? totRaw.grand_total_cents ?? 0,
      ),
    },
    authorizations: Array.isArray(raw.authorization_events)
      ? (raw.authorization_events as NormalizedPrintDoc['authorizations'])
      : Array.isArray(raw.authorizations)
        ? (raw.authorizations as NormalizedPrintDoc['authorizations'])
        : [],
    invoice: invRaw
      ? {
          invoice_number: Number(invRaw.invoice_number ?? 0),
          status: String(invRaw.status ?? 'OPEN'),
          finalized_at: String(invRaw.finalized_at ?? ''),
        }
      : null,
    payments: Array.isArray(raw.payments)
      ? (raw.payments as NormalizedPrintDoc['payments'])
      : [],
  };
}

export default function RoPrintPage() {
  const params = useParams<{ id: string }>();
  const roId = params.id;
  const [doc, setDoc] = useState<NormalizedPrintDoc | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!roId) return;
    setLoading(true);
    apiFetch<Record<string, unknown>>(
      `/v1/repair-orders/${encodeURIComponent(roId)}/print-payload`,
    )
      .then((res) => setDoc(normalizePrintPayload(res)))
      .catch((err) =>
        setErrorMsg(
          err instanceof ApiError
            ? err.message
            : 'Unable to load printable estimate/invoice.',
        ),
      )
      .finally(() => setLoading(false));
  }, [roId]);

  if (loading) {
    return (
      <div className="p-6 text-sm text-[var(--text-muted)]">
        Loading statutory print document...
      </div>
    );
  }

  if (!doc || errorMsg) {
    return (
      <Card density="compact" padding="lg">
        <p className="text-sm font-semibold text-[var(--urgent-fg)]">
          {errorMsg ?? 'Document not available.'}
        </p>
        <div className="mt-3">
          <Link href={`/counter/ro/${roId}`}>
            <Button variant="secondary" size="md">
              ← Back to RO
            </Button>
          </Link>
        </div>
      </Card>
    );
  }

  const vehicleYmm =
    [doc.vehicle.year, doc.vehicle.make, doc.vehicle.model, doc.vehicle.trim]
      .filter(Boolean)
      .join(' ') || 'Vehicle';

  return (
    <div data-testid="z10-print-bar" className="flex flex-col gap-4 max-w-4xl mx-auto w-full">
      {/* Screen-only Print Toolbar */}
      <div className="no-print flex flex-wrap items-center justify-between gap-2">
        <Link href={`/counter/ro/${roId}`}>
          <Button
            type="button"
            variant="secondary"
            size="md"
            leftIcon={<ArrowLeft className="h-4 w-4" aria-hidden="true" />}
          >
            Back to RO #{doc.ro.ro_number}
          </Button>
        </Link>
        <Button
          type="button"
          variant="primary"
          size="md"
          onClick={() => window.print()}
          leftIcon={<Printer className="h-4 w-4" aria-hidden="true" />}
          data-testid="print-save-pdf-btn"
        >
          Print / Save PDF
        </Button>
      </div>

      {/* Printable Statutory BAR Paper Document */}
      <article className="print-paper rounded-lg border border-[var(--border-strong)] bg-white text-slate-900 p-6 sm:p-8 shadow-sm flex flex-col gap-5">
        {/* Shop & Document Header */}
        <header className="flex flex-wrap items-start justify-between gap-4 border-b-2 border-slate-900 pb-4">
          <div className="flex items-start gap-3">
            {resolveApiAssetUrl(doc.shop.logo_url) && (
              <img
                src={resolveApiAssetUrl(doc.shop.logo_url)!}
                alt={`${doc.shop.name} logo`}
                data-testid="print-shop-logo"
                className="h-12 w-12 rounded object-contain bg-white border border-slate-300 shrink-0"
              />
            )}
            <div className="flex flex-col gap-0.5">
              <h1 className="text-xl font-bold tracking-tight text-slate-900">
                {doc.shop.name}
              </h1>
            {doc.shop.address && (
              <div className="text-xs text-slate-700">{doc.shop.address}</div>
            )}
            {doc.shop.phone && (
              <div className="text-xs font-medium text-slate-700">{doc.shop.phone}</div>
            )}
            <div className="flex flex-wrap gap-3 mt-1 text-xs font-semibold text-slate-800 mono-code">
              {doc.shop.state_reg_number && (
                <span>
                  {doc.shop.state_reg_label ?? 'State Reg #'}: {doc.shop.state_reg_number}
                </span>
              )}
              {doc.shop.epa_number && <span>EPA #: {doc.shop.epa_number}</span>}
            </div>
            </div>
          </div>

          <div className="text-right">
            <div className="text-base font-bold uppercase tracking-wider text-slate-900">
              {doc.documentType === 'FINAL_INVOICE'
                ? 'Final Repair Invoice'
                : 'Written Repair Estimate'}
            </div>
            <div className="mono-code text-sm font-bold mt-0.5">
              RO #{doc.ro.ro_number}
              {doc.invoice ? ` · INV #${doc.invoice.invoice_number}` : ''}
            </div>
            <div className="text-xs text-slate-600 mt-0.5">
              {new Date(doc.invoice?.finalized_at || doc.generatedAt).toLocaleString()}
            </div>
          </div>
        </header>

        {/* Customer & Vehicle + Odometer Grid */}
        <section className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs border-b border-slate-300 pb-4">
          <div className="flex flex-col gap-1">
            <div className="font-bold uppercase text-slate-600">Customer</div>
            <div className="text-sm font-bold">{doc.customer.display_name}</div>
            {doc.customer.phone_e164 && (
              <div className="mono-code">{doc.customer.phone_e164}</div>
            )}
            {doc.customer.email && <div>{doc.customer.email}</div>}
            <div className="mt-1">
              <span className="font-semibold">Replaced Parts Return: </span>
              <span>
                {formatEnumDisplayLabel(
                  OLD_PARTS_PREF_LABELS,
                  doc.ro.old_parts_return_pref,
                )}
              </span>
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <div className="font-bold uppercase text-slate-600">Vehicle</div>
            <div className="text-sm font-bold">{vehicleYmm}</div>
            {doc.vehicle.vin && (
              <div className="mono-code">VIN: {doc.vehicle.vin}</div>
            )}
            {doc.vehicle.license_plate && (
              <div className="mono-code">
                Plate: {doc.vehicle.license_plate}{' '}
                {doc.vehicle.plate_state ?? ''}
              </div>
            )}
            <div className="tabular-nums">
              <span className="font-semibold">Odometer In: </span>
              {doc.ro.odometer_in !== null
                ? `${doc.ro.odometer_in.toLocaleString()} ${doc.vehicle.odometer_unit}`
                : '—'}{' '}
              · <span className="font-semibold">Out: </span>
              {doc.ro.odometer_out !== null
                ? `${doc.ro.odometer_out.toLocaleString()} ${doc.vehicle.odometer_unit}`
                : '—'}
            </div>
          </div>
        </section>

        {doc.ro.customer_concern && (
          <section className="text-xs bg-slate-50 border border-slate-200 rounded p-3">
            <span className="font-bold uppercase text-slate-700">Customer Concern: </span>
            <span>{doc.ro.customer_concern}</span>
          </section>
        )}

        {/* Teardown Disclosures if applicable */}
        {doc.ro.is_teardown && doc.ro.teardown_meta && (
          <section className="print-avoid-break text-xs border border-slate-400 rounded p-3 bg-amber-50/40">
            <div className="font-bold uppercase mb-1">
              Teardown Estimate Disclosure (16 CCR § 3353(c))
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 tabular-nums">
              <div>
                Teardown: {formatCents(doc.ro.teardown_meta.teardown_cost_cents)}
              </div>
              <div>
                Reassembly: {formatCents(doc.ro.teardown_meta.reassembly_cost_cents)}
              </div>
              <div>
                Destroyed Parts: {formatCents(doc.ro.teardown_meta.destroyed_parts_cents)}
              </div>
              <div>
                Max Reassembly: {doc.ro.teardown_meta.max_reassembly_hours}h
              </div>
            </div>
          </section>
        )}

        {/* Itemized Jobs & Line Items (Strictly Zero Internal Cost or GP%) */}
        <section className="flex flex-col gap-4">
          {doc.jobs.map((job) => (
            <div
              key={job.id}
              className="print-avoid-break border border-slate-300 rounded overflow-hidden"
            >
              <div className="bg-slate-100 px-3 py-2 border-b border-slate-300 flex items-center justify-between text-xs font-bold">
                <span>
                  {job.title}
                  {job.option_tier !== 'SINGLE'
                    ? ` (${formatEnumDisplayLabel(JOB_TIER_LABELS, job.option_tier)})`
                    : ''}
                </span>
                <span className="uppercase text-xs">
                  {formatEnumDisplayLabel(APPROVAL_STATUS_LABELS, job.approval_status)}
                </span>
              </div>
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-xs uppercase text-slate-600">
                    <th className="py-1.5 px-3">Type</th>
                    <th className="py-1.5 px-3">Description</th>
                    <th className="py-1.5 px-3 text-right">Qty / Hrs</th>
                    <th className="py-1.5 px-3 text-right">Unit Price</th>
                    <th className="py-1.5 px-3 text-center">Tax</th>
                    <th className="py-1.5 px-3 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {job.line_items.map((li) => {
                    const isLabor =
                      li.line_type === 'REPAIR_LABOR' ||
                      li.line_type === 'DIAGNOSTIC_LABOR';
                    return (
                      <tr key={li.id} className="border-b border-slate-200">
                        <td className="py-1.5 px-3 font-semibold text-xs">
                          {formatEnumDisplayLabel(LINE_TYPE_LABELS, li.line_type)}
                        </td>
                        <td className="py-1.5 px-3">
                          <div className="font-medium">{li.description}</div>
                          {li.sku && (
                            <span className="mono-code text-[10px] text-slate-500">
                              SKU: {li.sku}
                            </span>
                          )}
                        </td>
                        <td className="py-1.5 px-3 text-right tabular-nums">
                          {isLabor ? `${li.billed_hours.toFixed(2)}h` : li.qty}
                        </td>
                        <td className="py-1.5 px-3 text-right tabular-nums">
                          {formatCents(li.unit_price_cents)}
                        </td>
                        <td className="py-1.5 px-3 text-center mono-code">
                          {li.is_taxable ? 'T' : '-'}
                        </td>
                        <td className="py-1.5 px-3 text-right tabular-nums font-semibold">
                          {formatCents(li.line_subtotal_cents)}
                          {li.core_price_cents > 0 && (
                            <div className="text-[10px] text-slate-600">
                              +{formatCents(li.core_price_cents * li.qty)} core
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ))}
        </section>

        {/* Totals Summary */}
        <section className="print-avoid-break flex justify-end">
          <div className="w-full sm:w-80 border border-slate-300 rounded p-3 text-xs flex flex-col gap-1.5 tabular-nums">
            <div className="flex justify-between">
              <span>Parts Subtotal</span>
              <span>{formatCents(doc.totals.parts_subtotal_cents)}</span>
            </div>
            <div className="flex justify-between">
              <span>Labor Subtotal</span>
              <span>{formatCents(doc.totals.labor_subtotal_cents)}</span>
            </div>
            {doc.totals.sublet_subtotal_cents > 0 && (
              <div className="flex justify-between">
                <span>Sublets</span>
                <span>{formatCents(doc.totals.sublet_subtotal_cents)}</span>
              </div>
            )}
            {doc.totals.fees_subtotal_cents > 0 && (
              <div className="flex justify-between">
                <span>Fees &amp; Supplies</span>
                <span>{formatCents(doc.totals.fees_subtotal_cents)}</span>
              </div>
            )}
            {doc.totals.cores_subtotal_cents > 0 && (
              <div className="flex justify-between">
                <span>Core Deposits</span>
                <span>{formatCents(doc.totals.cores_subtotal_cents)}</span>
              </div>
            )}
            {doc.totals.discount_cents > 0 && (
              <div className="flex justify-between">
                <span>Discounts</span>
                <span>-{formatCents(doc.totals.discount_cents)}</span>
              </div>
            )}
            <div className="flex justify-between">
              <span>Sales Tax</span>
              <span>{formatCents(doc.totals.tax_cents)}</span>
            </div>
            <div className="flex justify-between border-t border-slate-900 pt-1.5 text-sm font-bold">
              <span>Grand Total</span>
              <span>{formatCents(doc.totals.grand_total_cents)}</span>
            </div>
            {doc.invoice && (
              <>
                <div className="flex justify-between">
                  <span>Amount Paid</span>
                  <span>{formatCents(doc.totals.amount_paid_cents)}</span>
                </div>
                <div className="flex justify-between font-bold">
                  <span>Balance Due</span>
                  <span>{formatCents(doc.totals.balance_due_cents)}</span>
                </div>
              </>
            )}
          </div>
        </section>

        {/* Authorization Audit Trail */}
        {doc.authorizations.length > 0 && (
          <section className="print-avoid-break border-t border-slate-300 pt-3 text-xs">
            <div className="font-bold uppercase text-slate-700 mb-1.5">
              Customer Authorization Log
            </div>
            <div className="flex flex-col gap-1">
              {doc.authorizations.map((a) => (
                <div key={a.id} className="flex flex-wrap justify-between gap-2">
                  <span>
                    Authorized by <strong>{a.authorizer_name}</strong> ({a.channel} ·{' '}
                    {a.authorizer_contact})
                  </span>
                  <span className="tabular-nums">
                    {formatCents(a.authorized_total_cents)} ·{' '}
                    {new Date(a.authorized_at).toLocaleString()}
                  </span>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Statutory Warranty & Signature Block */}
        <footer className="print-avoid-break border-t border-slate-300 pt-4 text-[11px] text-slate-700 flex flex-col gap-3">
          {doc.shop.warranty_terms_text && (
            <p>
              <strong>Warranty Terms: </strong>
              {doc.shop.warranty_terms_text}
            </p>
          )}
          {doc.shop.shop_supplies_disclosure_text && (
            <p>
              <strong>Shop Supplies Disclosure: </strong>
              {doc.shop.shop_supplies_disclosure_text}
            </p>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 pt-4">
            <div className="border-t border-slate-800 pt-1">
              Customer Signature
            </div>
            <div className="border-t border-slate-800 pt-1">
              Date &amp; Time
            </div>
          </div>
        </footer>
      </article>
    </div>
  );
}
