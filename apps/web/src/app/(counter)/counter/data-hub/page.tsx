'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  BookOpen,
  Clock,
  Database,
  ExternalLink,
  Gauge,
  RefreshCw,
  ScanBarcode,
  Search,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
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
  dataHubApi,
  dispatchApi,
  intakeApi,
  type CommercialLaborProvider,
  type NhtsaSyncRunDto,
  type UnifiedLaborSearchResponse,
  type VehicleDossierResponse,
  type VehicleServiceSpecRecord,
} from '@/lib/api-client';
import {
  normalizeDispatchCards,
  type NormalizedDispatchCard,
} from '@/components/counter/ro-types';

type DataHubView = 'overview' | 'catalog' | 'labor' | 'nhtsa' | 'adapters';

export default function AutomotiveDataHubPage() {
  const [view, setView] = useState<DataHubView>('overview');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [activeRos, setActiveRos] = useState<NormalizedDispatchCard[]>([]);
  const [selectedRoId, setSelectedRoId] = useState('');
  const [year, setYear] = useState('2019');
  const [make, setMake] = useState('Honda');
  const [model, setModel] = useState('Accord');
  const [engine, setEngine] = useState('');
  const [mileage, setMileage] = useState('60000');
  const [keyword, setKeyword] = useState('brake');

  const [dossier, setDossier] = useState<VehicleDossierResponse | null>(null);
  const [specsCatalogTotal, setSpecsCatalogTotal] = useState<number>(0);
  const [specsCatalogItems, setSpecsCatalogItems] = useState<
    VehicleServiceSpecRecord[]
  >([]);
  const [catalogFilter, setCatalogFilter] = useState('');

  const [laborSearch, setLaborSearch] =
    useState<UnifiedLaborSearchResponse | null>(null);
  const [feedUrlInput, setFeedUrlInput] = useState(
    'https://static.nhtsa.gov/odi/ffdd/tsbs/TSBS_RECEIVED_2020-2024.txt',
  );
  const [lastSyncRun, setLastSyncRun] = useState<NhtsaSyncRunDto | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannedVin, setScannedVin] = useState('');

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const qs = new URLSearchParams(window.location.search);
      const qYear = qs.get('year');
      const qMake = qs.get('make');
      const qModel = qs.get('model');
      const qEngine = qs.get('engine');
      const qMileage = qs.get('mileage');
      if (qYear) setYear(qYear);
      if (qMake) setMake(qMake);
      if (qModel) setModel(qModel);
      if (qEngine) setEngine(qEngine);
      if (qMileage) setMileage(qMileage);
    }
    dispatchApi
      .list()
      .then((res) => setActiveRos(normalizeDispatchCards(res)))
      .catch(() => undefined);
  }, []);

  const loadDossierAndLabor = useCallback(
    async (overrides?: {
      roId?: string;
      y?: string;
      mk?: string;
      md?: string;
      eng?: string;
      odo?: string;
      kw?: string;
    }) => {
      setLoading(true);
      setErrorMsg(null);
      try {
        const useRoId = overrides?.roId ?? selectedRoId;
        const rawYear = overrides?.y ?? year;
        const parsedYear = rawYear.trim()
          ? Number.parseInt(rawYear.trim(), 10)
          : undefined;
        const rawMileage = overrides?.odo ?? mileage;
        const parsedMileage = rawMileage.trim()
          ? Number.parseInt(rawMileage.trim(), 10)
          : undefined;
        const mk = (overrides?.mk ?? make).trim();
        const md = (overrides?.md ?? model).trim();
        const eng = (overrides?.eng ?? engine).trim();
        const kw = (overrides?.kw ?? keyword).trim() || 'brake';

        const [dossierRes, catalogRes, laborRes, tsbRes] = await Promise.all([
          dataHubApi.getDossier(
            useRoId
              ? {
                  ro_id: useRoId,
                  mileage: parsedMileage,
                  q: kw,
                }
              : {
                  year: parsedYear,
                  make: mk || undefined,
                  model: md || undefined,
                  engine: eng || undefined,
                  mileage: parsedMileage,
                  q: kw,
                },
          ),
          dataHubApi.listSpecs({ q: catalogFilter.trim() || undefined, limit: 150 }),
          dataHubApi.searchLabor({
            year: parsedYear,
            make: mk || undefined,
            model: md || undefined,
            engine: eng || undefined,
            q: kw,
          }),
          dataHubApi.listTsbs({
            make: mk || undefined,
            model: md || undefined,
            year: parsedYear,
            limit: 30,
          }),
        ]);

        setDossier(dossierRes);
        if (dossierRes.vehicle.year) setYear(String(dossierRes.vehicle.year));
        if (dossierRes.vehicle.make) setMake(dossierRes.vehicle.make);
        if (dossierRes.vehicle.model) setModel(dossierRes.vehicle.model);
        if (dossierRes.vehicle.engine) setEngine(dossierRes.vehicle.engine);
        setSpecsCatalogTotal(catalogRes.total);
        setSpecsCatalogItems(catalogRes.items);
        setLaborSearch(laborRes);
        setLastSyncRun(tsbRes.last_sync_run);
      } catch (err) {
        setErrorMsg(
          err instanceof ApiError
            ? err.message
            : 'Unable to load Automotive Data Hub dossier.',
        );
      } finally {
        setLoading(false);
      }
    },
    [selectedRoId, year, make, model, engine, mileage, keyword, catalogFilter],
  );

  useEffect(() => {
    void loadDossierAndLabor();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleCatalogSearch(qOverride?: string) {
    setBusy(true);
    setErrorMsg(null);
    try {
      const q = (qOverride ?? catalogFilter).trim() || undefined;
      const res = await dataHubApi.listSpecs({ q, limit: 150 });
      setSpecsCatalogTotal(res.total);
      setSpecsCatalogItems(res.items);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Failed to load vehicle service specs catalog.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleTestCommercialProvider(
    provider: CommercialLaborProvider,
  ) {
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const parsedYear = year.trim() ? Number.parseInt(year.trim(), 10) : undefined;
      const res = await dataHubApi.searchLabor({
        year: parsedYear,
        make: make.trim() || undefined,
        model: model.trim() || undefined,
        engine: engine.trim() || undefined,
        q: keyword.trim() || 'brake',
        provider,
      });
      setLaborSearch(res);
      setSuccessMsg(`Loaded live labor entries from ${provider}.`);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : `${provider} requires active BYO subscription credentials.`,
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleSyncNhtsa() {
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const parsedYear = year.trim() ? Number.parseInt(year.trim(), 10) : undefined;
      const res = await dataHubApi.syncNhtsa({
        feed_url: feedUrlInput.trim() || undefined,
        make: make.trim() || undefined,
        model: model.trim() || undefined,
        year: parsedYear,
        sync_recalls: true,
        max_records: 500,
      });
      setLastSyncRun(res.sync_run);
      await loadDossierAndLabor();
      setSuccessMsg(
        `NHTSA ODI sync ${res.sync_run.status}: ${res.sync_run.upserted_count} TSBs upserted, ${res.recalls_refreshed} recalls refreshed.`,
      );
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Failed to sync NHTSA ODI public feed.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleVinDetected(vin: string) {
    const clean = vin.trim().toUpperCase();
    setScannedVin(clean);
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await intakeApi.decodeVin(clean, true);
      const nextYear = res.decode.year ? String(res.decode.year) : year;
      const nextMake = res.decode.make ?? make;
      const nextModel = res.decode.model ?? model;
      const nextEngine = res.decode.engine ?? '';
      setSelectedRoId('');
      setYear(nextYear);
      setMake(nextMake);
      setModel(nextModel);
      setEngine(nextEngine);
      await loadDossierAndLabor({
        roId: '',
        y: nextYear,
        mk: nextMake,
        md: nextModel,
        eng: nextEngine,
      });
      setSuccessMsg(
        `Decoded VIN ${clean}: ${nextYear} ${nextMake} ${nextModel}${nextEngine ? ` (${nextEngine})` : ''}.`,
      );
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : `Unable to decode VIN ${clean}.`,
      );
    } finally {
      setBusy(false);
    }
  }

  const dueCount =
    dossier?.maintenance_intervals.filter((m) => m.due_status === 'DUE_NOW')
      .length ?? 0;

  return (
    <div
      data-testid="z52-automotive-data-hub"
      className="flex flex-col gap-4 min-w-0 overflow-x-clip"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-bold text-[var(--text-primary)] flex items-center gap-2">
            <Database
              className="h-5 w-5 text-[var(--accent-primary)]"
              aria-hidden="true"
            />
            <span>Automotive Data Hub &amp; NHTSA Safety Intelligence</span>
          </h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Legally clean objective service specs (120+ US trims), mileage
            maintenance intervals, public-domain NHTSA ODI recalls/TSBs, and
            partner-gated commercial labor guides paired with shop P50/P75
            actuals.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="compact"
            onClick={() => setScannerOpen(true)}
            leftIcon={<ScanBarcode className="h-3.5 w-3.5" aria-hidden="true" />}
            data-testid="datahub-scan-vin-btn"
          >
            Scan / Decode VIN
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="compact"
            loading={loading}
            onClick={() => void loadDossierAndLabor()}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            Refresh Dossier
          </Button>
        </div>
      </div>

      {/* IP Firewall & Compliance Banner */}
      <Card
        density="compact"
        padding="sm"
        className="border border-[var(--border-strong)] bg-[var(--bg-surface-alt)] flex flex-wrap items-center justify-between gap-2 text-xs"
      >
        <div className="flex items-center gap-2">
          <ShieldCheck
            className="h-4 w-4 text-[var(--pass-fg)] shrink-0"
            aria-hidden="true"
          />
          <span className="text-[var(--text-secondary)]">
            <strong className="text-[var(--text-primary)]">
              Zero Bundled OEM Copyright IP:
            </strong>{' '}
            Bundles strictly objective measurements (<span className="mono-code">17 U.S.C. § 102(b)</span>),
            U.S. public-domain NHTSA ODI data (<span className="mono-code">17 U.S.C. § 105</span>),
            and BYO 428-gated commercial labor APIs.
          </span>
        </div>
        <Badge variant="pass" size="sm" mono>
          {specsCatalogTotal} Specs Indexed
        </Badge>
      </Card>

      {/* Vehicle Dossier & Keyword Lookup Form */}
      <Card density="compact" padding="md">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void loadDossierAndLabor();
          }}
          data-testid="datahub-search-form"
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-8 gap-2.5 items-end"
        >
          <div className="lg:col-span-2">
            <Select
              label="Active Shop RO (optional)"
              value={selectedRoId}
              onChange={(e) => {
                const nextId = e.target.value;
                setSelectedRoId(nextId);
                if (nextId) {
                  void loadDossierAndLabor({ roId: nextId });
                }
              }}
              options={[
                { value: '', label: 'Manual Year / Make / Model' },
                ...activeRos.map((ro) => ({
                  value: ro.id,
                  label: `RO #${ro.ro_number} · ${ro.vehicle_label}`,
                })),
              ]}
            />
          </div>
          <Input
            label="Year"
            type="number"
            mono
            value={year}
            onChange={(e) => {
              setSelectedRoId('');
              setYear(e.target.value);
            }}
            data-testid="datahub-year-input"
          />
          <Input
            label="Make"
            value={make}
            onChange={(e) => {
              setSelectedRoId('');
              setMake(e.target.value);
            }}
            data-testid="datahub-make-input"
          />
          <Input
            label="Model"
            value={model}
            onChange={(e) => {
              setSelectedRoId('');
              setModel(e.target.value);
            }}
            data-testid="datahub-model-input"
          />
          <Input
            label="Mileage"
            type="number"
            mono
            value={mileage}
            onChange={(e) => setMileage(e.target.value)}
            data-testid="datahub-mileage-input"
          />
          <Input
            label="Labor / TSB Keyword"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            data-testid="datahub-keyword-input"
          />
          <Button
            type="submit"
            variant="primary"
            size="md"
            loading={loading}
            leftIcon={<Search className="h-4 w-4" aria-hidden="true" />}
            data-testid="datahub-lookup-btn"
          >
            Load Dossier
          </Button>
        </form>
      </Card>

      {/* View Switcher Tabs */}
      <div
        role="tablist"
        aria-label="Data Hub Views"
        className="flex flex-wrap gap-2 border-b border-[var(--border-subtle)] pb-2"
      >
        {(
          [
            ['overview', 'Full Vehicle Dossier'],
            ['catalog', `Specs Catalog (${specsCatalogTotal})`],
            ['labor', 'Labor Time Guide'],
            ['nhtsa', 'NHTSA TSB Sync'],
            ['adapters', 'Connected Data Adapters'],
          ] as const
        ).map(([key, label]) => (
          <Button
            key={key}
            type="button"
            role="tab"
            aria-selected={view === key}
            variant={view === key ? 'primary' : 'secondary'}
            size="compact"
            onClick={() => setView(key)}
            data-testid={`datahub-tab-${key}`}
          >
            {label}
          </Button>
        ))}
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3.5 py-2 text-xs sm:text-sm font-semibold"
        >
          {errorMsg}
        </div>
      )}
      {successMsg && (
        <Badge variant="pass" size="md">
          <span>{successMsg}</span>
        </Badge>
      )}

      {/* Full Vehicle Dossier Grid (Overview shows all 4 panels; focused tabs spotlight individual panels) */}
      {(view === 'overview' || view === 'catalog') && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* Panel 1: Objective Fluid, Torque & Tire Specs */}
          <Card
            density="compact"
            padding="md"
            data-testid="datahub-specs-panel"
            className={view === 'catalog' ? 'lg:col-span-12' : 'lg:col-span-6'}
          >
            <CardHeader className="mb-2">
              <CardTitle className="flex items-center gap-2">
                <Gauge
                  className="h-4 w-4 text-[var(--accent-primary)]"
                  aria-hidden="true"
                />
                <span>
                  Objective Vehicle Specs ·{' '}
                  {[
                    dossier?.vehicle.year ?? year,
                    dossier?.vehicle.make ?? make,
                    dossier?.vehicle.model ?? model,
                  ]
                    .filter(Boolean)
                    .join(' ')}
                </span>
              </CardTitle>
              <Badge variant="accent" size="sm" mono>
                {specsCatalogTotal} Trims
              </Badge>
            </CardHeader>

            {dossier?.specs ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                {[
                  ['Oil Viscosity', dossier.specs.oil_viscosity],
                  [
                    'Oil Capacity',
                    dossier.specs.oil_capacity_quarts !== null &&
                    dossier.specs.oil_capacity_quarts !== undefined
                      ? `${dossier.specs.oil_capacity_quarts} qt`
                      : null,
                  ],
                  ['Oil Filter #', dossier.specs.oil_filter_part],
                  [
                    'Drain Plug Torque',
                    dossier.specs.drain_plug_torque_ft_lb !== null
                      ? `${dossier.specs.drain_plug_torque_ft_lb} ft-lb`
                      : null,
                  ],
                  [
                    'Lug Torque',
                    dossier.specs.lug_nut_torque_ft_lb !== null
                      ? `${dossier.specs.lug_nut_torque_ft_lb} ft-lb`
                      : null,
                  ],
                  [
                    'Tire PSI (F / R)',
                    dossier.specs.tire_psi_front || dossier.specs.tire_psi_rear
                      ? `${dossier.specs.tire_psi_front ?? '—'} / ${dossier.specs.tire_psi_rear ?? '—'}`
                      : null,
                  ],
                  ['Coolant Spec', dossier.specs.coolant_spec],
                  [
                    'Transmission Fluid',
                    dossier.specs.transmission_fluid_spec,
                  ],
                  ['Brake Fluid', dossier.specs.brake_fluid_spec],
                  ['Fuel Type', dossier.specs.fuel_type],
                  ['Spark Plug Gap', dossier.specs.spark_plug_gap_in],
                  ['Battery BCI', dossier.specs.battery_bci_group],
                ]
                  .filter(([, val]) => Boolean(val))
                  .map(([label, val]) => (
                    <div
                      key={String(label)}
                      className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2"
                    >
                      <div className="text-[10px] font-bold uppercase text-[var(--text-muted)]">
                        {label}
                      </div>
                      <div className="font-bold mono-code text-[var(--text-primary)] truncate">
                        {String(val)}
                      </div>
                    </div>
                  ))}
              </div>
            ) : (
              <p className="text-xs text-[var(--text-muted)] py-2">
                No exact YMM spec matched yet. Browse the catalog below or add
                specs from any Repair Order.
              </p>
            )}

            {/* 120+ Trim Catalog Browser */}
            <div
              data-testid="datahub-specs-catalog"
              className="mt-4 pt-3 border-t border-[var(--border-subtle)] flex flex-col gap-2"
            >
              <div className="flex flex-wrap items-end justify-between gap-2">
                <div className="flex-1 min-w-[200px]">
                  <Input
                    label="Browse Bundled US Specs Catalog"
                    placeholder="Filter by make, model, fluid, or fuel (e.g. Accord, 0W-20, Hybrid)..."
                    value={catalogFilter}
                    onChange={(e) => setCatalogFilter(e.target.value)}
                  />
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="compact"
                  loading={busy}
                  onClick={() => void handleCatalogSearch()}
                  data-testid="datahub-load-catalog-btn"
                >
                  Filter Catalog ({specsCatalogTotal})
                </Button>
              </div>

              <div className="max-h-60 overflow-y-auto border border-[var(--border-subtle)] rounded-lg">
                <table className="w-full text-left border-collapse text-[11px]">
                  <thead>
                    <tr className="bg-[var(--bg-surface-alt)] border-b border-[var(--border-strong)] sticky top-0">
                      <th className="py-1.5 px-2.5">Vehicle</th>
                      <th className="py-1.5 px-2.5">Oil</th>
                      <th className="py-1.5 px-2.5">Trans Fluid</th>
                      <th className="py-1.5 px-2.5">Lug</th>
                      <th className="py-1.5 px-2.5">Fuel</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {specsCatalogItems.slice(0, view === 'catalog' ? 120 : 12).map((row) => (
                      <tr
                        key={row.id}
                        className="bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-alt)] cursor-pointer"
                        onClick={() => {
                          const y = row.year_from ? String(row.year_from) : '2020';
                          setYear(y);
                          setMake(row.make);
                          setModel(row.model);
                          setEngine(row.engine ?? '');
                          void loadDossierAndLabor({
                            roId: '',
                            y,
                            mk: row.make,
                            md: row.model,
                            eng: row.engine ?? '',
                          });
                        }}
                      >
                        <td className="py-1.5 px-2.5 font-semibold">
                          {row.year_from}–{row.year_to} {row.make} {row.model}{' '}
                          <span className="text-[var(--text-muted)]">
                            {row.engine ?? ''}
                          </span>
                        </td>
                        <td className="py-1.5 px-2.5 mono-code">
                          {row.oil_viscosity ?? '—'}
                        </td>
                        <td className="py-1.5 px-2.5 truncate max-w-[160px]">
                          {row.transmission_fluid_spec ?? '—'}
                        </td>
                        <td className="py-1.5 px-2.5 tabular-nums">
                          {row.lug_nut_torque_ft_lb
                            ? `${row.lug_nut_torque_ft_lb} ft-lb`
                            : '—'}
                        </td>
                        <td className="py-1.5 px-2.5">{row.fuel_type ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </Card>

          {/* Panel 2: Mileage Maintenance Intervals */}
          {view === 'overview' && (
            <Card
              density="compact"
              padding="md"
              data-testid="datahub-maintenance-panel"
              className="lg:col-span-6 flex flex-col gap-3"
            >
              <CardHeader className="mb-0">
                <CardTitle className="flex items-center gap-2">
                  <Clock
                    className="h-4 w-4 text-[var(--accent-primary)]"
                    aria-hidden="true"
                  />
                  <span>Mileage &amp; Fluid Maintenance Schedule</span>
                </CardTitle>
                <Badge variant={dueCount > 0 ? 'urgent' : 'pass'} size="sm">
                  {dueCount} Due Now ({Number(mileage || 0).toLocaleString()} mi)
                </Badge>
              </CardHeader>

              {!dossier || dossier.maintenance_intervals.length === 0 ? (
                <p className="text-xs text-[var(--text-muted)] py-3">
                  No matching maintenance intervals found.
                </p>
              ) : (
                <div className="flex flex-col gap-2 max-h-96 overflow-y-auto">
                  {dossier.maintenance_intervals.map((item) => (
                    <div
                      key={item.id}
                      data-testid={`maint-item-${item.service_code}`}
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 flex items-start justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-bold text-[var(--text-primary)]">
                            {item.title}
                          </span>
                          <Badge variant="outline" mono size="sm">
                            {item.service_code}
                          </Badge>
                          {item.is_severe_duty && (
                            <Badge variant="monitor" size="sm">
                              Severe Duty
                            </Badge>
                          )}
                        </div>
                        <div className="text-[11px] text-[var(--text-secondary)] mt-0.5">
                          {item.reason}
                          {item.interval_miles
                            ? ` · Every ${item.interval_miles.toLocaleString()} mi`
                            : ''}
                          {item.interval_months
                            ? ` / ${item.interval_months} mo`
                            : ''}
                        </div>
                      </div>
                      <Badge
                        variant={
                          item.due_status === 'DUE_NOW'
                            ? 'urgent'
                            : item.due_status === 'UPCOMING'
                              ? 'monitor'
                              : 'pass'
                        }
                        size="sm"
                      >
                        {item.due_status}
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          )}
        </div>
      )}

      {(view === 'overview' || view === 'nhtsa') && (
        <Card
          density="compact"
          padding="md"
          data-testid="datahub-nhtsa-panel"
          className="flex flex-col gap-3"
        >
          <CardHeader className="mb-0">
            <div>
              <CardTitle className="flex items-center gap-2">
                <AlertTriangle
                  className="h-4 w-4 text-[var(--accent-primary)]"
                  aria-hidden="true"
                />
                <span>Public-Domain NHTSA ODI TSBs &amp; Safety Recalls</span>
              </CardTitle>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                Cached from official NHTSA ODI endpoints (<span className="mono-code">static.nhtsa.gov/odi/ffdd/</span> SSRF allowlisted).
              </p>
            </div>
            {dossier && (
              <Badge
                variant={dossier.recalls.length > 0 ? 'urgent' : 'pass'}
                size="sm"
              >
                {dossier.recalls.length} YMM Recall
                {dossier.recalls.length === 1 ? '' : 's'} · {dossier.tsbs.length}{' '}
                TSB
                {dossier.tsbs.length === 1 ? '' : 's'}
              </Badge>
            )}
          </CardHeader>

          {/* Mandatory vin_specific_recall_verified: false disclosure */}
          <div
            data-testid="datahub-recall-disclaimer"
            className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface-alt)] px-3 py-2 text-xs text-[var(--text-secondary)]"
          >
            <strong>Model-Year Safety Notice:</strong> Open recalls shown
            reflect Year/Make/Model federal records (
            <span className="mono-code">vin_specific_recall_verified: false</span>
            ). Verify exact VIN completion status on NHTSA.gov before quoting
            recall repairs.
          </div>

          <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-end">
            <div className="flex-1 min-w-0">
              <Input
                label="Official NHTSA ODI Feed URL (https://static.nhtsa.gov/odi/ffdd/...)"
                mono
                value={feedUrlInput}
                onChange={(e) => setFeedUrlInput(e.target.value)}
                data-testid="datahub-nhtsa-feed-input"
              />
            </div>
            <Button
              type="button"
              variant="primary"
              size="md"
              loading={busy}
              onClick={() => void handleSyncNhtsa()}
              data-testid="datahub-nhtsa-sync-btn"
            >
              Sync NHTSA ODI TSBs
            </Button>
          </div>

          {lastSyncRun && (
            <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
              Last Sync ({lastSyncRun.status}): {lastSyncRun.upserted_count}{' '}
              TSBs upserted from {lastSyncRun.total_lines_read} lines.
            </div>
          )}

          {dossier && dossier.tsbs.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 max-h-80 overflow-y-auto">
              {dossier.tsbs.map((tsb) => (
                <div
                  key={tsb.id}
                  data-testid={`datahub-tsb-${tsb.tsb_id}`}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-1 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Badge variant="outline" mono size="sm">
                      {tsb.tsb_id}
                    </Badge>
                    <span className="text-[11px] text-[var(--text-muted)]">
                      {tsb.model_year} {tsb.make} {tsb.model} ·{' '}
                      {tsb.issue_date ?? ''}
                    </span>
                  </div>
                  {tsb.component && (
                    <div className="font-bold text-[var(--text-primary)]">
                      {tsb.component}
                    </div>
                  )}
                  <p className="text-[var(--text-secondary)] line-clamp-3">
                    {tsb.summary}
                  </p>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {(view === 'overview' || view === 'labor' || view === 'adapters') && (
        <Card
          density="compact"
          padding="md"
          data-testid="datahub-labor-panel"
          className="flex flex-col gap-3"
        >
          <CardHeader className="mb-0">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Wrench
                  className="h-4 w-4 text-[var(--accent-primary)]"
                  aria-hidden="true"
                />
                <span>
                  Unified Labor Time Guide &amp; Commercial Data Adapters
                </span>
              </CardTitle>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                Pairs closed-RO P50/P75 actual shop times, playbooks, and
                canned jobs with optional BYO commercial labor adapters.
              </p>
            </div>
          </CardHeader>

          {/* Commercial Adapter Status Cards */}
          {laborSearch && (
            <div
              data-testid="datahub-adapters-panel"
              className="grid grid-cols-1 md:grid-cols-3 gap-2.5"
            >
              {laborSearch.provider_statuses.map((st) => (
                <div
                  key={st.provider}
                  data-testid={`datahub-adapter-${st.provider}`}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col justify-between gap-2 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-[var(--text-primary)]">
                      {st.name}
                    </span>
                    <Badge variant={st.configured ? 'pass' : 'monitor'} size="sm">
                      {st.configured ? 'Connected' : 'BYO Key Required'}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      size="compact"
                      loading={busy}
                      onClick={() =>
                        void handleTestCommercialProvider(st.provider)
                      }
                      data-testid={`test-labor-provider-${st.provider}`}
                    >
                      Query {st.provider}
                    </Button>
                    <Link
                      href="/counter/settings?tab=byo_integrations"
                      className="text-[11px] font-semibold text-[var(--accent-primary)] hover:underline"
                    >
                      Configure Keys →
                    </Link>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Unified Labor Entries */}
          {laborSearch && laborSearch.entries.length > 0 && (
            <div className="overflow-x-auto border border-[var(--border-subtle)] rounded-lg">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-[var(--bg-surface-alt)] border-b border-[var(--border-strong)]">
                    <th className="py-2 px-3">Source</th>
                    <th className="py-2 px-3">Operation</th>
                    <th className="py-2 px-3 text-right">Hours</th>
                    <th className="py-2 px-3">Benchmark / Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {laborSearch.entries.map((entry) => (
                    <tr key={entry.id} className="bg-[var(--bg-canvas)]">
                      <td className="py-2 px-3">
                        <Badge
                          variant={entry.is_commercial ? 'accent' : 'pass'}
                          size="sm"
                        >
                          {entry.source_label}
                        </Badge>
                      </td>
                      <td className="py-2 px-3 font-semibold text-[var(--text-primary)]">
                        {entry.title}
                      </td>
                      <td className="py-2 px-3 text-right font-bold tabular-nums">
                        {entry.labor_hours.toFixed(2)} hr
                      </td>
                      <td className="py-2 px-3 text-[var(--text-secondary)]">
                        {entry.p50_hours !== null && entry.p50_hours !== undefined
                          ? `P50 ${entry.p50_hours.toFixed(2)}h / P75 ${(entry.p75_hours ?? entry.p50_hours).toFixed(2)}h (${entry.sample_count ?? 0} ROs)`
                          : entry.notes ?? '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Official External Repair Links */}
          {dossier && dossier.external_repair_links.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--border-subtle)] text-xs">
              <span className="font-bold text-[var(--text-muted)] flex items-center gap-1">
                <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                <span>External BYO Repair Manuals:</span>
              </span>
              {dossier.external_repair_links.map((lnk) => (
                <a
                  key={lnk.provider}
                  href={lnk.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 min-h-[30px] px-2.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)]"
                >
                  <span>{lnk.label}</span>
                  <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                </a>
              ))}
            </div>
          )}
        </Card>
      )}

      <VinBarcodeScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onVinDetected={(vin) => void handleVinDetected(vin)}
        initialVin={scannedVin}
      />
    </div>
  );
}
