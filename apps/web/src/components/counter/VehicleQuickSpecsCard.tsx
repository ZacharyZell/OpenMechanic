'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Check,
  Copy,
  Database,
  Edit3,
  ExternalLink,
  Gauge,
  Plus,
  Wrench,
} from 'lucide-react';
import type { ExternalRepairLink } from '@openmechanic/contracts';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  CardTitle,
  Input,
  ModalSheet,
} from '@/components/ui';
import {
  ApiError,
  vehicleSpecsApi,
  type VehicleServiceSpecRecord,
} from '@/lib/api-client';

export interface VehicleQuickSpecsCardProps {
  year?: number | null;
  make?: string | null;
  model?: string | null;
  engine?: string | null;
  vin?: string | null;
  repairLinks?: ExternalRepairLink[];
  repairDataUrlTemplate?: string | null;
  compact?: boolean;
}

function formatExternalTemplateUrl(
  template: string | null | undefined,
  params: {
    vin?: string | null;
    year?: number | null;
    make?: string | null;
    model?: string | null;
    engine?: string | null;
  },
): string | null {
  if (!template || !template.trim()) return null;
  try {
    const replaced = template
      .trim()
      .replace(/\{vin\}/gi, encodeURIComponent(params.vin ?? ''))
      .replace(/\{year\}/gi, encodeURIComponent(params.year ? String(params.year) : ''))
      .replace(/\{make\}/gi, encodeURIComponent(params.make ?? ''))
      .replace(/\{model\}/gi, encodeURIComponent(params.model ?? ''))
      .replace(/\{engine\}/gi, encodeURIComponent(params.engine ?? ''));
    const parsed = new URL(replaced);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function VehicleQuickSpecsCard({
  year,
  make,
  model,
  engine,
  vin,
  repairLinks = [],
  repairDataUrlTemplate,
  compact = false,
}: VehicleQuickSpecsCardProps) {
  const [loading, setLoading] = useState(false);
  const [spec, setSpec] = useState<VehicleServiceSpecRecord | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Add/Edit Spec Modal
  const [editOpen, setEditOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formOilVis, setFormOilVis] = useState('');
  const [formOilQt, setFormOilQt] = useState('');
  const [formOilFilter, setFormOilFilter] = useState('');
  const [formDrainTorque, setFormDrainTorque] = useState('');
  const [formLugTorque, setFormLugTorque] = useState('');
  const [formPsiFront, setFormPsiFront] = useState('');
  const [formPsiRear, setFormPsiRear] = useState('');
  const [formCoolant, setFormCoolant] = useState('');
  const [formTransFluid, setFormTransFluid] = useState('');
  const [formBrakeFluid, setFormBrakeFluid] = useState('');
  const [formFuelType, setFormFuelType] = useState('');
  const [formPlugGap, setFormPlugGap] = useState('');
  const [formBatteryGroup, setFormBatteryGroup] = useState('');
  const [formNotes, setFormNotes] = useState('');

  const loadSpecs = useCallback(async () => {
    if (!make || !model) {
      setSpec(null);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await vehicleSpecsApi.lookup({
        year: year ?? undefined,
        make,
        model,
        engine: engine || undefined,
      });
      setSpec(res.spec ?? res.candidates?.[0] ?? null);
    } catch {
      setSpec(null);
    } finally {
      setLoading(false);
    }
  }, [year, make, model, engine]);

  useEffect(() => {
    void loadSpecs();
  }, [loadSpecs]);

  function openEditor() {
    setFormOilVis(spec?.oil_viscosity ?? '');
    setFormOilQt(
      spec?.oil_capacity_quarts !== null && spec?.oil_capacity_quarts !== undefined
        ? String(spec.oil_capacity_quarts)
        : '',
    );
    setFormOilFilter(spec?.oil_filter_part ?? '');
    setFormDrainTorque(
      spec?.drain_plug_torque_ft_lb !== null &&
        spec?.drain_plug_torque_ft_lb !== undefined
        ? String(spec.drain_plug_torque_ft_lb)
        : '',
    );
    setFormLugTorque(
      spec?.lug_nut_torque_ft_lb !== null &&
        spec?.lug_nut_torque_ft_lb !== undefined
        ? String(spec.lug_nut_torque_ft_lb)
        : '',
    );
    setFormPsiFront(
      spec?.tire_psi_front !== null && spec?.tire_psi_front !== undefined
        ? String(spec.tire_psi_front)
        : '',
    );
    setFormPsiRear(
      spec?.tire_psi_rear !== null && spec?.tire_psi_rear !== undefined
        ? String(spec.tire_psi_rear)
        : '',
    );
    setFormCoolant(spec?.coolant_spec ?? '');
    setFormTransFluid(spec?.transmission_fluid_spec ?? '');
    setFormBrakeFluid(spec?.brake_fluid_spec ?? '');
    setFormFuelType(spec?.fuel_type ?? '');
    setFormPlugGap(spec?.spark_plug_gap_in ?? '');
    setFormBatteryGroup(spec?.battery_bci_group ?? '');
    setFormNotes(spec?.notes ?? '');
    setErrorMsg(null);
    setEditOpen(true);
  }

  async function handleSaveSpecs(e: React.FormEvent) {
    e.preventDefault();
    if (!make || !model) {
      setErrorMsg('Vehicle Make and Model are required to save quick-specs.');
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    try {
      const y = year ?? new Date().getFullYear();
      const optNum = (raw: string) => {
        const trimmed = raw.trim();
        if (!trimmed) return null;
        const n = Number(trimmed);
        return Number.isFinite(n) ? n : null;
      };
      const optInt = (raw: string) => {
        const n = optNum(raw);
        return n !== null ? Math.round(n) : null;
      };
      const res = await vehicleSpecsApi.upsert({
        year_from: spec?.year_from ?? y,
        year_to: spec?.year_to ?? y,
        make,
        model,
        engine: engine || null,
        oil_viscosity: formOilVis.trim() || null,
        oil_capacity_quarts: optNum(formOilQt),
        oil_filter_part: formOilFilter.trim() || null,
        drain_plug_torque_ft_lb: optInt(formDrainTorque),
        lug_nut_torque_ft_lb: optInt(formLugTorque),
        tire_psi_front: optInt(formPsiFront),
        tire_psi_rear: optInt(formPsiRear),
        coolant_spec: formCoolant.trim() || null,
        transmission_fluid_spec: formTransFluid.trim() || null,
        brake_fluid_spec: formBrakeFluid.trim() || null,
        fuel_type: formFuelType.trim() || null,
        spark_plug_gap_in: formPlugGap.trim() || null,
        battery_bci_group: formBatteryGroup.trim() || null,
        notes: formNotes.trim() || null,
      });
      setSpec(res.spec);
      setEditOpen(false);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to save vehicle service specs.',
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleCopyValue(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Ignore clipboard failure
    }
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey(null), 1500);
  }

  const customTemplateUrl = formatExternalTemplateUrl(repairDataUrlTemplate, {
    vin,
    year,
    make,
    model,
    engine,
  });

  const metricChips = spec
    ? [
        spec.oil_viscosity && {
          key: 'oil',
          label: 'Oil & Capacity',
          value: [
            spec.oil_viscosity,
            spec.oil_capacity_quarts !== null && spec.oil_capacity_quarts !== undefined
              ? `${String(spec.oil_capacity_quarts).replace(/\s*qt$/i, '').trim()} qt`
              : null,
          ]
            .filter(Boolean)
            .join(' · '),
        },
        spec.oil_filter_part && {
          key: 'filter',
          label: 'Oil Filter',
          value: spec.oil_filter_part,
        },
        spec.drain_plug_torque_ft_lb !== null && {
          key: 'drain',
          label: 'Drain Plug Torque',
          value: `${spec.drain_plug_torque_ft_lb} ft-lb`,
        },
        spec.lug_nut_torque_ft_lb !== null && {
          key: 'lug',
          label: 'Lug Nut Torque',
          value: `${spec.lug_nut_torque_ft_lb} ft-lb`,
        },
        (spec.tire_psi_front !== null || spec.tire_psi_rear !== null) && {
          key: 'psi',
          label: 'Tire PSI (F / R)',
          value: `${spec.tire_psi_front ?? '—'} / ${spec.tire_psi_rear ?? '—'} PSI`,
        },
        spec.coolant_spec && {
          key: 'coolant',
          label: 'Coolant',
          value: spec.coolant_spec,
        },
        spec.transmission_fluid_spec && {
          key: 'trans-fluid',
          label: 'Transmission Fluid',
          value: spec.transmission_fluid_spec,
        },
        spec.brake_fluid_spec && {
          key: 'brake-fluid',
          label: 'Brake Fluid',
          value: spec.brake_fluid_spec,
        },
        spec.fuel_type && {
          key: 'fuel-type',
          label: 'Fuel Type',
          value: spec.fuel_type,
        },
        spec.spark_plug_gap_in && {
          key: 'plugs',
          label: 'Spark Plug Gap',
          value: `${spec.spark_plug_gap_in}"`,
        },
        spec.battery_bci_group && {
          key: 'battery',
          label: 'Battery BCI',
          value: `Group ${spec.battery_bci_group}`,
        },
      ].filter((x): x is { key: string; label: string; value: string } => Boolean(x))
    : [];

  return (
    <>
      <Card
        density={compact ? 'compact' : 'touch'}
        padding="md"
        data-testid="z42-vehicle-quick-specs"
        className="flex flex-col gap-3 min-w-0 w-full max-w-full"
      >
        <CardHeader className="mb-0 flex-wrap">
          <div className="flex items-center gap-2 min-w-0">
            <Gauge
              className="h-4 w-4 text-[var(--accent-primary)] shrink-0"
              aria-hidden="true"
            />
            <CardTitle className="truncate">
              Quick Service Specs
              {make && model ? ` · ${year ?? ''} ${make} ${model}`.trim() : ''}
            </CardTitle>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {make && model && (
              <Link
                href={`/counter/data-hub?make=${encodeURIComponent(make)}&model=${encodeURIComponent(model)}${year ? `&year=${year}` : ''}${engine ? `&engine=${encodeURIComponent(engine)}` : ''}`}
                data-testid="quick-spec-data-hub-link"
                className="inline-flex items-center gap-1 min-h-[44px] px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[13px] font-semibold text-[var(--accent-primary)] hover:bg-[var(--bg-surface-alt)]"
              >
                <Database className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Data Hub</span>
              </Link>
            )}
            <Button
              type="button"
              variant="secondary"
              size="md"
              className="min-h-[44px]"
              onClick={openEditor}
              leftIcon={
                spec ? (
                  <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                )
              }
              data-testid="edit-vehicle-specs-btn"
            >
              {spec ? 'Edit Specs' : 'Add Quick Specs'}
            </Button>
          </div>
        </CardHeader>

        {loading ? (
          <div className="text-[13px] text-[var(--text-muted)] py-2">
            Looking up fluid capacities &amp; torque specs...
          </div>
        ) : metricChips.length === 0 ? (
          <div className="text-[13px] text-[var(--text-secondary)]">
            No saved quick-specs for this YMM yet. Click <strong>Add Quick Specs</strong> to store oil viscosity, drain/lug torques, and tire PSI for the team.
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
            {metricChips.map((chip) => {
              const copied = copiedKey === chip.key;
              return (
                <button
                  key={chip.key}
                  type="button"
                  onClick={() => void handleCopyValue(chip.key, chip.value)}
                  data-testid={`quick-spec-chip-${chip.key}`}
                  title="Click to copy spec"
                  className="min-h-[48px] rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-alt)] px-2.5 py-2 text-left flex flex-col gap-0.5 cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-1 text-xs font-bold uppercase text-[var(--text-muted)]">
                    <span className="truncate">{chip.label}</span>
                    {copied ? (
                      <Check
                        className="h-3.5 w-3.5 text-[var(--pass-fg)] shrink-0"
                        aria-hidden="true"
                      />
                    ) : (
                      <Copy className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    )}
                  </div>
                  <div className="text-[13px] font-bold text-[var(--text-primary)] tabular-nums mono-code truncate">
                    {chip.value}
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {spec?.notes && (
          <div className="text-[13px] text-[var(--text-secondary)] border-t border-[var(--border-subtle)] pt-1.5">
            <strong>Tech Note:</strong> {spec.notes}
          </div>
        )}

        {(customTemplateUrl || repairLinks.length > 0) && (
          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--border-subtle)]">
            <span className="text-[13px] font-bold text-[var(--text-muted)] flex items-center gap-1 mr-1">
              <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Repair Data:</span>
            </span>
            {customTemplateUrl && (
              <a
                href={customTemplateUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="quick-spec-custom-repair-link"
                className="inline-flex items-center gap-1 min-h-[44px] px-3 rounded-lg border border-[var(--accent-solid)] bg-[var(--bg-canvas)] text-[13px] font-bold text-[var(--accent-primary)] hover:bg-[var(--bg-surface-alt)]"
              >
                <span>Open Shop Repair Data</span>
                <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              </a>
            )}
            {repairLinks.map((link) => (
              <a
                key={link.provider}
                href={link.url}
                target="_blank"
                rel="noopener noreferrer"
                data-testid={`quick-spec-link-${link.provider}`}
                className="inline-flex items-center gap-1 min-h-[44px] px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[13px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)]"
              >
                <span>{link.label}</span>
                <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              </a>
            ))}
            <Badge variant="outline" size="sm">
              BYO Subscription
            </Badge>
          </div>
        )}
      </Card>

      <ModalSheet
        open={editOpen}
        onClose={() => setEditOpen(false)}
        title="Save Objective Vehicle Service Specs"
        description={`${year ?? ''} ${make ?? ''} ${model ?? ''} ${engine ?? ''}`.trim()}
      >
        <form
          onSubmit={(e) => void handleSaveSpecs(e)}
          className="flex flex-col gap-3"
        >
          {errorMsg && (
            <div
              role="alert"
              className="rounded border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-2.5 py-1.5 text-xs font-semibold"
            >
              {errorMsg}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <Input
              label="Oil Viscosity"
              mono
              value={formOilVis}
              onChange={(e) => setFormOilVis(e.target.value)}
              placeholder="0W-20"
              data-testid="spec-input-oil-viscosity"
            />
            <Input
              label="Oil Capacity (qt)"
              type="number"
              step="0.1"
              className="tabular-nums"
              value={formOilQt}
              onChange={(e) => setFormOilQt(e.target.value)}
              placeholder="4.7"
              data-testid="spec-input-oil-quarts"
            />
            <Input
              label="Oil Filter #"
              mono
              value={formOilFilter}
              onChange={(e) => setFormOilFilter(e.target.value)}
              placeholder="PH7317"
            />
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <Input
              label="Drain Plug (ft-lb)"
              type="number"
              className="tabular-nums"
              value={formDrainTorque}
              onChange={(e) => setFormDrainTorque(e.target.value)}
              placeholder="29"
              data-testid="spec-input-drain-torque"
            />
            <Input
              label="Lug Torque (ft-lb)"
              type="number"
              className="tabular-nums"
              value={formLugTorque}
              onChange={(e) => setFormLugTorque(e.target.value)}
              placeholder="80"
              data-testid="spec-input-lug-torque"
            />
            <Input
              label="Front Tire PSI"
              type="number"
              className="tabular-nums"
              value={formPsiFront}
              onChange={(e) => setFormPsiFront(e.target.value)}
              placeholder="33"
            />
            <Input
              label="Rear Tire PSI"
              type="number"
              className="tabular-nums"
              value={formPsiRear}
              onChange={(e) => setFormPsiRear(e.target.value)}
              placeholder="33"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <Input
              label="Coolant Spec"
              value={formCoolant}
              onChange={(e) => setFormCoolant(e.target.value)}
              placeholder="Honda Type 2 Blue"
            />
            <Input
              label="Transmission Fluid Spec"
              value={formTransFluid}
              onChange={(e) => setFormTransFluid(e.target.value)}
              placeholder="Honda HCF-2 CVT"
              data-testid="spec-input-transmission-fluid"
            />
            <Input
              label="Brake Fluid Spec"
              value={formBrakeFluid}
              onChange={(e) => setFormBrakeFluid(e.target.value)}
              placeholder="DOT 3 / DOT 4 LV"
              data-testid="spec-input-brake-fluid"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <Input
              label="Fuel Type"
              value={formFuelType}
              onChange={(e) => setFormFuelType(e.target.value)}
              placeholder="Gasoline / Hybrid / Diesel"
              data-testid="spec-input-fuel-type"
            />
            <Input
              label="Spark Plug Gap (in)"
              mono
              value={formPlugGap}
              onChange={(e) => setFormPlugGap(e.target.value)}
              placeholder="0.044"
            />
            <Input
              label="Battery BCI Group"
              mono
              value={formBatteryGroup}
              onChange={(e) => setFormBatteryGroup(e.target.value)}
              placeholder="51R"
            />
          </div>

          <Input
            label="Objective Service Note (optional)"
            value={formNotes}
            onChange={(e) => setFormNotes(e.target.value)}
            placeholder="Verify level with warm engine..."
          />

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              size="md"
              onClick={() => setEditOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="md"
              loading={saving}
              data-testid="submit-vehicle-specs-btn"
            >
              Save Quick Specs
            </Button>
          </div>
        </form>
      </ModalSheet>
    </>
  );
}
