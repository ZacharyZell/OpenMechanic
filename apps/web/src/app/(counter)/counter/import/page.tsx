'use client';

import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  FileSpreadsheet,
  Search,
  Sparkles,
  Upload,
} from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  CardTitle,
  Input,
  Select,
} from '@/components/ui';
import {
  ApiError,
  apiFetch,
  importApi,
  type ImportDryRunResult,
  type ImportPresetInfo,
  type ImportSourceSystem,
  type LegacyRoArchiveItem,
} from '@/lib/api-client';

type ImportTab = 'wizard' | 'archive';

const SAMPLE_CSVS: Record<string, string> = {
  CSV_JSON: `customer_name,phone,email,vin,year,make,model,license_plate,legacy_ro_number,closed_date,concern,total_dollars
Jane Doe,4155550199,jane@example.com,1HGCV1F30JA000001,2018,Honda,Accord,7ABC123,RO-9001,2025-11-12,Front brake noise,485.00
Marcus Vance,4155550142,marcus@example.com,1FTFW1E50JFA00002,2018,Ford,F-150,8XYZ456,RO-9002,2025-12-03,60k maintenance service,720.50`,
  RO_WRITER: `Customer,Phone,VIN,Year,Make,Model,RO_Number,Closed_Date,Description
Elena Rostova,4155550188,5YJ3E1EA1JF000003,2018,Tesla,Model 3,RW-4410,2025-10-19,Alignment and cabin filter`,
  MITCHELL1: `Full_Name,Mobile,VIN,Year,Make,Model,Order_Number,Invoice_Date,Work_Done
Devon Brooks,4155550133,JN1AZ4EH4JM000004,2018,Nissan,370Z,M1-8821,2025-09-28,Clutch hydraulic flush`,
  TEKMETRIC: `customer_name,phone,email,vin,year,make,model,ro_number,closed_at,total
Chris Taylor,4155550177,chris@example.com,1G1ZD5ST4JF000005,2018,Chevrolet,Malibu,TEK-3104,2026-01-14,340.00`,
  SHOPMONKEY: `customer,phone,vin,year,make,model,invoice_number,date,notes
Nora Kim,4155550166,WBA8E9G50JNU00006,2018,BMW,330i,SM-7742,2026-02-02,Oil filter housing gasket`,
};

interface NormalizedDryRun {
  dryRunId: string;
  detectedSourceSystem: string;
  customersMatched: number;
  customersToCreate: number;
  vehiclesMatched: number;
  vehiclesToCreate: number;
  duplicateVinCount: number;
  duplicatePhoneCount: number;
  rosToArchive: number;
  warnings: string[];
  errors: string[];
  previewRows: Array<
    Record<string, unknown> & { dedup_action?: 'CREATE' | 'MERGE' }
  >;
}

function normalizeDryRun(raw: ImportDryRunResult & Record<string, unknown>): NormalizedDryRun {
  return {
    dryRunId: String(raw.dryRunId ?? raw.dry_run_id ?? ''),
    detectedSourceSystem: String(
      raw.detected_source_system ?? raw.source_system ?? 'CSV_JSON',
    ),
    customersMatched: Number(raw.customersMatched ?? raw.customers_matched ?? 0),
    customersToCreate: Number(raw.customersToCreate ?? raw.customers_to_create ?? 0),
    vehiclesMatched: Number(raw.vehiclesMatched ?? raw.vehicles_matched ?? 0),
    vehiclesToCreate: Number(raw.vehiclesToCreate ?? raw.vehicles_to_create ?? 0),
    duplicateVinCount: Number(
      raw.duplicate_vin_count ?? raw.vehicles_matched ?? 0,
    ),
    duplicatePhoneCount: Number(
      raw.duplicate_phone_count ?? raw.customers_matched ?? 0,
    ),
    rosToArchive: Number(raw.rosToArchive ?? raw.ros_to_archive ?? 0),
    warnings: Array.isArray(raw.warnings) ? (raw.warnings as string[]) : [],
    errors: Array.isArray(raw.errors) ? (raw.errors as string[]) : [],
    previewRows: Array.isArray(raw.preview_rows)
      ? (raw.preview_rows as Array<
          Record<string, unknown> & { dedup_action?: 'CREATE' | 'MERGE' }
        >)
      : [],
  };
}

export default function LegacyImportPage() {
  const [activeTab, setActiveTab] = useState<ImportTab>('wizard');
  const [presets, setPresets] = useState<ImportPresetInfo[]>([]);
  const [sourceSystem, setSourceSystem] = useState<ImportSourceSystem>('AUTO');
  const [csvText, setCsvText] = useState('');
  const [roOffset, setRoOffset] = useState('10001');
  const [invoiceOffset, setInvoiceOffset] = useState('10001');

  useEffect(() => {
    let cancelled = false;
    importApi
      .listPresets()
      .then((res) => {
        if (!cancelled && Array.isArray(res.presets)) {
          setPresets(res.presets);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [dryRun, setDryRun] = useState<NormalizedDryRun | null>(null);
  const [commitSummary, setCommitSummary] = useState<{
    customersCreated: number;
    vehiclesCreated: number;
    rosArchived: number;
  } | null>(null);

  // Archive search state
  const [archiveQuery, setArchiveQuery] = useState('');
  const [archiveRecords, setArchiveRecords] = useState<LegacyRoArchiveItem[]>([]);
  const [loadingArchive, setLoadingArchive] = useState(false);

  async function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setCsvText(text);
    setDryRun(null);
    setCommitSummary(null);
  }

  async function handleDryRun() {
    setErrorMsg(null);
    setCommitSummary(null);
    if (!csvText.trim()) {
      setErrorMsg('Paste CSV data, upload a file, or click Load Sample CSV first.');
      return;
    }
    setBusy(true);
    try {
      const res = await importApi.dryRun({
        source_system: sourceSystem,
        csv_text: csvText,
      });
      setDryRun(normalizeDryRun(res as ImportDryRunResult & Record<string, unknown>));
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Dry-run failed.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCommit() {
    setErrorMsg(null);
    setBusy(true);
    try {
      const res = (await importApi.commit({
        dry_run_id: dryRun?.dryRunId,
        source_system: sourceSystem,
        csv_text: dryRun ? undefined : csvText,
        ro_number_offset: Math.max(1, Number.parseInt(roOffset, 10) || 1),
        invoice_number_offset: Math.max(
          1,
          Number.parseInt(invoiceOffset, 10) || 1,
        ),
      })) as unknown as Record<string, unknown>;

      setCommitSummary({
        customersCreated: Number(
          res.customersCreated ?? res.customers_created ?? 0,
        ),
        vehiclesCreated: Number(res.vehiclesCreated ?? res.vehicles_created ?? 0),
        rosArchived: Number(res.rosArchived ?? res.ros_archived ?? 0),
      });
      setDryRun(null);
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Commit import failed.');
    } finally {
      setBusy(false);
    }
  }

  async function handleSearchArchive(q = archiveQuery) {
    setLoadingArchive(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{
        records?: LegacyRoArchiveItem[];
        items?: LegacyRoArchiveItem[];
      }>(`/v1/legacy-archive${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`);
      setArchiveRecords(res.records ?? res.items ?? []);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to search legacy archive.',
      );
    } finally {
      setLoadingArchive(false);
    }
  }

  return (
    <div data-testid="z11-importer" className="flex flex-col gap-4 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-bold text-[var(--text-primary)]">
            Legacy SMS Migration &amp; Archive Search
          </h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Import customers, vehicles, and historical ROs from R.O. Writer, Mitchell 1, Tekmetric, Shopmonkey, or CSV with VIN/phone deduplication.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant={activeTab === 'wizard' ? 'primary' : 'secondary'}
            size="compact"
            onClick={() => setActiveTab('wizard')}
            leftIcon={<Upload className="h-3.5 w-3.5" aria-hidden="true" />}
            data-testid="import-tab-wizard"
          >
            Migration Wizard
          </Button>
          <Button
            type="button"
            variant={activeTab === 'archive' ? 'primary' : 'secondary'}
            size="compact"
            onClick={() => {
              setActiveTab('archive');
              void handleSearchArchive(archiveQuery);
            }}
            leftIcon={<Archive className="h-3.5 w-3.5" aria-hidden="true" />}
            data-testid="import-tab-archive"
          >
            Legacy RO Archive
          </Button>
        </div>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3.5 py-2 text-xs sm:text-sm font-semibold"
        >
          {errorMsg}
        </div>
      )}

      {activeTab === 'wizard' && (
        <div className="flex flex-col gap-4">
          {/* Competitor Migration Presets (V1.5) */}
          <Card
            density="compact"
            padding="md"
            className="flex flex-col gap-3"
            data-testid="z25-import-presets"
          >
            <CardHeader className="mb-0">
              <div className="flex items-center gap-2">
                <Sparkles
                  className="h-4 w-4 text-[var(--accent-primary)]"
                  aria-hidden="true"
                />
                <CardTitle>
                  One-Click Competitor CSV Migration Presets
                </CardTitle>
              </div>
              <Badge variant="pass" size="sm">
                Auto-Detect Supported
              </Badge>
            </CardHeader>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              {(presets.length > 0
                ? presets
                : ([
                    {
                      id: 'TEKMETRIC',
                      label: 'Tekmetric',
                      source_system: 'TEKMETRIC',
                      description: 'Customer, vehicle, and RO export CSV.',
                      expected_headers: ['customer_name', 'phone', 'vin', 'ro_number'],
                      sample_csv: SAMPLE_CSVS.TEKMETRIC!,
                    },
                    {
                      id: 'SHOPMONKEY',
                      label: 'Shopmonkey',
                      source_system: 'SHOPMONKEY',
                      description: 'Invoice and customer export CSV.',
                      expected_headers: ['customer', 'phone', 'vin', 'invoice_number'],
                      sample_csv: SAMPLE_CSVS.SHOPMONKEY!,
                    },
                    {
                      id: 'SHOP_WARE',
                      label: 'Shop-Ware',
                      source_system: 'SHOP_WARE',
                      description: 'Customer/Vehicle/RO history CSV.',
                      expected_headers: ['client_name', 'mobile_phone', 'vin_number', 'work_order_id'],
                      sample_csv: SAMPLE_CSVS.CSV_JSON!,
                    },
                    {
                      id: 'AUTOLEAP',
                      label: 'AutoLeap',
                      source_system: 'AUTOLEAP',
                      description: 'Customer, vehicle, and invoice CSV.',
                      expected_headers: ['customer_full_name', 'cell_phone', 'vehicle_vin', 'order_no'],
                      sample_csv: SAMPLE_CSVS.CSV_JSON!,
                    },
                    {
                      id: 'MITCHELL1',
                      label: 'Mitchell 1 Manager SE',
                      source_system: 'MITCHELL1',
                      description: 'Manager SE customer & invoice export.',
                      expected_headers: ['Full_Name', 'Mobile', 'VIN', 'Order_Number'],
                      sample_csv: SAMPLE_CSVS.MITCHELL1!,
                    },
                    {
                      id: 'RO_WRITER',
                      label: 'R.O. Writer',
                      source_system: 'RO_WRITER',
                      description: 'Repair Order history CSV export.',
                      expected_headers: ['Customer', 'Phone', 'VIN', 'RO_Number'],
                      sample_csv: SAMPLE_CSVS.RO_WRITER!,
                    },
                  ] satisfies ImportPresetInfo[])
              ).map((preset) => {
                const selected = sourceSystem === preset.source_system;
                return (
                  <div
                    key={preset.source_system}
                    data-testid={`import-preset-card-${preset.source_system}`}
                    className={[
                      'rounded-lg border p-2.5 flex flex-col justify-between gap-2',
                      selected
                        ? 'border-2 border-[var(--accent-solid)] bg-[var(--bg-surface-alt)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]',
                    ].join(' ')}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="text-xs font-bold text-[var(--text-primary)] truncate">
                          {preset.label}
                        </span>
                        <Badge variant={selected ? 'accent' : 'outline'} size="sm">
                          {preset.source_system}
                        </Badge>
                      </div>
                      <p className="text-[11px] text-[var(--text-secondary)] mt-0.5 line-clamp-2">
                        {preset.description}
                      </p>
                      <div className="mono-code text-[10px] text-[var(--text-muted)] truncate mt-1">
                        {preset.expected_headers.slice(0, 4).join(', ')}
                      </div>
                    </div>
                    <Button
                      type="button"
                      variant="secondary"
                      size="compact"
                      fullWidth
                      onClick={() => {
                        setSourceSystem(preset.source_system);
                        setCsvText(preset.sample_csv);
                        setDryRun(null);
                        setCommitSummary(null);
                      }}
                      data-testid={`preset-load-sample-${preset.source_system}`}
                    >
                      Load Sample CSV
                    </Button>
                  </div>
                );
              })}
            </div>
          </Card>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          <Card density="compact" padding="md" className="lg:col-span-7 flex flex-col gap-3">
            <CardHeader>
              <CardTitle>Step 1: Select Source &amp; Load CSV</CardTitle>
              <Button
                type="button"
                variant="secondary"
                size="compact"
                onClick={() => {
                  const presetMatch = presets.find(
                    (p) => p.source_system === sourceSystem,
                  );
                  setCsvText(
                    presetMatch?.sample_csv ??
                      SAMPLE_CSVS[sourceSystem] ??
                      SAMPLE_CSVS.CSV_JSON!,
                  );
                  setDryRun(null);
                  setCommitSummary(null);
                }}
                leftIcon={
                  <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />
                }
                data-testid="load-sample-csv-btn"
              >
                Load Sample CSV
              </Button>
            </CardHeader>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end">
              <Select
                label="Source System"
                value={sourceSystem}
                onChange={(e) =>
                  setSourceSystem(e.target.value as ImportSourceSystem)
                }
                data-testid="import-source-select"
                options={[
                  { value: 'AUTO', label: 'Auto-Detect Competitor CSV' },
                  { value: 'CSV_JSON', label: 'Universal CSV / JSON' },
                  { value: 'TEKMETRIC', label: 'Tekmetric Export' },
                  { value: 'SHOPMONKEY', label: 'Shopmonkey Export' },
                  { value: 'SHOP_WARE', label: 'Shop-Ware Export' },
                  { value: 'AUTOLEAP', label: 'AutoLeap Export' },
                  { value: 'RO_WRITER', label: 'R.O. Writer Export' },
                  { value: 'MITCHELL1', label: 'Mitchell 1 Manager SE' },
                ]}
              />
              <Input
                label="Starting RO # Offset"
                type="number"
                min={1}
                className="tabular-nums"
                value={roOffset}
                onChange={(e) => setRoOffset(e.target.value)}
              />
              <Input
                label="Starting Invoice # Offset"
                type="number"
                min={1}
                className="tabular-nums"
                value={invoiceOffset}
                onChange={(e) => setInvoiceOffset(e.target.value)}
              />
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-xs font-semibold text-[var(--text-secondary)]">
                Upload CSV File
              </label>
              <input
                type="file"
                accept=".csv,.txt,.json"
                onChange={(e) => void handleFileUpload(e)}
                className="text-xs text-[var(--text-secondary)] file:mr-3 file:py-1.5 file:px-3 file:rounded-md file:border file:border-[var(--border-strong)] file:bg-[var(--bg-surface)] file:text-xs file:font-semibold"
              />
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="import-csv-textarea"
                className="text-sm font-semibold text-[var(--text-primary)]"
              >
                CSV Data Preview / Paste
              </label>
              <textarea
                id="import-csv-textarea"
                rows={8}
                value={csvText}
                onChange={(e) => setCsvText(e.target.value)}
                placeholder="customer_name,phone,email,vin,year,make,model,legacy_ro_number,closed_date"
                data-testid="import-csv-textarea"
                className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2 mono-code text-xs text-[var(--text-primary)]"
              />
            </div>

            <div className="flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="primary"
                size="md"
                loading={busy}
                onClick={() => void handleDryRun()}
                data-testid="run-dry-run-btn"
              >
                Run Dry-Run Preview
              </Button>
            </div>
          </Card>

          <Card density="compact" padding="md" className="lg:col-span-5 flex flex-col gap-3">
            <CardHeader>
              <CardTitle>Step 2: Dry-Run Preview &amp; Commit</CardTitle>
            </CardHeader>

            {commitSummary && (
              <div
                data-testid="import-commit-summary"
                className="rounded-lg border-2 border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] p-3 flex flex-col gap-2 text-xs"
              >
                <div className="font-bold flex items-center gap-1.5">
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  <span>Import Committed Successfully</span>
                </div>
                <div className="tabular-nums">
                  Customers Created: <strong>{commitSummary.customersCreated}</strong> ·
                  Vehicles Created: <strong>{commitSummary.vehiclesCreated}</strong> ·
                  ROs Archived: <strong>{commitSummary.rosArchived}</strong>
                </div>
                <Button
                  type="button"
                  variant="pass"
                  size="compact"
                  onClick={() => {
                    setActiveTab('archive');
                    void handleSearchArchive('');
                  }}
                >
                  Search Legacy RO Archive →
                </Button>
              </div>
            )}

            {!dryRun ? (
              <p className="text-xs text-[var(--text-muted)]">
                Run a Dry-Run Preview to inspect customer phone/email deduplication, VIN matching, and archived RO counts before writing to PostgreSQL.
              </p>
            ) : (
              <div data-testid="dry-run-preview" className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Badge
                    variant="accent"
                    size="sm"
                    data-testid="dry-run-detected-source"
                  >
                    Detected Format: {dryRun.detectedSourceSystem}
                  </Badge>
                  <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                    Dup VINs: {dryRun.duplicateVinCount} · Dup Phones:{' '}
                    {dryRun.duplicatePhoneCount}
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs tabular-nums">
                  <div className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                    <div className="text-[11px] text-[var(--text-muted)]">
                      Customers New
                    </div>
                    <div className="text-base font-bold">
                      {dryRun.customersToCreate}
                    </div>
                  </div>
                  <div className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                    <div className="text-[11px] text-[var(--text-muted)]">
                      Customers Deduped
                    </div>
                    <div className="text-base font-bold">
                      {dryRun.customersMatched}
                    </div>
                  </div>
                  <div className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                    <div className="text-[11px] text-[var(--text-muted)]">
                      Vehicles New
                    </div>
                    <div className="text-base font-bold">
                      {dryRun.vehiclesToCreate}
                    </div>
                  </div>
                  <div className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                    <div className="text-[11px] text-[var(--text-muted)]">
                      Vehicles Matched
                    </div>
                    <div className="text-base font-bold">
                      {dryRun.vehiclesMatched}
                    </div>
                  </div>
                  <div className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 col-span-2 sm:col-span-2">
                    <div className="text-[11px] text-[var(--text-muted)]">
                      Legacy ROs to Archive
                    </div>
                    <div className="text-base font-bold">{dryRun.rosToArchive}</div>
                  </div>
                </div>

                {dryRun.warnings.length > 0 && (
                  <div className="rounded border border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)] p-2.5 text-xs flex flex-col gap-1">
                    <div className="font-bold flex items-center gap-1">
                      <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Warnings ({dryRun.warnings.length})</span>
                    </div>
                    {dryRun.warnings.map((w, idx) => (
                      <div key={idx}>{w}</div>
                    ))}
                  </div>
                )}

                <Button
                  type="button"
                  variant="pass"
                  size="md"
                  fullWidth
                  loading={busy}
                  onClick={() => void handleCommit()}
                  data-testid="commit-import-btn"
                >
                  Commit Import ({dryRun.rosToArchive} ROs)
                </Button>

                {dryRun.previewRows.length > 0 && (
                  <div className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 flex flex-col gap-1.5">
                    <div className="text-[11px] font-bold text-[var(--text-secondary)]">
                      Row Deduplication Preview (CREATE vs MERGE)
                    </div>
                    {dryRun.previewRows.slice(0, 5).map((row, idx) => (
                      <div
                        key={idx}
                        className="flex items-center justify-between gap-2 text-[11px] border-t border-[var(--border-subtle)] pt-1"
                      >
                        <span className="truncate text-[var(--text-primary)]">
                          {String(
                            row.customer_name ?? row.vin ?? `Row ${idx + 1}`,
                          )}
                        </span>
                        <Badge
                          variant={
                            row.dedup_action === 'MERGE' ? 'monitor' : 'pass'
                          }
                          size="sm"
                        >
                          {row.dedup_action ?? 'CREATE'}
                        </Badge>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </Card>
        </div>
        </div>
      )}

      {activeTab === 'archive' && (
        <Card density="compact" padding="md" className="flex flex-col gap-3">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSearchArchive(archiveQuery);
            }}
            className="flex flex-wrap gap-2 items-center"
          >
            <div className="flex-1 min-w-[220px]">
              <Input
                value={archiveQuery}
                onChange={(e) => setArchiveQuery(e.target.value)}
                placeholder="Search legacy RO #, VIN, customer name, or repair notes..."
                leftAdornment={<Search className="h-4 w-4" aria-hidden="true" />}
                data-testid="archive-search-input"
              />
            </div>
            <Button
              type="submit"
              variant="primary"
              size="md"
              loading={loadingArchive}
              data-testid="archive-search-btn"
            >
              Search Archive
            </Button>
          </form>

          {archiveRecords.length === 0 ? (
            <div className="py-6 text-center text-xs text-[var(--text-muted)]">
              No archived legacy RO records match your query.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface-alt)]">
                    <th className="py-2 px-3">Source</th>
                    <th className="py-2 px-3">Legacy RO #</th>
                    <th className="py-2 px-3">Customer</th>
                    <th className="py-2 px-3">VIN</th>
                    <th className="py-2 px-3">Closed</th>
                  </tr>
                </thead>
                <tbody>
                  {archiveRecords.map((rec) => (
                    <tr
                      key={rec.id}
                      data-testid={`archive-row-${rec.legacy_ro_number}`}
                      className="border-b border-[var(--border-subtle)] h-[36px]"
                    >
                      <td className="py-1.5 px-3">
                        <Badge variant="outline" mono>
                          {rec.source_system}
                        </Badge>
                      </td>
                      <td className="py-1.5 px-3 mono-code font-bold">
                        {rec.legacy_ro_number}
                      </td>
                      <td className="py-1.5 px-3 font-medium">
                        {rec.customer_name ?? '—'}
                      </td>
                      <td className="py-1.5 px-3 mono-code">
                        {rec.vin ?? '—'}
                      </td>
                      <td className="py-1.5 px-3 text-[var(--text-muted)]">
                        {rec.closed_at
                          ? new Date(rec.closed_at).toLocaleDateString()
                          : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
