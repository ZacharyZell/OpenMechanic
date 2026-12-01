'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft, Printer } from 'lucide-react';
import { Badge, Button, Card } from '@/components/ui';
import {
  ApiError,
  kioskLoanersShuttleApi,
  resolveApiAssetUrl,
  type LoanerAgreementPrintContractDto,
} from '@/lib/api-client';
import {
  LOANER_AGREEMENT_STATUS_META,
  extractLoanerPrintContract,
  formatIsoShort,
  sanitizeSignatureSvgForRender,
} from '@/lib/loaner-format';
import { formatCentsBigInt } from '@/lib/payroll-format';

export default function LoanerAgreementPrintPage() {
  const params = useParams<{ id: string }>();
  const agreementId = typeof params?.id === 'string' ? params.id : '';

  const [contract, setContract] = useState<LoanerAgreementPrintContractDto | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!agreementId) return;
    setLoading(true);
    setErrorMsg(null);
    kioskLoanersShuttleApi
      .getPrintPayload(agreementId)
      .then((res) => {
        const parsed = extractLoanerPrintContract(res);
        if (!parsed || !parsed.agreement) {
          setErrorMsg('Printable loaner agreement payload not found.');
        } else {
          setContract(parsed);
        }
      })
      .catch((err) => {
        setErrorMsg(
          err instanceof ApiError
            ? err.message
            : 'Unable to load printable loaner agreement.',
        );
      })
      .finally(() => setLoading(false));
  }, [agreementId]);

  if (loading) {
    return (
      <div
        data-testid="z67-loaner-print"
        className="p-6 text-sm text-[var(--text-muted)]"
      >
        Loading printable loaner agreement...
      </div>
    );
  }

  if (!contract || !contract.agreement || errorMsg) {
    return (
      <Card density="compact" padding="lg" data-testid="z67-loaner-print">
        <p className="text-sm font-semibold text-[var(--urgent-fg)]">
          {errorMsg ?? 'Loaner agreement not found.'}
        </p>
        <div className="mt-3">
          <Link href="/counter/loaners?tab=fleet">
            <Button variant="secondary" size="md">
              ← Back to Loaner Fleet
            </Button>
          </Link>
        </div>
      </Card>
    );
  }

  const ag = contract.agreement;
  const shop = contract.shop;
  const vehicle = contract.vehicle;
  const customer = contract.customer;
  const ret = contract.return_summary;

  const shopLogoUrl = resolveApiAssetUrl(shop?.logo_url);
  const statusMeta = LOANER_AGREEMENT_STATUS_META[ag.status];
  const safeSig = sanitizeSignatureSvgForRender(ag.signature_svg);

  const customerDisplayName =
    customer?.name ||
    customer?.display_name ||
    [customer?.first_name, customer?.last_name].filter(Boolean).join(' ') ||
    ag.customer_name;
  const customerPhone = customer?.phone ?? customer?.phone_e164 ?? null;

  return (
    <div
      data-testid="z67-loaner-print"
      className="flex flex-col gap-4 max-w-4xl mx-auto w-full min-w-0"
    >
      {/* Screen-only Print Toolbar */}
      <div className="no-print print:hidden flex flex-wrap items-center justify-between gap-2">
        <Link href="/counter/loaners?tab=fleet">
          <Button
            type="button"
            variant="secondary"
            size="md"
            leftIcon={<ArrowLeft className="h-4 w-4" aria-hidden="true" />}
          >
            Back to Loaners &amp; Fleet
          </Button>
        </Link>
        <Button
          type="button"
          variant="primary"
          size="md"
          onClick={() => window.print()}
          leftIcon={<Printer className="h-4 w-4" aria-hidden="true" />}
          data-testid="loaner-print-action-btn"
        >
          Print Agreement
        </Button>
      </div>

      {/* Printable Contract Sheet */}
      <article className="print-paper rounded-lg border border-[var(--border-strong)] bg-white text-slate-900 p-5 sm:p-8 shadow-sm print:shadow-none print:border-none flex flex-col gap-5">
        {/* Header */}
        <header className="flex flex-wrap items-start justify-between gap-4 border-b-2 border-slate-900 pb-4">
          <div className="flex items-start gap-3">
            {shopLogoUrl && (
              <img
                src={shopLogoUrl}
                alt={`${shop?.name ?? 'Shop'} logo`}
                className="h-12 w-12 rounded object-contain border border-slate-300 bg-white shrink-0"
              />
            )}
            <div>
              <h1 className="text-xl font-extrabold text-slate-900">
                {shop?.name ?? 'Courtesy Loaner Agreement'}
              </h1>
              {shop?.address && (
                <p className="text-xs text-slate-600">{shop.address}</p>
              )}
              {shop?.phone && (
                <p className="text-xs text-slate-600">Phone: {shop.phone}</p>
              )}
            </div>
          </div>

          <div className="text-right tabular-nums">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Courtesy Loaner Vehicle Contract
            </div>
            <div className="mono-code text-lg font-extrabold text-slate-900">
              {ag.agreement_number}
            </div>
            <div className="mt-1 inline-block">
              <Badge variant={statusMeta.variant} size="sm">
                {statusMeta.label}
              </Badge>
            </div>
          </div>
        </header>

        {/* Customer & Vehicle Verification Grid */}
        <section className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
          <div className="rounded-md border border-slate-300 p-3 flex flex-col gap-1">
            <h2 className="font-bold uppercase tracking-wider text-slate-600 text-[11px]">
              Customer &amp; Driver Verification
            </h2>
            <div className="font-bold text-sm text-slate-900">
              {customerDisplayName}
            </div>
            {customerPhone && <div>Phone: {customerPhone}</div>}
            {customer?.email && <div>Email: {customer.email}</div>}
            <div>
              Driver&apos;s License: <strong>{ag.driver_license_number}</strong> (
              {ag.driver_license_state}) • Exp {ag.driver_license_expires_date}
            </div>
            <div>
              Insurance: <strong>{ag.customer_insurance_carrier}</strong> • Policy{' '}
              <strong>{ag.customer_insurance_policy_no}</strong> • Exp{' '}
              {ag.customer_insurance_expires_date}
            </div>
          </div>

          <div className="rounded-md border border-slate-300 p-3 flex flex-col gap-1">
            <h2 className="font-bold uppercase tracking-wider text-slate-600 text-[11px]">
              Courtesy Loaner Unit
            </h2>
            <div className="font-bold text-sm text-slate-900">
              {ag.unit_number} — {ag.vehicle_label}
            </div>
            {vehicle && (
              <>
                <div>
                  Plate: <strong>{vehicle.license_plate}</strong>
                  {vehicle.plate_state ? ` (${vehicle.plate_state})` : ''}
                  {vehicle.color ? ` • Color: ${vehicle.color}` : ''}
                </div>
                {vehicle.vin && (
                  <div className="mono-code">VIN: {vehicle.vin}</div>
                )}
              </>
            )}
            {ag.ro_number && <div>Linked Service RO: #{ag.ro_number}</div>}
            <div className="tabular-nums">
              Checked Out: {formatIsoShort(ag.checked_out_at)} • Due Back:{' '}
              {formatIsoShort(ag.due_back_at)}
              {ag.returned_at ? ` • Returned: ${formatIsoShort(ag.returned_at)}` : ''}
            </div>
          </div>
        </section>

        {/* Condition Out vs Return Metrics */}
        <section className="rounded-md border border-slate-300 overflow-x-auto">
          <table className="w-full text-xs text-left tabular-nums">
            <thead className="bg-slate-100 text-slate-700 border-b border-slate-300">
              <tr>
                <th className="py-2 px-3 font-bold">Inspection Metric</th>
                <th className="py-2 px-3 font-bold">At Check-Out</th>
                <th className="py-2 px-3 font-bold">At Check-In / Return</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              <tr>
                <td className="py-2 px-3 font-semibold">Odometer</td>
                <td className="py-2 px-3">{ag.odometer_out.toLocaleString()} mi</td>
                <td className="py-2 px-3">
                  {ag.odometer_in !== null
                    ? `${ag.odometer_in.toLocaleString()} mi`
                    : 'Pending Return'}
                </td>
              </tr>
              <tr>
                <td className="py-2 px-3 font-semibold">Fuel Level</td>
                <td className="py-2 px-3">{ag.fuel_out_pct}%</td>
                <td className="py-2 px-3">
                  {ag.fuel_in_pct !== null ? `${ag.fuel_in_pct}%` : 'Pending Return'}
                </td>
              </tr>
              <tr>
                <td className="py-2 px-3 font-semibold">Walkaround Notes</td>
                <td className="py-2 px-3">{ag.damage_notes_out ?? 'Clean'}</td>
                <td className="py-2 px-3">{ag.damage_notes_in ?? '—'}</td>
              </tr>
            </tbody>
          </table>
        </section>

        {/* Rate Schedule & Itemized Charges */}
        <section className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs tabular-nums">
          <div className="rounded-md border border-slate-300 p-3 flex flex-col gap-1">
            <h2 className="font-bold uppercase tracking-wider text-slate-600 text-[11px]">
              Rate &amp; Fee Terms
            </h2>
            <div className="flex justify-between">
              <span>Daily Courtesy Rate</span>
              <strong>{formatCentsBigInt(ag.daily_rate_cents)}/day</strong>
            </div>
            <div className="flex justify-between">
              <span>Included Mileage Allowance</span>
              <strong>{ag.included_miles_per_day} mi/day</strong>
            </div>
            <div className="flex justify-between">
              <span>Excess Mileage Rate</span>
              <strong>{formatCentsBigInt(ag.excess_mile_rate_cents)}/mi</strong>
            </div>
            <div className="flex justify-between">
              <span>Full-Tank Refuel Rate</span>
              <strong>{formatCentsBigInt(ag.fuel_full_tank_fee_cents)}</strong>
            </div>
            <div className="flex justify-between">
              <span>Late Return Fee</span>
              <strong>{formatCentsBigInt(ag.late_daily_fee_cents)}/day</strong>
            </div>
          </div>

          <div className="rounded-md border border-slate-300 p-3 flex flex-col gap-1">
            <h2 className="font-bold uppercase tracking-wider text-slate-600 text-[11px]">
              Itemized Charges
            </h2>
            <div className="flex justify-between">
              <span>Rental Base</span>
              <span>
                {formatCentsBigInt(ret?.rental_charge_cents ?? ag.rental_charge_cents)}
              </span>
            </div>
            <div className="flex justify-between">
              <span>Excess Mileage Fee</span>
              <span>
                {formatCentsBigInt(
                  ret?.excess_mileage_fee_cents ?? ag.excess_mileage_fee_cents,
                )}
              </span>
            </div>
            <div className="flex justify-between">
              <span>Fuel Deficit Fee</span>
              <span>
                {formatCentsBigInt(ret?.fuel_fee_cents ?? ag.fuel_fee_cents)}
              </span>
            </div>
            <div className="flex justify-between">
              <span>Late Return Fee</span>
              <span>
                {formatCentsBigInt(ret?.late_fee_cents ?? ag.late_fee_cents)}
              </span>
            </div>
            <div className="flex justify-between">
              <span>Damage / Cleaning Fee</span>
              <span>
                {formatCentsBigInt(ret?.damage_fee_cents ?? ag.damage_fee_cents)}
              </span>
            </div>
            <div className="flex justify-between border-t border-slate-300 pt-1.5 mt-1 text-sm font-extrabold">
              <span>Total Loaner Charges</span>
              <span>
                {formatCentsBigInt(ret?.total_charge_cents ?? ag.total_charge_cents)}
              </span>
            </div>
          </div>
        </section>

        {/* Customer Terms & Signature */}
        <footer className="border-t border-slate-300 pt-4 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div className="text-[11px] text-slate-600 max-w-lg">
            Driver certifies possessing a valid driver&apos;s license and primary
            automobile liability insurance covering operation of the courtesy
            vehicle above, and agrees to return the vehicle by the due-back time
            with the same fuel level.
            {shop?.warranty_terms_text ? ` ${shop.warranty_terms_text}` : ''}
          </div>
          <div className="flex flex-col items-start sm:items-end gap-1 shrink-0">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
              Customer Signature
            </span>
            <div
              data-testid="loaner-print-signature"
              className="rounded border border-slate-400 bg-white text-slate-900 p-2 w-56 h-20 overflow-hidden [&>svg]:w-full [&>svg]:h-full"
              dangerouslySetInnerHTML={{ __html: safeSig }}
            />
            {ag.signed_at && (
              <span className="text-[10px] text-slate-500">
                Signed {formatIsoShort(ag.signed_at)}
              </span>
            )}
          </div>
        </footer>
      </article>
    </div>
  );
}
