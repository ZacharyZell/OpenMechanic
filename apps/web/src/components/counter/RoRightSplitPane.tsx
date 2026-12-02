'use client';

import React, { useEffect, useState } from 'react';
import {
  BookOpen,
  Camera,
  ExternalLink,
  Package,
  Plus,
  Search,
  ShieldAlert,
  Trash2,
  Upload,
  Wrench,
} from 'lucide-react';
import type { Vendor } from '@openmechanic/contracts';
import {
  Badge,
  Button,
  Card,
  Input,
  InspectionStatusBadge,
} from '@/components/ui';
import {
  ApiError,
  apiFetch,
  catalogApi,
  formatCents,
  getMediaBlobUrl,
  manualsApi,
  partsApi,
  type InventoryItemSummary,
  type MarketplaceSearchOffer,
  type ShopFsmManual,
  type UnifiedCatalogItem,
} from '@/lib/api-client';
import { MarketplacePartsTab } from './MarketplacePartsTab';
import { JobIntelPanel } from './JobIntelPanel';
import type {
  NormalizedRoDetail,
  SafetyAlertsApiResponse,
} from './ro-types';

export type SplitPaneTab = 'parts' | 'repair' | 'dvi';

export interface RoRightSplitPaneProps {
  detail: NormalizedRoDetail;
  activeTab: SplitPaneTab;
  onTabChange: (tab: SplitPaneTab) => void;
  selectedJobId: string;
  onAddPartToJob: (item: InventoryItemSummary) => Promise<void>;
  onAddLaborToJob?: (hours: number, title: string) => Promise<void>;
  onCreateJobFromFinding: (title: string, description: string | null) => Promise<void>;
}

export function RoRightSplitPane({
  detail,
  activeTab,
  onTabChange,
  selectedJobId,
  onAddPartToJob,
  onAddLaborToJob,
  onCreateJobFromFinding,
}: RoRightSplitPaneProps) {
  const [partsSubMode, setPartsSubMode] = useState<'marketplace' | 'local'>(
    'marketplace',
  );
  const [partQuery, setPartQuery] = useState('');
  const [catalogItems, setCatalogItems] = useState<UnifiedCatalogItem[]>([]);
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [selectedVendorId, setSelectedVendorId] = useState('');
  const [poFeedback, setPoFeedback] = useState<string | null>(null);
  const [loadingParts, setLoadingParts] = useState(false);

  const [safetyData, setSafetyData] = useState<SafetyAlertsApiResponse | null>(
    null,
  );
  const [loadingSafety, setLoadingSafety] = useState(false);

  // Shop-Owned FSM Manuals (Strict tenant RLS, zero bundled OEM manuals)
  const [fsmManuals, setFsmManuals] = useState<ShopFsmManual[]>([]);
  const [fsmSearchQuery, setFsmSearchQuery] = useState('');
  const [fsmSnippets, setFsmSnippets] = useState<
    Array<{
      documentId: string;
      title: string;
      pageNumber: number | null;
      excerpt: string;
    }>
  >([]);
  const [fsmBusy, setFsmBusy] = useState(false);
  const [fsmError, setFsmError] = useState<string | null>(null);
  const [showFsmUpload, setShowFsmUpload] = useState(false);
  const [fsmTitle, setFsmTitle] = useState('');
  const [fsmMake, setFsmMake] = useState(detail.vehicle.make ?? '');
  const [fsmYears, setFsmYears] = useState(
    detail.vehicle.year ? String(detail.vehicle.year) : '',
  );
  const [fsmText, setFsmText] = useState('');
  const [fsmFile, setFsmFile] = useState<File | null>(null);

  useEffect(() => {
    if (activeTab !== 'parts') return;
    let cancelled = false;
    setLoadingParts(true);
    const trimmedQuery = partQuery.trim();

    const toUnifiedFromInventory = (
      rows: InventoryItemSummary[],
    ): UnifiedCatalogItem[] =>
      rows.map((row) => ({
        source: 'INVENTORY',
        id: row.id,
        vendor_id: null,
        vendor_name: row.bin_location ? `Bin ${row.bin_location}` : 'Shop Stock',
        sku: row.sku,
        part_number: row.sku,
        description: row.description,
        brand: row.brand,
        category: null,
        unit_cost_cents: row.avg_cost_cents,
        core_cents: row.default_core_cents,
        list_price_cents: row.default_retail_cents,
        matrix_retail_cents: row.default_retail_cents,
        matrix_tier_label: null,
        in_stock_qty: row.qty_on_hand,
        pack_qty: 1,
      }));

    const loadPartsPromise = trimmedQuery
      ? catalogApi
          .searchUnified(trimmedQuery)
          .then((res) => res.items)
          .catch(() =>
            partsApi
              .listInventory(trimmedQuery)
              .then((res) => toUnifiedFromInventory(res.items))
              .catch(() => [] as UnifiedCatalogItem[]),
          )
      : partsApi
          .listInventory()
          .then((res) => toUnifiedFromInventory(res.items))
          .catch(() => [] as UnifiedCatalogItem[]);

    Promise.all([
      loadPartsPromise,
      partsApi.listVendors().catch(() => ({ vendors: [] })),
    ])
      .then(([items, venRes]) => {
        if (cancelled) return;
        setCatalogItems(items);
        setVendors(venRes.vendors);
        if (!selectedVendorId && venRes.vendors[0]) {
          setSelectedVendorId(venRes.vendors[0].id);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingParts(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeTab, partQuery, selectedVendorId]);

  useEffect(() => {
    if (activeTab !== 'repair') return;
    let cancelled = false;
    manualsApi
      .list()
      .then((res) => {
        if (!cancelled) setFsmManuals(res.manuals ?? []);
      })
      .catch(() => undefined);

    if (safetyData) {
      return () => {
        cancelled = true;
      };
    }
    setLoadingSafety(true);
    apiFetch<SafetyAlertsApiResponse>(
      `/v1/repair-orders/${detail.ro.id}/safety-alerts`,
    )
      .then((res) => {
        if (!cancelled) setSafetyData(res);
      })
      .catch(() => {
        // Fallback to repair_links already on RO detail
      })
      .finally(() => {
        if (!cancelled) setLoadingSafety(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeTab, detail.ro.id, safetyData]);

  async function handleFsmSearch(e: React.FormEvent) {
    e.preventDefault();
    if (!fsmSearchQuery.trim()) {
      setFsmSnippets([]);
      return;
    }
    setFsmBusy(true);
    setFsmError(null);
    try {
      const res = (await manualsApi.search(
        fsmSearchQuery.trim(),
        detail.vehicle.make ?? undefined,
      )) as unknown as {
        snippets?: Array<{
          documentId?: string;
          document_id?: string;
          title: string;
          pageNumber?: number | null;
          page_number?: number | null;
          excerpt?: string;
          snippet?: string;
        }>;
        matches?: Array<{
          document_id?: string;
          documentId?: string;
          title: string;
          page_number?: number | null;
          pageNumber?: number | null;
          snippet?: string;
          excerpt?: string;
        }>;
      };
      const rows = res.snippets ?? res.matches ?? [];
      setFsmSnippets(
        rows.map((r) => ({
          documentId: r.documentId ?? r.document_id ?? '',
          title: r.title,
          pageNumber: r.pageNumber ?? r.page_number ?? null,
          excerpt: r.excerpt ?? r.snippet ?? '',
        })),
      );
    } catch (err) {
      setFsmError(
        err instanceof ApiError ? err.message : 'Unable to search FSM manuals.',
      );
    } finally {
      setFsmBusy(false);
    }
  }

  async function handleUploadFsm(e: React.FormEvent) {
    e.preventDefault();
    if (!fsmTitle.trim()) return;
    if (!fsmText.trim() && !fsmFile) {
      setFsmError('Provide manual text notes or select a PDF/TXT file.');
      return;
    }
    setFsmBusy(true);
    setFsmError(null);
    try {
      if (fsmFile) {
        const fd = new FormData();
        fd.append('title', fsmTitle.trim());
        if (fsmMake.trim()) fd.append('make', fsmMake.trim());
        if (fsmYears.trim()) fd.append('model_year_range', fsmYears.trim());
        if (fsmText.trim()) fd.append('content_text', fsmText.trim());
        fd.append('file', fsmFile);
        await manualsApi.upload(fd);
      } else {
        await manualsApi.upload({
          title: fsmTitle.trim(),
          make: fsmMake.trim() || null,
          model_year_range: fsmYears.trim() || null,
          content_text: fsmText.trim(),
        });
      }
      const listRes = await manualsApi.list();
      setFsmManuals(listRes.manuals ?? []);
      setFsmTitle('');
      setFsmText('');
      setFsmFile(null);
      setShowFsmUpload(false);
    } catch (err) {
      setFsmError(
        err instanceof ApiError ? err.message : 'Failed to upload FSM manual.',
      );
    } finally {
      setFsmBusy(false);
    }
  }

  async function handleDeleteFsm(id: string) {
    setFsmBusy(true);
    setFsmError(null);
    try {
      await manualsApi.remove(id);
      setFsmManuals((prev) => prev.filter((m) => m.id !== id));
      setFsmSnippets((prev) => prev.filter((s) => s.documentId !== id));
    } catch (err) {
      setFsmError(
        err instanceof ApiError ? err.message : 'Unable to delete FSM manual.',
      );
    } finally {
      setFsmBusy(false);
    }
  }

  async function handleStagePoLine(item: UnifiedCatalogItem) {
    setPoFeedback(null);
    const targetVendorId = item.vendor_id || selectedVendorId;
    if (!targetVendorId) {
      setPoFeedback('Select or configure a vendor to stage a PO.');
      return;
    }
    try {
      const res = await partsApi.createPurchaseOrder({
        vendor_id: targetVendorId,
        ro_id: detail.ro.id,
        lines: [
          {
            sku: item.sku || 'STOCK-PART',
            brand: item.brand,
            description: item.description,
            qty_ordered: 1,
            unit_cost_cents: item.unit_cost_cents,
            core_cost_cents: item.core_cents,
          },
        ],
      });
      setPoFeedback(`Staged Draft PO #${res.purchase_order.po_number}`);
    } catch (err) {
      setPoFeedback(
        err instanceof ApiError ? err.message : 'Unable to stage PO line.',
      );
    }
  }

  function toInventoryPayload(item: UnifiedCatalogItem): InventoryItemSummary {
    return {
      id: item.id,
      sku: item.sku,
      brand: item.brand,
      description: item.description,
      qty_on_hand: item.in_stock_qty ?? 0,
      qty_reserved: 0,
      avg_cost_cents: item.unit_cost_cents,
      default_retail_cents: item.matrix_retail_cents,
      default_core_cents: item.core_cents,
      bin_location: item.vendor_name,
    };
  }

  const deepLinks = safetyData?.repair_links ?? detail.repair_links;
  const recalls = safetyData?.safety_alerts.recalls ?? [];
  const dviItems = detail.inspection?.items ?? [];
  const dviMedia = detail.inspection?.media ?? [];

  return (
    <Card
      density="compact"
      padding="none"
      className="flex flex-col min-w-0 w-full max-w-full overflow-hidden border-[var(--border-strong)]"
    >
      {/* Pane Tabs */}
      <div
        role="tablist"
        aria-label="RO Context Split Pane"
        className="grid grid-cols-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface-alt)]"
      >
        {[
          { key: 'parts' as const, label: 'Parts Lookup', Icon: Package },
          { key: 'repair' as const, label: 'Repair Info', Icon: Wrench },
          {
            key: 'dvi' as const,
            label: `DVI (${dviItems.length})`,
            Icon: Camera,
          },
        ].map(({ key, label, Icon }) => {
          const active = activeTab === key;
          return (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onTabChange(key)}
              data-testid={`split-tab-${key}`}
              className={[
                'min-h-[38px] px-2 py-2 text-xs font-bold flex items-center justify-center gap-1.5 border-b-2 cursor-pointer transition-colors',
                active
                  ? 'border-[var(--accent-solid)] bg-[var(--bg-canvas)] text-[var(--accent-primary)]'
                  : 'border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-surface)]',
              ].join(' ')}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{label}</span>
            </button>
          );
        })}
      </div>

      <div className="p-3 flex flex-col gap-3 max-h-[70dvh] overflow-y-auto">
        {/* TAB 1: PARTS LOOKUP + MARKETPLACE (V1.7) */}
        {activeTab === 'parts' && (
          <>
            <div className="inline-flex flex-wrap max-w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface-alt)] p-0.5 self-start">
              <button
                type="button"
                onClick={() => setPartsSubMode('marketplace')}
                aria-pressed={partsSubMode === 'marketplace'}
                data-testid="split-parts-marketplace-tab"
                className={[
                  'min-h-[28px] px-2.5 rounded-md text-xs font-bold cursor-pointer',
                  partsSubMode === 'marketplace'
                    ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                    : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface)]',
                ].join(' ')}
              >
                Marketplace Compare
              </button>
              <button
                type="button"
                onClick={() => setPartsSubMode('local')}
                aria-pressed={partsSubMode === 'local'}
                data-testid="split-parts-local-tab"
                className={[
                  'min-h-[28px] px-2.5 rounded-md text-xs font-bold cursor-pointer',
                  partsSubMode === 'local'
                    ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                    : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface)]',
                ].join(' ')}
              >
                Quick Stock &amp; Catalog
              </button>
            </div>

            {partsSubMode === 'marketplace' ? (
              <MarketplacePartsTab
                roId={detail.ro.id}
                selectedJobId={selectedJobId}
                year={detail.vehicle.year}
                make={detail.vehicle.make}
                model={detail.vehicle.model}
                vin={detail.vehicle.vin}
                compact
                onAddOfferToJob={async (offer: MarketplaceSearchOffer) => {
                  await onAddPartToJob({
                    id: offer.id,
                    sku: offer.sku,
                    brand: offer.brand,
                    description: offer.description,
                    qty_on_hand: offer.in_stock_qty ?? 0,
                    qty_reserved: 0,
                    avg_cost_cents: offer.unit_cost_cents,
                    default_retail_cents: offer.sell_price_cents,
                    default_core_cents: offer.core_cents,
                    bin_location: offer.branch_name ?? offer.vendor_name,
                  });
                }}
              />
            ) : (
            <>
            <div className="flex flex-col gap-2">
              <Input
                value={partQuery}
                onChange={(e) => setPartQuery(e.target.value)}
                placeholder="Search shop stock & vendor catalogs (SKU, brand, part)..."
                leftAdornment={<Search className="h-4 w-4" aria-hidden="true" />}
                data-testid="parts-lookup-search"
              />
              {vendors.length > 0 && (
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold text-[var(--text-muted)] shrink-0">
                    PO Vendor:
                  </span>
                  <select
                    value={selectedVendorId}
                    onChange={(e) => setSelectedVendorId(e.target.value)}
                    className="flex-1 min-h-[32px] px-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs"
                  >
                    {vendors.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name} ({v.adapter_type})
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {poFeedback && (
                <Badge variant="pass" size="sm">
                  {poFeedback}
                </Badge>
              )}
            </div>

            {loadingParts && catalogItems.length === 0 ? (
              <div className="text-xs text-[var(--text-muted)] py-4 text-center">
                Searching shop inventory &amp; vendor catalogs...
              </div>
            ) : catalogItems.length === 0 ? (
              <div className="text-xs text-[var(--text-muted)] py-4 text-center">
                No matching parts found. Import a vendor catalog CSV in Parts Hub or add lines directly in the estimate grid.
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {catalogItems.map((item) => (
                  <div
                    key={`${item.source}-${item.id}`}
                    className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 flex flex-col gap-1.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-[var(--text-primary)] truncate">
                          {item.description}
                        </div>
                        <div className="text-xs text-[var(--text-muted)] flex flex-wrap gap-2 mt-0.5">
                          <span className="mono-code">{item.sku}</span>
                          {item.brand && <span>{item.brand}</span>}
                          {item.vendor_name && <span>{item.vendor_name}</span>}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <Badge
                          variant={
                            item.source === 'INVENTORY'
                              ? (item.in_stock_qty ?? 0) > 0
                                ? 'pass'
                                : 'monitor'
                              : 'accent'
                          }
                          size="sm"
                        >
                          <span className="tabular-nums">
                            {item.source === 'INVENTORY'
                              ? `${item.in_stock_qty ?? 0} on hand`
                              : item.in_stock_qty !== null
                                ? `Catalog (${item.in_stock_qty})`
                                : 'Vendor Catalog'}
                          </span>
                        </Badge>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[var(--border-subtle)]">
                      <span className="tabular-nums text-xs text-[var(--text-secondary)]">
                        Cost {formatCents(item.unit_cost_cents)} &rarr; Matrix{' '}
                        <strong className="text-[var(--text-primary)]">
                          {formatCents(item.matrix_retail_cents)}
                        </strong>
                        {item.core_cents > 0 &&
                          ` (+${formatCents(item.core_cents)} core)`}
                      </span>

                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          variant="secondary"
                          size="compact"
                          onClick={() => void handleStagePoLine(item)}
                        >
                          Stage PO
                        </Button>
                        <Button
                          type="button"
                          variant="primary"
                          size="compact"
                          disabled={!selectedJobId}
                          onClick={() =>
                            void onAddPartToJob(toInventoryPayload(item))
                          }
                          leftIcon={<Plus className="h-3 w-3" aria-hidden="true" />}
                        >
                          Add to Job
                        </Button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
            </>
            )}
          </>
        )}

        {/* TAB 2: REPAIR INFO (Job Intel + NHTSA + ExternalDeepLinkLauncher) */}
        {activeTab === 'repair' && (
          <div className="flex flex-col gap-3">
            <JobIntelPanel
              roId={detail.ro.id}
              year={detail.vehicle.year}
              make={detail.vehicle.make}
              model={detail.vehicle.model}
              engine={detail.vehicle.engine}
              selectedJobId={selectedJobId}
              compact
              onAddCompanionPart={async (part) => {
                await onAddPartToJob({
                  id: `companion-${Date.now()}`,
                  sku: part.sku ?? 'COMP-PART',
                  brand: null,
                  description: part.description,
                  qty_on_hand: 0,
                  qty_reserved: 0,
                  avg_cost_cents: part.unit_cost_cents,
                  default_retail_cents: part.unit_price_cents,
                  default_core_cents: 0,
                  bin_location: null,
                });
              }}
              onAddLaborLine={onAddLaborToJob}
            />

            <div className="pt-2 border-t border-[var(--border-subtle)]">
              <h3 className="text-xs font-bold uppercase tracking-wide text-[var(--text-secondary)] mb-1.5">
                External Repair Manuals (BYO Shop Subscription)
              </h3>
              <div className="flex flex-col gap-1.5">
                {deepLinks.map((link) => (
                  <a
                    key={link.provider}
                    href={link.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid={`deep-link-${link.provider}`}
                    className="min-h-[36px] px-3 py-2 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-alt)] flex items-center justify-between gap-2 text-xs font-semibold text-[var(--accent-primary)]"
                  >
                    <span>{link.label}</span>
                    <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  </a>
                ))}
              </div>
              <p className="text-xs text-[var(--text-muted)] mt-1">
                Direct launcher URLs only — zero scraping or credential proxying.
              </p>
            </div>

            <div className="pt-2 border-t border-[var(--border-subtle)]">
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <h3 className="text-xs font-bold uppercase tracking-wide text-[var(--text-secondary)] flex items-center gap-1.5">
                  <ShieldAlert className="h-3.5 w-3.5 text-[var(--monitor-fg)]" aria-hidden="true" />
                  <span>NHTSA Recalls &amp; Safety</span>
                </h3>
                <Badge variant={recalls.length > 0 ? 'urgent' : 'pass'} size="sm">
                  {recalls.length} Recalls
                </Badge>
              </div>
              {loadingSafety ? (
                <p className="text-xs text-[var(--text-muted)]">
                  Checking NHTSA recalls...
                </p>
              ) : recalls.length === 0 ? (
                <p className="text-xs text-[var(--text-muted)]">
                  No model-year NHTSA recalls returned.
                </p>
              ) : (
                <div className="flex flex-col gap-2">
                  {recalls.map((rec) => (
                    <div
                      key={rec.campaignNumber}
                      className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 text-xs"
                    >
                      <div className="mono-code font-bold text-[var(--urgent-fg)]">
                        {rec.campaignNumber} · {rec.component}
                      </div>
                      <p className="text-xs text-[var(--text-secondary)] mt-0.5 line-clamp-3">
                        {rec.summary}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Shop-Owned FSM Manuals Search & Upload */}
            <div
              data-testid="shop-fsm-section"
              className="pt-2 border-t border-[var(--border-subtle)] flex flex-col gap-2"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-bold uppercase tracking-wide text-[var(--text-secondary)] flex items-center gap-1.5">
                  <BookOpen
                    className="h-3.5 w-3.5 text-[var(--accent-primary)]"
                    aria-hidden="true"
                  />
                  <span>Shop-Owned FSM Manuals ({fsmManuals.length})</span>
                </h3>
                <Button
                  type="button"
                  variant="secondary"
                  size="compact"
                  onClick={() => setShowFsmUpload((prev) => !prev)}
                  leftIcon={<Upload className="h-3 w-3" aria-hidden="true" />}
                  data-testid="toggle-fsm-upload"
                >
                  {showFsmUpload ? 'Cancel' : 'Upload FSM'}
                </Button>
              </div>

              {fsmError && (
                <div className="text-xs font-semibold text-[var(--urgent-fg)]">
                  {fsmError}
                </div>
              )}

              {showFsmUpload && (
                <form
                  onSubmit={(e) => void handleUploadFsm(e)}
                  className="rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] p-2.5 flex flex-col gap-2"
                >
                  <Input
                    label="Manual Title"
                    required
                    value={fsmTitle}
                    onChange={(e) => setFsmTitle(e.target.value)}
                    placeholder="2018 Accord Brake Torque Specs"
                    data-testid="fsm-title-input"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <Input
                      label="Make"
                      value={fsmMake}
                      onChange={(e) => setFsmMake(e.target.value)}
                      placeholder="Honda"
                    />
                    <Input
                      label="Years"
                      value={fsmYears}
                      onChange={(e) => setFsmYears(e.target.value)}
                      placeholder="2018-2022"
                    />
                  </div>
                  <textarea
                    rows={3}
                    value={fsmText}
                    onChange={(e) => setFsmText(e.target.value)}
                    placeholder="Paste torque specs, wiring notes, or shop procedure text..."
                    data-testid="fsm-content-input"
                    className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs"
                  />
                  <input
                    type="file"
                    accept=".pdf,.txt,.md"
                    onChange={(e) => setFsmFile(e.target.files?.[0] ?? null)}
                    className="text-xs text-[var(--text-secondary)]"
                  />
                  <Button
                    type="submit"
                    variant="primary"
                    size="compact"
                    loading={fsmBusy}
                    data-testid="fsm-upload-submit"
                  >
                    Index Shop Manual
                  </Button>
                </form>
              )}

              <form
                onSubmit={(e) => void handleFsmSearch(e)}
                className="flex items-center gap-1.5"
              >
                <div className="flex-1 min-w-0">
                  <Input
                    value={fsmSearchQuery}
                    onChange={(e) => setFsmSearchQuery(e.target.value)}
                    placeholder="Search shop manuals (e.g. torque, caliper, P0420)..."
                    data-testid="fsm-search-input"
                  />
                </div>
                <Button
                  type="submit"
                  variant="secondary"
                  size="md"
                  loading={fsmBusy}
                  data-testid="fsm-search-btn"
                >
                  Search
                </Button>
              </form>

              {fsmSnippets.length > 0 && (
                <div
                  data-testid="fsm-search-results"
                  className="flex flex-col gap-1.5"
                >
                  {fsmSnippets.map((hit, idx) => (
                    <div
                      key={`${hit.documentId}-${idx}`}
                      className="rounded border border-[var(--accent-primary)] bg-[var(--bg-canvas)] p-2 text-xs"
                    >
                      <div className="font-bold text-[var(--accent-primary)] flex justify-between gap-2">
                        <span>{hit.title}</span>
                        {hit.pageNumber && (
                          <span className="mono-code text-xs">
                            p.{hit.pageNumber}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                        {hit.excerpt}
                      </p>
                    </div>
                  ))}
                </div>
              )}

              {fsmManuals.length > 0 && (
                <div className="flex flex-col gap-1">
                  {fsmManuals.map((m) => (
                    <div
                      key={m.id}
                      className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs"
                    >
                      <span className="truncate font-medium">
                        {m.title}
                        {m.make ? ` (${m.make})` : ''}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleDeleteFsm(m.id)}
                        aria-label={`Delete ${m.title}`}
                        className="text-[var(--text-muted)] hover:text-[var(--urgent-fg)] cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 3: DVI EVIDENCE */}
        {activeTab === 'dvi' && (
          <div className="flex flex-col gap-2.5">
            {!detail.inspection ? (
              <div className="py-6 text-center text-xs text-[var(--text-muted)]">
                No Bay DVI started for this Repair Order yet.
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[var(--text-primary)]">
                    {detail.inspection.template_name}
                  </span>
                  <Badge variant="accent" size="sm">
                    {detail.inspection.status}
                  </Badge>
                </div>

                {dviItems.map((item) => {
                  const itemMedia = dviMedia.filter(
                    (m) => m.inspection_item_id === item.id,
                  );
                  return (
                    <div
                      key={item.id}
                      className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 flex flex-col gap-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-[var(--text-primary)]">
                          {item.label}
                        </span>
                        <InspectionStatusBadge
                          condition={item.condition}
                          size="sm"
                        />
                      </div>

                      {item.measurement_text && (
                        <div className="text-xs font-semibold tabular-nums text-[var(--text-secondary)]">
                          Measurement: {item.measurement_text}
                        </div>
                      )}
                      {item.tech_note && (
                        <p className="text-xs text-[var(--text-secondary)] bg-[var(--bg-surface)] rounded px-2 py-1">
                          Tech Note: {item.tech_note}
                        </p>
                      )}

                      {itemMedia.length > 0 && (
                        <div className="flex flex-wrap gap-2 pt-1">
                          {itemMedia.map((m) => (
                            <a
                              key={m.id}
                              href={getMediaBlobUrl(m.id)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="block w-16 h-16 rounded border border-[var(--border-strong)] overflow-hidden bg-[var(--bg-surface-alt)]"
                            >
                              {m.media_type === 'PHOTO' ? (
                                <img
                                  src={getMediaBlobUrl(m.id)}
                                  alt={item.label}
                                  className="w-full h-full object-cover"
                                />
                              ) : (
                                <span className="w-full h-full flex items-center justify-center text-xs font-bold">
                                  VIDEO
                                </span>
                              )}
                            </a>
                          ))}
                        </div>
                      )}

                      {(item.condition === 'URGENT' ||
                        item.condition === 'MONITOR') && (
                        <div className="pt-1 flex justify-end">
                          <Button
                            type="button"
                            variant="secondary"
                            size="compact"
                            onClick={() =>
                              void onCreateJobFromFinding(
                                item.label,
                                item.tech_note ?? item.measurement_text,
                              )
                            }
                          >
                            + Add Estimate Job
                          </Button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}
