'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  Car,
  CheckCircle2,
  OctagonAlert,
  ScanBarcode,
  Search,
  ShieldAlert,
  Sparkles,
  UserPlus,
} from 'lucide-react';
import type {
  Customer,
  OldPartsReturnPref,
  VehicleSafetyAlertsResult,
} from '@openmechanic/contracts';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  CardTitle,
  Input,
  Select,
  VinBarcodeScannerModal,
} from '@/components/ui';
import {
  ApiError,
  intakeApi,
  plateLookupApi,
  type PlateToVinResponse,
  type VinDecodeApiResponse,
} from '@/lib/api-client';
import { PLATE_SOURCE_LABELS, US_STATE_CODES } from '@/lib/obd-client';
import {
  formatUsPhoneDisplay,
  normalizeUsPhoneToE164,
} from '@/lib/display-labels';
import {
  normalizeVinClient,
  validateVinCheckDigitClient,
} from '@/components/counter/ro-types';

const CONCERN_CHIPS = [
  'Grinding noise when braking',
  'Check Engine Light (MIL on)',
  'Oil & filter service',
  'Vibration at highway speed',
  'A/C blowing warm air',
  'Battery / no-start check',
];

export default function VehicleIntakePage() {
  const router = useRouter();

  // VIN & Vehicle state
  const [vinInput, setVinInput] = useState('');
  const [plateInput, setPlateInput] = useState('');
  const [plateState, setPlateState] = useState('CA');
  const [decodingVin, setDecodingVin] = useState(false);
  const [lookingUpPlate, setLookingUpPlate] = useState(false);
  const [plateLookupResult, setPlateLookupResult] = useState<PlateToVinResponse | null>(null);
  const [plateLookupError, setPlateLookupError] = useState<string | null>(null);
  const [plateMissingConfig, setPlateMissingConfig] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [decodeResponse, setDecodeResponse] = useState<VinDecodeApiResponse | null>(null);
  const [decodeNotice, setDecodeNotice] = useState<string | null>(null);
  const [safetyAlerts, setSafetyAlerts] = useState<VehicleSafetyAlertsResult | null>(null);

  // Editable Vehicle YMM fields (populated by vPIC or manual fallback)
  const [year, setYear] = useState('');
  const [make, setMake] = useState('');
  const [model, setModel] = useState('');
  const [trim, setTrim] = useState('');
  const [engine, setEngine] = useState('');
  const [transmission, setTransmission] = useState('');
  const [drivetrain, setDrivetrain] = useState('');

  // Customer state
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [customerSearch, setCustomerSearch] = useState('');
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [creatingCustomer, setCreatingCustomer] = useState(false);
  const [custType, setCustType] = useState<'RETAIL' | 'FLEET'>('RETAIL');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [phoneE164, setPhoneE164] = useState('');
  const [email, setEmail] = useState('');
  const [smsOptIn, setSmsOptIn] = useState(true);

  // RO intake details
  const [odometerIn, setOdometerIn] = useState('');
  const [keyTag, setKeyTag] = useState('');
  const [bayLabel, setBayLabel] = useState('');
  const [isWaiter, setIsWaiter] = useState(false);
  const [customerConcern, setCustomerConcern] = useState('');
  const [oldPartsPref, setOldPartsPref] =
    useState<OldPartsReturnPref>('NOT_REQUESTED');

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const normalizedVin = normalizeVinClient(vinInput);
  const has17Chars = normalizedVin.length === 17;
  const checkDigitValid = has17Chars
    ? validateVinCheckDigitClient(normalizedVin)
    : false;

  // Load initial customers (never pre-select an existing customer by default)
  useEffect(() => {
    let cancelled = false;
    intakeApi
      .listCustomers(customerSearch.trim() || undefined)
      .then((res) => {
        if (cancelled) return;
        setCustomers(res.customers);
      })
      .catch(() => {
        // Ignore if not yet signed in
      });
    return () => {
      cancelled = true;
    };
  }, [customerSearch]);

  async function handleDecodeVin(targetVin = normalizedVin) {
    if (!targetVin) return;
    setDecodingVin(true);
    setDecodeNotice(null);
    try {
      const res = await intakeApi.decodeVin(targetVin, true);
      setDecodeResponse(res);
      setSafetyAlerts(res.safety_alerts);
      if (res.decode.year) setYear(String(res.decode.year));
      if (res.decode.make) setMake(res.decode.make);
      if (res.decode.model) setModel(res.decode.model);
      if (res.decode.trim) setTrim(res.decode.trim);
      if (res.decode.engine) setEngine(res.decode.engine);
      if (res.decode.transmission) setTransmission(res.decode.transmission);
      if (res.decode.drivetrain) setDrivetrain(res.decode.drivetrain);
      if (!res.decode.decoded && res.decode.fallbackReason) {
        setDecodeNotice(res.decode.fallbackReason);
      }
    } catch (err) {
      setDecodeNotice(
        err instanceof ApiError
          ? err.message
          : 'NHTSA vPIC unavailable — enter Year/Make/Model manually below.',
      );
    } finally {
      setDecodingVin(false);
    }
  }

  function handleVinChange(raw: string) {
    const clean = raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 17);
    setVinInput(clean);
    if (clean.length === 17 && validateVinCheckDigitClient(clean)) {
      void handleDecodeVin(clean);
    }
  }

  async function handleLookupPlate(mode: 'LIVE' | 'SANDBOX') {
    const cleanPlate = plateInput.trim().toUpperCase();
    const cleanState = plateState.trim().toUpperCase();
    if (cleanPlate.length < 2) {
      setPlateLookupError('Enter at least 2 characters for the license plate.');
      return;
    }
    if (!/^[A-Z]{2}$/.test(cleanState)) {
      setPlateLookupError('Select a valid 2-letter US state code.');
      return;
    }

    setLookingUpPlate(true);
    setPlateLookupError(null);
    setPlateMissingConfig(false);
    setDecodeNotice(null);
    try {
      const res = await plateLookupApi.lookupPlate({
        plate: cleanPlate,
        state_code: cleanState,
        mode,
        force_refresh: false,
        include_safety_alerts: true,
      });
      setPlateLookupResult(res);
      if (res.vin) {
        setVinInput(res.vin);
      }
      if (res.decode) {
        setDecodeResponse({
          vin: res.vin ?? '',
          vin_check_digit_valid: res.vin_check_digit_valid,
          decode: {
            providerId: 'nhtsa_vpic',
            vin: res.vin ?? '',
            vinCheckDigitValid: res.vin_check_digit_valid,
            decoded: res.decode.decoded,
            year: res.decode.year,
            make: res.decode.make,
            model: res.decode.model,
            trim: res.decode.trim,
            engine: res.decode.engine,
            transmission: res.decode.transmission,
            drivetrain: res.decode.drivetrain,
            gvwr: null,
            rawPayload: null,
            fallbackReason: res.decode.fallbackReason,
          },
          safety_alerts: (res.safety_alerts as VehicleSafetyAlertsResult | null) ?? null,
        });
        if (res.decode.year) setYear(String(res.decode.year));
        if (res.decode.make) setMake(res.decode.make);
        if (res.decode.model) setModel(res.decode.model);
        if (res.decode.trim) setTrim(res.decode.trim);
        if (res.decode.engine) setEngine(res.decode.engine);
        if (res.decode.transmission) setTransmission(res.decode.transmission);
        if (res.decode.drivetrain) setDrivetrain(res.decode.drivetrain);
      } else if (res.local_vehicle) {
        if (res.local_vehicle.year) setYear(String(res.local_vehicle.year));
        if (res.local_vehicle.make) setMake(res.local_vehicle.make);
        if (res.local_vehicle.model) setModel(res.local_vehicle.model);
      }
      if (res.safety_alerts && typeof res.safety_alerts === 'object') {
        setSafetyAlerts(res.safety_alerts as VehicleSafetyAlertsResult);
      }
      if (res.local_vehicle?.customer_id) {
        const custId = res.local_vehicle.customer_id;
        if (customers.some((c) => c.id === custId)) {
          setCreatingCustomer(false);
          setSelectedCustomerId(custId);
        }
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 428) {
        setPlateMissingConfig(true);
        setPlateLookupError(null);
      } else {
        setPlateLookupError(
          err instanceof ApiError ? err.message : 'Plate-to-VIN lookup failed.',
        );
      }
    } finally {
      setLookingUpPlate(false);
    }
  }

  function appendConcernChip(chip: string) {
    setCustomerConcern((prev) =>
      prev.trim() ? `${prev.trim()}; ${chip}` : chip,
    );
  }

  async function handleCreateRo(e: React.FormEvent) {
    e.preventDefault();
    setSubmitError(null);

    if (creatingCustomer && (!firstName.trim() || !lastName.trim())) {
      setSubmitError('Customer first and last name are required.');
      return;
    }
    if (!creatingCustomer && !selectedCustomerId) {
      setSubmitError('Select an existing customer or create a new customer.');
      return;
    }

    setSubmitting(true);
    try {
      let customerId = selectedCustomerId;
      if (creatingCustomer) {
        const custRes = await intakeApi.createCustomer({
          customer_type: custType,
          first_name: firstName.trim(),
          last_name: lastName.trim(),
          company_name: companyName.trim() || null,
          phone_e164: normalizeUsPhoneToE164(phoneE164),
          email: email.trim() || null,
          sms_opt_in: smsOptIn,
        });
        customerId = custRes.customer.id;
      }

      const parsedYear = year.trim() ? Number.parseInt(year.trim(), 10) : null;
      const parsedOdo = odometerIn.trim()
        ? Number.parseInt(odometerIn.trim(), 10)
        : null;

      const vehRes = await intakeApi.createVehicle({
        customer_id: customerId,
        vin: normalizedVin.length === 17 ? normalizedVin : null,
        license_plate: plateInput.trim().toUpperCase() || null,
        plate_state: plateState.trim().toUpperCase() || null,
        year: parsedYear && Number.isFinite(parsedYear) ? parsedYear : null,
        make: make.trim() || null,
        model: model.trim() || null,
        trim: trim.trim() || null,
        engine: engine.trim() || null,
        transmission: transmission.trim() || null,
        drivetrain: drivetrain.trim() || null,
        odometer_last: parsedOdo && Number.isFinite(parsedOdo) ? parsedOdo : null,
        odometer_unit: 'MI',
        nhtsa_decode_jsonb: decodeResponse?.decode.rawPayload ?? null,
      });

      const roRes = await intakeApi.createRepairOrder({
        customer_id: customerId,
        vehicle_id: vehRes.vehicle.id,
        bay_label: bayLabel.trim() || null,
        key_tag: keyTag.trim() || null,
        is_waiter: isWaiter,
        odometer_in: parsedOdo && Number.isFinite(parsedOdo) ? parsedOdo : null,
        customer_concern: customerConcern.trim() || null,
        old_parts_return_pref: oldPartsPref,
        create_initial_job: true,
        initial_job_title: customerConcern.trim()
          ? customerConcern.trim().slice(0, 60)
          : 'Initial Inspection & Estimate',
      });

      router.push(`/counter/ro/${roRes.repair_order.id}`);
    } catch (err) {
      setSubmitError(
        err instanceof ApiError
          ? err.message
          : 'Unable to create Repair Order. Verify session and required fields.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <form onSubmit={(e) => void handleCreateRo(e)} className="flex flex-col gap-4">
      {/* Top Intake Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-bold text-[var(--text-primary)]">
            30-Second Vehicle Intake
          </h1>
          <p className="text-xs text-[var(--text-secondary)]">
            17-char ISO 3779 check-digit validation, live NHTSA vPIC decode &amp; recall check, and BAR old-parts disclosure.
          </p>
        </div>
        <Button
          type="submit"
          variant="primary"
          size="md"
          loading={submitting}
          data-testid="create-ro-submit"
        >
          Create RO &amp; Open Estimate →
        </Button>
      </div>

      {/* Plate-to-VIN + VIN Bar */}
      <Card density="compact" padding="md" className="flex flex-col gap-3">
        {/* Plate-to-VIN Lookup Bar (Z64) */}
        <div
          data-testid="z64-plate-lookup-bar"
          className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] p-3 flex flex-col gap-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-bold uppercase tracking-wide text-[var(--text-secondary)]">
              Fast Plate-to-VIN Lookup
            </div>
            {plateLookupResult && (
              <div className="flex flex-wrap items-center gap-2">
                <Badge
                  variant={PLATE_SOURCE_LABELS[plateLookupResult.source]?.variant ?? 'accent'}
                  size="sm"
                  data-testid="plate-lookup-source-badge"
                >
                  {PLATE_SOURCE_LABELS[plateLookupResult.source]?.label ?? plateLookupResult.source}
                </Badge>
                {plateLookupResult.local_vehicle && (
                  <Button
                    type="button"
                    size="compact"
                    variant="secondary"
                    onClick={() => {
                      setCreatingCustomer(false);
                      setSelectedCustomerId(plateLookupResult.local_vehicle!.customer_id);
                    }}
                    data-testid="plate-select-local-customer-btn"
                  >
                    Select Customer: {plateLookupResult.local_vehicle.customer_name}
                  </Button>
                )}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
            <div className="sm:col-span-3">
              <Select
                label="State"
                value={plateState}
                onChange={(e) => setPlateState(e.target.value)}
                data-testid="intake-plate-state"
              >
                {US_STATE_CODES.map((st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ))}
              </Select>
            </div>
            <div className="sm:col-span-4">
              <Input
                label="License Plate"
                mono
                value={plateInput}
                onChange={(e) => setPlateInput(e.target.value.toUpperCase())}
                placeholder="7ABC123"
                data-testid="z64-plate-input"
              />
            </div>
            <div className="sm:col-span-3">
              <Button
                type="button"
                variant="primary"
                size="md"
                fullWidth
                loading={lookingUpPlate}
                onClick={() => void handleLookupPlate('LIVE')}
                leftIcon={<Search className="h-4 w-4" aria-hidden="true" />}
                data-testid="z64-plate-lookup-btn"
              >
                Lookup Plate
              </Button>
            </div>
            <div className="sm:col-span-2">
              <Button
                type="button"
                variant="secondary"
                size="md"
                fullWidth
                loading={lookingUpPlate}
                onClick={() => void handleLookupPlate('SANDBOX')}
                data-testid="plate-sandbox-btn"
              >
                Sandbox
              </Button>
            </div>
          </div>

          {plateMissingConfig && (
            <div
              data-testid="plate-missing-integration-banner"
              className="rounded-lg border border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)] p-2.5 text-xs flex flex-wrap items-center justify-between gap-2"
            >
              <span>
                License plate lookup isn&apos;t connected yet. Connect a provider in Shop Settings or try Sandbox Preview below.
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  href="/counter/settings?tab=byo_integrations"
                  className="underline font-bold"
                  data-testid="plate-settings-link"
                >
                  Open Settings
                </Link>
                <Button
                  type="button"
                  size="compact"
                  variant="secondary"
                  onClick={() => void handleLookupPlate('SANDBOX')}
                >
                  Try Sandbox Preview
                </Button>
              </div>
            </div>
          )}

          {plateLookupError && (
            <div
              role="alert"
              className="text-xs font-semibold text-[var(--urgent-fg)]"
            >
              {plateLookupError}
            </div>
          )}
        </div>

        {/* VIN Input & Decode */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-6">
            <Input
              label="17-Character VIN"
              mono
              value={vinInput}
              onChange={(e) => handleVinChange(e.target.value)}
              placeholder="1HGCV1F30JA000001"
              maxLength={17}
              data-testid="intake-vin-input"
              rightAdornment={
                <span className="mono-code text-xs text-[var(--text-muted)] tabular-nums">
                  {normalizedVin.length}/17
                </span>
              }
            />
          </div>

          <div className="md:col-span-3">
            <Button
              type="button"
              variant="secondary"
              size="md"
              fullWidth
              onClick={() => setScannerOpen(true)}
              leftIcon={<ScanBarcode className="h-4 w-4" aria-hidden="true" />}
              data-testid="open-vin-scanner"
            >
              Scan VIN Barcode
            </Button>
          </div>

          <div className="md:col-span-3">
            <Button
              type="button"
              variant="secondary"
              size="md"
              fullWidth
              loading={decodingVin}
              disabled={normalizedVin.length < 11}
              onClick={() => void handleDecodeVin()}
              leftIcon={<Sparkles className="h-4 w-4" aria-hidden="true" />}
              data-testid="decode-vin-button"
            >
              Decode VIN
            </Button>
          </div>
        </div>

        {/* Live VIN Check-Digit Status */}
        {normalizedVin.length > 0 && (
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            {has17Chars ? (
              checkDigitValid ? (
                <Badge variant="pass" size="sm" data-testid="vin-check-valid">
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Check Digit Valid (9th char ISO 3779)</span>
                </Badge>
              ) : (
                <Badge variant="monitor" size="sm" data-testid="vin-check-warning">
                  <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>
                    Check digit mismatch — verify 9th character or continue with manual YMM
                  </span>
                </Badge>
              )
            ) : (
              <Badge variant="neutral" size="sm">
                <span>Enter 17 characters for check-digit validation &amp; vPIC decode</span>
              </Badge>
            )}
            {decodeNotice && (
              <span className="text-xs text-[var(--monitor-fg)]">{decodeNotice}</span>
            )}
          </div>
        )}
      </Card>

      {submitError && (
        <div
          role="alert"
          className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-4 py-2.5 text-sm font-medium flex items-center gap-2"
        >
          <OctagonAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{submitError}</span>
        </div>
      )}

      {/* 55% Left / 45% Right Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* LEFT PANE: Vehicle + Customer + Odometer */}
        <div className="lg:col-span-7 flex flex-col gap-4">
          <Card density="compact" padding="md">
            <CardHeader>
              <div className="flex items-center gap-2">
                <Car className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
                <CardTitle>Vehicle Details (vPIC Decoded or Manual YMM)</CardTitle>
              </div>
              {decodeResponse?.decode.decoded && (
                <Badge variant="pass">NHTSA vPIC Decoded</Badge>
              )}
            </CardHeader>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <Input
                label="Year"
                inputMode="numeric"
                className="tabular-nums"
                value={year}
                onChange={(e) => setYear(e.target.value)}
                placeholder="2019"
                data-testid="intake-year"
              />
              <Input
                label="Make"
                value={make}
                onChange={(e) => setMake(e.target.value)}
                placeholder="Honda"
                data-testid="intake-make"
              />
              <Input
                label="Model"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="Accord"
                data-testid="intake-model"
              />
              <Input
                label="Trim"
                value={trim}
                onChange={(e) => setTrim(e.target.value)}
                placeholder="EX-L"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 mt-2.5">
              <Input
                label="Engine"
                value={engine}
                onChange={(e) => setEngine(e.target.value)}
                placeholder="1.5L 4-cyl Turbo"
              />
              <Input
                label="Transmission"
                value={transmission}
                onChange={(e) => setTransmission(e.target.value)}
                placeholder="CVT"
              />
              <Input
                label="Drivetrain"
                value={drivetrain}
                onChange={(e) => setDrivetrain(e.target.value)}
                placeholder="FWD / AWD"
              />
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 mt-3 pt-3 border-t border-[var(--border-subtle)] items-end">
              <Input
                label="Odometer In (mi)"
                type="number"
                min={0}
                className="tabular-nums"
                value={odometerIn}
                onChange={(e) => setOdometerIn(e.target.value)}
                placeholder="68420"
                data-testid="intake-odometer"
              />
              <Input
                label="Key Tag #"
                mono
                value={keyTag}
                onChange={(e) => setKeyTag(e.target.value.toUpperCase())}
                placeholder="TAG-09"
                data-testid="intake-key-tag"
              />
              <Input
                label="Bay / Lift"
                value={bayLabel}
                onChange={(e) => setBayLabel(e.target.value)}
                placeholder="Bay 3"
              />
              <label className="min-h-[40px] px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] flex items-center gap-2 cursor-pointer text-sm font-semibold">
                <input
                  type="checkbox"
                  checked={isWaiter}
                  onChange={(e) => setIsWaiter(e.target.checked)}
                  className="h-4 w-4 accent-[var(--accent-solid)]"
                />
                <span>Waiter</span>
              </label>
            </div>
          </Card>

          {/* Customer Card */}
          <Card density="compact" padding="md">
            <CardHeader>
              <CardTitle>Customer</CardTitle>
              <Button
                type="button"
                variant={creatingCustomer ? 'primary' : 'secondary'}
                size="compact"
                onClick={() => setCreatingCustomer((prev) => !prev)}
                leftIcon={<UserPlus className="h-3.5 w-3.5" aria-hidden="true" />}
                data-testid="toggle-create-customer"
              >
                {creatingCustomer ? 'Select Existing Customer' : '+ New Customer'}
              </Button>
            </CardHeader>

            {!creatingCustomer ? (
              <div className="flex flex-col gap-2.5">
                <Input
                  value={customerSearch}
                  onChange={(e) => setCustomerSearch(e.target.value)}
                  placeholder="Filter customers by name, phone, or email..."
                  leftAdornment={<Search className="h-4 w-4" aria-hidden="true" />}
                />
                <Select
                  label="Select Customer"
                  value={selectedCustomerId}
                  onChange={(e) => setSelectedCustomerId(e.target.value)}
                  data-testid="intake-customer-select"
                >
                  <option value="">-- Choose or Create Customer --</option>
                  {customers.map((c) => {
                    const label =
                      c.company_name ||
                      [c.first_name, c.last_name].filter(Boolean).join(' ') ||
                      'Customer';
                    return (
                      <option key={c.id} value={c.id}>
                        {label}
                        {c.phone_e164
                          ? ` · ${formatUsPhoneDisplay(c.phone_e164)}`
                          : ''}
                        {c.customer_type === 'FLEET' ? ' [Fleet]' : ''}
                      </option>
                    );
                  })}
                </Select>
              </div>
            ) : (
              <div className="flex flex-col gap-2.5">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <Select
                    label="Type"
                    value={custType}
                    onChange={(e) =>
                      setCustType(e.target.value as 'RETAIL' | 'FLEET')
                    }
                    options={[
                      { value: 'RETAIL', label: 'Retail Customer' },
                      { value: 'FLEET', label: 'Fleet Account' },
                    ]}
                  />
                  <Input
                    label="First Name"
                    required={creatingCustomer}
                    value={firstName}
                    onChange={(e) => setFirstName(e.target.value)}
                    placeholder="Jane"
                    data-testid="new-cust-first"
                  />
                  <Input
                    label="Last Name"
                    required={creatingCustomer}
                    value={lastName}
                    onChange={(e) => setLastName(e.target.value)}
                    placeholder="Doe"
                    data-testid="new-cust-last"
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {custType === 'FLEET' && (
                    <Input
                      label="Company Name"
                      value={companyName}
                      onChange={(e) => setCompanyName(e.target.value)}
                      placeholder="Bay Area Delivery LLC"
                    />
                  )}
                  <Input
                    label="Mobile Phone (SMS)"
                    value={phoneE164}
                    onChange={(e) => setPhoneE164(e.target.value)}
                    onBlur={() => {
                      const formatted = formatUsPhoneDisplay(phoneE164);
                      if (formatted && phoneE164.trim()) {
                        setPhoneE164(formatted);
                      }
                    }}
                    placeholder="(415) 555-0199"
                    data-testid="new-cust-phone"
                  />
                  <Input
                    label="Email"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="jane@example.com"
                  />
                </div>
                <label className="inline-flex items-center gap-2 text-xs font-medium text-[var(--text-secondary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={smsOptIn}
                    onChange={(e) => setSmsOptIn(e.target.checked)}
                    className="h-4 w-4 accent-[var(--accent-solid)]"
                  />
                  <span>Customer opted in to SMS estimate &amp; pickup updates</span>
                </label>
              </div>
            )}
          </Card>
        </div>

        {/* RIGHT PANE: NHTSA Recalls + Concern + Old Parts Pref */}
        <div className="lg:col-span-5 flex flex-col gap-4">
          {/* NHTSA Recalls Alert Card */}
          <Card density="compact" padding="md" data-testid="nhtsa-recalls-card">
            <CardHeader>
              <div className="flex items-center gap-2">
                <ShieldAlert
                  className="h-4 w-4 text-[var(--monitor-fg)]"
                  aria-hidden="true"
                />
                <CardTitle>NHTSA Safety Recalls &amp; TSBs</CardTitle>
              </div>
              {safetyAlerts && (
                <Badge
                  variant={safetyAlerts.recalls.length > 0 ? 'urgent' : 'pass'}
                >
                  {safetyAlerts.recalls.length} Recall
                  {safetyAlerts.recalls.length === 1 ? '' : 's'}
                </Badge>
              )}
            </CardHeader>

            {!safetyAlerts ? (
              <p className="text-xs text-[var(--text-secondary)]">
                Decode a 17-character VIN to automatically check NHTSA safety recalls and ODI TSB summaries.
              </p>
            ) : safetyAlerts.recalls.length === 0 ? (
              <div className="text-xs text-[var(--pass-fg)] bg-[var(--pass-bg)] border border-[var(--pass-solid)] rounded-md px-3 py-2">
                No model-year NHTSA recalls returned for {year} {make} {model}.
              </div>
            ) : (
              <div className="flex flex-col gap-2 max-h-56 overflow-y-auto pr-1">
                {safetyAlerts.recalls.map((rec) => (
                  <div
                    key={rec.campaignNumber}
                    className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 flex flex-col gap-1"
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="mono-code text-xs font-bold text-[var(--urgent-fg)]">
                        {rec.campaignNumber}
                      </span>
                      <div className="flex items-center gap-1">
                        {rec.parkIt && (
                          <Badge variant="urgent" solid size="sm">
                            DO NOT DRIVE
                          </Badge>
                        )}
                        {rec.parkOutside && (
                          <Badge variant="monitor" solid size="sm">
                            PARK OUTSIDE
                          </Badge>
                        )}
                      </div>
                    </div>
                    <div className="text-xs font-semibold text-[var(--text-primary)]">
                      {rec.component}
                    </div>
                    <p className="text-xs text-[var(--text-secondary)] line-clamp-3">
                      {rec.summary}
                    </p>
                  </div>
                ))}
              </div>
            )}

            <p className="mt-2.5 text-xs text-[var(--text-muted)]">
              Model-year recalls shown — verify open status by VIN at{' '}
              <a
                href="https://www.nhtsa.gov/recalls"
                target="_blank"
                rel="noopener noreferrer"
                className="underline text-[var(--accent-primary)]"
              >
                nhtsa.gov/recalls
              </a>
              .
            </p>
          </Card>

          {/* Customer Concern & BAR Old Parts Return Preference */}
          <Card density="compact" padding="md">
            <CardHeader>
              <CardTitle>Concern &amp; Statutory Disclosures</CardTitle>
            </CardHeader>

            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap gap-1.5">
                {CONCERN_CHIPS.map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => appendConcernChip(chip)}
                    className="px-2 py-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-alt)] text-xs font-medium text-[var(--text-primary)] cursor-pointer"
                  >
                    + {chip}
                  </button>
                ))}
              </div>

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="intake-concern"
                  className="text-sm font-semibold text-[var(--text-primary)]"
                >
                  Customer Concern / Symptom
                </label>
                <textarea
                  id="intake-concern"
                  rows={3}
                  value={customerConcern}
                  onChange={(e) => setCustomerConcern(e.target.value)}
                  placeholder="Describe noise, warning lights, or requested maintenance..."
                  data-testid="intake-concern"
                  className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                />
              </div>

              <Select
                label="Old Parts Return Preference (BAR Disclosure)"
                value={oldPartsPref}
                onChange={(e) =>
                  setOldPartsPref(e.target.value as OldPartsReturnPref)
                }
                data-testid="intake-old-parts-pref"
                options={[
                  {
                    value: 'NOT_REQUESTED',
                    label: 'Not Requested (Shop Disposal)',
                  },
                  {
                    value: 'RETURN_REQUESTED',
                    label: 'Customer Requests Return of Replaced Parts',
                  },
                  {
                    value: 'WAIVED',
                    label: 'Customer Waived Return',
                  },
                  {
                    value: 'EXEMPT_CORE_OR_WARRANTY',
                    label: 'Exempt (Core Exchange / Warranty)',
                  },
                ]}
              />

              <div className="pt-2 flex justify-end">
                <Button
                  type="submit"
                  variant="primary"
                  size="md"
                  fullWidth
                  loading={submitting}
                >
                  Create Repair Order &amp; Start Estimate →
                </Button>
              </div>
            </div>
          </Card>
        </div>
      </div>
    </form>

      <VinBarcodeScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        initialVin={normalizedVin}
        onVinDetected={(vin) => {
          const clean = normalizeVinClient(vin);
          setVinInput(clean);
          setDecodeResponse(null);
          setDecodeNotice(null);
          setScannerOpen(false);
          if (clean.length >= 11) {
            void handleDecodeVin(clean);
          }
        }}
      />
    </>
  );
}
