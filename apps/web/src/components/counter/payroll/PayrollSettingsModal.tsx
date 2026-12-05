'use client';

import React, { useEffect, useState } from 'react';
import { Settings } from 'lucide-react';
import { Button, Input, ModalSheet, Select } from '@/components/ui';
import type {
  FlagAttributionMode,
  PayrollCadence,
  PayrollExportProvider,
  ShopPayrollSettingsResponse,
  ShopPayrollV126Settings,
  UpdateShopPayrollV126SettingsBody,
} from '@/lib/api-client';
import {
  FLAG_ATTRIBUTION_OPTIONS,
  PAYROLL_CADENCE_OPTIONS,
  PAYROLL_EXPORT_PROVIDER_OPTIONS,
  WEEK_START_DAY_OPTIONS,
  formatCentsPlainInput,
  parseDollarsToCentsInt,
} from '@/lib/payroll-format';

export interface PayrollSettingsModalProps {
  open: boolean;
  onClose: () => void;
  settings: (ShopPayrollSettingsResponse | ShopPayrollV126Settings) | null;
  shopTimezone?: string;
  canEdit: boolean;
  onSave: (body: UpdateShopPayrollV126SettingsBody) => Promise<void>;
}

export function PayrollSettingsModal({
  open,
  onClose,
  settings,
  shopTimezone,
  canEdit,
  onSave,
}: PayrollSettingsModalProps) {
  const [cadence, setCadence] = useState<PayrollCadence>('WEEKLY');
  const [weekStartDay, setWeekStartDay] = useState('1');
  const [biweeklyAnchorDate, setBiweeklyAnchorDate] = useState('');
  const [overtimeHours, setOvertimeHours] = useState('40');
  const [overtimeMultiplier, setOvertimeMultiplier] = useState('1.5');
  const [ca2262Enabled, setCa2262Enabled] = useState(true);
  const [minWageDollars, setMinWageDollars] = useState('16.50');
  const [flagMode, setFlagMode] = useState<FlagAttributionMode>('FLAG_ON_COMPLETE');
  const [defaultProvider, setDefaultProvider] = useState<PayrollExportProvider>('GUSTO');
  const [adpCompanyCode, setAdpCompanyCode] = useState('');
  const [adpBatchId, setAdpBatchId] = useState('');
  const [paydayOffsetDays, setPaydayOffsetDays] = useState('7');
  const [sickFrontloadHours, setSickFrontloadHours] = useState('40');
  const [sickAllowRollover, setSickAllowRollover] = useState(false);
  const [adpSickCode, setAdpSickCode] = useState('SICK');
  const [adpVacationCode, setAdpVacationCode] = useState('VAC');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    const s = settings as ShopPayrollSettingsResponse | null;
    setCadence(s?.cadence ?? 'WEEKLY');
    setWeekStartDay(String(s?.week_start_day ?? 1));
    setBiweeklyAnchorDate(s?.biweekly_anchor_date ?? '');
    const otMins = s?.overtime_threshold_minutes ?? 2400;
    setOvertimeHours(String(Math.round((otMins / 60) * 100) / 100));
    const multBps = s?.overtime_multiplier_bps ?? 15000;
    setOvertimeMultiplier((multBps / 10000).toFixed(2).replace(/\.00$/, '.0'));
    setCa2262Enabled(s?.ca_226_2_enabled ?? true);
    setMinWageDollars(formatCentsPlainInput(s?.minimum_wage_cents ?? 1650));
    setFlagMode(s?.flag_attribution_mode ?? 'FLAG_ON_COMPLETE');
    setDefaultProvider(s?.default_export_provider ?? 'GUSTO');
    setAdpCompanyCode(s?.adp_company_code ?? '');
    setAdpBatchId(s?.adp_batch_id ?? '');
    setPaydayOffsetDays(String(s?.payday_offset_days ?? 7));
    const sickMins = s?.sick_frontload_minutes ?? 2400;
    setSickFrontloadHours(String(Math.round((sickMins / 60) * 100) / 100));
    setSickAllowRollover(Boolean(s?.sick_allow_rollover ?? false));
    setAdpSickCode(s?.adp_sick_code ?? 'SICK');
    setAdpVacationCode(s?.adp_vacation_code ?? 'VAC');
  }, [open, settings]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!canEdit) return;
    setErrorMsg(null);

    const parsedOtHours = Number(overtimeHours);
    if (!Number.isFinite(parsedOtHours) || parsedOtHours < 0 || parsedOtHours > 168) {
      setErrorMsg('Overtime threshold hours must be between 0 and 168.');
      return;
    }
    const parsedMult = Number(overtimeMultiplier);
    if (!Number.isFinite(parsedMult) || parsedMult < 1 || parsedMult > 3) {
      setErrorMsg('Overtime multiplier must be between 1.0 and 3.0.');
      return;
    }
    const minWageCents = parseDollarsToCentsInt(minWageDollars, false);
    if (minWageCents === null || minWageCents < 0) {
      setErrorMsg('Minimum wage must be a valid non-negative dollar amount.');
      return;
    }

    setSaving(true);
    try {
      await onSave({
        cadence,
        week_start_day: Number(weekStartDay),
        biweekly_anchor_date:
          cadence === 'BIWEEKLY' && biweeklyAnchorDate.trim()
            ? biweeklyAnchorDate.trim()
            : null,
        overtime_threshold_minutes: Math.round(parsedOtHours * 60),
        overtime_multiplier_bps: Math.round(parsedMult * 10000),
        ca_226_2_enabled: ca2262Enabled,
        minimum_wage_cents: minWageCents,
        flag_attribution_mode: flagMode,
        default_export_provider: defaultProvider,
        adp_company_code: adpCompanyCode.trim() ? adpCompanyCode.trim() : null,
        adp_batch_id: adpBatchId.trim() ? adpBatchId.trim() : null,
        payday_offset_days: Math.max(0, Math.min(31, Number.parseInt(paydayOffsetDays || '7', 10) || 7)),
        sick_frontload_minutes: Math.max(0, Math.min(12000, Math.round((Number(sickFrontloadHours) || 40) * 60))),
        sick_allow_rollover: sickAllowRollover,
        adp_sick_code: adpSickCode.trim() || 'SICK',
        adp_vacation_code: adpVacationCode.trim() || 'VAC',
      });
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save payroll settings.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title="Payroll Rules & Export Settings"
      description={
        shopTimezone
          ? `Weekly pay periods calculated in shop timezone (${shopTimezone}).`
          : 'Weekly Mon–Sun defaults, overtime rules, California paid break tracking, and Gusto/ADP/QuickBooks export format.'
      }
      size="lg"
      testId="z63-payroll-settings-modal"
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            {canEdit ? 'Cancel' : 'Close'}
          </Button>
          {canEdit && (
            <Button
              type="submit"
              form="z63-payroll-settings-form"
              variant="primary"
              loading={saving}
              leftIcon={<Settings className="h-4 w-4" aria-hidden="true" />}
              data-testid="payroll-settings-save-btn"
            >
              Save Settings
            </Button>
          )}
        </div>
      }
    >
      <form
        id="z63-payroll-settings-form"
        onSubmit={(e) => void handleSubmit(e)}
        className="flex flex-col gap-4"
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
            label="Pay Cadence"
            value={cadence}
            disabled={!canEdit}
            onChange={(e) => setCadence(e.target.value as PayrollCadence)}
            data-testid="payroll-settings-cadence"
          >
            {PAYROLL_CADENCE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </Select>

          <Select
            label="Week Start Day"
            value={weekStartDay}
            disabled={!canEdit}
            onChange={(e) => setWeekStartDay(e.target.value)}
            data-testid="payroll-settings-week-start"
          >
            {WEEK_START_DAY_OPTIONS.map((opt) => (
              <option key={opt.value} value={String(opt.value)}>
                {opt.label}
              </option>
            ))}
          </Select>

          {cadence === 'BIWEEKLY' && (
            <Input
              type="date"
              label="Biweekly Anchor Date"
              value={biweeklyAnchorDate}
              disabled={!canEdit}
              onChange={(e) => setBiweeklyAnchorDate(e.target.value)}
            />
          )}

          <Input
            type="number"
            step="0.5"
            min="0"
            max="168"
            label="Overtime Threshold (Hours / Period)"
            value={overtimeHours}
            disabled={!canEdit}
            onChange={(e) => setOvertimeHours(e.target.value)}
          />

          <Input
            type="number"
            step="0.05"
            min="1"
            max="3"
            label="Overtime Multiplier (e.g. 1.50x)"
            value={overtimeMultiplier}
            disabled={!canEdit}
            onChange={(e) => setOvertimeMultiplier(e.target.value)}
          />

          <Input
            type="text"
            inputMode="decimal"
            label="Minimum Hourly Base Rate Floor ($/hr)"
            value={minWageDollars}
            disabled={!canEdit}
            onChange={(e) => setMinWageDollars(e.target.value)}
          />

          <Select
            label="Flagged Hour Attribution"
            value={flagMode}
            disabled={!canEdit}
            onChange={(e) => setFlagMode(e.target.value as FlagAttributionMode)}
          >
            {FLAG_ATTRIBUTION_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </Select>

          <Select
            label="Default Export Format"
            value={defaultProvider}
            disabled={!canEdit}
            onChange={(e) => setDefaultProvider(e.target.value as PayrollExportProvider)}
          >
            {PAYROLL_EXPORT_PROVIDER_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </Select>

          <Input
            type="text"
            label="ADP Company Code (Optional)"
            placeholder="e.g. CO123"
            value={adpCompanyCode}
            disabled={!canEdit}
            onChange={(e) => setAdpCompanyCode(e.target.value)}
          />

          <Input
            type="text"
            label="ADP Batch ID (Optional)"
            placeholder="e.g. SHOP01"
            value={adpBatchId}
            disabled={!canEdit}
            onChange={(e) => setAdpBatchId(e.target.value)}
          />

          <Input
            type="number"
            min="0"
            max="31"
            label="Payday Offset (Days After Fri End)"
            value={paydayOffsetDays}
            disabled={!canEdit}
            onChange={(e) => setPaydayOffsetDays(e.target.value)}
          />

          <Input
            type="number"
            min="0"
            max="200"
            label="Jan 1 CA Sick Front-Load (Hours)"
            value={sickFrontloadHours}
            disabled={!canEdit}
            onChange={(e) => setSickFrontloadHours(e.target.value)}
          />

          <Input
            type="text"
            label="ADP Sick Hours Code"
            value={adpSickCode}
            disabled={!canEdit}
            onChange={(e) => setAdpSickCode(e.target.value)}
          />

          <Input
            type="text"
            label="ADP Vacation Hours Code"
            value={adpVacationCode}
            disabled={!canEdit}
            onChange={(e) => setAdpVacationCode(e.target.value)}
          />
        </div>

        <label className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2.5 flex items-start gap-2.5 text-xs cursor-pointer">
          <input
            type="checkbox"
            checked={sickAllowRollover}
            disabled={!canEdit}
            onChange={(e) => setSickAllowRollover(e.target.checked)}
            className="mt-0.5 h-4 w-4 accent-[var(--accent-primary)]"
          />
          <span>
            <strong className="text-[var(--text-primary)] block">
              Allow CA Paid Sick Leave Carryover on Jan 1 (Unchecked = Front-Load Resets w/ No Rollover)
            </strong>
            <span className="text-[var(--text-secondary)]">
              When front-loading the full 40 hours every Jan 1 under CA SB 616, leave unchecked so unused sick hours expire before granting the fresh 40h.
            </span>
          </span>
        </label>

        <label className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2.5 flex items-start gap-2.5 text-xs cursor-pointer">
          <input
            type="checkbox"
            checked={ca2262Enabled}
            disabled={!canEdit}
            onChange={(e) => setCa2262Enabled(e.target.checked)}
            className="mt-0.5 h-4 w-4 accent-[var(--accent-primary)]"
          />
          <span>
            <strong className="text-[var(--text-primary)] block">
              Track Paid Rest Breaks &amp; Shop Time Separately
            </strong>
            <span className="text-[var(--text-secondary)]">
              Tracks rest breaks and non-flat-rate shop time separately from flagged flat-rate earnings so California § 226.2 minimums are met automatically.
            </span>
          </span>
        </label>
      </form>
    </ModalSheet>
  );
}
