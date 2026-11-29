'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft, Printer, Receipt } from 'lucide-react';
import { Badge, Button, Card } from '@/components/ui';
import { ApiError, apiFetch, formatCents } from '@/lib/api-client';

interface ThermalReceiptDoc {
  documentType: 'ESTIMATE' | 'FINAL_INVOICE';
  generatedAt: string;
  shop: {
    name: string;
    phone: string | null;
    address: string | null;
    state_reg_label: string | null;
    state_reg_number: string | null;
    epa_number: string | null;
  };
  customer: {
    display_name: string;
    phone_e164: string | null;
  };
  vehicle: {
    year: number | null;
    make: string | null;
    model: string | null;
    vin: string | null;
    license_plate: string | null;
    odometer_unit: string;
  };
  ro: {
    id: string;
    ro_number: number;
    odometer_in: number | null;
    odometer_out: number | null;
  };
  jobs: Array<{
    id: string;
    title: string;
    line_items: Array<{
      id: string;
      line_type: string;
      description: string;
      qty: number;
      billed_hours: number;
      unit_price_cents: number;
      line_subtotal_cents: number;
    }>;
  }>;
  totals: {
    parts_subtotal_cents: number;
    labor_subtotal_cents: number;
    fees_subtotal_cents: number;
    discount_cents: number;
    tax_cents: number;
    grand_total_cents: number;
    amount_paid_cents: number;
    balance_due_cents: number;
  };
  invoice: {
    invoice_number: number;
    status: string;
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

function normalizeReceiptPayload(raw: Record<string, unknown>): ThermalReceiptDoc {
  const docKind =
    raw.document_type === 'FINAL_INVOICE' || raw.document_kind === 'INVOICE'
      ? 'FINAL_INVOICE'
      : 'ESTIMATE';
  const shop = (raw.shop ?? {}) as ThermalReceiptDoc['shop'];
  const customer = (raw.customer ?? {}) as ThermalReceiptDoc['customer'];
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
      vin: (vehRaw.vin as string | null) ?? null,
      license_plate: (vehRaw.license_plate as string | null) ?? null,
      odometer_unit: String(vehRaw.odometer_unit ?? 'MI'),
    },
    ro: {
      id: String(roRaw.id ?? ''),
      ro_number: Number(roRaw.ro_number ?? 0),
      odometer_in: (roRaw.odometer_in ?? vehRaw.odometer_in ?? null) as number | null,
      odometer_out: (roRaw.odometer_out ?? vehRaw.odometer_out ?? null) as number | null,
    },
    jobs: Array.isArray(raw.jobs) ? (raw.jobs as ThermalReceiptDoc['jobs']) : [],
    totals: {
      parts_subtotal_cents: Number(totRaw.parts_subtotal_cents ?? 0),
      labor_subtotal_cents: Number(totRaw.labor_subtotal_cents ?? 0),
      fees_subtotal_cents: Number(totRaw.fees_subtotal_cents ?? 0),
      discount_cents: Number(totRaw.discount_cents ?? 0),
      tax_cents: Number(totRaw.tax_cents ?? 0),
      grand_total_cents: Number(totRaw.grand_total_cents ?? 0),
      amount_paid_cents: Number(
        invRaw?.amount_paid_cents ?? totRaw.amount_paid_cents ?? 0,
      ),
      balance_due_cents: Number(
        invRaw?.balance_due_cents ??
          totRaw.balance_due_cents ??
          totRaw.grand_total_cents ??
          0,
      ),
    },
    invoice: invRaw
      ? {
          invoice_number: Number(invRaw.invoice_number ?? 0),
          status: String(invRaw.status ?? 'OPEN'),
        }
      : null,
    payments: Array.isArray(raw.payments)
      ? (raw.payments as ThermalReceiptDoc['payments'])
      : [],
  };
}

export default function RoThermalReceiptPage() {
  const params = useParams<{ id: string }>();
  const roId = params.id;
  const [doc, setDoc] = useState<ThermalReceiptDoc | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!roId) return;
    setLoading(true);
    setErrorMsg(null);
    apiFetch<Record<string, unknown>>(
      `/v1/repair-orders/${encodeURIComponent(roId)}/print-payload`,
    )
      .then((res) => setDoc(normalizeReceiptPayload(res)))
      .catch((err) =>
        setErrorMsg(
          err instanceof ApiError
            ? err.message
            : 'Unable to load 80mm thermal receipt.',
        ),
      )
      .finally(() => setLoading(false));
  }, [roId]);

  return (
    <div
      className="flex flex-col gap-4 max-w-2xl mx-auto"
      data-testid="z56-thermal-receipt-80mm"
    >
      <div className="no-print flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--border-subtle)]">
        <div className="flex items-center gap-2 min-w-0">
          <Link
            href={`/counter/ro/${roId}`}
            className="min-h-[36px] px-3 inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-alt)] text-xs font-semibold text-[var(--text-primary)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back to RO</span>
          </Link>
          <div className="min-w-0">
            <h1 className="text-base sm:text-lg font-bold text-[var(--text-primary)] flex items-center gap-2 truncate">
              <Receipt
                className="h-4 w-4 text-[var(--accent-primary)] shrink-0"
                aria-hidden="true"
              />
              <span>
                80mm Thermal POS Receipt
                {doc ? ` · RO #${doc.ro.ro_number}` : ''}
              </span>
            </h1>
            <p className="text-xs text-[var(--text-secondary)]">
              ESC/POS 80mm continuous-roll customer invoice &amp; tender receipt.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Badge variant="outline" size="sm" mono>
            @page om-receipt-80mm
          </Badge>
          <Button
            type="button"
            variant="primary"
            size="compact"
            disabled={!doc}
            onClick={() => window.print()}
            leftIcon={<Printer className="h-3.5 w-3.5" aria-hidden="true" />}
            data-testid="receipt-print-btn"
          >
            Print 80mm Receipt
          </Button>
        </div>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="no-print rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3.5 py-2 text-xs font-semibold"
        >
          {errorMsg}
        </div>
      )}

      {loading ? (
        <Card density="compact" padding="md">
          <div className="h-48 rounded bg-[var(--bg-surface-alt)] animate-pulse" />
        </Card>
      ) : doc ? (
        <div className="flex justify-center print:block">
          <div
            data-testid="receipt-preview-paper"
            className="thermal-receipt-80mm w-[302px] max-w-full bg-white text-slate-950 border border-slate-400 rounded p-3 shadow-sm font-mono text-[11px] leading-snug"
          >
            <div className="text-center border-b border-dashed border-slate-800 pb-2">
              <div className="text-sm font-black uppercase">{doc.shop.name}</div>
              {doc.shop.address && <div>{doc.shop.address}</div>}
              {doc.shop.phone && <div>{doc.shop.phone}</div>}
              {(doc.shop.state_reg_number || doc.shop.epa_number) && (
                <div className="text-[10px]">
                  {doc.shop.state_reg_number
                    ? `${doc.shop.state_reg_label ?? 'REG'} ${doc.shop.state_reg_number}`
                    : ''}
                  {doc.shop.state_reg_number && doc.shop.epa_number ? ' · ' : ''}
                  {doc.shop.epa_number ? `EPA ${doc.shop.epa_number}` : ''}
                </div>
              )}
            </div>

            <div className="py-2 border-b border-dashed border-slate-800 flex flex-col gap-0.5">
              <div className="flex justify-between font-bold">
                <span>
                  {doc.invoice ? `INV #${doc.invoice.invoice_number}` : doc.documentType}
                </span>
                <span>RO #{doc.ro.ro_number}</span>
              </div>
              <div className="text-[10px] text-slate-700">
                {new Date(doc.generatedAt).toLocaleString()}
              </div>
              <div className="mt-1 font-bold">{doc.customer.display_name}</div>
              {doc.customer.phone_e164 && <div>{doc.customer.phone_e164}</div>}
              <div>
                {[doc.vehicle.year, doc.vehicle.make, doc.vehicle.model]
                  .filter(Boolean)
                  .join(' ')}
              </div>
              {doc.vehicle.vin && (
                <div className="text-[10px] break-all">VIN: {doc.vehicle.vin}</div>
              )}
              <div className="flex justify-between text-[10px]">
                <span>
                  Odo In: {doc.ro.odometer_in?.toLocaleString() ?? '—'}
                </span>
                <span>
                  Out: {doc.ro.odometer_out?.toLocaleString() ?? '—'} {doc.vehicle.odometer_unit}
                </span>
              </div>
            </div>

            <div className="py-2 border-b border-dashed border-slate-800 flex flex-col gap-1.5">
              {doc.jobs.map((job) => (
                <div key={job.id} className="flex flex-col gap-0.5">
                  <div className="font-bold uppercase text-[10px]">{job.title}</div>
                  {job.line_items.map((item) => (
                    <div key={item.id} className="flex justify-between gap-2 pl-1">
                      <span className="flex-1 break-words">
                        {item.description} (
                        {item.line_type === 'LABOR'
                          ? `${item.billed_hours}h`
                          : `x${item.qty}`}
                        )
                      </span>
                      <span className="tabular-nums shrink-0 font-bold">
                        {formatCents(item.line_subtotal_cents)}
                      </span>
                    </div>
                  ))}
                </div>
              ))}
            </div>

            <div className="py-2 border-b border-dashed border-slate-800 flex flex-col gap-0.5">
              <div className="flex justify-between">
                <span>Parts</span>
                <span className="tabular-nums">
                  {formatCents(doc.totals.parts_subtotal_cents)}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Labor</span>
                <span className="tabular-nums">
                  {formatCents(doc.totals.labor_subtotal_cents)}
                </span>
              </div>
              {doc.totals.fees_subtotal_cents > 0 && (
                <div className="flex justify-between">
                  <span>Fees/Supplies</span>
                  <span className="tabular-nums">
                    {formatCents(doc.totals.fees_subtotal_cents)}
                  </span>
                </div>
              )}
              {doc.totals.discount_cents > 0 && (
                <div className="flex justify-between">
                  <span>Discounts</span>
                  <span className="tabular-nums">
                    -{formatCents(doc.totals.discount_cents)}
                  </span>
                </div>
              )}
              <div className="flex justify-between">
                <span>Sales Tax</span>
                <span className="tabular-nums">{formatCents(doc.totals.tax_cents)}</span>
              </div>
              <div className="flex justify-between font-black text-xs pt-1 border-t border-slate-400">
                <span>GRAND TOTAL</span>
                <span className="tabular-nums">
                  {formatCents(doc.totals.grand_total_cents)}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Paid</span>
                <span className="tabular-nums">
                  {formatCents(doc.totals.amount_paid_cents)}
                </span>
              </div>
              <div className="flex justify-between font-bold">
                <span>BALANCE DUE</span>
                <span className="tabular-nums">
                  {formatCents(doc.totals.balance_due_cents)}
                </span>
              </div>
            </div>

            {doc.payments.length > 0 && (
              <div className="py-2 border-b border-dashed border-slate-800 flex flex-col gap-0.5">
                <div className="font-bold uppercase text-[10px]">TENDERS</div>
                {doc.payments.map((p) => (
                  <div key={p.id} className="flex justify-between gap-2 text-[10px]">
                    <span>
                      {p.provider} {p.tender_type}
                      {p.card_last4 ? ` *${p.card_last4}` : ''}
                      {p.auth_code ? ` (${p.auth_code})` : ''}
                    </span>
                    <span className="tabular-nums font-bold">
                      {formatCents(p.amount_cents)}
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div className="pt-2 text-center text-[10px] text-slate-700">
              <div>Thank you for supporting independent auto repair!</div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
