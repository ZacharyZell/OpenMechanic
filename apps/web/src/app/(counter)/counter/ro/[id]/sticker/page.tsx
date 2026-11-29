'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft, Printer, RefreshCw, Tag } from 'lucide-react';
import { Badge, Button, Card, Input } from '@/components/ui';
import {
  ApiError,
  stickersApi,
  type OilStickerPayload,
} from '@/lib/api-client';

const MILEAGE_PRESETS = [3000, 5000, 7500, 10000];
const MONTH_PRESETS = [3, 6, 12];

export default function RoSticker2x2Page() {
  const params = useParams<{ id: string }>();
  const roId = params.id;

  const [intervalMiles, setIntervalMiles] = useState('5000');
  const [intervalMonths, setIntervalMonths] = useState('6');
  const [oilSpec, setOilSpec] = useState('');
  const [sticker, setSticker] = useState<OilStickerPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadSticker = useCallback(
    async (opts?: {
      miles?: number;
      months?: number;
      spec?: string;
      initSpec?: boolean;
    }) => {
      if (!roId) return;
      setLoading(true);
      setErrorMsg(null);
      try {
        const res = await stickersApi.getStickers(roId, {
          interval_miles: opts?.miles,
          interval_months: opts?.months,
          oil_spec: opts?.spec?.trim() || undefined,
        });
        setSticker(res);
        if (opts?.initSpec && res.oilSpec) {
          setOilSpec(res.oilSpec);
        }
        if (res.intervalMiles !== undefined && opts?.initSpec) {
          setIntervalMiles(String(res.intervalMiles));
        }
        if (res.intervalMonths !== undefined && opts?.initSpec) {
          setIntervalMonths(String(res.intervalMonths));
        }
      } catch (err) {
        setErrorMsg(
          err instanceof ApiError
            ? err.message
            : 'Unable to load 2x2 thermal sticker preview.',
        );
      } finally {
        setLoading(false);
      }
    },
    [roId],
  );

  useEffect(() => {
    void loadSticker({ initSpec: true });
  }, [loadSticker]);

  function handleApplyControls(
    nextMiles = intervalMiles,
    nextMonths = intervalMonths,
    nextSpec = oilSpec,
  ) {
    const parsedMiles = Math.max(500, Number.parseInt(nextMiles, 10) || 5000);
    const parsedMonths = Math.max(1, Number.parseInt(nextMonths, 10) || 6);
    void loadSticker({
      miles: parsedMiles,
      months: parsedMonths,
      spec: nextSpec,
    });
  }

  const unit = sticker?.odometerUnit ?? 'MI';

  return (
    <div
      className="flex flex-col gap-4 max-w-4xl mx-auto"
      data-testid="z56-oil-sticker-2x2"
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
              <Tag
                className="h-4 w-4 text-[var(--accent-primary)] shrink-0"
                aria-hidden="true"
              />
              <span>
                Thermal 2&times;2 Oil Service Sticker
                {sticker ? ` · RO #${sticker.roNumber}` : ''}
              </span>
            </h1>
            <p className="text-xs text-[var(--text-secondary)]">
              2&Prime;&times;2&Prime; square static-cling / direct-thermal reminder print view.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="compact"
            loading={loading}
            onClick={() => handleApplyControls()}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            Update Preview
          </Button>
          <Button
            type="button"
            variant="primary"
            size="compact"
            disabled={!sticker}
            onClick={() => window.print()}
            leftIcon={<Printer className="h-3.5 w-3.5" aria-hidden="true" />}
            data-testid="sticker-print-btn"
          >
            Print 2x2 Sticker
          </Button>
        </div>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="no-print rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3.5 py-2 text-xs sm:text-sm font-semibold"
        >
          {errorMsg}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-start">
        <Card
          density="compact"
          padding="md"
          className="no-print md:col-span-7 flex flex-col gap-3"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-[var(--text-primary)]">
              Service Reminder Interval &amp; Oil Spec
            </h2>
            <Badge variant="outline" size="sm" mono>
              @page om-sticker-2x2
            </Badge>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <Input
                label={`Interval (${unit})`}
                type="number"
                mono
                value={intervalMiles}
                onChange={(e) => setIntervalMiles(e.target.value)}
              />
              <div className="flex flex-wrap gap-1">
                {MILEAGE_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => {
                      const str = String(preset);
                      setIntervalMiles(str);
                      handleApplyControls(str, intervalMonths, oilSpec);
                    }}
                    className="min-h-[26px] px-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-alt)] text-[11px] font-semibold tabular-nums text-[var(--text-primary)] cursor-pointer"
                  >
                    +{preset.toLocaleString()} {unit}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <Input
                label="Interval (Months)"
                type="number"
                mono
                value={intervalMonths}
                onChange={(e) => setIntervalMonths(e.target.value)}
              />
              <div className="flex flex-wrap gap-1">
                {MONTH_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => {
                      const str = String(preset);
                      setIntervalMonths(str);
                      handleApplyControls(intervalMiles, str, oilSpec);
                    }}
                    className="min-h-[26px] px-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-alt)] text-[11px] font-semibold tabular-nums text-[var(--text-primary)] cursor-pointer"
                  >
                    +{preset} mo
                  </button>
                ))}
              </div>
            </div>
          </div>

          <Input
            label="Oil / Fluid Specification"
            value={oilSpec}
            onChange={(e) => setOilSpec(e.target.value)}
            placeholder="0W-20 Full Synthetic"
          />
        </Card>

        <Card
          density="compact"
          padding="md"
          className="md:col-span-5 flex flex-col items-center gap-3 print:border-none print:shadow-none print:p-0 print:bg-transparent"
        >
          <div className="no-print w-full flex items-center justify-between text-xs">
            <span className="font-bold text-[var(--text-secondary)] uppercase tracking-wide">
              2&Prime;&times;2&Prime; Thermal Preview
            </span>
            <span className="mono-code text-[var(--text-muted)]">2in &times; 2in</span>
          </div>

          {loading && !sticker ? (
            <div className="no-print py-8 text-xs text-[var(--text-muted)]">
              Generating 2x2 thermal sticker...
            </div>
          ) : sticker ? (
            <div
              className="thermal-sticker-2x2 w-[240px] h-[240px] rounded-md border-2 border-slate-900 bg-white text-slate-950 p-3 flex flex-col justify-between shadow-sm"
              data-testid="sticker-preview-card"
            >
              <div className="border-b-2 border-slate-900 pb-1.5">
                <div className="text-xs font-black uppercase tracking-tight leading-tight truncate text-slate-950">
                  {sticker.shopName}
                </div>
                <div className="flex items-center justify-between gap-1 text-[10px] font-bold text-slate-700 mono-code mt-0.5">
                  <span className="truncate">{sticker.shopPhone}</span>
                  <span className="shrink-0 text-slate-950">RO #{sticker.roNumber}</span>
                </div>
              </div>

              <div className="my-auto text-center py-2">
                <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-700">
                  NEXT OIL SERVICE DUE
                </div>
                <div className="text-2xl font-black leading-none tracking-tight tabular-nums text-slate-950 mt-1">
                  {sticker.nextServiceMileage !== null
                    ? `${sticker.nextServiceMileage.toLocaleString()} ${unit}`
                    : sticker.nextServiceDate}
                </div>
                <div className="text-xs font-bold tabular-nums text-slate-800 mt-1">
                  OR {sticker.nextServiceDate}
                </div>
                <div className="mt-2 inline-block rounded border border-slate-900 px-2 py-0.5 text-[11px] font-extrabold text-slate-950">
                  {sticker.oilSpec}
                </div>
              </div>

              <div className="border-t border-slate-400 pt-1.5 flex flex-col gap-0.5 text-[10px] font-bold text-slate-900">
                <div className="truncate">{sticker.vehicleDisplay}</div>
                <div className="flex items-center justify-between gap-1 mono-code text-slate-700">
                  <span className="truncate">
                    {sticker.plate || (sticker.vin ? `VIN *${sticker.vin.slice(-6)}` : '—')}
                  </span>
                  <span className="shrink-0">{sticker.serviceDate}</span>
                </div>
              </div>
            </div>
          ) : null}
        </Card>
      </div>
    </div>
  );
}
