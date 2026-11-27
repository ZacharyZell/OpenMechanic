'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  ClipboardCheck,
  FileSpreadsheet,
  Package,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShoppingCart,
  Truck,
  Upload,
} from 'lucide-react';
import type {
  CoreReturn,
  CoreVendorStatus,
  PoLine,
  PurchaseOrder,
  Vendor,
} from '@openmechanic/contracts';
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
  catalogApi,
  formatCents,
  generateIdempotencyKey,
  partsApi,
  type InventoryItemSummary,
  type UnifiedCatalogItem,
  type VendorCatalogImportResult,
} from '@/lib/api-client';

type HubTab = 'to_order' | 'open_pos' | 'receiving' | 'cores' | 'catalogs';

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
  const [purchaseOrders, setPurchaseOrders] = useState<
    Array<PurchaseOrder & { lines?: PoLine[] }>
  >([]);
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
  const [customCost, setCustomCost] = useState('0.00');
  const [customCore, setCustomCore] = useState('0.00');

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

  const loadAll = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [invRes, venRes, poRes, coreRes] = await Promise.all([
        partsApi.listInventory(invSearch.trim() || undefined),
        partsApi.listVendors(),
        partsApi.listPurchaseOrders(),
        partsApi.listCoreReturns(
          coreFilter === 'ALL' ? undefined : coreFilter,
        ),
      ]);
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
        unit_cost_cents: Math.round((Number.parseFloat(customCost) || 0) * 100),
        core_cost_cents: Math.round((Number.parseFloat(customCore) || 0) * 100),
      },
    ]);
    setCustomSku('');
    setCustomBrand('');
    setCustomDesc('');
    setCustomQty('1');
    setCustomCost('0.00');
    setCustomCore('0.00');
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
            Idempotent PO ordering, multi-outcome receiving (Exact / Short-Ship / Backorder / RMA), and decoupled per-unit Core Ledger.
          </p>
        </div>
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
                <Input
                  label="Cost ($)"
                  type="number"
                  step="0.01"
                  value={customCost}
                  onChange={(e) => setCustomCost(e.target.value)}
                  className="tabular-nums"
                />
                <Input
                  label="Core ($)"
                  type="number"
                  step="0.01"
                  value={customCore}
                  onChange={(e) => setCustomCore(e.target.value)}
                  className="tabular-nums"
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
              <Input
                label="Optional RO ID (UUID)"
                mono
                value={linkedRoId}
                onChange={(e) => setLinkedRoId(e.target.value)}
                placeholder="Stock order if blank"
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
                <th className="py-2 px-3">Status</th>
                <th className="py-2 px-3">Lines</th>
                <th className="py-2 px-3">Ordered At</th>
                <th className="py-2 px-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {purchaseOrders.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-[var(--text-muted)]">
                    No purchase orders yet. Create one in &ldquo;To Order&rdquo;.
                  </td>
                </tr>
              ) : (
                purchaseOrders.map((po) => (
                  <tr
                    key={po.id}
                    className="border-b border-[var(--border-subtle)] h-[40px]"
                  >
                    <td className="py-2 px-3 mono-code font-bold">
                      {po.po_number}
                    </td>
                    <td className="py-2 px-3">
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
                    </td>
                    <td className="py-2 px-3 tabular-nums">
                      {po.lines?.length ?? 0} line(s)
                    </td>
                    <td className="py-2 px-3 text-[var(--text-muted)]">
                      {po.ordered_at
                        ? new Date(po.ordered_at).toLocaleString()
                        : 'Draft'}
                    </td>
                    <td className="py-2 px-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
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
                        )}
                      </div>
                    </td>
                  </tr>
                ))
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
                              <option value="EXACT">EXACT</option>
                              <option value="SHORT_SHIP">SHORT_SHIP</option>
                              <option value="BACKORDER">BACKORDER</option>
                              <option value="DAMAGED_RMA">DAMAGED_RMA</option>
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
                {status.replace(/_/g, ' ')}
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
                          {core.customer_status}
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
                          {core.vendor_status}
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
    </div>
  );
}
