'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  ClipboardCheck,
  Package,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  ShoppingCart,
  Truck,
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
  formatCents,
  generateIdempotencyKey,
  partsApi,
  type InventoryItemSummary,
} from '@/lib/api-client';

type HubTab = 'to_order' | 'open_pos' | 'receiving' | 'cores';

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
    </div>
  );
}
