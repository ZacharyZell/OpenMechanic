'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Calculator, CarFront, KeyRound, Navigation } from 'lucide-react';
import type { Customer } from '@openmechanic/contracts';
import { Badge, Button, Input, ModalSheet, Select } from '@/components/ui';
import { SignaturePad } from '@/components/portal/SignaturePad';
import {
  ApiError,
  type CreateLoanerAgreementBody,
  type CreateLoanerVehicleBody,
  type CreateShuttleRequestBody,
  type DispatchCard,
  type LoanerAgreementDto,
  type LoanerVehicleDto,
  type ReturnLoanerAgreementBody,
  type ShuttleDirection,
  type TeamMemberSummary,
} from '@/lib/api-client';
import {
  LOANER_COMPLIANCE_META,
  computeLoanerReturnPreview,
} from '@/lib/loaner-format';
import {
  formatCentsBigInt,
  formatCentsPlainInput,
  parseDollarsToCentsInt,
} from '@/lib/payroll-format';

function toLocalDateTimeInput(d: Date): string {
  const adjusted = new Date(d.getTime() - d.getTimezoneOffset() * 60_000);
  return adjusted.toISOString().slice(0, 16);
}

function toLocalDateInput(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function addDaysIsoDate(days: number): string {
  const d = new Date(Date.now() + days * 86_400_000);
  return toLocalDateInput(d);
}

// ----------------------------------------------------------------------------
// 1. Create Loaner Vehicle Modal
// ----------------------------------------------------------------------------

export function CreateLoanerVehicleModal({
  open,
  onClose,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  onSubmit: (body: CreateLoanerVehicleBody) => Promise<void>;
}) {
  const [unitNumber, setUnitNumber] = useState('');
  const [year, setYear] = useState('2024');
  const [make, setMake] = useState('');
  const [model, setModel] = useState('');
  const [color, setColor] = useState('');
  const [licensePlate, setLicensePlate] = useState('');
  const [plateState, setPlateState] = useState('CA');
  const [vin, setVin] = useState('');
  const [currentOdo, setCurrentOdo] = useState('0');
  const [fuelLevel, setFuelLevel] = useState('100');
  const [dailyRateDollars, setDailyRateDollars] = useState('0.00');
  const [includedMiles, setIncludedMiles] = useState('100');
  const [excessMileDollars, setExcessMileDollars] = useState('0.50');
  const [fuelFeeDollars, setFuelFeeDollars] = useState('80.00');
  const [lateFeeDollars, setLateFeeDollars] = useState('45.00');
  const [insurancePolicy, setInsurancePolicy] = useState('');
  const [insuranceExp, setInsuranceExp] = useState(() => addDaysIsoDate(180));
  const [registrationExp, setRegistrationExp] = useState(() => addDaysIsoDate(240));
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
  }, [open]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    const yr = Number.parseInt(year, 10);
    const odo = Number.parseInt(currentOdo, 10);
    const fuel = Number.parseInt(fuelLevel, 10);
    const inclMiles = Number.parseInt(includedMiles, 10);
    const dailyCents = parseDollarsToCentsInt(dailyRateDollars, false);
    const excessCents = parseDollarsToCentsInt(excessMileDollars, false);
    const fuelFeeCents = parseDollarsToCentsInt(fuelFeeDollars, false);
    const lateCents = parseDollarsToCentsInt(lateFeeDollars, false);

    if (!unitNumber.trim() || !make.trim() || !model.trim() || !licensePlate.trim()) {
      setErrorMsg('Unit #, Make, Model, and License Plate are required.');
      return;
    }
    if (Number.isNaN(yr) || yr < 1990 || yr > 2100) {
      setErrorMsg('Enter a valid year between 1990 and 2100.');
      return;
    }
    if (
      Number.isNaN(odo) ||
      odo < 0 ||
      Number.isNaN(fuel) ||
      fuel < 0 ||
      fuel > 100 ||
      Number.isNaN(inclMiles) ||
      inclMiles < 0 ||
      dailyCents === null ||
      excessCents === null ||
      fuelFeeCents === null ||
      lateCents === null
    ) {
      setErrorMsg('Verify numeric odometer, fuel %, and rate inputs.');
      return;
    }
    const cleanVin = vin.trim().toUpperCase();
    if (cleanVin && !/^[A-HJ-NPR-Z0-9]{17}$/.test(cleanVin)) {
      setErrorMsg('VIN must be 17 valid characters or empty.');
      return;
    }

    setSaving(true);
    setErrorMsg(null);
    try {
      await onSubmit({
        unit_number: unitNumber.trim().toUpperCase(),
        year: yr,
        make: make.trim(),
        model: model.trim(),
        color: color.trim() || null,
        vin: cleanVin || null,
        license_plate: licensePlate.trim().toUpperCase(),
        plate_state: plateState.trim().toUpperCase() || null,
        current_odometer: odo,
        fuel_level_pct: fuel,
        daily_rate_cents: dailyCents,
        included_miles_per_day: inclMiles,
        excess_mile_rate_cents: excessCents,
        fuel_full_tank_fee_cents: fuelFeeCents,
        late_daily_fee_cents: lateCents,
        insurance_policy_number: insurancePolicy.trim() || null,
        insurance_expires_date: insuranceExp,
        registration_expires_date: registrationExp,
        notes: notes.trim() || null,
      });
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Unable to add loaner vehicle.',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title="Add Courtesy Loaner Vehicle"
      description="Track unit odometer, fuel tank baseline, rate schedule, and insurance/registration compliance."
      size="lg"
      testId="create-loaner-vehicle-modal"
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" size="md" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="create-loaner-vehicle-form"
            variant="primary"
            size="md"
            loading={saving}
            data-testid="save-loaner-vehicle-btn"
          >
            Save Loaner Unit
          </Button>
        </div>
      }
    >
      <form
        id="create-loaner-vehicle-form"
        onSubmit={handleSave}
        className="flex flex-col gap-3"
      >
        {errorMsg && (
          <div
            role="alert"
            className="rounded-lg border border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold"
          >
            {errorMsg}
          </div>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Input
            label="Unit # *"
            required
            value={unitNumber}
            onChange={(e) => setUnitNumber(e.target.value)}
            placeholder="LNR-03"
            data-testid="loaner-vehicle-unit-input"
          />
          <Input
            label="License Plate *"
            required
            value={licensePlate}
            onChange={(e) => setLicensePlate(e.target.value.toUpperCase())}
            placeholder="9LNR303"
            data-testid="loaner-vehicle-plate-input"
          />
          <Input
            label="Plate State"
            maxLength={8}
            value={plateState}
            onChange={(e) => setPlateState(e.target.value.toUpperCase())}
            placeholder="CA"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <Input
            label="Year *"
            required
            inputMode="numeric"
            value={year}
            onChange={(e) => setYear(e.target.value)}
          />
          <Input
            label="Make *"
            required
            value={make}
            onChange={(e) => setMake(e.target.value)}
            placeholder="Toyota"
            data-testid="loaner-vehicle-make-input"
          />
          <Input
            label="Model *"
            required
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder="Camry"
            data-testid="loaner-vehicle-model-input"
          />
          <Input
            label="Color"
            value={color}
            onChange={(e) => setColor(e.target.value)}
            placeholder="Silver"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Input
            label="Current Odometer"
            inputMode="numeric"
            value={currentOdo}
            onChange={(e) => setCurrentOdo(e.target.value)}
          />
          <Input
            label="Fuel Level (%)"
            inputMode="numeric"
            value={fuelLevel}
            onChange={(e) => setFuelLevel(e.target.value)}
          />
          <Input
            label="VIN (Optional)"
            mono
            maxLength={17}
            value={vin}
            onChange={(e) => setVin(e.target.value.toUpperCase())}
          />
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 tabular-nums">
          <Input
            label="Daily Rate ($)"
            inputMode="decimal"
            value={dailyRateDollars}
            onChange={(e) => setDailyRateDollars(e.target.value)}
          />
          <Input
            label="Incl. Mi/Day"
            inputMode="numeric"
            value={includedMiles}
            onChange={(e) => setIncludedMiles(e.target.value)}
          />
          <Input
            label="Excess $/Mi"
            inputMode="decimal"
            value={excessMileDollars}
            onChange={(e) => setExcessMileDollars(e.target.value)}
          />
          <Input
            label="Full Fuel Fee ($)"
            inputMode="decimal"
            value={fuelFeeDollars}
            onChange={(e) => setFuelFeeDollars(e.target.value)}
          />
          <Input
            label="Late $/Day"
            inputMode="decimal"
            value={lateFeeDollars}
            onChange={(e) => setLateFeeDollars(e.target.value)}
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Input
            label="Insurance Policy #"
            value={insurancePolicy}
            onChange={(e) => setInsurancePolicy(e.target.value)}
            placeholder="GM-FLEET-303"
          />
          <Input
            label="Insurance Expires *"
            type="date"
            required
            value={insuranceExp}
            onChange={(e) => setInsuranceExp(e.target.value)}
          />
          <Input
            label="Registration Expires *"
            type="date"
            required
            value={registrationExp}
            onChange={(e) => setRegistrationExp(e.target.value)}
          />
        </div>

        <Input
          label="Notes"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Clean interior, spare key at counter"
        />
      </form>
    </ModalSheet>
  );
}

// ----------------------------------------------------------------------------
// 2. Check Out Loaner Agreement Modal
// ----------------------------------------------------------------------------

export function CheckoutLoanerModal({
  open,
  onClose,
  vehicles,
  initialVehicleId,
  customers,
  ros,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  vehicles: LoanerVehicleDto[];
  initialVehicleId?: string | null;
  customers: Customer[];
  ros: DispatchCard[];
  onSubmit: (body: CreateLoanerAgreementBody) => Promise<void>;
}) {
  const eligibleVehicles = useMemo(
    () =>
      vehicles.filter(
        (v) => v.status === 'AVAILABLE' && v.compliance_status !== 'EXPIRED',
      ),
    [vehicles],
  );

  const [vehicleId, setVehicleId] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [roId, setRoId] = useState('');
  const [dlNumber, setDlNumber] = useState('');
  const [dlState, setDlState] = useState('CA');
  const [dlExpires, setDlExpires] = useState(() => addDaysIsoDate(365));
  const [insCarrier, setInsCarrier] = useState('');
  const [insPolicyNo, setInsPolicyNo] = useState('');
  const [insExpires, setInsExpires] = useState(() => addDaysIsoDate(180));
  const [dueBackLocal, setDueBackLocal] = useState(() =>
    toLocalDateTimeInput(new Date(Date.now() + 86_400_000)),
  );
  const [odometerOut, setOdometerOut] = useState('');
  const [fuelOutPct, setFuelOutPct] = useState('100');
  const [damageNotesOut, setDamageNotesOut] = useState('');
  const [signatureSvg, setSignatureSvg] = useState<string | null>(null);
  const [padResetKey, setPadResetKey] = useState(0);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const selectedVehicle = useMemo(
    () => vehicles.find((v) => v.id === vehicleId) ?? null,
    [vehicles, vehicleId],
  );

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    const chosen =
      (initialVehicleId
        ? eligibleVehicles.find((v) => v.id === initialVehicleId)
        : null) ?? eligibleVehicles[0];
    setVehicleId(chosen?.id ?? '');
    setOdometerOut(chosen ? String(chosen.current_odometer) : '');
    setFuelOutPct(chosen ? String(chosen.fuel_level_pct) : '100');
    setCustomerId((prev) => prev || customers[0]?.id || '');
    setSignatureSvg(null);
    setPadResetKey((k) => k + 1);
  }, [open, initialVehicleId, eligibleVehicles, customers]);

  function handleVehicleChange(nextId: string) {
    setVehicleId(nextId);
    const v = vehicles.find((row) => row.id === nextId);
    if (v) {
      setOdometerOut(String(v.current_odometer));
      setFuelOutPct(String(v.fuel_level_pct));
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!vehicleId || !customerId) {
      setErrorMsg('Select an eligible loaner unit and customer.');
      return;
    }
    if (
      dlNumber.trim().length < 3 ||
      dlState.trim().length < 2 ||
      !insCarrier.trim() ||
      !insPolicyNo.trim()
    ) {
      setErrorMsg('Driver license and insurance carrier/policy are required.');
      return;
    }
    const odo = Number.parseInt(odometerOut, 10);
    const fuel = Number.parseInt(fuelOutPct, 10);
    if (Number.isNaN(odo) || odo < 0 || Number.isNaN(fuel) || fuel < 0 || fuel > 100) {
      setErrorMsg('Enter valid Odometer Out and Fuel Out (0–100%).');
      return;
    }
    const dueMs = Date.parse(dueBackLocal);
    if (Number.isNaN(dueMs)) {
      setErrorMsg('Enter a valid Due Back date/time.');
      return;
    }

    setSaving(true);
    setErrorMsg(null);
    try {
      await onSubmit({
        loaner_vehicle_id: vehicleId,
        ro_id: roId || null,
        customer_id: customerId,
        driver_license_number: dlNumber.trim(),
        driver_license_state: dlState.trim().toUpperCase(),
        driver_license_expires_date: dlExpires,
        customer_insurance_carrier: insCarrier.trim(),
        customer_insurance_policy_no: insPolicyNo.trim(),
        customer_insurance_expires_date: insExpires,
        due_back_at: new Date(dueMs).toISOString(),
        odometer_out: odo,
        fuel_out_pct: fuel,
        damage_notes_out: damageNotesOut.trim() || null,
        signature_svg: signatureSvg,
        notes: null,
      });
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Unable to check out loaner.',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title="Check Out Courtesy Loaner"
      description="Verify active driver credentials, capture initial odometer & fuel level, and record customer signature."
      size="lg"
      testId="checkout-loaner-modal"
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" size="md" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="checkout-loaner-form"
            variant="primary"
            size="md"
            loading={saving}
            disabled={eligibleVehicles.length === 0}
            data-testid="confirm-checkout-loaner-btn"
          >
            Issue Loaner Agreement
          </Button>
        </div>
      }
    >
      <form
        id="checkout-loaner-form"
        onSubmit={handleSave}
        className="flex flex-col gap-3"
      >
        {errorMsg && (
          <div
            role="alert"
            className="rounded-lg border border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold"
          >
            {errorMsg}
          </div>
        )}

        {eligibleVehicles.length === 0 ? (
          <div className="rounded-lg border border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)] p-3 text-xs font-semibold">
            No loaner vehicles are currently AVAILABLE with valid insurance/registration.
          </div>
        ) : null}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Select
            label="Loaner Vehicle *"
            value={vehicleId}
            onChange={(e) => handleVehicleChange(e.target.value)}
            data-testid="checkout-loaner-vehicle-select"
          >
            {eligibleVehicles.map((v) => (
              <option key={v.id} value={v.id}>
                {v.unit_number} — {v.year} {v.make} {v.model} ({v.license_plate})
              </option>
            ))}
          </Select>

          <Select
            label="Customer *"
            value={customerId}
            onChange={(e) => setCustomerId(e.target.value)}
            data-testid="checkout-loaner-customer-select"
          >
            {customers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.company_name
                  ? `${c.company_name} (${c.first_name} ${c.last_name})`
                  : `${c.first_name} ${c.last_name}`}
              </option>
            ))}
          </Select>
        </div>

        {selectedVehicle && (
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-alt)] px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
            <span className="font-medium text-[var(--text-primary)]">
              Rate: {formatCentsBigInt(selectedVehicle.daily_rate_cents)}/day •{' '}
              {selectedVehicle.included_miles_per_day} mi/day incl. •{' '}
              {formatCentsBigInt(selectedVehicle.excess_mile_rate_cents)}/excess mi •{' '}
              {formatCentsBigInt(selectedVehicle.fuel_full_tank_fee_cents)} full-tank fuel
            </span>
            <Badge
              variant={LOANER_COMPLIANCE_META[selectedVehicle.compliance_status].variant}
              size="sm"
            >
              {LOANER_COMPLIANCE_META[selectedVehicle.compliance_status].label}
            </Badge>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Select
            label="Linked Repair Order (Optional)"
            value={roId}
            onChange={(e) => setRoId(e.target.value)}
            data-testid="checkout-loaner-ro-select"
          >
            <option value="">No linked RO</option>
            {ros.map((ro) => (
              <option key={ro.id} value={ro.id}>
                RO #{ro.ro_number} — {ro.customer_name} ({ro.vehicle_label})
              </option>
            ))}
          </Select>

          <Input
            label="Due Back Date/Time *"
            type="datetime-local"
            required
            value={dueBackLocal}
            onChange={(e) => setDueBackLocal(e.target.value)}
            data-testid="checkout-loaner-due-back"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Input
            label="Driver License # *"
            required
            value={dlNumber}
            onChange={(e) => setDlNumber(e.target.value)}
            placeholder="D8821044"
            data-testid="checkout-loaner-dl-number"
          />
          <Input
            label="DL State *"
            required
            maxLength={16}
            value={dlState}
            onChange={(e) => setDlState(e.target.value.toUpperCase())}
            placeholder="CA"
          />
          <Input
            label="DL Expires *"
            type="date"
            required
            value={dlExpires}
            onChange={(e) => setDlExpires(e.target.value)}
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Input
            label="Insurance Carrier *"
            required
            value={insCarrier}
            onChange={(e) => setInsCarrier(e.target.value)}
            placeholder="Geico"
            data-testid="checkout-loaner-ins-carrier"
          />
          <Input
            label="Insurance Policy # *"
            required
            value={insPolicyNo}
            onChange={(e) => setInsPolicyNo(e.target.value)}
            placeholder="GCO-449102"
            data-testid="checkout-loaner-ins-policy"
          />
          <Input
            label="Insurance Expires *"
            type="date"
            required
            value={insExpires}
            onChange={(e) => setInsExpires(e.target.value)}
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 tabular-nums">
          <Input
            label="Odometer Out *"
            inputMode="numeric"
            required
            value={odometerOut}
            onChange={(e) => setOdometerOut(e.target.value)}
            data-testid="checkout-loaner-odo-out"
          />
          <Input
            label="Fuel Out (%) *"
            inputMode="numeric"
            required
            value={fuelOutPct}
            onChange={(e) => setFuelOutPct(e.target.value)}
            data-testid="checkout-loaner-fuel-out"
          />
          <Input
            label="Walkaround Notes Out"
            value={damageNotesOut}
            onChange={(e) => setDamageNotesOut(e.target.value)}
            placeholder="Clean exterior"
          />
        </div>

        <SignaturePad
          key={padResetKey}
          onChange={setSignatureSvg}
          disabled={saving}
        />
      </form>
    </ModalSheet>
  );
}

// ----------------------------------------------------------------------------
// 3. Return Loaner & Live Fee Calculator Modal
// ----------------------------------------------------------------------------

export function ReturnLoanerModal({
  agreement,
  onClose,
  onSubmit,
}: {
  agreement: LoanerAgreementDto | null;
  onClose: () => void;
  onSubmit: (agreementId: string, body: ReturnLoanerAgreementBody) => Promise<void>;
}) {
  const [odometerIn, setOdometerIn] = useState('');
  const [fuelInPct, setFuelInPct] = useState('100');
  const [returnedAtLocal, setReturnedAtLocal] = useState(() =>
    toLocalDateTimeInput(new Date()),
  );
  const [damageFeeDollars, setDamageFeeDollars] = useState('0.00');
  const [damageNotesIn, setDamageNotesIn] = useState('');
  const [markMaintenance, setMarkMaintenance] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!agreement) return;
    setErrorMsg(null);
    setOdometerIn(String(agreement.odometer_out + 45));
    setFuelInPct(String(agreement.fuel_out_pct));
    setReturnedAtLocal(toLocalDateTimeInput(new Date()));
    setDamageFeeDollars(formatCentsPlainInput(0));
    setDamageNotesIn('');
    setMarkMaintenance(false);
  }, [agreement]);

  const preview = useMemo(() => {
    if (!agreement) return null;
    const odoInNum = Number.parseInt(odometerIn || '0', 10);
    const fuelInNum = Number.parseInt(fuelInPct || '0', 10);
    const dmgCents = parseDollarsToCentsInt(damageFeeDollars, false) ?? 0;
    const retIso = Number.isNaN(Date.parse(returnedAtLocal))
      ? new Date().toISOString()
      : new Date(Date.parse(returnedAtLocal)).toISOString();

    return computeLoanerReturnPreview({
      checkedOutAt: agreement.checked_out_at,
      dueBackAt: agreement.due_back_at,
      returnedAt: retIso,
      odometerOut: agreement.odometer_out,
      odometerIn: Number.isNaN(odoInNum) ? -1 : odoInNum,
      fuelOutPct: agreement.fuel_out_pct,
      fuelInPct: Number.isNaN(fuelInNum) ? 0 : fuelInNum,
      dailyRateCents: agreement.daily_rate_cents,
      includedMilesPerDay: agreement.included_miles_per_day,
      excessMileRateCents: agreement.excess_mile_rate_cents,
      fuelFullTankFeeCents: agreement.fuel_full_tank_fee_cents,
      lateDailyFeeCents: agreement.late_daily_fee_cents,
      damageFeeCents: dmgCents,
    });
  }, [agreement, odometerIn, fuelInPct, returnedAtLocal, damageFeeDollars]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!agreement || !preview) return;
    if (!preview.valid) {
      setErrorMsg(preview.validationError ?? 'Invalid odometer return reading.');
      return;
    }
    const fuelNum = Number.parseInt(fuelInPct, 10);
    if (Number.isNaN(fuelNum) || fuelNum < 0 || fuelNum > 100) {
      setErrorMsg('Fuel In (%) must be between 0 and 100.');
      return;
    }
    const dmgCents = parseDollarsToCentsInt(damageFeeDollars, false);
    if (dmgCents === null) {
      setErrorMsg('Enter a valid non-negative damage fee amount.');
      return;
    }

    setSaving(true);
    setErrorMsg(null);
    try {
      const retMs = Date.parse(returnedAtLocal);
      await onSubmit(agreement.id, {
        odometer_in: Number.parseInt(odometerIn, 10),
        fuel_in_pct: fuelNum,
        returned_at: Number.isNaN(retMs)
          ? undefined
          : new Date(retMs).toISOString(),
        damage_fee_cents: dmgCents,
        damage_notes_in: damageNotesIn.trim() || null,
        mark_maintenance: markMaintenance,
        notes: null,
      });
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Unable to complete loaner return.',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalSheet
      open={Boolean(agreement)}
      onClose={onClose}
      title={
        agreement
          ? `Return Loaner ${agreement.unit_number} (${agreement.agreement_number})`
          : 'Return Loaner'
      }
      description={
        agreement
          ? `Out: ${agreement.odometer_out.toLocaleString()} mi • Fuel ${agreement.fuel_out_pct}% • Customer: ${agreement.customer_name}`
          : undefined
      }
      size="lg"
      testId="return-loaner-modal"
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" size="md" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="return-loaner-form"
            variant="primary"
            size="md"
            loading={saving}
            disabled={!preview?.valid}
            data-testid="confirm-return-loaner-btn"
          >
            Complete Check-In
          </Button>
        </div>
      }
    >
      {agreement && (
        <form
          id="return-loaner-form"
          onSubmit={handleSave}
          className="flex flex-col gap-3"
        >
          {errorMsg && (
            <div
              role="alert"
              className="rounded-lg border border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold"
            >
              {errorMsg}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 tabular-nums">
            <Input
              label="Odometer In *"
              required
              inputMode="numeric"
              value={odometerIn}
              onChange={(e) => setOdometerIn(e.target.value)}
              data-testid="return-loaner-odo-in"
            />
            <Input
              label="Fuel In (%) *"
              required
              inputMode="numeric"
              value={fuelInPct}
              onChange={(e) => setFuelInPct(e.target.value)}
              data-testid="return-loaner-fuel-in"
            />
            <Input
              label="Damage Fee ($)"
              inputMode="decimal"
              value={damageFeeDollars}
              onChange={(e) => setDamageFeeDollars(e.target.value)}
              data-testid="return-loaner-damage-fee"
            />
            <Input
              label="Return Time"
              type="datetime-local"
              value={returnedAtLocal}
              onChange={(e) => setReturnedAtLocal(e.target.value)}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
            <Input
              label="Return Walkaround Notes"
              value={damageNotesIn}
              onChange={(e) => setDamageNotesIn(e.target.value)}
              placeholder="Returned clean, no new exterior damage"
            />
            <label className="min-h-[40px] flex items-center gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)] cursor-pointer">
              <input
                type="checkbox"
                checked={markMaintenance}
                onChange={(e) => setMarkMaintenance(e.target.checked)}
                className="h-4 w-4 accent-[var(--accent-solid)]"
              />
              <span>Send vehicle to MAINTENANCE instead of AVAILABLE</span>
            </label>
          </div>

          {preview && (
            <div
              data-testid="z67-loaner-return-preview"
              className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] p-3.5 flex flex-col gap-2.5 tabular-nums"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--accent-primary)]">
                  <Calculator className="h-4 w-4" aria-hidden="true" />
                  Live Return Charge Breakdown (BigInt)
                </span>
                <span className="text-xs font-semibold text-[var(--text-secondary)]">
                  {preview.daysOut} day(s) out • {preview.milesDriven.toLocaleString()} mi driven (
                  {preview.includedMiles.toLocaleString()} incl., {preview.excessMiles.toLocaleString()} excess) • Fuel deficit {preview.fuelDeficitPct}%
                </span>
              </div>

              {!preview.valid && preview.validationError ? (
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--urgent-fg)]">
                  <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{preview.validationError}</span>
                </div>
              ) : (
                <dl className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                  <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                    <dt className="text-[var(--text-muted)]">Rental Base</dt>
                    <dd className="font-bold text-[var(--text-primary)] mt-0.5">
                      {formatCentsBigInt(preview.rentalChargeCents)}
                    </dd>
                  </div>
                  <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                    <dt className="text-[var(--text-muted)]">
                      Excess Mileage ({preview.excessMiles} mi)
                    </dt>
                    <dd className="font-bold text-[var(--text-primary)] mt-0.5">
                      {formatCentsBigInt(preview.excessMileageFeeCents)}
                    </dd>
                  </div>
                  <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                    <dt className="text-[var(--text-muted)]">
                      Fuel Deficit ({preview.fuelDeficitPct}%)
                    </dt>
                    <dd className="font-bold text-[var(--text-primary)] mt-0.5">
                      {formatCentsBigInt(preview.fuelFeeCents)}
                    </dd>
                  </div>
                  <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                    <dt className="text-[var(--text-muted)]">
                      Late Fee ({preview.lateDays}d)
                    </dt>
                    <dd className="font-bold text-[var(--text-primary)] mt-0.5">
                      {formatCentsBigInt(preview.lateFeeCents)}
                    </dd>
                  </div>
                  <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                    <dt className="text-[var(--text-muted)]">Damage Fee</dt>
                    <dd className="font-bold text-[var(--text-primary)] mt-0.5">
                      {formatCentsBigInt(preview.damageFeeCents)}
                    </dd>
                  </div>
                  <div className="rounded-md border-2 border-[var(--accent-primary)] bg-[var(--bg-surface-alt)] p-2">
                    <dt className="font-semibold text-[var(--accent-primary)]">
                      Total Return Charges
                    </dt>
                    <dd
                      data-testid="loaner-return-total-cents"
                      className="text-sm font-extrabold text-[var(--text-primary)] mt-0.5"
                    >
                      {formatCentsBigInt(preview.totalChargeCents)}
                    </dd>
                  </div>
                </dl>
              )}
            </div>
          )}
        </form>
      )}
    </ModalSheet>
  );
}

// ----------------------------------------------------------------------------
// 4. Create Shuttle Dispatch Request Modal
// ----------------------------------------------------------------------------

export function CreateShuttleModal({
  open,
  onClose,
  ros,
  team,
  defaultPickupAddress,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  ros: DispatchCard[];
  team: TeamMemberSummary[];
  defaultPickupAddress: string;
  onSubmit: (body: CreateShuttleRequestBody) => Promise<void>;
}) {
  const [direction, setDirection] = useState<ShuttleDirection>('DROP_OFF');
  const [passengerName, setPassengerName] = useState('');
  const [passengerPhone, setPassengerPhone] = useState('');
  const [pickupAddress, setPickupAddress] = useState('');
  const [dropoffAddress, setDropoffAddress] = useState('');
  const [windowStartLocal, setWindowStartLocal] = useState(() =>
    toLocalDateTimeInput(new Date(Date.now() + 30 * 60_000)),
  );
  const [windowEndLocal, setWindowEndLocal] = useState(() =>
    toLocalDateTimeInput(new Date(Date.now() + 60 * 60_000)),
  );
  const [passengerCount, setPassengerCount] = useState('1');
  const [needsChildSeat, setNeedsChildSeat] = useState(false);
  const [roId, setRoId] = useState('');
  const [driverId, setDriverId] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    if (!pickupAddress && defaultPickupAddress) {
      setPickupAddress(defaultPickupAddress);
    }
  }, [open, defaultPickupAddress, pickupAddress]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!passengerName.trim() || passengerPhone.trim().length < 7) {
      setErrorMsg('Passenger name and valid phone are required.');
      return;
    }
    if (pickupAddress.trim().length < 3 || dropoffAddress.trim().length < 3) {
      setErrorMsg('Enter both pickup and drop-off addresses.');
      return;
    }
    const startMs = Date.parse(windowStartLocal);
    const endMs = Date.parse(windowEndLocal);
    if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs < startMs) {
      setErrorMsg('Scheduled window end must be on or after start.');
      return;
    }
    const count = Number.parseInt(passengerCount, 10);
    if (Number.isNaN(count) || count < 1 || count > 8) {
      setErrorMsg('Passenger count must be between 1 and 8.');
      return;
    }

    setSaving(true);
    setErrorMsg(null);
    try {
      await onSubmit({
        ro_id: roId || null,
        customer_id: null,
        passenger_name: passengerName.trim(),
        passenger_phone: passengerPhone.trim(),
        direction,
        pickup_address: pickupAddress.trim(),
        dropoff_address: dropoffAddress.trim(),
        scheduled_window_start: new Date(startMs).toISOString(),
        scheduled_window_end: new Date(endMs).toISOString(),
        passenger_count: count,
        needs_child_seat: needsChildSeat,
        assigned_driver_user_id: driverId || null,
        notes: notes.trim() || null,
      });
      setPassengerName('');
      setPassengerPhone('');
      setDropoffAddress('');
      setNotes('');
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Unable to create shuttle request.',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title="New Courtesy Shuttle Ride"
      description="Schedule a customer drop-off, pick-up, or round-trip shuttle ride and optionally assign a driver."
      size="lg"
      testId="create-shuttle-modal"
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" size="md" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="create-shuttle-form"
            variant="primary"
            size="md"
            loading={saving}
            data-testid="save-shuttle-request-btn"
          >
            Dispatch Shuttle Request
          </Button>
        </div>
      }
    >
      <form
        id="create-shuttle-form"
        onSubmit={handleSave}
        className="flex flex-col gap-3"
      >
        {errorMsg && (
          <div
            role="alert"
            className="rounded-lg border border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold"
          >
            {errorMsg}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Select
            label="Direction *"
            value={direction}
            onChange={(e) => setDirection(e.target.value as ShuttleDirection)}
            data-testid="shuttle-direction-select"
          >
            <option value="DROP_OFF">Drop-Off</option>
            <option value="PICK_UP">Pick-Up</option>
            <option value="ROUND_TRIP">Round Trip</option>
          </Select>
          <Input
            label="Passenger Name *"
            required
            value={passengerName}
            onChange={(e) => setPassengerName(e.target.value)}
            placeholder="Alex Rivera"
            data-testid="shuttle-passenger-name"
          />
          <Input
            label="Passenger Phone *"
            required
            value={passengerPhone}
            onChange={(e) => setPassengerPhone(e.target.value)}
            placeholder="+14155550177"
            data-testid="shuttle-passenger-phone"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input
            label="Pickup Address *"
            required
            value={pickupAddress}
            onChange={(e) => setPickupAddress(e.target.value)}
            placeholder="412 Bel Marin Keys Blvd, Novato, CA"
            data-testid="shuttle-pickup-address"
          />
          <Input
            label="Drop-Off Address *"
            required
            value={dropoffAddress}
            onChange={(e) => setDropoffAddress(e.target.value)}
            placeholder="1450 Grant Ave, Novato, CA"
            data-testid="shuttle-dropoff-address"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Input
            label="Window Start *"
            type="datetime-local"
            required
            value={windowStartLocal}
            onChange={(e) => setWindowStartLocal(e.target.value)}
          />
          <Input
            label="Window End *"
            type="datetime-local"
            required
            value={windowEndLocal}
            onChange={(e) => setWindowEndLocal(e.target.value)}
          />
          <Input
            label="Passengers (1–8)"
            inputMode="numeric"
            value={passengerCount}
            onChange={(e) => setPassengerCount(e.target.value)}
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
          <Select
            label="Linked Repair Order"
            value={roId}
            onChange={(e) => setRoId(e.target.value)}
          >
            <option value="">None</option>
            {ros.map((ro) => (
              <option key={ro.id} value={ro.id}>
                RO #{ro.ro_number} — {ro.customer_name}
              </option>
            ))}
          </Select>
          <Select
            label="Assign Driver (Optional)"
            value={driverId}
            onChange={(e) => setDriverId(e.target.value)}
            data-testid="shuttle-driver-select"
          >
            <option value="">Unassigned (Queue)</option>
            {team
              .filter((m) => m.is_active)
              .map((m) => (
                <option key={m.id} value={m.id}>
                  {m.full_name} ({m.role_code})
                </option>
              ))}
          </Select>
          <label className="min-h-[40px] flex items-center gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)] cursor-pointer">
            <input
              type="checkbox"
              checked={needsChildSeat}
              onChange={(e) => setNeedsChildSeat(e.target.checked)}
              className="h-4 w-4 accent-[var(--accent-solid)]"
            />
            <span>Needs Child Seat</span>
          </label>
        </div>

        <Input
          label="Dispatch Notes"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Call on arrival at main office entrance"
        />
      </form>
    </ModalSheet>
  );
}
