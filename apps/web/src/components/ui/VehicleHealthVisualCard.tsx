'use client';

import React from 'react';
import {
  AlertTriangle,
  BatteryCharging,
  CheckCircle2,
  Disc,
  Gauge,
  OctagonAlert,
} from 'lucide-react';
import type {
  BatteryHealthStatus,
  VehicleHealthMeasurements,
} from '@openmechanic/contracts';
import { Badge } from './Badge';
import { Card, CardHeader, CardTitle } from './Card';

export interface VehicleHealthVisualCardProps {
  measurements?: VehicleHealthMeasurements | null;
  title?: string;
  density?: 'compact' | 'touch' | 'portal';
  className?: string;
  testId?: string;
}

type HealthLevel = 'PASS' | 'MONITOR' | 'URGENT' | 'NONE';

function treadHealth(tread32nds: number | null | undefined): HealthLevel {
  if (tread32nds === null || tread32nds === undefined) return 'NONE';
  if (tread32nds <= 3) return 'URGENT';
  if (tread32nds <= 5) return 'MONITOR';
  return 'PASS';
}

function brakeHealth(mm: number | null | undefined): HealthLevel {
  if (mm === null || mm === undefined) return 'NONE';
  if (mm <= 3) return 'URGENT';
  if (mm <= 5) return 'MONITOR';
  return 'PASS';
}

function batteryHealth(status: BatteryHealthStatus | null | undefined): HealthLevel {
  if (!status) return 'NONE';
  if (status === 'REPLACE') return 'URGENT';
  if (status === 'MARGINAL') return 'MONITOR';
  return 'PASS';
}

function levelClasses(level: HealthLevel): string {
  switch (level) {
    case 'PASS':
      return 'border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)]';
    case 'MONITOR':
      return 'border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)]';
    case 'URGENT':
      return 'border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)]';
    default:
      return 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]';
  }
}

function LevelPill({
  level,
  label,
}: {
  level: HealthLevel;
  label?: string;
}) {
  if (level === 'NONE') {
    return <Badge variant="neutral">—</Badge>;
  }
  if (level === 'PASS') {
    return (
      <Badge variant="pass">
        <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
        <span>{label ?? 'GOOD'}</span>
      </Badge>
    );
  }
  if (level === 'MONITOR') {
    return (
      <Badge variant="monitor">
        <AlertTriangle className="h-3 w-3" aria-hidden="true" />
        <span>{label ?? 'SOON'}</span>
      </Badge>
    );
  }
  return (
    <Badge variant="urgent">
      <OctagonAlert className="h-3 w-3" aria-hidden="true" />
      <span>{label ?? 'REPLACE'}</span>
    </Badge>
  );
}

const CORNERS: Array<{
  key: 'fl' | 'fr' | 'rl' | 'rr';
  brakeKey: 'fl_mm' | 'fr_mm' | 'rl_mm' | 'rr_mm';
  label: string;
}> = [
  { key: 'fl', brakeKey: 'fl_mm', label: 'Front Left (FL)' },
  { key: 'fr', brakeKey: 'fr_mm', label: 'Front Right (FR)' },
  { key: 'rl', brakeKey: 'rl_mm', label: 'Rear Left (RL)' },
  { key: 'rr', brakeKey: 'rr_mm', label: 'Rear Right (RR)' },
];

/**
 * Daylight + Under-Lift WCAG-compliant visual matrix for Tire Tread / PSI / DOT,
 * Brake Pad Thickness (mm), and 12V Battery Health (CCA & Voltage).
 */
export function VehicleHealthVisualCard({
  measurements,
  title = 'Tire, Brake & Battery Health',
  density = 'portal',
  className = '',
  testId,
}: VehicleHealthVisualCardProps) {
  const hasTires = Boolean(
    measurements?.tires &&
      Object.values(measurements.tires).some(
        (t) =>
          t &&
          (t.tread_32nds != null || t.pressure_psi != null || Boolean(t.dot_code)),
      ),
  );
  const hasBrakes = Boolean(
    measurements?.brakes &&
      Object.values(measurements.brakes).some((v) => v != null),
  );
  const hasBattery = Boolean(
    measurements?.battery &&
      (measurements.battery.measured_cca != null ||
        measurements.battery.rated_cca != null ||
        measurements.battery.voltage != null ||
        measurements.battery.health_status != null),
  );

  if (!hasTires && !hasBrakes && !hasBattery) {
    return null;
  }

  const batStatus = measurements?.battery?.health_status ?? null;
  const batLevel = batteryHealth(batStatus);

  return (
    <Card
      density={density}
      padding="md"
      className={`flex flex-col gap-3.5 ${className}`.trim()}
      data-testid={testId}
    >
      <CardHeader className="mb-0">
        <div className="flex items-center gap-2">
          <Gauge className="h-4 w-4 text-[var(--accent-primary)] shrink-0" aria-hidden="true" />
          <CardTitle>{title}</CardTitle>
        </div>
      </CardHeader>

      {(hasTires || hasBrakes) && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {CORNERS.map(({ key, brakeKey, label }) => {
            const tire = measurements?.tires?.[key];
            const brakeMm = measurements?.brakes?.[brakeKey];
            const tLvl = treadHealth(tire?.tread_32nds);
            const bLvl = brakeHealth(brakeMm);
            const worst: HealthLevel =
              tLvl === 'URGENT' || bLvl === 'URGENT'
                ? 'URGENT'
                : tLvl === 'MONITOR' || bLvl === 'MONITOR'
                  ? 'MONITOR'
                  : tLvl === 'PASS' || bLvl === 'PASS'
                    ? 'PASS'
                    : 'NONE';

            return (
              <div
                key={key}
                className={`rounded-lg border-2 p-2.5 flex flex-col gap-1.5 ${levelClasses(worst)}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold uppercase tracking-wide">
                    {label}
                  </span>
                  <LevelPill level={worst} />
                </div>
                <div className="grid grid-cols-2 gap-2 text-xs tabular-nums">
                  <div className="flex flex-col">
                    <span className="font-medium">Tread / PSI</span>
                    <span className="font-bold">
                      {tire?.tread_32nds != null ? `${tire.tread_32nds}/32"` : '—'}
                      {tire?.pressure_psi != null ? ` · ${tire.pressure_psi} PSI` : ''}
                    </span>
                  </div>
                  <div className="flex flex-col">
                    <span className="font-medium inline-flex items-center gap-1">
                      <Disc className="h-3 w-3" aria-hidden="true" />
                      <span>Brake Pad</span>
                    </span>
                    <span className="font-bold">
                      {brakeMm != null ? `${brakeMm} mm` : '—'}
                    </span>
                  </div>
                </div>
                {tire?.dot_code && (
                  <div className="text-[11px] mono-code font-medium">
                    DOT: {tire.dot_code}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {hasBattery && (
        <div
          className={`rounded-lg border-2 p-3 flex flex-wrap items-center justify-between gap-2 ${levelClasses(batLevel)}`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <BatteryCharging className="h-4 w-4 shrink-0" aria-hidden="true" />
            <div className="flex flex-col min-w-0">
              <span className="text-xs font-bold uppercase tracking-wide">
                12V Starting &amp; Charging Battery
              </span>
              <span className="text-xs sm:text-sm font-semibold tabular-nums">
                {measurements?.battery?.measured_cca != null
                  ? `${measurements.battery.measured_cca}`
                  : '—'}
                {measurements?.battery?.rated_cca != null
                  ? ` / ${measurements.battery.rated_cca} CCA`
                  : ' CCA'}
                {measurements?.battery?.voltage != null
                  ? ` · ${measurements.battery.voltage.toFixed(1)}V`
                  : ''}
              </span>
            </div>
          </div>
          <LevelPill level={batLevel} label={batStatus ?? undefined} />
        </div>
      )}
    </Card>
  );
}
