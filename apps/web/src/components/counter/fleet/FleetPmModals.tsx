'use client';

import React, { useEffect, useState } from 'react';
import { CheckCircle2, Plus } from 'lucide-react';
import { Button, Input, ModalSheet, Select } from '@/components/ui';
import type {
  CreateFleetPmRuleBody,
  FleetPmTier,
  FleetPortalPmRuleDTO,
  MarkFleetPmServicedBody,
} from '@/lib/api-client';
import { FLEET_PM_TIER_OPTIONS } from '@/lib/fleet-format';

export interface AddPmRuleModalProps {
  open: boolean;
  onClose: () => void;
  vehicleLabel: string;
  currentOdometer: number | null;
  onSubmit: (body: CreateFleetPmRuleBody) => Promise<void>;
}

export function AddPmRuleModal({
  open,
  onClose,
  vehicleLabel,
  currentOdometer,
  onSubmit,
}: AddPmRuleModalProps) {
  const [pmTier, setPmTier] = useState<FleetPmTier>('PM_A');
  const [title, setTitle] = useState('PM-A Oil, Filter & Safety Inspection');
  const [intervalMiles, setIntervalMiles] = useState('5000');
  const [intervalDays, setIntervalDays] = useState('90');
  const [lastOdo, setLastOdo] = useState('');
  const [lastDate, setLastDate] = useState('');
  const [dotTracked, setDotTracked] = useState(false);
  const [dotLastDate, setDotLastDate] = useState('');
  const [dotInspector, setDotInspector] = useState('');
  const [dotDecal, setDotDecal] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const today = new Date().toISOString().slice(0, 10);
    setPmTier('PM_A');
    setTitle('PM-A Oil, Filter & Safety Inspection');
    setIntervalMiles('5000');
    setIntervalDays('90');
    setLastOdo(currentOdometer !== null ? String(currentOdometer) : '');
    setLastDate(today);
    setDotTracked(false);
    setDotLastDate('');
    setDotInspector('');
    setDotDecal('');
    setNotes('');
    setErrorMsg(null);
  }, [open, currentOdometer]);

  function handleTierChange(nextTier: FleetPmTier) {
    setPmTier(nextTier);
    const meta = FLEET_PM_TIER_OPTIONS.find((item) => item.value === nextTier);
    if (meta) {
      setTitle(meta.label);
      setIntervalMiles(meta.defaultMiles);
      setIntervalDays(meta.defaultDays);
    }
    setDotTracked(nextTier === 'DOT_ANNUAL');
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    if (!title.trim()) {
      setErrorMsg('Rule title is required.');
      return;
    }

    const parsedMiles = intervalMiles.trim() ? Number.parseInt(intervalMiles.trim(), 10) : null;
    const parsedDays = intervalDays.trim() ? Number.parseInt(intervalDays.trim(), 10) : null;
    const parsedLastOdo = lastOdo.trim() ? Number.parseInt(lastOdo.trim(), 10) : null;

    if (parsedMiles === null && parsedDays === null && !dotTracked) {
      setErrorMsg('Provide mileage interval, day interval, or enable DOT Annual tracking.');
      return;
    }

    setSaving(true);
    try {
      await onSubmit({
        pm_tier: pmTier,
        title: title.trim(),
        interval_miles: parsedMiles && parsedMiles > 0 ? parsedMiles : null,
        interval_days: parsedDays && parsedDays > 0 ? parsedDays : null,
        last_service_odometer: parsedLastOdo !== null && parsedLastOdo >= 0 ? parsedLastOdo : null,
        last_service_date: lastDate.trim() || null,
        dot_inspection_tracked: dotTracked,
        dot_last_inspected_date: dotTracked ? dotLastDate.trim() || lastDate.trim() || null : null,
        dot_inspector_name: dotTracked && dotInspector.trim() ? dotInspector.trim() : null,
        dot_decal_number: dotTracked && dotDecal.trim() ? dotDecal.trim() : null,
        notes: notes.trim() || null,
      });
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to create PM / DOT rule.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title={`Add PM / DOT Schedule · ${vehicleLabel}`}
      description="Configure mileage/day preventive maintenance intervals and optional FMCSA 49 CFR 396.17 annual DOT tracking."
      size="md"
      testId="z65-add-pm-modal"
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="z65-add-pm-form"
            variant="primary"
            loading={saving}
            leftIcon={<Plus className="h-4 w-4" aria-hidden="true" />}
            data-testid="fleet-save-pm-rule-btn"
          >
            Save PM Rule
          </Button>
        </div>
      }
    >
      <form
        id="z65-add-pm-form"
        onSubmit={(e) => void handleSave(e)}
        className="flex flex-col gap-3"
      >
        {errorMsg && (
          <div
            role="alert"
            className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold"
          >
            {errorMsg}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Select
            label="PM / DOT Tier"
            value={pmTier}
            onChange={(e) => handleTierChange(e.target.value as FleetPmTier)}
            data-testid="fleet-pm-tier-select"
          >
            {FLEET_PM_TIER_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </Select>
          <Input
            label="Rule Title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            data-testid="fleet-pm-title-input"
            required
          />
          <Input
            label="Interval Miles (Optional)"
            type="number"
            min="1"
            value={intervalMiles}
            onChange={(e) => setIntervalMiles(e.target.value)}
            data-testid="fleet-pm-miles-input"
          />
          <Input
            label="Interval Days (Optional)"
            type="number"
            min="1"
            value={intervalDays}
            onChange={(e) => setIntervalDays(e.target.value)}
            data-testid="fleet-pm-days-input"
          />
          <Input
            label="Last Service Odometer"
            type="number"
            min="0"
            value={lastOdo}
            onChange={(e) => setLastOdo(e.target.value)}
          />
          <Input
            label="Last Service Date"
            type="date"
            value={lastDate}
            onChange={(e) => setLastDate(e.target.value)}
          />
        </div>

        <label className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 flex items-center gap-2 text-xs font-semibold cursor-pointer">
          <input
            type="checkbox"
            checked={dotTracked}
            onChange={(e) => setDotTracked(e.target.checked)}
            data-testid="fleet-pm-dot-checkbox"
            className="h-4 w-4 accent-[var(--accent-primary)]"
          />
          <span>Track FMCSA 49 CFR 396.17 Annual DOT Inspection (365-day renewal)</span>
        </label>

        {dotTracked && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <Input
              label="DOT Last Inspected Date"
              type="date"
              value={dotLastDate}
              onChange={(e) => setDotLastDate(e.target.value)}
            />
            <Input
              label="Inspector Name"
              value={dotInspector}
              onChange={(e) => setDotInspector(e.target.value)}
              placeholder="Qualified Inspector"
            />
            <Input
              label="DOT Decal #"
              mono
              value={dotDecal}
              onChange={(e) => setDotDecal(e.target.value)}
              placeholder="FMCSA-2026-..."
            />
          </div>
        )}

        <Input
          label="Internal Notes (Optional)"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
      </form>
    </ModalSheet>
  );
}

export interface MarkPmServicedModalProps {
  open: boolean;
  onClose: () => void;
  rule: FleetPortalPmRuleDTO | null;
  vehicleOdometer: number | null;
  onSubmit: (body: MarkFleetPmServicedBody) => Promise<void>;
}

export function MarkPmServicedModal({
  open,
  onClose,
  rule,
  vehicleOdometer,
  onSubmit,
}: MarkPmServicedModalProps) {
  const [serviceDate, setServiceDate] = useState('');
  const [serviceOdo, setServiceOdo] = useState('');
  const [inspector, setInspector] = useState('');
  const [decal, setDecal] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !rule) return;
    setServiceDate(new Date().toISOString().slice(0, 10));
    setServiceOdo(
      vehicleOdometer !== null
        ? String(vehicleOdometer)
        : rule.last_service_odometer !== null
          ? String(rule.last_service_odometer)
          : '',
    );
    setInspector(rule.dot_inspector_name ?? '');
    setDecal(rule.dot_decal_number ?? '');
    setNotes('');
    setErrorMsg(null);
  }, [open, rule, vehicleOdometer]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!serviceDate) {
      setErrorMsg('Service date is required.');
      return;
    }
    const parsedOdo = serviceOdo.trim() ? Number.parseInt(serviceOdo.trim(), 10) : null;
    if (parsedOdo !== null && (!Number.isFinite(parsedOdo) || parsedOdo < 0)) {
      setErrorMsg('Service odometer must be non-negative.');
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    try {
      await onSubmit({
        service_date: serviceDate,
        service_odometer: parsedOdo,
        dot_inspector_name: inspector.trim() || null,
        dot_decal_number: decal.trim() || null,
        notes: notes.trim() || null,
      });
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to mark PM rule serviced.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title={`Mark PM Serviced · ${rule?.title ?? ''}`}
      description="Advances the next mileage/date due targets and updates vehicle odometer if higher."
      size="sm"
      testId="z65-mark-serviced-modal"
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="z65-mark-serviced-form"
            variant="pass"
            loading={saving}
            leftIcon={<CheckCircle2 className="h-4 w-4" aria-hidden="true" />}
            data-testid="fleet-confirm-mark-serviced-btn"
          >
            Confirm Serviced
          </Button>
        </div>
      }
    >
      <form
        id="z65-mark-serviced-form"
        onSubmit={(e) => void handleSave(e)}
        className="flex flex-col gap-3"
      >
        {errorMsg && (
          <div
            role="alert"
            className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold"
          >
            {errorMsg}
          </div>
        )}
        <Input
          label="Service Completed Date"
          type="date"
          value={serviceDate}
          onChange={(e) => setServiceDate(e.target.value)}
          data-testid="fleet-serviced-date-input"
          required
        />
        <Input
          label="Service Odometer (Miles)"
          type="number"
          min="0"
          value={serviceOdo}
          onChange={(e) => setServiceOdo(e.target.value)}
          data-testid="fleet-serviced-odometer-input"
        />
        {rule?.dot_inspection_tracked && (
          <>
            <Input
              label="DOT Inspector Name"
              value={inspector}
              onChange={(e) => setInspector(e.target.value)}
            />
            <Input
              label="DOT Decal #"
              mono
              value={decal}
              onChange={(e) => setDecal(e.target.value)}
            />
          </>
        )}
        <Input
          label="Completion Note (Optional)"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
      </form>
    </ModalSheet>
  );
}
