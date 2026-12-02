'use client';

import React, { useEffect, useState } from 'react';
import { Plus, Save, Trash2 } from 'lucide-react';
import { Button, Input, ModalSheet, Select } from '@/components/ui';
import type {
  CommissionBasis,
  CommissionScope,
  CommissionTier,
  EfficiencyBonusMode,
  EfficiencyTier,
  PayPlanType,
  PayrollTeamPlanMember,
  UpsertEmployeePayPlanItem,
} from '@/lib/api-client';
import {
  COMMISSION_BASIS_OPTIONS,
  COMMISSION_SCOPE_OPTIONS,
  EFFICIENCY_BONUS_MODE_OPTIONS,
  PAY_PLAN_OPTIONS,
  formatCentsPlainInput,
  parseDollarsToCentsInt,
} from '@/lib/payroll-format';

interface EditableEfficiencyTier {
  minEfficiencyPct: string;
  bonusMode: EfficiencyBonusMode;
  bonusPerFlaggedHourDollars: string;
  flatBonusDollars: string;
  minClockedHours: string;
}

interface EditableCommissionTier {
  minGpPct: string;
  ratePct: string;
}

export interface PayPlanEditorModalProps {
  open: boolean;
  onClose: () => void;
  member: PayrollTeamPlanMember | null;
  canEdit: boolean;
  onSave: (item: UpsertEmployeePayPlanItem) => Promise<void>;
}

function getMemberDisplayName(member: PayrollTeamPlanMember | null): string {
  if (!member) return 'Team Member';
  return (
    member.full_name ||
    member.name ||
    member.employee_name ||
    member.employee_email ||
    member.email ||
    member.user_id
  );
}

export function PayPlanEditorModal({
  open,
  onClose,
  member,
  canEdit,
  onSave,
}: PayPlanEditorModalProps) {
  const [payPlanType, setPayPlanType] = useState<PayPlanType>('FLAT_RATE');
  const [hourlyRateDollars, setHourlyRateDollars] = useState('0.00');
  const [flatRateDollars, setFlatRateDollars] = useState('0.00');
  const [nonProdRateDollars, setNonProdRateDollars] = useState('0.00');
  const [guaranteeHours, setGuaranteeHours] = useState('0');
  const [guaranteeFloorDollars, setGuaranteeFloorDollars] = useState('0.00');
  const [periodSalaryDollars, setPeriodSalaryDollars] = useState('0.00');
  const [commissionBasis, setCommissionBasis] = useState<CommissionBasis | ''>('');
  const [commissionScope, setCommissionScope] = useState<CommissionScope>('ADVISOR_OWN_ROS');
  const [commissionRatePct, setCommissionRatePct] = useState('0.00');
  const [minGpGatePct, setMinGpGatePct] = useState('0.00');
  const [periodDrawDollars, setPeriodDrawDollars] = useState('0.00');
  const [externalId, setExternalId] = useState('');
  const [effectiveFrom, setEffectiveFrom] = useState('');
  const [notes, setNotes] = useState('');
  const [efficiencyTiers, setEfficiencyTiers] = useState<EditableEfficiencyTier[]>([]);
  const [commissionTiers, setCommissionTiers] = useState<EditableCommissionTier[]>([]);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !member) return;
    setErrorMsg(null);
    const plan = member.plan;
    const resolvedType: PayPlanType =
      plan?.pay_plan_type ??
      member.pay_plan_type ??
      (member.role_code === 'TECH' ? 'FLAT_RATE' : 'HOURLY');
    setPayPlanType(resolvedType);
    setHourlyRateDollars(
      formatCentsPlainInput(
        plan?.hourly_rate_cents ?? member.hourly_rate_cents ?? member.hourly_base_rate_cents ?? 0,
      ),
    );
    setFlatRateDollars(
      formatCentsPlainInput(plan?.flat_rate_cents ?? member.flat_rate_cents ?? 0),
    );
    setNonProdRateDollars(
      formatCentsPlainInput(plan?.non_productive_rate_cents ?? member.non_productive_rate_cents ?? 0),
    );
    const guarHund = plan?.guarantee_hours_hundredths ?? member.guarantee_hours_hundredths ?? 0;
    setGuaranteeHours((guarHund / 100).toFixed(2).replace(/\.00$/, ''));
    setGuaranteeFloorDollars(
      formatCentsPlainInput(plan?.guarantee_floor_cents ?? member.guarantee_floor_cents ?? 0),
    );
    setPeriodSalaryDollars(
      formatCentsPlainInput(plan?.period_salary_cents ?? member.period_salary_cents ?? 0),
    );
    setCommissionBasis(plan?.commission_basis ?? member.commission_basis ?? '');
    setCommissionScope(plan?.commission_scope ?? member.commission_scope ?? 'ADVISOR_OWN_ROS');
    setCommissionRatePct(
      ((plan?.commission_rate_bps ?? member.commission_rate_bps ?? 0) / 100).toFixed(2),
    );
    setMinGpGatePct(
      ((plan?.min_gp_gate_bps ?? member.min_gp_gate_bps ?? 0) / 100).toFixed(2),
    );
    setPeriodDrawDollars(
      formatCentsPlainInput(plan?.period_draw_cents ?? member.period_draw_cents ?? 0),
    );
    setExternalId(plan?.payroll_external_id ?? member.payroll_external_id ?? '');
    setEffectiveFrom(plan?.effective_from ?? member.effective_from ?? '');
    setNotes(plan?.notes ?? member.notes ?? '');

    const rawEff = plan?.efficiency_tiers ?? member.efficiency_tiers ?? [];
    setEfficiencyTiers(
      rawEff.map((t) => ({
        minEfficiencyPct: (t.min_efficiency_bps / 100).toFixed(0),
        bonusMode: t.bonus_mode,
        bonusPerFlaggedHourDollars: formatCentsPlainInput(t.bonus_per_flagged_hour_cents),
        flatBonusDollars: formatCentsPlainInput(t.flat_bonus_cents),
        minClockedHours: String(Math.round((t.min_clocked_minutes / 60) * 100) / 100),
      })),
    );

    const rawComm = plan?.commission_tiers ?? member.commission_tiers ?? [];
    setCommissionTiers(
      rawComm.map((t) => ({
        minGpPct: (t.min_gp_bps / 100).toFixed(2),
        ratePct: (t.rate_bps / 100).toFixed(2),
      })),
    );
  }, [open, member]);

  function parsePctToBps(raw: string, maxBps: number): number | null {
    const val = Number(raw);
    if (!Number.isFinite(val) || val < 0) return null;
    const bps = Math.round(val * 100);
    if (bps > maxBps) return null;
    return bps;
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!member || !canEdit) return;
    setErrorMsg(null);

    const hourlyRateCents = parseDollarsToCentsInt(hourlyRateDollars, false);
    const flatRateCents = parseDollarsToCentsInt(flatRateDollars, false);
    const nonProdRateCents = parseDollarsToCentsInt(nonProdRateDollars, false);
    const guaranteeFloorCents = parseDollarsToCentsInt(guaranteeFloorDollars, false);
    const periodSalaryCents = parseDollarsToCentsInt(periodSalaryDollars, false);
    const periodDrawCents = parseDollarsToCentsInt(periodDrawDollars, false);

    if (
      hourlyRateCents === null ||
      flatRateCents === null ||
      nonProdRateCents === null ||
      guaranteeFloorCents === null ||
      periodSalaryCents === null ||
      periodDrawCents === null
    ) {
      setErrorMsg('Dollar rates and amounts must be valid non-negative decimals.');
      return;
    }

    const parsedGuarHours = Number(guaranteeHours || '0');
    if (!Number.isFinite(parsedGuarHours) || parsedGuarHours < 0) {
      setErrorMsg('Guarantee hours must be a non-negative number.');
      return;
    }

    const commRateBps = parsePctToBps(commissionRatePct || '0', 10000);
    const minGpGateBps = parsePctToBps(minGpGatePct || '0', 10000);
    if (commRateBps === null || minGpGateBps === null) {
      setErrorMsg('Commission rate and minimum GP gate must be between 0% and 100%.');
      return;
    }

    const builtEffTiers: EfficiencyTier[] = [];
    for (const row of efficiencyTiers) {
      const minEffBps = parsePctToBps(row.minEfficiencyPct || '0', 50000);
      const perFlagCents = parseDollarsToCentsInt(row.bonusPerFlaggedHourDollars, false);
      const flatCents = parseDollarsToCentsInt(row.flatBonusDollars, false);
      const minClockHrs = Number(row.minClockedHours || '0');
      if (
        minEffBps === null ||
        perFlagCents === null ||
        flatCents === null ||
        !Number.isFinite(minClockHrs) ||
        minClockHrs < 0
      ) {
        setErrorMsg('Each efficiency tier must have valid percentages, hours, and non-negative dollar amounts.');
        return;
      }
      builtEffTiers.push({
        min_efficiency_bps: minEffBps,
        bonus_mode: row.bonusMode,
        bonus_per_flagged_hour_cents: perFlagCents,
        flat_bonus_cents: flatCents,
        min_clocked_minutes: Math.round(minClockHrs * 60),
      });
    }

    const builtCommTiers: CommissionTier[] = [];
    for (const row of commissionTiers) {
      const minGpBps = parsePctToBps(row.minGpPct || '0', 10000);
      const rateBps = parsePctToBps(row.ratePct || '0', 10000);
      if (minGpBps === null || rateBps === null) {
        setErrorMsg('Each commission tier must use valid percentages between 0% and 100%.');
        return;
      }
      builtCommTiers.push({ min_gp_bps: minGpBps, rate_bps: rateBps });
    }

    setSaving(true);
    try {
      await onSave({
        user_id: member.user_id,
        pay_plan_type: payPlanType,
        hourly_rate_cents: hourlyRateCents,
        flat_rate_cents: flatRateCents,
        non_productive_rate_cents: nonProdRateCents,
        guarantee_hours_hundredths: Math.round(parsedGuarHours * 100),
        guarantee_floor_cents: guaranteeFloorCents,
        period_salary_cents: periodSalaryCents,
        efficiency_tiers: builtEffTiers,
        commission_basis: commissionBasis ? commissionBasis : null,
        commission_scope: commissionScope,
        commission_rate_bps: commRateBps,
        commission_tiers: builtCommTiers,
        min_gp_gate_bps: minGpGateBps,
        period_draw_cents: periodDrawCents,
        payroll_external_id: externalId.trim() ? externalId.trim() : null,
        effective_from: effectiveFrom.trim() ? effectiveFrom.trim() : undefined,
        notes: notes.trim() ? notes.trim() : null,
      });
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save pay plan.');
    } finally {
      setSaving(false);
    }
  }

  const activePlanDescription =
    PAY_PLAN_OPTIONS.find((opt) => opt.value === payPlanType)?.description ?? '';

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title={`Configure Pay Plan · ${getMemberDisplayName(member)}`}
      description={
        member
          ? `Role: ${member.role_code}${member.employee_email || member.email ? ` · ${member.employee_email || member.email}` : ''}`
          : undefined
      }
      size="lg"
      testId="z63-pay-plan-modal"
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            {canEdit ? 'Cancel' : 'Close'}
          </Button>
          {canEdit && (
            <Button
              type="submit"
              form="z63-pay-plan-form"
              variant="primary"
              loading={saving}
              leftIcon={<Save className="h-4 w-4" aria-hidden="true" />}
              data-testid="pay-plan-save-btn"
            >
              Save Pay Plan
            </Button>
          )}
        </div>
      }
    >
      <form
        id="z63-pay-plan-form"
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

        <div className="flex flex-col gap-1.5">
          <Select
            label="Pay Plan Structure"
            value={payPlanType}
            disabled={!canEdit}
            onChange={(e) => setPayPlanType(e.target.value as PayPlanType)}
            data-testid="pay-plan-type-select"
          >
            {PAY_PLAN_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </Select>
          {activePlanDescription && (
            <p className="text-xs text-[var(--text-secondary)]">{activePlanDescription}</p>
          )}
        </div>

        {/* Core Rates & Guarantee */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Input
            type="text"
            inputMode="decimal"
            label="Flat Rate ($ / Flagged Hr)"
            value={flatRateDollars}
            disabled={!canEdit}
            onChange={(e) => setFlatRateDollars(e.target.value)}
            data-testid="pay-plan-flat-rate-input"
          />
          <Input
            type="text"
            inputMode="decimal"
            label="Hourly Rate ($ / Clocked Hr)"
            value={hourlyRateDollars}
            disabled={!canEdit}
            onChange={(e) => setHourlyRateDollars(e.target.value)}
            data-testid="pay-plan-hourly-rate-input"
          />
          <Input
            type="text"
            inputMode="decimal"
            label="Non-Prod / Break Rate ($/hr)"
            value={nonProdRateDollars}
            disabled={!canEdit}
            onChange={(e) => setNonProdRateDollars(e.target.value)}
          />
          <Input
            type="number"
            step="0.25"
            min="0"
            label="Guarantee Hours (Weekly)"
            value={guaranteeHours}
            disabled={!canEdit}
            onChange={(e) => setGuaranteeHours(e.target.value)}
          />
          <Input
            type="text"
            inputMode="decimal"
            label="Guarantee Floor ($ / Period)"
            value={guaranteeFloorDollars}
            disabled={!canEdit}
            onChange={(e) => setGuaranteeFloorDollars(e.target.value)}
          />
          <Input
            type="text"
            inputMode="decimal"
            label="Period Salary ($ / Period)"
            value={periodSalaryDollars}
            disabled={!canEdit}
            onChange={(e) => setPeriodSalaryDollars(e.target.value)}
            data-testid="pay-plan-salary-input"
          />
        </div>

        {/* Commission Configuration */}
        <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] p-3 flex flex-col gap-3">
          <div className="text-xs font-bold uppercase tracking-wide text-[var(--text-secondary)]">
            Commission &amp; Draw Rules
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            <Select
              label="Commission Basis"
              value={commissionBasis}
              disabled={!canEdit}
              onChange={(e) => setCommissionBasis(e.target.value as CommissionBasis | '')}
              data-testid="pay-plan-commission-basis"
            >
              <option value="">None</option>
              {COMMISSION_BASIS_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </Select>

            <Select
              label="Commission Scope"
              value={commissionScope}
              disabled={!canEdit}
              onChange={(e) => setCommissionScope(e.target.value as CommissionScope)}
            >
              {COMMISSION_SCOPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </Select>

            <Input
              type="number"
              step="0.25"
              min="0"
              max="100"
              label="Base Commission Rate (%)"
              value={commissionRatePct}
              disabled={!canEdit}
              onChange={(e) => setCommissionRatePct(e.target.value)}
              data-testid="pay-plan-commission-rate"
            />

            <Input
              type="number"
              step="0.25"
              min="0"
              max="100"
              label="Minimum Profit % for Bonus"
              value={minGpGatePct}
              disabled={!canEdit}
              onChange={(e) => setMinGpGatePct(e.target.value)}
            />

            <Input
              type="text"
              inputMode="decimal"
              label="Weekly Draw Advance ($)"
              value={periodDrawDollars}
              disabled={!canEdit}
              onChange={(e) => setPeriodDrawDollars(e.target.value)}
            />

            <Input
              type="text"
              label="Gusto / ADP / QBO External ID"
              placeholder="e.g. EMP-104"
              value={externalId}
              disabled={!canEdit}
              onChange={(e) => setExternalId(e.target.value)}
            />
          </div>

          {/* Commission GP Tiers */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--text-secondary)]">
                GP% Commission Tiers (Overrides base rate when GP% meets floor)
              </span>
              {canEdit && (
                <Button
                  type="button"
                  size="compact"
                  variant="secondary"
                  leftIcon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
                  onClick={() =>
                    setCommissionTiers((prev) => [...prev, { minGpPct: '55', ratePct: '5.0' }])
                  }
                >
                  Add GP Tier
                </Button>
              )}
            </div>
            {commissionTiers.map((tier, idx) => (
              <div
                key={idx}
                className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-2 items-end"
              >
                <Input
                  type="number"
                  step="0.25"
                  min="0"
                  max="100"
                  label="Minimum Profit % for Tier"
                  value={tier.minGpPct}
                  disabled={!canEdit}
                  onChange={(e) =>
                    setCommissionTiers((prev) =>
                      prev.map((row, i) => (i === idx ? { ...row, minGpPct: e.target.value } : row)),
                    )
                  }
                />
                <Input
                  type="number"
                  step="0.25"
                  min="0"
                  max="100"
                  label="Commission Rate (%)"
                  value={tier.ratePct}
                  disabled={!canEdit}
                  onChange={(e) =>
                    setCommissionTiers((prev) =>
                      prev.map((row, i) => (i === idx ? { ...row, ratePct: e.target.value } : row)),
                    )
                  }
                />
                {canEdit && (
                  <Button
                    type="button"
                    size="compact"
                    variant="ghost"
                    aria-label="Remove commission tier"
                    onClick={() =>
                      setCommissionTiers((prev) => prev.filter((_, i) => i !== idx))
                    }
                  >
                    <Trash2 className="h-4 w-4 text-[var(--urgent-fg)]" aria-hidden="true" />
                  </Button>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* Efficiency Bonus Tiers */}
        <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] p-3 flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold uppercase tracking-wide text-[var(--text-secondary)]">
              Efficiency Bonus Tiers
            </span>
            {canEdit && (
              <Button
                type="button"
                size="compact"
                variant="secondary"
                leftIcon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
                onClick={() =>
                  setEfficiencyTiers((prev) => [
                    ...prev,
                    {
                      minEfficiencyPct: '110',
                      bonusMode: 'PER_FLAGGED_HOUR_ALL',
                      bonusPerFlaggedHourDollars: '2.00',
                      flatBonusDollars: '0.00',
                      minClockedHours: '30',
                    },
                  ])
                }
              >
                Add Efficiency Tier
              </Button>
            )}
          </div>
          {efficiencyTiers.length === 0 ? (
            <p className="text-xs text-[var(--text-muted)]">
              No efficiency tiers configured for this plan.
            </p>
          ) : (
            efficiencyTiers.map((tier, idx) => (
              <div
                key={idx}
                className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-[1fr_1.4fr_1fr_1fr_auto] gap-2 items-end"
              >
                <Input
                  type="number"
                  step="1"
                  min="0"
                  max="500"
                  label="Min Eff (%)"
                  value={tier.minEfficiencyPct}
                  disabled={!canEdit}
                  onChange={(e) =>
                    setEfficiencyTiers((prev) =>
                      prev.map((row, i) =>
                        i === idx ? { ...row, minEfficiencyPct: e.target.value } : row,
                      ),
                    )
                  }
                />
                <Select
                  label="Bonus Mode"
                  value={tier.bonusMode}
                  disabled={!canEdit}
                  onChange={(e) =>
                    setEfficiencyTiers((prev) =>
                      prev.map((row, i) =>
                        i === idx
                          ? { ...row, bonusMode: e.target.value as EfficiencyBonusMode }
                          : row,
                      ),
                    )
                  }
                >
                  {EFFICIENCY_BONUS_MODE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </Select>
                {tier.bonusMode === 'FLAT_AMOUNT' ? (
                  <Input
                    type="text"
                    inputMode="decimal"
                    label="Flat Bonus ($)"
                    value={tier.flatBonusDollars}
                    disabled={!canEdit}
                    onChange={(e) =>
                      setEfficiencyTiers((prev) =>
                        prev.map((row, i) =>
                          i === idx ? { ...row, flatBonusDollars: e.target.value } : row,
                        ),
                      )
                    }
                  />
                ) : (
                  <Input
                    type="text"
                    inputMode="decimal"
                    label="Bonus ($/Flag Hr)"
                    value={tier.bonusPerFlaggedHourDollars}
                    disabled={!canEdit}
                    onChange={(e) =>
                      setEfficiencyTiers((prev) =>
                        prev.map((row, i) =>
                          i === idx
                            ? { ...row, bonusPerFlaggedHourDollars: e.target.value }
                            : row,
                        ),
                      )
                    }
                  />
                )}
                <Input
                  type="number"
                  step="1"
                  min="0"
                  label="Min Clocked Hrs"
                  value={tier.minClockedHours}
                  disabled={!canEdit}
                  onChange={(e) =>
                    setEfficiencyTiers((prev) =>
                      prev.map((row, i) =>
                        i === idx ? { ...row, minClockedHours: e.target.value } : row,
                      ),
                    )
                  }
                />
                {canEdit && (
                  <Button
                    type="button"
                    size="compact"
                    variant="ghost"
                    aria-label="Remove efficiency tier"
                    onClick={() =>
                      setEfficiencyTiers((prev) => prev.filter((_, i) => i !== idx))
                    }
                  >
                    <Trash2 className="h-4 w-4 text-[var(--urgent-fg)]" aria-hidden="true" />
                  </Button>
                )}
              </div>
            ))
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input
            type="date"
            label="Effective From (Optional)"
            value={effectiveFrom}
            disabled={!canEdit}
            onChange={(e) => setEffectiveFrom(e.target.value)}
          />
          <Input
            type="text"
            label="Internal Pay Plan Notes"
            placeholder="e.g. ASE Master bonus effective Q4"
            value={notes}
            disabled={!canEdit}
            onChange={(e) => setNotes(e.target.value)}
          />
        </div>
      </form>
    </ModalSheet>
  );
}
