'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Award,
  CheckCircle2,
  ClipboardCheck,
  DollarSign,
  FileSpreadsheet,
  Link2,
  Package,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShoppingCart,
  Star,
  Store,
  Truck,
  Upload,
} from 'lucide-react';
import type {
  CoreReturn,
  CoreVendorStatus,
  DeliveryMethod,
  PoLine,
  PoSource,
  PoSlaStatus,
  PurchaseOrder,
  Vendor,
} from '@openmechanic/contracts';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  CardTitle,
  CurrencyInput,
  Input,
  ModalSheet,
  Select,
  StarRatingBadge,
  SupplierScorecardPill,
} from '@/components/ui';
import {
  ApiError,
  catalogApi,
  dispatchApi,
  formatCents,
  generateIdempotencyKey,
  marketplaceApi,
  partsApi,
  type DispatchCard,
  type InventoryItemSummary,
  type SupplierPartReviewRecord,
  type SupplierScorecardRow,
  type UnifiedCatalogItem,
  type VendorCatalogImportResult,
} from '@/lib/api-client';
import {
  CORE_CUSTOMER_STATUS_LABELS,
  CORE_VENDOR_STATUS_LABELS,
  RECEIVE_OUTCOME_LABELS,
  formatEnumDisplayLabel,
} from '@/lib/display-labels';
import { MarketplacePartsTab } from '@/components/counter/MarketplacePartsTab';
import { WholesalerPunchoutPanel } from '@/components/counter/WholesalerPunchoutPanel';
import { CommissionLedgerCard } from '@/components/counter/CommissionLedgerCard';

type HubTab =
  | 'to_order'
  | 'open_pos'
  | 'receiving'
  | 'cores'
  | 'catalogs'
  | 'marketplace'
  | 'scorecards'
  | 'punchout'
  | 'commissions';

type ExtendedPurchaseOrder = PurchaseOrder & {
  lines?: PoLine[];
  vendor_name?: string;
  branch_name?: string | null;
  delivery_method?: DeliveryMethod;
  tracking_number?: string | null;
  promised_eta_at?: string | null;
  sla_status?: PoSlaStatus;
  estimated_marketplace_fee_cents?: number;
  marketplace_commission_bps?: number;
  po_source?: PoSource;
};

interface StagedPoLine {
  tempId: string;
  sku: string;
  brand: string;
  description: string;
  qty_ordered: number;
  unit_cost_cents: number;
  core_cost_cents: number;
}

type ReceiveOutcome = 'EXACT' | 'SHORT_SHIP' | 'BACKORDER' | 'DAMAGED_RMA';

export default function PartsHubPage() {
  const [activeTab, setActiveTab] = useState<HubTab>('to_order');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [inventory, setInventory] = useState<InventoryItemSummary[]>([]);
  const [invSearch, setInvSearch] = useState('');
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [openRos, setOpenRos] = useState<DispatchCard[]>([]);
  const [purchaseOrders, setPurchaseOrders] = useState<ExtendedPurchaseOrder[]>(
    [],
  );
  const [coreReturns, setCoreReturns] = useState<CoreReturn[]>([]);
  const [coreFilter, setCoreFilter] = useState<CoreVendorStatus | 'ALL'>('ALL');

  // Draft PO builder state
  const [selectedVendorId, setSelectedVendorId] = useState('');
  const [linkedRoId, setLinkedRoId] = useState('');
  const [stagedLines, setStagedLines] = useState<StagedPoLine[]>([]);
  const [customSku, setCustomSku] = useState('');
  const [customBrand, setCustomBrand] = useState('');
  const [customDesc, setCustomDesc] = useState('');
  const [customQty, setCustomQty] = useState('1');
  const [customCostCents, setCustomCostCents] = useState(0);
  const [customCoreCents, setCustomCoreCents] = useState(0);

  // Receiving state
  const [receivingPoId, setReceivingPoId] = useState('');
  const [receiveDrafts, setReceiveDrafts] = useState<
    Record<
      string,
      { outcome: ReceiveOutcome; qty_received: string; bin_location: string }
    >
  >({});

  // Vendor Catalogs CSV import & unified search state (V1.3)
  const [catalogVendorId, setCatalogVendorId] = useState('');
  const [catalogFilename, setCatalogFilename] = useState('vendor-price-sheet.csv');
  const [catalogCsvText, setCatalogCsvText] = useState('');
  const [catalogImportResult, setCatalogImportResult] =
    useState<VendorCatalogImportResult | null>(null);
  const [catalogSearchQuery, setCatalogSearchQuery] = useState('');
  const [catalogSearchVendorId, setCatalogSearchVendorId] = useState('');
  const [catalogResults, setCatalogResults] = useState<UnifiedCatalogItem[]>([]);
  const [catalogSearching, setCatalogSearching] = useState(false);

  // V1.7 Marketplace Scorecards, PO Delivery SLA & Verified Reviews
  const [scorecards, setScorecards] = useState<SupplierScorecardRow[]>([]);
  const [reviews, setReviews] = useState<SupplierPartReviewRecord[]>([]);
  const [deliveryModalPo, setDeliveryModalPo] =
    useState<ExtendedPurchaseOrder | null>(null);
  const [deliveryTracking, setDeliveryTracking] = useState('');
  const [deliveryMethodDraft, setDeliveryMethodDraft] =
    useState<DeliveryMethod>('HOTSHOT_VAN');
  const [deliveryMarkDispatched, setDeliveryMarkDispatched] = useState(true);
  const [deliveryMarkDelivered, setDeliveryMarkDelivered] = useState(false);
  const [reviewModalPo, setReviewModalPo] =
    useState<ExtendedPurchaseOrder | null>(null);
  const [reviewRating, setReviewRating] = useState('5');
  const [reviewFitmentOk, setReviewFitmentOk] = useState(true);
  const [reviewOnTime, setReviewOnTime] = useState(true);
  const [reviewComeback, setReviewComeback] = useState(false);
  const [reviewComment, setReviewComment] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [invRes, venRes, poRes, coreRes, scRes, revRes, dispatchRes] = await Promise.all([
        partsApi.listInventory(invSearch.trim() || undefined),
        partsApi.listVendors(),
        partsApi.listPurchaseOrders(),
        partsApi.listCoreReturns(
          coreFilter === 'ALL' ? undefined : coreFilter,
        ),
        marketplaceApi
          .getScorecards({ window_days: 90 })
          .catch(() => ({ window_days: 90, scorecards: [] as SupplierScorecardRow[] })),
        marketplaceApi
          .listReviews()
          .catch(() => ({ reviews: [] as SupplierPartReviewRecord[] })),
        dispatchApi
          .list()
          .catch(() => ({ cards: [] as DispatchCard[] })),
      ]);
      setOpenRos(dispatchRes.cards ?? []);
      setScorecards(scRes.scorecards ?? []);
      setReviews(revRes.reviews ?? []);
      setInventory(invRes.items);
      setVendors(venRes.vendors);
      if (!selectedVendorId && venRes.vendors[0]) {
        setSelectedVendorId(venRes.vendors[0].id);
      }
      if (!catalogVendorId && venRes.vendors[0]) {
        setCatalogVendorId(venRes.vendors[0].id);
      }
      setPurchaseOrders(poRes.purchase_orders);
      setCoreReturns(
        coreFilter === 'ALL'
          ? coreRes.core_returns
          : coreRes.core_returns.filter((c) => c.vendor_status === coreFilter),
      );

      const receivable = poRes.purchase_orders.find(
        (po) =>
          po.status === 'SUBMITTED' ||
          po.status === 'ACKNOWLEDGED' ||
          po.status === 'PARTIALLY_RECEIVED',
      );
      if (!receivingPoId && receivable) {
        setReceivingPoId(receivable.id);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to load Parts Procurement Hub.',
      );
    } finally {
      setLoading(false);
    }
  }, [invSearch, coreFilter, selectedVendorId, receivingPoId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Populate receiving line defaults when receivingPoId changes
  useEffect(() => {
    const po = purchaseOrders.find((p) => p.id === receivingPoId);
    if (!po?.lines) return;
    const next: typeof receiveDrafts = {};
    for (const line of po.lines) {
      const remaining = Math.max(0, line.qty_ordered - line.qty_received);
      next[line.id] = {
        outcome: 'EXACT',
        qty_received: String(remaining > 0 ? remaining : line.qty_ordered),
        bin_location: line.bin_location ?? 'BIN-A1',
      };
    }
    setReceiveDrafts(next);
  }, [receivingPoId, purchaseOrders]);

  function addInventoryToStage(item: InventoryItemSummary) {
    setStagedLines((prev) => [
      ...prev,
      {
        tempId: `${item.id}-${Date.now()}`,
        sku: item.sku,
        brand: item.brand ?? '',
        description: item.description,
        qty_ordered: 1,
        unit_cost_cents: item.avg_cost_cents,
        core_cost_cents: item.default_core_cents,
      },
    ]);
  }

  function addCustomLineToStage(e: React.FormEvent) {
    e.preventDefault();
    if (!customDesc.trim()) return;
    setStagedLines((prev) => [
      ...prev,
      {
        tempId: `custom-${Date.now()}`,
        sku: customSku.trim(),
        brand: customBrand.trim(),
        description: customDesc.trim(),
        qty_ordered: Math.max(1, Number.parseFloat(customQty) || 1),
        unit_cost_cents: Math.max(0, customCostCents),
        core_cost_cents: Math.max(0, customCoreCents),
      },
    ]);
    setCustomSku('');
    setCustomBrand('');
    setCustomDesc('');
    setCustomQty('1');
    setCustomCostCents(0);
    setCustomCoreCents(0);
  }

  async function handleCreateAndSubmitPo(submitImmediately: boolean) {
    setErrorMsg(null);
    setSuccessMsg(null);
    if (!selectedVendorId) {
      setErrorMsg('Select a vendor first.');
      return;
    }
    if (stagedLines.length === 0) {
      setErrorMsg('Stage at least one part line.');
      return;
    }

    setBusy(true);
    try {
      const created = await partsApi.createPurchaseOrder({
        vendor_id: selectedVendorId,
        ro_id: linkedRoId.trim() || null,
        lines: stagedLines.map((l) => ({
          sku: l.sku.trim() || 'CUSTOM-PART',
          brand: l.brand.trim() || null,
          description: l.description,
          qty_ordered: l.qty_ordered,
          unit_cost_cents: l.unit_cost_cents,
          core_cost_cents: l.core_cost_cents,
        })),
      });

      if (submitImmediately) {
        await partsApi.submitPurchaseOrder(
          created.purchase_order.id,
          generateIdempotencyKey(),
        );
        setSuccessMsg(
          `PO #${created.purchase_order.po_number} created and submitted idempotently.`,
        );
      } else {
        setSuccessMsg(`Draft PO #${created.purchase_order.po_number} created.`);
      }

      setStagedLines([]);
      await loadAll();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to create PO.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleImportVendorCatalog(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    if (!catalogVendorId) {
      setErrorMsg('Select a vendor before importing a catalog CSV.');
      return;
    }
    if (!catalogCsvText.trim()) {
      setErrorMsg('Paste CSV content or upload a CSV file first.');
      return;
    }
    setBusy(true);
    try {
      const res = await catalogApi.importVendorCsv(catalogVendorId, {
        csv_text: catalogCsvText,
        filename: catalogFilename.trim() || undefined,
      });
      setCatalogImportResult(res);
      setSuccessMsg(
        `Catalog imported: ${res.imported_count} added, ${res.updated_count} updated, ${res.skipped_count} skipped.`,
      );
      if (catalogSearchQuery.trim()) {
        const searchRes = await catalogApi.searchUnified(
          catalogSearchQuery.trim(),
          catalogSearchVendorId || undefined,
        );
        setCatalogResults(searchRes.items);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Failed to import vendor catalog CSV.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleCatalogSearch(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setCatalogSearching(true);
    try {
      const res = await catalogApi.searchUnified(
        catalogSearchQuery.trim(),
        catalogSearchVendorId || undefined,
      );
      setCatalogResults(res.items);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unified catalog search failed.',
      );
    } finally {
      setCatalogSearching(false);
    }
  }

  function handleLoadSampleCatalogCsv() {
    setCatalogFilename('sample-brake-service-catalog.csv');
    setCatalogCsvText(
      [
        'sku,part_number,description,brand,category,unit_cost,core,list_price,pack_qty,in_stock_qty',
        'AK-ACT914,ACT914,Front Ceramic Brake Pad Set,Akebono,Brakes,58.50,0.00,119.00,1,8',
        'CEN-12040068,120.40068,Premium High-Carbon Brake Rotor,Centric,Brakes,46.00,0.00,98.00,1,12',
        'BOS-ALT11285,AL11285X,Remanufactured 130A Alternator,Bosch,Electrical,168.00,45.00,315.00,1,2',
      ].join('\n'),
    );
  }

  function handleStageCatalogItem(item: UnifiedCatalogItem) {
    if (item.vendor_id) {
      setSelectedVendorId(item.vendor_id);
    }
    setStagedLines((prev) => [
      ...prev,
      {
        tempId: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
        sku: item.sku,
        brand: item.brand ?? '',
        description: item.description,
        qty_ordered: 1,
        unit_cost_cents: item.unit_cost_cents,
        core_cost_cents: item.core_cents,
      },
    ]);
    setSuccessMsg(`Staged ${item.sku} (${item.description}) onto Draft PO.`);
    setActiveTab('to_order');
  }

  async function handleSaveDeliveryUpdate(e: React.FormEvent) {
    e.preventDefault();
    if (!deliveryModalPo) return;
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await marketplaceApi.updatePoDelivery(deliveryModalPo.id, {
        delivery_method: deliveryMethodDraft,
        tracking_number: deliveryTracking.trim() || null,
        dispatched_at: deliveryMarkDispatched
          ? new Date().toISOString()
          : undefined,
        delivered_at: deliveryMarkDelivered
          ? new Date().toISOString()
          : undefined,
      });
      setSuccessMsg(`Updated delivery tracking & SLA for PO #${deliveryModalPo.po_number}.`);
      setDeliveryModalPo(null);
      await loadAll();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to update PO delivery.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmitVerifiedReview(e: React.FormEvent) {
    e.preventDefault();
    if (!reviewModalPo) return;
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await marketplaceApi.createReview({
        purchase_order_id: reviewModalPo.id,
        rating: Math.min(5, Math.max(1, Number.parseInt(reviewRating, 10) || 5)),
        fitment_ok: reviewFitmentOk,
        delivery_on_time: reviewOnTime,
        comeback_flag: reviewComeback,
        comment: reviewComment.trim() || null,
      });
      setSuccessMsg(`Recorded verified PO review for PO #${reviewModalPo.po_number}.`);
      setReviewModalPo(null);
      setReviewComment('');
      await loadAll();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Unable to submit verified PO review.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmitExistingPo(po: PurchaseOrder) {
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await partsApi.submitPurchaseOrder(po.id, generateIdempotencyKey());
      setSuccessMsg(`PO #${po.po_number} submitted.`);
      await loadAll();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to submit PO.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleReceivePo(e: React.FormEvent) {
    e.preventDefault();
    const po = purchaseOrders.find((p) => p.id === receivingPoId);
    if (!po?.lines || po.lines.length === 0) return;

    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await partsApi.receivePurchaseOrder(po.id, {
        lines: po.lines.map((line) => {
          const draft = receiveDrafts[line.id] ?? {
            outcome: 'EXACT' as const,
            qty_received: String(line.qty_ordered),
            bin_location: 'BIN-A1',
          };
          return {
            po_line_id: line.id,
            outcome: draft.outcome,
            qty_received: Math.max(0, Number.parseFloat(draft.qty_received) || 0),
            bin_location: draft.bin_location.trim() || null,
          };
        }),
      });
      setSuccessMsg(`Receiving processed for PO #${po.po_number}.`);
      await loadAll();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to receive PO.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleCoreAction(
    core: CoreReturn,
    patch: Parameters<typeof partsApi.updateCoreReturn>[1],
    label: string,
  ) {
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await partsApi.updateCoreReturn(core.id, patch);
      setSuccessMsg(`${label} updated for ${core.description}.`);
      await loadAll();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to update core return.',
      );
    } finally {
      setBusy(false);
    }
  }

  const activeReceivingPo = purchaseOrders.find((p) => p.id === receivingPoId);

  return (
    <div className="flex flex-col gap-4 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-bold text-[var(--text-primary)]">
            Parts Procurement, Receiving &amp; Core Returns Hub
          </h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Create purchase orders, check in part deliveries (complete, partial, backordered, or damaged), and track core deposits &amp; returns.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/counter/warranties?tab=cores"
            data-testid="parts-open-warranties-hub"
            className="min-h-[32px] px-3 py-1 rounded-md border border-[var(--accent-primary)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-alt)] text-xs font-semibold text-[var(--accent-primary)] inline-flex items-center gap-1"
          >
            <span>Warranty, Cores &amp; RMA Hub →</span>
          </Link>
          <Button
            type="button"
            variant="secondary"
            size="compact"
            loading={loading}
            onClick={() => void loadAll()}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            Refresh
          </Button>
        </div>
      </div>

      {/* Hub Tabs */}
      <div
        role="tablist"
        aria-label="Parts Hub Sections"
        className="flex flex-wrap gap-2 border-b border-[var(--border-subtle)] pb-2"
      >
        {[
          { key: 'to_order' as const, label: 'To Order', Icon: ShoppingCart },
          {
            key: 'open_pos' as const,
            label: `Open POs (${purchaseOrders.length})`,
            Icon: Package,
          },
          { key: 'receiving' as const, label: 'Receiving', Icon: ClipboardCheck },
          {
            key: 'cores' as const,
            label: `Cores & Returns (${coreReturns.length})`,
            Icon: RotateCcw,
          },
          {
            key: 'catalogs' as const,
            label: 'Catalogs',
            Icon: FileSpreadsheet,
          },
          {
            key: 'marketplace' as const,
            label: 'Marketplace',
            Icon: Store,
          },
          {
            key: 'scorecards' as const,
            label: `Supplier Scorecards (${scorecards.length})`,
            Icon: Award,
          },
          {
            key: 'punchout' as const,
            label: 'Wholesaler Punchout',
            Icon: Link2,
          },
          {
            key: 'commissions' as const,
            label: 'Commission Ledger',
            Icon: DollarSign,
          },
        ].map(({ key, label, Icon }) => {
          const active = activeTab === key;
          return (
            <Button
              key={key}
              type="button"
              role="tab"
              aria-selected={active}
              variant={active ? 'primary' : 'secondary'}
              size="compact"
              onClick={() => setActiveTab(key)}
              leftIcon={<Icon className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid={`parts-tab-${key}`}
            >
              {label}
            </Button>
          );
        })}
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
          <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
          <span>{successMsg}</span>
        </Badge>
      )}

      {/* TAB 1: TO ORDER */}
      {activeTab === 'to_order' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* Stock Catalog & Custom Line Entry */}
          <Card density="compact" padding="md" className="lg:col-span-6 flex flex-col gap-3">
            <CardHeader>
              <CardTitle>Shop Inventory &amp; Custom Part Entry</CardTitle>
            </CardHeader>

            <Input
              value={invSearch}
              onChange={(e) => setInvSearch(e.target.value)}
              placeholder="Search inventory SKU, brand, description..."
            />

            <div className="max-h-56 overflow-y-auto flex flex-col gap-1.5">
              {inventory.map((item) => (
                <div
                  key={item.id}
                  className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 flex items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-bold truncate">{item.description}</div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      <span className="mono-code">{item.sku}</span> · Cost{' '}
                      <span className="tabular-nums">
                        {formatCents(item.avg_cost_cents)}
                      </span>
                      {item.default_core_cents > 0 &&
                        ` · Core ${formatCents(item.default_core_cents)}`}
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="compact"
                    onClick={() => addInventoryToStage(item)}
                    leftIcon={<Plus className="h-3 w-3" aria-hidden="true" />}
                  >
                    Stage
                  </Button>
                </div>
              ))}
            </div>

            <form
              onSubmit={addCustomLineToStage}
              className="pt-3 border-t border-[var(--border-subtle)] flex flex-col gap-2"
            >
              <div className="text-xs font-bold uppercase text-[var(--text-secondary)]">
                Add Custom Vendor Part to PO
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <Input
                  label="SKU"
                  mono
                  value={customSku}
                  onChange={(e) => setCustomSku(e.target.value)}
                  placeholder="CAL-881"
                />
                <Input
                  label="Brand"
                  value={customBrand}
                  onChange={(e) => setCustomBrand(e.target.value)}
                  placeholder="NAPA"
                />
                <CurrencyInput
                  label="Cost ($)"
                  valueCents={customCostCents}
                  onChangeCents={setCustomCostCents}
                />
                <CurrencyInput
                  label="Core ($)"
                  valueCents={customCoreCents}
                  onChangeCents={setCustomCoreCents}
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-end">
                <div className="sm:col-span-2">
                  <Input
                    label="Description"
                    required
                    value={customDesc}
                    onChange={(e) => setCustomDesc(e.target.value)}
                    placeholder="Reman Front Brake Caliper"
                  />
                </div>
                <Input
                  label="Qty"
                  type="number"
                  min="1"
                  value={customQty}
                  onChange={(e) => setCustomQty(e.target.value)}
                  className="tabular-nums"
                />
                <Button type="submit" variant="secondary" size="md">
                  + Stage Line
                </Button>
              </div>
            </form>
          </Card>

          {/* Staged PO Cart */}
          <Card density="compact" padding="md" className="lg:col-span-6 flex flex-col gap-3">
            <CardHeader>
              <CardTitle>Staged Purchase Order</CardTitle>
              <Badge variant="accent">{stagedLines.length} lines</Badge>
            </CardHeader>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <Select
                label="Vendor"
                value={selectedVendorId}
                onChange={(e) => setSelectedVendorId(e.target.value)}
                options={
                  vendors.length > 0
                    ? vendors.map((v) => ({
                        value: v.id,
                        label: `${v.name} (${v.adapter_type})`,
                      }))
                    : [{ value: '', label: 'No vendors configured' }]
                }
              />
              <Select
                label="Link to Repair Order (Optional)"
                value={linkedRoId}
                onChange={(e) => setLinkedRoId(e.target.value)}
                data-testid="po-linked-ro-select"
                options={[
                  { value: '', label: 'Shop Stock Order (No RO)' },
                  ...openRos.map((ro) => ({
                    value: ro.id,
                    label: `RO #${ro.ro_number} · ${ro.customer_name} (${ro.vehicle_label})`,
                  })),
                ]}
              />
            </div>

            {stagedLines.length === 0 ? (
              <div className="py-6 text-center text-xs text-[var(--text-muted)] border border-dashed border-[var(--border-subtle)] rounded-lg">
                Stage parts from Shop Inventory or enter a custom vendor part.
              </div>
            ) : (
              <div className="flex flex-col gap-1.5">
                {stagedLines.map((line) => (
                  <div
                    key={line.tempId}
                    className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 flex items-center justify-between gap-2 text-xs"
                  >
                    <div>
                      <div className="font-bold">{line.description}</div>
                      <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                        Qty {line.qty_ordered} · Cost {formatCents(line.unit_cost_cents)}
                        {line.core_cost_cents > 0 &&
                          ` · Core ${formatCents(line.core_cost_cents)}`}
                      </div>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="compact"
                      onClick={() =>
                        setStagedLines((prev) =>
                          prev.filter((p) => p.tempId !== line.tempId),
                        )
                      }
                    >
                      Remove
                    </Button>
                  </div>
                ))}
              </div>
            )}

            <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
              <Button
                type="button"
                variant="secondary"
                size="md"
                loading={busy}
                disabled={stagedLines.length === 0}
                onClick={() => void handleCreateAndSubmitPo(false)}
              >
                Save Draft PO
              </Button>
              <Button
                type="button"
                variant="primary"
                size="md"
                loading={busy}
                disabled={stagedLines.length === 0}
                onClick={() => void handleCreateAndSubmitPo(true)}
                leftIcon={<Send className="h-4 w-4" aria-hidden="true" />}
                data-testid="submit-staged-po"
              >
                Create &amp; Submit PO
              </Button>
            </div>
          </Card>
        </div>
      )}

      {/* TAB 2: OPEN POs */}
      {activeTab === 'open_pos' && (
        <Card density="compact" padding="none" className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface-alt)] text-[var(--text-secondary)]">
                <th className="py-2 px-3">PO #</th>
                <th className="py-2 px-3">Status &amp; SLA</th>
                <th className="py-2 px-3">Branch / Delivery</th>
                <th className="py-2 px-3">Lines &amp; Est. Fee</th>
                <th className="py-2 px-3">Ordered / ETA</th>
                <th className="py-2 px-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {purchaseOrders.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-[var(--text-muted)]">
                    No purchase orders yet. Create one in &ldquo;To Order&rdquo;.
                  </td>
                </tr>
              ) : (
                purchaseOrders.map((po) => {
                  const canReview =
                    po.status === 'PARTIALLY_RECEIVED' ||
                    po.status === 'RECEIVED' ||
                    po.status === 'BILLED';
                  return (
                  <tr
                    key={po.id}
                    data-testid={`open-po-row-${po.id}`}
                    className="border-b border-[var(--border-subtle)] h-[44px]"
                  >
                    <td className="py-2 px-3 mono-code font-bold">
                      <div>{po.po_number}</div>
                      {po.po_source === 'MARKETPLACE' && (
                        <Badge variant="accent" size="sm">
                          Marketplace
                        </Badge>
                      )}
                    </td>
                    <td className="py-2 px-3">
                      <div className="flex flex-wrap items-center gap-1">
                        <Badge
                          variant={
                            po.status === 'RECEIVED' || po.status === 'BILLED'
                              ? 'pass'
                              : po.status === 'DRAFT'
                                ? 'neutral'
                                : 'monitor'
                          }
                        >
                          {po.status}
                        </Badge>
                        {po.sla_status && po.sla_status !== 'PENDING' && (
                          <Badge
                            variant={
                              po.sla_status === 'ON_TIME'
                                ? 'pass'
                                : po.sla_status === 'LATE' ||
                                    po.sla_status === 'MISSED'
                                  ? 'urgent'
                                  : 'monitor'
                            }
                            size="sm"
                          >
                            SLA: {po.sla_status}
                          </Badge>
                        )}
                      </div>
                    </td>
                    <td className="py-2 px-3 text-[var(--text-secondary)]">
                      <div className="font-semibold text-[var(--text-primary)]">
                        {po.branch_name ?? po.vendor_name ?? 'Vendor PO'}
                      </div>
                      <div className="text-[11px] mono-code">
                        {po.delivery_method ?? 'HOTSHOT'}
                        {po.tracking_number ? ` · #${po.tracking_number}` : ''}
                      </div>
                    </td>
                    <td className="py-2 px-3 tabular-nums">
                      <div>{po.lines?.length ?? 0} line(s)</div>
                      {typeof po.estimated_marketplace_fee_cents === 'number' &&
                        po.estimated_marketplace_fee_cents > 0 && (
                          <div className="text-[11px] text-[var(--text-muted)]">
                            Fee: {formatCents(po.estimated_marketplace_fee_cents)}
                          </div>
                        )}
                    </td>
                    <td className="py-2 px-3 text-[var(--text-muted)] tabular-nums">
                      <div>
                        {po.ordered_at
                          ? new Date(po.ordered_at).toLocaleString()
                          : 'Draft'}
                      </div>
                      {po.promised_eta_at && (
                        <div className="text-[11px]">
                          ETA {new Date(po.promised_eta_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                        </div>
                      )}
                    </td>
                    <td className="py-2 px-3 text-right">
                      <div className="inline-flex flex-wrap justify-end items-center gap-1.5">
                        {po.status === 'DRAFT' && (
                          <Button
                            type="button"
                            variant="primary"
                            size="compact"
                            loading={busy}
                            onClick={() => void handleSubmitExistingPo(po)}
                          >
                            Submit PO
                          </Button>
                        )}
                        {(po.status === 'SUBMITTED' ||
                          po.status === 'ACKNOWLEDGED' ||
                          po.status === 'PARTIALLY_RECEIVED') && (
                          <>
                            <Button
                              type="button"
                              variant="secondary"
                              size="compact"
                              onClick={() => {
                                setDeliveryModalPo(po);
                                setDeliveryTracking(po.tracking_number ?? '');
                                setDeliveryMethodDraft(
                                  po.delivery_method ?? 'HOTSHOT_VAN',
                                );
                                setDeliveryMarkDispatched(true);
                                setDeliveryMarkDelivered(false);
                              }}
                              data-testid={`update-delivery-btn-${po.id}`}
                            >
                              Update Delivery
                            </Button>
                            <Button
                              type="button"
                              variant="secondary"
                              size="compact"
                              onClick={() => {
                                setReceivingPoId(po.id);
                                setActiveTab('receiving');
                              }}
                            >
                              Receive Shipment →
                            </Button>
                          </>
                        )}
                        {canReview && (
                          <Button
                            type="button"
                            variant="secondary"
                            size="compact"
                            onClick={() => {
                              setReviewModalPo(po);
                              setReviewRating('5');
                              setReviewFitmentOk(true);
                              setReviewOnTime(true);
                              setReviewComeback(false);
                              setReviewComment('');
                            }}
                            leftIcon={<Star className="h-3 w-3" aria-hidden="true" />}
                            data-testid={`leave-review-btn-${po.id}`}
                          >
                            Leave Review
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </Card>
      )}

      {/* TAB 3: RECEIVING */}
      {activeTab === 'receiving' && (
        <Card density="compact" padding="md" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="w-full sm:w-80">
              <Select
                label="Select Purchase Order to Receive"
                value={receivingPoId}
                onChange={(e) => setReceivingPoId(e.target.value)}
                options={
                  purchaseOrders.length > 0
                    ? purchaseOrders.map((po) => ({
                        value: po.id,
                        label: `${po.po_number} · ${po.status}`,
                      }))
                    : [{ value: '', label: 'No POs available' }]
                }
              />
            </div>
          </div>

          {!activeReceivingPo ? (
            <p className="text-xs text-[var(--text-muted)]">
              Select a submitted Purchase Order to check in packing slip lines.
            </p>
          ) : (
            <form onSubmit={(e) => void handleReceivePo(e)} className="flex flex-col gap-3">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface-alt)]">
                      <th className="py-2 px-2.5">Part</th>
                      <th className="py-2 px-2.5 text-right">Ordered</th>
                      <th className="py-2 px-2.5">Outcome</th>
                      <th className="py-2 px-2.5">Qty Received</th>
                      <th className="py-2 px-2.5">Bin Location</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(activeReceivingPo.lines ?? []).map((line) => {
                      const draft = receiveDrafts[line.id] ?? {
                        outcome: 'EXACT' as const,
                        qty_received: String(line.qty_ordered),
                        bin_location: 'BIN-A1',
                      };
                      return (
                        <tr
                          key={line.id}
                          className="border-b border-[var(--border-subtle)]"
                        >
                          <td className="py-2 px-2.5">
                            <div className="font-bold">{line.description}</div>
                            {line.sku && (
                              <span className="mono-code text-[11px] text-[var(--text-muted)]">
                                {line.sku}
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-2.5 text-right tabular-nums">
                            {line.qty_ordered}
                          </td>
                          <td className="py-2 px-2.5">
                            <select
                              value={draft.outcome}
                              onChange={(e) =>
                                setReceiveDrafts((prev) => ({
                                  ...prev,
                                  [line.id]: {
                                    ...draft,
                                    outcome: e.target.value as ReceiveOutcome,
                                  },
                                }))
                              }
                              className="min-h-[34px] px-2 rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-xs"
                            >
                              <option value="EXACT">{RECEIVE_OUTCOME_LABELS.EXACT}</option>
                              <option value="SHORT_SHIP">{RECEIVE_OUTCOME_LABELS.SHORT_SHIP}</option>
                              <option value="BACKORDER">{RECEIVE_OUTCOME_LABELS.BACKORDER}</option>
                              <option value="DAMAGED_RMA">{RECEIVE_OUTCOME_LABELS.DAMAGED_RMA}</option>
                            </select>
                          </td>
                          <td className="py-2 px-2.5">
                            <input
                              type="number"
                              min="0"
                              value={draft.qty_received}
                              onChange={(e) =>
                                setReceiveDrafts((prev) => ({
                                  ...prev,
                                  [line.id]: {
                                    ...draft,
                                    qty_received: e.target.value,
                                  },
                                }))
                              }
                              className="w-20 min-h-[34px] px-2 rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-xs tabular-nums"
                            />
                          </td>
                          <td className="py-2 px-2.5">
                            <input
                              value={draft.bin_location}
                              onChange={(e) =>
                                setReceiveDrafts((prev) => ({
                                  ...prev,
                                  [line.id]: {
                                    ...draft,
                                    bin_location: e.target.value,
                                  },
                                }))
                              }
                              className="w-28 min-h-[34px] px-2 rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-xs mono-code"
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="flex justify-end">
                <Button
                  type="submit"
                  variant="primary"
                  size="md"
                  loading={busy}
                  data-testid="confirm-receive-po"
                >
                  Confirm PO Check-In
                </Button>
              </div>
            </form>
          )}
        </Card>
      )}

      {/* TAB 4: CORES & RETURNS LEDGER */}
      {activeTab === 'cores' && (
        <div className="flex flex-col gap-3">
          <div className="rounded-lg border border-[var(--accent-primary)] bg-[var(--bg-surface)] px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2">
            <span className="text-[var(--text-primary)]">
              Track vendor core return aging (Overdue / Expiring 7d), RMA labor claims, and customer core credit memos in the Warranty, Cores &amp; RMA Hub.
            </span>
            <Link
              href="/counter/warranties?tab=cores"
              className="font-bold text-[var(--accent-primary)] underline shrink-0"
            >
              Open Core Aging &amp; RMA Claims →
            </Link>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                'ALL',
                'PENDING_REMOVAL',
                'IN_CORE_BIN',
                'AWAITING_PICKUP',
                'SHIPPED_TO_VENDOR',
                'VENDOR_CREDITED',
              ] as const
            ).map((status) => (
              <Button
                key={status}
                type="button"
                variant={coreFilter === status ? 'primary' : 'secondary'}
                size="compact"
                onClick={() => setCoreFilter(status)}
              >
                {status === 'ALL'
                  ? 'All Cores'
                  : formatEnumDisplayLabel(CORE_VENDOR_STATUS_LABELS, status)}
              </Button>
            ))}
          </div>

          <Card density="compact" padding="none" className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface-alt)]">
                  <th className="py-2 px-3">Part / Unit</th>
                  <th className="py-2 px-3 text-right">Customer Core</th>
                  <th className="py-2 px-3 text-right">Vendor Core</th>
                  <th className="py-2 px-3">Customer Status</th>
                  <th className="py-2 px-3">Vendor Status</th>
                  <th className="py-2 px-3 text-right">1-Click Actions</th>
                </tr>
              </thead>
              <tbody>
                {coreReturns.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-6 text-center text-[var(--text-muted)]">
                      No core return records match this filter.
                    </td>
                  </tr>
                ) : (
                  coreReturns.map((core) => (
                    <tr
                      key={core.id}
                      className="border-b border-[var(--border-subtle)]"
                    >
                      <td className="py-2 px-3">
                        <div className="font-bold">
                          {core.description}{' '}
                          <span className="mono-code text-[11px] text-[var(--text-muted)]">
                            (Unit #{core.unit_index})
                          </span>
                        </div>
                        {core.part_sku && (
                          <span className="mono-code text-[11px] text-[var(--text-muted)]">
                            {core.part_sku}
                          </span>
                        )}
                      </td>
                      <td className="py-2 px-3 text-right tabular-nums font-semibold">
                        {formatCents(core.customer_core_cents)}
                      </td>
                      <td className="py-2 px-3 text-right tabular-nums font-semibold">
                        {formatCents(core.vendor_core_cents)}
                      </td>
                      <td className="py-2 px-3">
                        <Badge
                          variant={
                            core.customer_status === 'CREDITED_TO_CUSTOMER'
                              ? 'pass'
                              : 'monitor'
                          }
                        >
                          {formatEnumDisplayLabel(
                            CORE_CUSTOMER_STATUS_LABELS,
                            core.customer_status,
                          )}
                        </Badge>
                      </td>
                      <td className="py-2 px-3">
                        <Badge
                          variant={
                            core.vendor_status === 'VENDOR_CREDITED'
                              ? 'pass'
                              : core.vendor_status === 'SHIPPED_TO_VENDOR'
                                ? 'accent'
                                : 'neutral'
                          }
                        >
                          {formatEnumDisplayLabel(
                            CORE_VENDOR_STATUS_LABELS,
                            core.vendor_status,
                          )}
                        </Badge>
                      </td>
                      <td className="py-2 px-3 text-right">
                        <div className="inline-flex flex-wrap justify-end gap-1.5">
                          {core.vendor_status === 'PENDING_REMOVAL' && (
                            <Button
                              type="button"
                              variant="secondary"
                              size="compact"
                              loading={busy}
                              onClick={() =>
                                void handleCoreAction(
                                  core,
                                  { vendor_status: 'IN_CORE_BIN' },
                                  'Moved to Core Bin',
                                )
                              }
                            >
                              In Core Bin
                            </Button>
                          )}
                          {(core.vendor_status === 'IN_CORE_BIN' ||
                            core.vendor_status === 'AWAITING_PICKUP') && (
                            <Button
                              type="button"
                              variant="secondary"
                              size="compact"
                              loading={busy}
                              leftIcon={<Truck className="h-3 w-3" aria-hidden="true" />}
                              onClick={() =>
                                void handleCoreAction(
                                  core,
                                  {
                                    vendor_status: 'SHIPPED_TO_VENDOR',
                                    pickup_driver_name: 'Vendor Route Driver',
                                  },
                                  'Vendor Pickup Recorded',
                                )
                              }
                            >
                              Vendor Pickup
                            </Button>
                          )}
                          {core.vendor_status === 'SHIPPED_TO_VENDOR' && (
                            <Button
                              type="button"
                              variant="pass"
                              size="compact"
                              loading={busy}
                              onClick={() =>
                                void handleCoreAction(
                                  core,
                                  {
                                    vendor_status: 'VENDOR_CREDITED',
                                    vendor_credit_memo_no: `CM-${Date.now().toString().slice(-5)}`,
                                  },
                                  'Vendor Credit Memo Matched',
                                )
                              }
                            >
                              Vendor Credited
                            </Button>
                          )}
                          {core.customer_status !== 'CREDITED_TO_CUSTOMER' && (
                            <Button
                              type="button"
                              variant="primary"
                              size="compact"
                              loading={busy}
                              onClick={() =>
                                void handleCoreAction(
                                  core,
                                  {
                                    customer_status: 'OLD_CORE_RETURNED',
                                    issue_customer_credit_memo: true,
                                  },
                                  'Customer Credit Memo Issued',
                                )
                              }
                            >
                              Customer Credit Memo
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </Card>
        </div>
      )}

      {/* TAB 5: VENDOR CATALOGS & UNIFIED SEARCH (V1.3) */}
      {activeTab === 'catalogs' && (
        <div
          className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start"
          data-testid="z16-vendor-catalog"
        >
          <Card density="compact" padding="md" className="lg:col-span-5">
            <CardHeader>
              <CardTitle>Import Vendor Price Sheet (CSV)</CardTitle>
              <Button
                type="button"
                variant="secondary"
                size="compact"
                onClick={handleLoadSampleCatalogCsv}
                data-testid="catalog-load-sample"
              >
                Load Sample CSV
              </Button>
            </CardHeader>

            <form
              onSubmit={(e) => void handleImportVendorCatalog(e)}
              className="flex flex-col gap-3 mt-3"
            >
              <Select
                label="Target Vendor"
                value={catalogVendorId}
                onChange={(e) => setCatalogVendorId(e.target.value)}
                data-testid="catalog-vendor-select"
                options={
                  vendors.length > 0
                    ? vendors.map((v) => ({
                        value: v.id,
                        label: `${v.name} (${v.adapter_type})`,
                      }))
                    : [{ value: '', label: 'No vendors configured' }]
                }
              />

              <div className="flex flex-col gap-1">
                <label className="text-xs font-semibold text-[var(--text-secondary)]">
                  Upload .csv File (or paste CSV below)
                </label>
                <input
                  type="file"
                  accept=".csv,text/csv"
                  data-testid="catalog-csv-file"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    setCatalogFilename(file.name);
                    void file.text().then((txt) => setCatalogCsvText(txt));
                  }}
                  className="text-xs text-[var(--text-secondary)] file:mr-3 file:py-1.5 file:px-3 file:rounded-md file:border file:border-[var(--border-strong)] file:bg-[var(--bg-surface-alt)] file:text-xs file:font-semibold file:text-[var(--text-primary)]"
                />
              </div>

              <Input
                label="Filename"
                value={catalogFilename}
                onChange={(e) => setCatalogFilename(e.target.value)}
                placeholder="vendor-price-sheet.csv"
              />

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="catalog-csv-textarea"
                  className="text-xs font-semibold text-[var(--text-secondary)]"
                >
                  CSV Content (required headers: sku, description)
                </label>
                <textarea
                  id="catalog-csv-textarea"
                  rows={7}
                  value={catalogCsvText}
                  onChange={(e) => setCatalogCsvText(e.target.value)}
                  placeholder="sku,description,brand,unit_cost,core,list_price,in_stock_qty"
                  data-testid="catalog-csv-input"
                  className="w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-2 text-xs mono-code text-[var(--text-primary)]"
                />
              </div>

              <Button
                type="submit"
                variant="primary"
                size="md"
                loading={busy}
                leftIcon={<Upload className="h-4 w-4" aria-hidden="true" />}
                data-testid="catalog-import-submit"
              >
                Import Vendor CSV
              </Button>
            </form>

            {catalogImportResult && (
              <div
                className="mt-3 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 text-xs flex flex-col gap-1"
                data-testid="catalog-import-summary"
              >
                <div className="font-bold text-[var(--text-primary)]">
                  Import Summary
                </div>
                <div className="flex flex-wrap gap-2 tabular-nums">
                  <Badge variant="pass" size="sm">
                    Imported: {catalogImportResult.imported_count}
                  </Badge>
                  <Badge variant="accent" size="sm">
                    Updated: {catalogImportResult.updated_count}
                  </Badge>
                  <Badge variant="neutral" size="sm">
                    Skipped: {catalogImportResult.skipped_count}
                  </Badge>
                </div>
                {catalogImportResult.errors.length > 0 && (
                  <div className="text-[11px] text-[var(--urgent-fg)] mt-1">
                    {catalogImportResult.errors.slice(0, 3).join(' · ')}
                  </div>
                )}
              </div>
            )}
          </Card>

          <Card density="compact" padding="md" className="lg:col-span-7">
            <CardHeader>
              <CardTitle>Unified Stock &amp; Vendor Catalog Search</CardTitle>
              <Badge variant="outline" size="sm">
                Parts Matrix Pricing Applied
              </Badge>
            </CardHeader>

            <form
              onSubmit={(e) => void handleCatalogSearch(e)}
              className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end mt-3"
            >
              <div className="sm:col-span-6">
                <Input
                  label="Search SKU, Part #, Brand, or Description"
                  value={catalogSearchQuery}
                  onChange={(e) => setCatalogSearchQuery(e.target.value)}
                  placeholder="e.g. Brake Pad, Akebono, AK-ACT914..."
                  leftAdornment={<Search className="h-4 w-4" aria-hidden="true" />}
                  data-testid="catalog-unified-search"
                />
              </div>
              <div className="sm:col-span-4">
                <Select
                  label="Filter Vendor"
                  value={catalogSearchVendorId}
                  onChange={(e) => setCatalogSearchVendorId(e.target.value)}
                  options={[
                    { value: '', label: 'All Vendors + Shop Stock' },
                    ...vendors.map((v) => ({ value: v.id, label: v.name })),
                  ]}
                />
              </div>
              <div className="sm:col-span-2">
                <Button
                  type="submit"
                  variant="primary"
                  size="md"
                  fullWidth
                  loading={catalogSearching}
                  data-testid="catalog-search-submit"
                >
                  Search
                </Button>
              </div>
            </form>

            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[var(--border-strong)] text-left text-[var(--text-secondary)]">
                    <th className="py-2 pr-2 font-bold">Source / Vendor</th>
                    <th className="py-2 px-2 font-bold">SKU &amp; Part</th>
                    <th className="py-2 px-2 font-bold text-right">Cost / Core</th>
                    <th className="py-2 px-2 font-bold text-right">Matrix Retail</th>
                    <th className="py-2 pl-2 font-bold text-right">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {catalogResults.length === 0 ? (
                    <tr>
                      <td
                        colSpan={5}
                        className="py-6 text-center text-[var(--text-muted)]"
                      >
                        {catalogSearching
                          ? 'Searching shop inventory & imported vendor catalogs...'
                          : 'Search by SKU, brand, or description to compare shop inventory with imported vendor catalogs.'}
                      </td>
                    </tr>
                  ) : (
                    catalogResults.map((item) => (
                      <tr
                        key={`${item.source}-${item.id}`}
                        className="border-b border-[var(--border-subtle)] hover:bg-[var(--bg-surface-alt)]"
                      >
                        <td className="py-2 pr-2">
                          <Badge
                            variant={item.source === 'INVENTORY' ? 'pass' : 'accent'}
                            size="sm"
                          >
                            {item.source === 'INVENTORY'
                              ? 'Shop Stock'
                              : item.vendor_name ?? 'Vendor Catalog'}
                          </Badge>
                          {item.in_stock_qty !== null && (
                            <div className="text-[11px] text-[var(--text-muted)] tabular-nums mt-0.5">
                              Qty: {item.in_stock_qty}
                            </div>
                          )}
                        </td>
                        <td className="py-2 px-2 min-w-0">
                          <div className="font-bold text-[var(--text-primary)]">
                            {item.description}
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)] flex flex-wrap gap-2">
                            <span className="mono-code">{item.sku}</span>
                            {item.brand && <span>{item.brand}</span>}
                          </div>
                        </td>
                        <td className="py-2 px-2 text-right tabular-nums whitespace-nowrap">
                          <div>{formatCents(item.unit_cost_cents)}</div>
                          {item.core_cents > 0 && (
                            <div className="text-[11px] text-[var(--text-muted)]">
                              +{formatCents(item.core_cents)} core
                            </div>
                          )}
                        </td>
                        <td className="py-2 px-2 text-right tabular-nums whitespace-nowrap font-bold text-[var(--text-primary)]">
                          <div>{formatCents(item.matrix_retail_cents)}</div>
                          {item.matrix_tier_label && (
                            <div className="text-[11px] font-normal text-[var(--text-muted)]">
                              {item.matrix_tier_label}
                            </div>
                          )}
                        </td>
                        <td className="py-2 pl-2 text-right whitespace-nowrap">
                          <Button
                            type="button"
                            variant="secondary"
                            size="compact"
                            onClick={() => handleStageCatalogItem(item)}
                          >
                            Stage PO
                          </Button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}

      {/* TAB 6: LOCAL PARTS MARKETPLACE (V1.7 Z35) */}
      {activeTab === 'marketplace' && (
        <Card density="compact" padding="md">
          <CardHeader>
            <div>
              <CardTitle>Local Supplier Marketplace &amp; Cross-Reference Search</CardTitle>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                Compare nearby branches by hotshot ETA, SLA reliability, verified shop reviews, OEM interchange, and Parts Matrix retail price.
              </p>
            </div>
            <Badge variant="pass" size="sm">
              Zero Subscription Markup
            </Badge>
          </CardHeader>

          <div className="mt-3">
            <MarketplacePartsTab onOrderCreated={() => void loadAll()} />
          </div>
        </Card>
      )}

      {/* TAB 7: SUPPLIER ACCOUNTABILITY SCORECARDS & VERIFIED REVIEWS (V1.7 Z38) */}
      {activeTab === 'scorecards' && (
        <div
          data-testid="z38-supplier-scorecards"
          className="flex flex-col gap-4"
        >
          <Card density="compact" padding="md" className="flex flex-col gap-3">
            <CardHeader className="mb-0">
              <div>
                <CardTitle>
                  Supplier Accountability Scorecards (90-Day SLA &amp; Fitment)
                </CardTitle>
                <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                  Objective delivery punctuality, average ETA variance, comeback rate, and verified PO-gated shop reviews.
                </p>
              </div>
              <Badge variant="outline" size="sm">
                PO-Verified Only
              </Badge>
            </CardHeader>

            {scorecards.length === 0 ? (
              <div className="py-6 text-center text-xs text-[var(--text-muted)]">
                No supplier scorecard history yet. Submit and receive Marketplace POs to build supplier metrics.
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                {scorecards.map((sc) => (
                  <div
                    key={sc.vendor_id}
                    data-testid={`scorecard-vendor-${sc.vendor_id}`}
                    className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-bold text-[var(--text-primary)]">
                          {sc.vendor_name}
                        </div>
                        <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                          {sc.delivered_orders} delivered / {sc.total_orders} orders
                          {sc.avg_delivery_variance_minutes !== null &&
                            ` · Avg variance ${sc.avg_delivery_variance_minutes > 0 ? '+' : ''}${sc.avg_delivery_variance_minutes}m`}
                        </div>
                      </div>
                      <StarRatingBadge
                        rating={sc.avg_rating}
                        reviewCount={sc.review_count}
                      />
                    </div>

                    <SupplierScorecardPill
                      onTimePct={sc.on_time_pct}
                      fitmentAccuracyPct={sc.fitment_accuracy_pct}
                      avgRating={sc.avg_rating}
                      reviewCount={sc.review_count}
                    />

                    <div className="grid grid-cols-3 gap-2 pt-2 border-t border-[var(--border-subtle)] text-[11px] tabular-nums">
                      <div>
                        <div className="text-[var(--text-muted)]">Parts Spend</div>
                        <div className="font-bold text-[var(--text-primary)]">
                          {formatCents(sc.total_parts_spend_cents)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[var(--text-muted)]">Comeback Rate</div>
                        <div className="font-bold text-[var(--text-primary)]">
                          {sc.comeback_rate_pct !== null
                            ? `${sc.comeback_rate_pct.toFixed(1)}%`
                            : '0.0%'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[var(--text-muted)]">Est. Mkt Fee</div>
                        <div className="font-bold text-[var(--accent-primary)]">
                          {formatCents(sc.total_estimated_marketplace_fee_cents)}
                        </div>
                      </div>
                    </div>

                    {sc.branches.length > 0 && (
                      <div className="text-[11px] text-[var(--text-secondary)] flex flex-wrap gap-1.5 pt-1 border-t border-[var(--border-subtle)]">
                        {sc.branches.map((b) => (
                          <Badge key={b.id} variant="outline" size="sm">
                            {b.branch_name} ({b.hotshot_eta_minutes}m)
                          </Badge>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card density="compact" padding="md" className="flex flex-col gap-2.5">
            <CardHeader className="mb-0">
              <CardTitle>
                Verified Purchase-Order Reviews ({reviews.length})
              </CardTitle>
            </CardHeader>
            {reviews.length === 0 ? (
              <div className="py-4 text-center text-xs text-[var(--text-muted)]">
                No verified PO reviews yet. Use Leave Review on any fulfilled PO in Open POs.
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {reviews.map((rev) => (
                  <div
                    key={rev.id}
                    data-testid={`verified-review-${rev.id}`}
                    className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 text-xs flex flex-col gap-1"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span className="font-bold text-[var(--text-primary)]">
                          {rev.vendor_name ?? 'Supplier'}
                          {rev.branch_name ? ` · ${rev.branch_name}` : ''}
                        </span>
                        {rev.po_number && (
                          <Badge variant="outline" mono size="sm">
                            PO #{rev.po_number}
                          </Badge>
                        )}
                      </div>
                      <StarRatingBadge rating={rev.rating} />
                    </div>
                    <div className="flex flex-wrap gap-2 text-[11px]">
                      <Badge variant={rev.fitment_ok ? 'pass' : 'urgent'} size="sm">
                        {rev.fitment_ok ? 'Fitment OK' : 'Fitment Issue'}
                      </Badge>
                      <Badge
                        variant={rev.delivery_on_time ? 'pass' : 'monitor'}
                        size="sm"
                      >
                        {rev.delivery_on_time ? 'On-Time Delivery' : 'Late Delivery'}
                      </Badge>
                      {rev.comeback_flag && (
                        <Badge variant="urgent" size="sm">
                          Comeback Flagged
                        </Badge>
                      )}
                    </div>
                    {rev.comment && (
                      <p className="text-[var(--text-secondary)]">{rev.comment}</p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}

      {/* TAB 8: WHOLESALER PUNCHOUT (V1.12 Z53) */}
      {activeTab === 'punchout' && (
        <WholesalerPunchoutPanel onImported={() => void loadAll()} />
      )}

      {/* TAB 9: COMMISSION & REBATE LEDGER (V1.12 Z53) */}
      {activeTab === 'commissions' && <CommissionLedgerCard />}

      {/* Update PO Delivery SLA Modal */}
      <ModalSheet
        open={Boolean(deliveryModalPo)}
        onClose={() => setDeliveryModalPo(null)}
        title="Update Delivery & SLA Tracking"
        description={
          deliveryModalPo ? `PO #${deliveryModalPo.po_number}` : ''
        }
      >
        <form
          onSubmit={(e) => void handleSaveDeliveryUpdate(e)}
          className="flex flex-col gap-3"
        >
          <Select
            label="Delivery Method"
            value={deliveryMethodDraft}
            onChange={(e) =>
              setDeliveryMethodDraft(e.target.value as DeliveryMethod)
            }
            options={[
              { value: 'HOTSHOT_VAN', label: 'Hotshot Van' },
              { value: 'COURIER', label: 'Express Courier' },
              { value: 'SCHEDULED_ROUTE', label: 'Scheduled Route' },
              { value: 'WILL_CALL', label: 'Counter Will-Call' },
              { value: 'CARRIER', label: 'Parcel / Freight Carrier' },
            ]}
          />
          <Input
            label="Courier / Tracking #"
            mono
            value={deliveryTracking}
            onChange={(e) => setDeliveryTracking(e.target.value)}
            placeholder="HOT-88412"
            data-testid="delivery-tracking-input"
          />
          <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer">
            <input
              type="checkbox"
              checked={deliveryMarkDispatched}
              onChange={(e) => setDeliveryMarkDispatched(e.target.checked)}
              className="h-4 w-4 accent-[var(--accent-solid)]"
            />
            <span>Mark Dispatched (Driver Left Supplier)</span>
          </label>
          <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer">
            <input
              type="checkbox"
              checked={deliveryMarkDelivered}
              onChange={(e) => setDeliveryMarkDelivered(e.target.checked)}
              className="h-4 w-4 accent-[var(--accent-solid)]"
            />
            <span>Mark Delivered at Shop Counter</span>
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              size="md"
              onClick={() => setDeliveryModalPo(null)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="md"
              loading={busy}
              data-testid="submit-delivery-update-btn"
            >
              Save Delivery Update
            </Button>
          </div>
        </form>
      </ModalSheet>

      {/* Verified PO-Gated Supplier Review Modal */}
      <ModalSheet
        open={Boolean(reviewModalPo)}
        onClose={() => setReviewModalPo(null)}
        title="Leave Verified Supplier Review"
        description={
          reviewModalPo
            ? `Verified PO #${reviewModalPo.po_number} · ${reviewModalPo.vendor_name ?? 'Supplier'}`
            : ''
        }
      >
        <form
          onSubmit={(e) => void handleSubmitVerifiedReview(e)}
          className="flex flex-col gap-3"
        >
          <Select
            label="Rating (1–5 Stars)"
            value={reviewRating}
            onChange={(e) => setReviewRating(e.target.value)}
            data-testid="review-rating-select"
            options={[
              { value: '5', label: '5 Stars — Excellent' },
              { value: '4', label: '4 Stars — Good' },
              { value: '3', label: '3 Stars — Acceptable' },
              { value: '2', label: '2 Stars — Issues' },
              { value: '1', label: '1 Star — Unacceptable' },
            ]}
          />
          <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer">
            <input
              type="checkbox"
              checked={reviewFitmentOk}
              onChange={(e) => setReviewFitmentOk(e.target.checked)}
              className="h-4 w-4 accent-[var(--accent-solid)]"
            />
            <span>Part matched vehicle fitment without exchange</span>
          </label>
          <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer">
            <input
              type="checkbox"
              checked={reviewOnTime}
              onChange={(e) => setReviewOnTime(e.target.checked)}
              className="h-4 w-4 accent-[var(--accent-solid)]"
            />
            <span>Arrived within promised ETA window</span>
          </label>
          <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer">
            <input
              type="checkbox"
              checked={reviewComeback}
              onChange={(e) => setReviewComeback(e.target.checked)}
              className="h-4 w-4 accent-[var(--accent-solid)]"
            />
            <span>Flag part defect / comeback</span>
          </label>
          <Input
            label="Review Comment (optional)"
            value={reviewComment}
            onChange={(e) => setReviewComment(e.target.value)}
            placeholder="Exact OE fitment, delivered in 24 minutes..."
            data-testid="review-comment-input"
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              size="md"
              onClick={() => setReviewModalPo(null)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="md"
              loading={busy}
              data-testid="submit-verified-review-btn"
            >
              Submit Verified Review
            </Button>
          </div>
        </form>
      </ModalSheet>
    </div>
  );
}
