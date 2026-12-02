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

function wheelFill(level: HealthLevel): string {
  switch (level) {
    case 'PASS':
      return 'var(--pass-solid)';
    case 'MONITOR':
      return 'var(--monitor-solid)';
    case 'URGENT':
      return 'var(--urgent-solid)';
    default:
      return 'var(--border-strong)';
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
    return <Badge variant="neutral">Not Checked</Badge>;
  }
  if (level === 'PASS') {
    return (
      <Badge variant="pass">
        <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
        <span>{label ?? 'Good'}</span>
      </Badge>
    );
  }
  if (level === 'MONITOR') {
    return (
      <Badge variant="monitor">
        <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
        <span>{label ?? 'Check Soon'}</span>
      </Badge>
    );
  }
  return (
    <Badge variant="urgent">
      <OctagonAlert className="h-3.5 w-3.5" aria-hidden="true" />
      <span>{label ?? 'Needs Brake / Tire Service'}</span>
    </Badge>
  );
}

function cornerWorstLevel(
  measurements: VehicleHealthMeasurements | null | undefined,
  key: 'fl' | 'fr' | 'rl' | 'rr',
  brakeKey: 'fl_mm' | 'fr_mm' | 'rl_mm' | 'rr_mm',
): HealthLevel {
  const tLvl = treadHealth(measurements?.tires?.[key]?.tread_32nds);
  const bLvl = brakeHealth(measurements?.brakes?.[brakeKey]);
  if (tLvl === 'URGENT' || bLvl === 'URGENT') return 'URGENT';
  if (tLvl === 'MONITOR' || bLvl === 'MONITOR') return 'MONITOR';
  if (tLvl === 'PASS' || bLvl === 'PASS') return 'PASS';
  return 'NONE';
}

function CornerCallout({
  measurements,
  cornerKey,
  brakeKey,
  label,
}: {
  measurements: VehicleHealthMeasurements | null | undefined;
  cornerKey: 'fl' | 'fr' | 'rl' | 'rr';
  brakeKey: 'fl_mm' | 'fr_mm' | 'rl_mm' | 'rr_mm';
  label: string;
}) {
  const tire = measurements?.tires?.[cornerKey];
  const brakeMm = measurements?.brakes?.[brakeKey];
  const worst = cornerWorstLevel(measurements, cornerKey, brakeKey);

  return (
    <div
      className={`rounded-lg border-2 p-2.5 flex flex-col gap-1.5 ${levelClasses(worst)}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <span className="text-[13px] font-bold uppercase tracking-wide">
          {label}
        </span>
        <LevelPill level={worst} />
      </div>
      <div className="grid grid-cols-2 gap-2 text-[13px] tabular-nums">
        <div className="flex flex-col">
          <span className="font-medium">Tread / PSI</span>
          <span className="font-bold">
            {tire?.tread_32nds != null ? `${tire.tread_32nds}/32"` : '—'}
            {tire?.pressure_psi != null ? ` · ${tire.pressure_psi} PSI` : ''}
          </span>
        </div>
        <div className="flex flex-col">
          <span className="font-medium inline-flex items-center gap-1">
            <Disc className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Brake Pad</span>
          </span>
          <span className="font-bold">
            {brakeMm != null ? `${brakeMm} mm` : '—'}
          </span>
        </div>
      </div>
      {tire?.dot_code && (
        <div className="text-xs mono-code font-medium">
          DOT: {tire.dot_code}
        </div>
      )}
    </div>
  );
}

function CarSilhouetteSvg({
  flLevel,
  frLevel,
  rlLevel,
  rrLevel,
}: {
  flLevel: HealthLevel;
  frLevel: HealthLevel;
  rlLevel: HealthLevel;
  rrLevel: HealthLevel;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
      <svg
        viewBox="0 0 140 220"
        className="w-24 sm:w-28 h-auto"
        role="img"
        aria-label="Top-down vehicle inspection diagram showing front and rear tire/brake status"
        data-testid="vehicle-silhouette-svg"
      >
        {/* Front indicator label */}
        <text
          x="70"
          y="14"
          textAnchor="middle"
          fontSize="12"
          fontWeight="700"
          fill="var(--text-secondary)"
        >
          FRONT
        </text>

        {/* 4 Color-Coded Wheels (FL, FR, RL, RR) */}
        <rect x="14" y="42" width="14" height="36" rx="4" fill={wheelFill(flLevel)} />
        <rect x="112" y="42" width="14" height="36" rx="4" fill={wheelFill(frLevel)} />
        <rect x="14" y="144" width="14" height="36" rx="4" fill={wheelFill(rlLevel)} />
        <rect x="112" y="144" width="14" height="36" rx="4" fill={wheelFill(rrLevel)} />

        {/* Axles */}
        <line x1="28" y1="60" x2="112" y2="60" stroke="var(--border-subtle)" strokeWidth="2" />
        <line x1="28" y1="162" x2="112" y2="162" stroke="var(--border-subtle)" strokeWidth="2" />

        {/* Car Body Shell */}
        <rect
          x="31"
          y="22"
          width="78"
          height="178"
          rx="22"
          fill="var(--bg-surface-alt)"
          stroke="var(--border-strong)"
          strokeWidth="2"
        />

        {/* Windshield & Rear Glass */}
        <path
          d="M42 66 Q70 54 98 66 L93 90 Q70 84 47 90 Z"
          fill="var(--bg-surface)"
          stroke="var(--border-strong)"
          strokeWidth="1.5"
        />
        <rect
          x="45"
          y="96"
          width="50"
          height="46"
          rx="8"
          fill="var(--bg-canvas)"
          stroke="var(--border-subtle)"
          strokeWidth="1.2"
        />
        <path
          d="M47 148 Q70 153 93 148 L96 168 Q70 175 44 168 Z"
          fill="var(--bg-surface)"
          stroke="var(--border-strong)"
          strokeWidth="1.5"
        />

        {/* Corner Labels */}
        <text x="21" y="36" textAnchor="middle" fontSize="12" fontWeight="700" fill="var(--text-secondary)">
          FL
        </text>
        <text x="119" y="36" textAnchor="middle" fontSize="12" fontWeight="700" fill="var(--text-secondary)">
          FR
        </text>
        <text x="21" y="196" textAnchor="middle" fontSize="12" fontWeight="700" fill="var(--text-secondary)">
          RL
        </text>
        <text x="119" y="196" textAnchor="middle" fontSize="12" fontWeight="700" fill="var(--text-secondary)">
          RR
        </text>
      </svg>
    </div>
  );
}

/**
 * Daylight + Under-Lift WCAG-compliant visual matrix for Tire Tread / PSI / DOT,
 * Brake Pad Thickness (mm), and 12V Battery Health (CCA & Voltage) with top-down
 * car silhouette SVG.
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

  const flLevel = cornerWorstLevel(measurements, 'fl', 'fl_mm');
  const frLevel = cornerWorstLevel(measurements, 'fr', 'fr_mm');
  const rlLevel = cornerWorstLevel(measurements, 'rl', 'rl_mm');
  const rrLevel = cornerWorstLevel(measurements, 'rr', 'rr_mm');

  const batStatus = measurements?.battery?.health_status ?? null;
  const batLevel = batteryHealth(batStatus);
  const batLabel =
    batStatus === 'GOOD'
      ? 'Good'
      : batStatus === 'MARGINAL'
        ? 'Replace Soon'
        : batStatus === 'REPLACE'
          ? 'Needs Attention'
          : undefined;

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
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-center">
          {/* Center Top-Down Car Silhouette (top on mobile, middle column on sm+) */}
          <div className="sm:order-2 sm:col-span-4 flex justify-center">
            <CarSilhouetteSvg
              flLevel={flLevel}
              frLevel={frLevel}
              rlLevel={rlLevel}
              rrLevel={rrLevel}
            />
          </div>

          {/* Left Corners: FL & RL */}
          <div className="sm:order-1 sm:col-span-4 grid grid-cols-2 sm:grid-cols-1 gap-2.5">
            <CornerCallout
              measurements={measurements}
              cornerKey="fl"
              brakeKey="fl_mm"
              label="Front Left (FL)"
            />
            <CornerCallout
              measurements={measurements}
              cornerKey="rl"
              brakeKey="rl_mm"
              label="Rear Left (RL)"
            />
          </div>

          {/* Right Corners: FR & RR */}
          <div className="sm:order-3 sm:col-span-4 grid grid-cols-2 sm:grid-cols-1 gap-2.5">
            <CornerCallout
              measurements={measurements}
              cornerKey="fr"
              brakeKey="fr_mm"
              label="Front Right (FR)"
            />
            <CornerCallout
              measurements={measurements}
              cornerKey="rr"
              brakeKey="rr_mm"
              label="Rear Right (RR)"
            />
          </div>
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
          <LevelPill level={batLevel} label={batLabel} />
        </div>
      )}
    </Card>
  );
}
