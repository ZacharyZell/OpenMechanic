'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Boxes,
  CheckCircle2,
  ClipboardCheck,
  History,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  SlidersHorizontal,
} from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  CardTitle,
  Input,
  ModalSheet,
  Select,
} from '@/components/ui';
import type { Vehicle } from '@openmechanic/contracts';
import {
  ApiError,
  apiFetch,
  formatCents,
  getEventsStreamUrl,
  inventoryApi,
  tiresApi,
  type InventoryCategory,
  type InventoryItemSummary,
  type InventoryMovementDto,
  type InventoryPartCondition,
  type TireDotRegistrationDto,
  type TirePosition,
  type TpmsRelearnMode,
} from '@/lib/api-client';

type InventoryTab = 'stockroom' | 'cycle_count' | 'movements' | 'tires';

const DOT_TIN_REGEX = /^[A-Z0-9]{4,9}(0[1-9]|[1-4][0-9]|5[0-3])[0-9]{2}$/;

function normalizeDotTinClient(raw: string): string {
  const cleaned = raw.trim().toUpperCase().replace(/[\s-]+/g, '');
  if (cleaned.startsWith('DOT') && cleaned.length >= 11) {
    return cleaned.slice(3);
  }
  return cleaned;
}

function parseDotTinClient(raw: string): {
  valid: boolean;
  normalized: string;
  week?: number;
  year?: number;
  isAgedWarning?: boolean;
} {
  const normalized = normalizeDotTinClient(raw);
  if (!DOT_TIN_REGEX.test(normalized)) {
    return { valid: false, normalized };
  }
  const wwyy = normalized.slice(-4);
  const week = Number.parseInt(wwyy.slice(0, 2), 10);
  const year = 2000 + Number.parseInt(wwyy.slice(2, 4), 10);
  const ageYears = Math.max(
    0,
    (Date.now() - Date.UTC(year, 0, 1) - (week - 1) * 7 * 86_400_000) /
      (365.2425 * 86_400_000),
  );
  return {
    valid: true,
    normalized,
    week,
    year,
    isAgedWarning: ageYears >= 6,
  };
}

export default function InventoryAndTiresPage() {
  const [activeTab, setActiveTab] = useState<InventoryTab>('stockroom');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Stockroom State
  const [items, setItems] = useState<InventoryItemSummary[]>([]);
  const [bins, setBins] = useState<string[]>([]);
  const [summary, setSummary] = useState({
    total_skus: 0,
    low_stock_count: 0,
    total_inventory_value_cents: 0,
  });
  const [searchQuery, setSearchQuery] = useState('');
  const [binFilter, setBinFilter] = useState('');
  const [lowStockOnly, setLowStockOnly] = useState(false);

  // Add/Upsert SKU Modal
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [newSku, setNewSku] = useState('');
  const [newBrand, setNewBrand] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newBin, setNewBin] = useState('');
  const [newCategory, setNewCategory] = useState<InventoryCategory>('PART');
  const [newCond, setNewCond] =
    useState<InventoryPartCondition>('NEW_AFTERMARKET');
  const [newTireSize, setNewTireSize] = useState('');
  const [newQty, setNewQty] = useState('4');
  const [newReorder, setNewReorder] = useState('2');
  const [newCostDollars, setNewCostDollars] = useState('45.00');
  const [newRetailDollars, setNewRetailDollars] = useState('85.00');

  // Stock Adjustment Modal
  const [adjustItem, setAdjustItem] = useState<InventoryItemSummary | null>(
    null,
  );
  const [adjustDelta, setAdjustDelta] = useState('1');
  const [adjustReason, setAdjustReason] = useState('');
  const [adjustBin, setAdjustBin] = useState('');

  // Cycle Count State
  const [cycleCounts, setCycleCounts] = useState<Record<string, string>>({});
  const [cycleResultSummary, setCycleResultSummary] = useState<{
    total_variance_value_cents: number;
    total_shrinkage_cents: number;
  } | null>(null);

  // Movements Ledger State
  const [movements, setMovements] = useState<InventoryMovementDto[]>([]);

  // Tires & DOT State
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [dotRegs, setDotRegs] = useState<TireDotRegistrationDto[]>([]);
  const [dotVehicleId, setDotVehicleId] = useState('');
  const [dotPosition, setDotPosition] = useState<TirePosition>('FL');
  const [dotTin, setDotTin] = useState('');
  const [dotBrand, setDotBrand] = useState('');
  const [dotModel, setDotModel] = useState('');
  const [dotSize, setDotSize] = useState('');
  const [dotTread, setDotTread] = useState('10');
  const [dotOdo, setDotOdo] = useState('');
  const [dotRoadHazard, setDotRoadHazard] = useState(true);
  const [dotTpmsSensor, setDotTpmsSensor] = useState('');
  const [dotTpmsMode, setDotTpmsMode] = useState<TpmsRelearnMode>('OBD_TOOL');
  const [dotTpmsNotes, setDotTpmsNotes] = useState('');

  const loadAll = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const [invRes, movRes, tireRes, vehRes] = await Promise.all([
          inventoryApi.list({
            q: searchQuery.trim() || undefined,
            bin: binFilter || undefined,
            low_stock: lowStockOnly || undefined,
          }),
          inventoryApi.listMovements({ limit: 80 }),
          tiresApi.listDotRegistrations(),
          apiFetch<{ vehicles: Vehicle[] }>('/v1/vehicles').catch(() => ({
            vehicles: [],
          })),
        ]);

        setItems(invRes.items);
        setBins(invRes.bins);
        setSummary(invRes.summary);
        setMovements(movRes.movements);
        setDotRegs(tireRes.registrations);
        setVehicles(vehRes.vehicles);
        setDotVehicleId((prev) =>
          prev && vehRes.vehicles.some((v) => v.id === prev)
            ? prev
            : (vehRes.vehicles[0]?.id ?? ''),
        );
        setCycleCounts((prev) => {
          const next: Record<string, string> = { ...prev };
          for (const item of invRes.items) {
            if (next[item.id] === undefined) {
              next[item.id] = String(item.qty_on_hand);
            }
          }
          return next;
        });
      } catch (err) {
        setErrorMsg(
          err instanceof ApiError
            ? err.message
            : 'Unable to load Stockroom Inventory & Tires.',
        );
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [searchQuery, binFilter, lowStockOnly],
  );

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    const es = new EventSource(getEventsStreamUrl(), { withCredentials: true });
    const refresh = () => void loadAll(true);
    es.addEventListener('inventory.updated', refresh);
    es.addEventListener('po.received', refresh);
    return () => es.close();
  }, [loadAll]);

  async function handleAddItem(e: React.FormEvent) {
    e.preventDefault();
    if (!newSku.trim() || !newDesc.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const qtyOnHand = Math.max(0, Number.parseFloat(newQty) || 0);
      const reorderPoint = Math.max(0, Number.parseFloat(newReorder) || 0);
      const avgCostCents = Math.max(
        0,
        Math.round((Number.parseFloat(newCostDollars) || 0) * 100),
      );
      const retailCents = Math.max(
        0,
        Math.round((Number.parseFloat(newRetailDollars) || 0) * 100),
      );
      await inventoryApi.upsert({
        sku: newSku.trim().toUpperCase(),
        brand: newBrand.trim() || null,
        description: newDesc.trim(),
        bin_location: newBin.trim() || null,
        qty_on_hand: qtyOnHand,
        reorder_point: reorderPoint,
        avg_cost_cents: avgCostCents,
        default_retail_cents: retailCents,
        default_core_cents: 0,
        is_consumable_supply: newCategory === 'SUPPLY',
        category: newCategory,
        part_condition: newCond,
        tire_size: newCategory === 'TIRE' ? newTireSize.trim() || null : null,
        is_tire: newCategory === 'TIRE',
      });
      setAddModalOpen(false);
      setNewSku('');
      setNewDesc('');
      await loadAll(true);
      setSuccessMsg('Stock SKU saved to stockroom inventory.');
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to save stock SKU.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleAdjustSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!adjustItem) return;
    const delta = Number.parseFloat(adjustDelta);
    if (!Number.isFinite(delta) || delta === 0 || !adjustReason.trim()) {
      setErrorMsg('Enter a non-zero quantity delta and adjustment reason.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await inventoryApi.adjust(adjustItem.id, {
        qty_delta: delta,
        reason: adjustReason.trim(),
        bin_location: adjustBin.trim() || null,
      });
      setAdjustItem(null);
      setAdjustReason('');
      await loadAll(true);
      setSuccessMsg(`Adjusted stock for ${adjustItem.sku}.`);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Failed to adjust inventory quantity.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleCommitCycleCount() {
    const counts = items
      .map((item) => {
        const raw = cycleCounts[item.id];
        if (raw === undefined || raw.trim() === '') return null;
        const val = Number.parseFloat(raw);
        if (!Number.isFinite(val) || val < 0) return null;
        return {
          inventory_item_id: item.id,
          counted_qty: val,
        };
      })
      .filter(
        (c): c is { inventory_item_id: string; counted_qty: number } =>
          c !== null,
      );

    if (counts.length === 0) {
      setErrorMsg('Enter counted quantities before committing cycle count.');
      return;
    }

    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await inventoryApi.commitCycleCount({
        counts,
        reason: 'Stockroom physical cycle count',
      });
      setCycleResultSummary({
        total_variance_value_cents: res.total_variance_value_cents,
        total_shrinkage_cents: res.total_shrinkage_cents,
      });
      await loadAll(true);
      setSuccessMsg(
        `Committed cycle count across ${counts.length} SKU(s). Shrinkage: ${formatCents(res.total_shrinkage_cents)}.`,
      );
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Failed to commit cycle count.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleRegisterDot(e: React.FormEvent) {
    e.preventDefault();
    if (!dotVehicleId || !dotTin.trim()) {
      setErrorMsg('Select a vehicle and enter a 49 CFR § 574.5 DOT TIN.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await tiresApi.registerDot({
        vehicle_id: dotVehicleId,
        position: dotPosition,
        dot_tin: dotTin.trim(),
        tire_brand: dotBrand.trim() || null,
        tire_model: dotModel.trim() || null,
        tire_size: dotSize.trim() || null,
        tread_depth_32nds: dotTread.trim()
          ? Number.parseFloat(dotTread)
          : null,
        mounted_odometer: dotOdo.trim()
          ? Number.parseInt(dotOdo, 10)
          : null,
        road_hazard_enrolled: dotRoadHazard,
        tpms_sensor_id: dotTpmsSensor.trim() || null,
        tpms_relearn_mode: dotTpmsMode,
        tpms_reset_notes: dotTpmsNotes.trim() || null,
        registration_status: 'REGISTERED',
      });
      setDotTin('');
      await loadAll(true);
      setSuccessMsg(
        `Registered DOT TIN ${res.registration.dot_tin} (${res.registration.position}).`,
      );
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Failed to register tire DOT TIN.',
      );
    } finally {
      setBusy(false);
    }
  }

  const parsedDotPreview = useMemo(() => parseDotTinClient(dotTin), [dotTin]);

  const previewShrinkageCents = useMemo(() => {
    let shrinkage = 0;
    for (const item of items) {
      const raw = cycleCounts[item.id];
      if (raw === undefined || raw.trim() === '') continue;
      const counted = Number.parseFloat(raw);
      if (!Number.isFinite(counted)) continue;
      const diff = counted - item.qty_on_hand;
      if (diff < 0) {
        shrinkage += Math.round(Math.abs(diff) * item.avg_cost_cents);
      }
    }
    return shrinkage;
  }, [items, cycleCounts]);

  return (
    <div
      data-testid="z54-inventory"
      className="flex flex-col gap-4 min-w-0 overflow-x-clip"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-bold text-[var(--text-primary)] flex items-center gap-2">
            <Boxes
              className="h-5 w-5 text-[var(--accent-primary)]"
              aria-hidden="true"
            />
            <span>Parts Stockroom Inventory, Cycle Counts &amp; Tires/DOT</span>
          </h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Track live on-hand vs. RO-reserved quantities, audit immutable
            stockroom movements, commit physical cycle counts, and record 49 CFR
            § 574.5 DOT tire registrations &amp; TPMS relearn steps.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="compact"
            loading={loading}
            onClick={() => void loadAll(false)}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            Refresh
          </Button>
          <Button
            type="button"
            variant="primary"
            size="compact"
            onClick={() => setAddModalOpen(true)}
            leftIcon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
            data-testid="inventory-add-item-btn"
          >
            Add / Update SKU
          </Button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <Card density="compact" padding="md">
          <div className="text-[11px] font-semibold uppercase text-[var(--text-muted)]">
            Total Stockroom Value
          </div>
          <div
            data-testid="inventory-summary-value"
            className="text-xl font-bold tabular-nums text-[var(--text-primary)] mt-1"
          >
            {formatCents(summary.total_inventory_value_cents)}
          </div>
          <div className="text-[11px] text-[var(--text-secondary)] tabular-nums">
            {summary.total_skus} Active SKUs
          </div>
        </Card>

        <Card density="compact" padding="md">
          <div className="text-[11px] font-semibold uppercase text-[var(--text-muted)]">
            Low Stock Alerts
          </div>
          <div
            data-testid="inventory-summary-low-stock"
            className="text-xl font-bold tabular-nums text-[var(--urgent-fg)] mt-1"
          >
            {summary.low_stock_count}
          </div>
          <div className="text-[11px] text-[var(--text-secondary)]">
            Available &le; Reorder Point
          </div>
        </Card>

        <Card density="compact" padding="md">
          <div className="text-[11px] font-semibold uppercase text-[var(--text-muted)]">
            DOT Tire Registrations
          </div>
          <div className="text-xl font-bold tabular-nums text-[var(--accent-primary)] mt-1">
            {dotRegs.length}
          </div>
          <div className="text-[11px] text-[var(--text-secondary)]">
            {dotRegs.filter((r) => r.is_aged_warning).length} Aged &ge; 6 Years
          </div>
        </Card>
      </div>

      {/* Tabs */}
      <div
        role="tablist"
        aria-label="Inventory & Tires Sections"
        className="flex flex-wrap gap-2 border-b border-[var(--border-subtle)] pb-2"
      >
        {(
          [
            ['stockroom', 'Stockroom', Boxes],
            ['cycle_count', 'Cycle Count', ClipboardCheck],
            ['movements', 'Movements', History],
            ['tires', 'Tires & DOT', ShieldAlert],
          ] as const
        ).map(([key, label, Icon]) => (
          <Button
            key={key}
            type="button"
            role="tab"
            aria-selected={activeTab === key}
            variant={activeTab === key ? 'primary' : 'secondary'}
            size="compact"
            onClick={() => setActiveTab(key)}
            leftIcon={<Icon className="h-3.5 w-3.5" aria-hidden="true" />}
            data-testid={`inventory-tab-${key === 'cycle_count' ? 'cycle-count' : key}`}
          >
            {label}
          </Button>
        ))}
      </div>

      {errorMsg && (
        <div
          role="alert"
          data-testid="inventory-error-banner"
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

      {/* TAB 1: STOCKROOM */}
      {activeTab === 'stockroom' && (
        <Card density="compact" padding="md" className="flex flex-col gap-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end">
            <Input
              label="Search SKU, Brand, Description, or Tire Size"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search SKU or size..."
              data-testid="inventory-search-input"
            />
            <Select
              label="Filter by Bin"
              value={binFilter}
              onChange={(e) => setBinFilter(e.target.value)}
              options={[
                { value: '', label: 'All Bins' },
                ...bins.map((b) => ({ value: b, label: b })),
              ]}
              data-testid="inventory-bin-filter"
            />
            <label className="min-h-[38px] rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 flex items-center gap-2 text-xs font-semibold cursor-pointer">
              <input
                type="checkbox"
                checked={lowStockOnly}
                onChange={(e) => setLowStockOnly(e.target.checked)}
                data-testid="inventory-low-stock-toggle"
                className="h-4 w-4 accent-[var(--accent-solid)]"
              />
              <span>Low Stock Only</span>
            </label>
          </div>

          <div className="overflow-x-auto border border-[var(--border-subtle)] rounded-lg">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[var(--bg-surface-alt)] border-b border-[var(--border-strong)]">
                  <th className="py-2 px-3">SKU / Category</th>
                  <th className="py-2 px-3">Description</th>
                  <th className="py-2 px-3">Bin</th>
                  <th className="py-2 px-3 text-right">On Hand</th>
                  <th className="py-2 px-3 text-right">Reserved</th>
                  <th className="py-2 px-3 text-right">Available</th>
                  <th className="py-2 px-3 text-right">Avg Cost</th>
                  <th className="py-2 px-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {items.map((item) => {
                  const avail =
                    item.qty_available ?? item.qty_on_hand - item.qty_reserved;
                  return (
                    <tr
                      key={item.id}
                      data-testid={`inventory-row-${item.sku}`}
                      className="bg-[var(--bg-canvas)]"
                    >
                      <td className="py-2 px-3">
                        <div className="mono-code font-bold">{item.sku}</div>
                        <div className="flex flex-wrap gap-1 mt-0.5">
                          <Badge variant="outline" size="sm">
                            {item.category ?? 'PART'}
                          </Badge>
                          {item.is_low_stock && (
                            <Badge variant="urgent" size="sm">
                              LOW
                            </Badge>
                          )}
                        </div>
                      </td>
                      <td className="py-2 px-3">
                        <div className="font-semibold text-[var(--text-primary)]">
                          {item.description}
                        </div>
                        <div className="text-[11px] text-[var(--text-muted)]">
                          {[item.brand, item.tire_size].filter(Boolean).join(' · ')}
                        </div>
                      </td>
                      <td className="py-2 px-3 mono-code">
                        {item.bin_location ?? '—'}
                      </td>
                      <td className="py-2 px-3 text-right tabular-nums font-semibold">
                        {item.qty_on_hand}
                      </td>
                      <td className="py-2 px-3 text-right tabular-nums text-[var(--monitor-fg)]">
                        {item.qty_reserved}
                      </td>
                      <td className="py-2 px-3 text-right tabular-nums font-bold">
                        {avail}
                      </td>
                      <td className="py-2 px-3 text-right tabular-nums">
                        {formatCents(item.avg_cost_cents)}
                      </td>
                      <td className="py-2 px-3 text-right">
                        <Button
                          type="button"
                          variant="secondary"
                          size="compact"
                          onClick={() => {
                            setAdjustItem(item);
                            setAdjustDelta('1');
                            setAdjustBin(item.bin_location ?? '');
                            setAdjustReason('');
                          }}
                          leftIcon={
                            <SlidersHorizontal
                              className="h-3.5 w-3.5"
                              aria-hidden="true"
                            />
                          }
                          data-testid={`inventory-adjust-btn-${item.sku}`}
                        >
                          Adjust
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* TAB 2: CYCLE COUNT */}
      {activeTab === 'cycle_count' && (
        <Card density="compact" padding="md" className="flex flex-col gap-3">
          <CardHeader className="mb-0">
            <div>
              <CardTitle>Physical Cycle Count Reconciliation</CardTitle>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                Enter physical bin counts. Rejects any count below active RO
                reserved quantities (`409 INSUFFICIENT_STOCK`).
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge
                variant={previewShrinkageCents > 0 ? 'urgent' : 'pass'}
                size="md"
                data-testid="cycle-count-shrinkage-total"
              >
                Shrinkage:{' '}
                {formatCents(
                  cycleResultSummary?.total_shrinkage_cents ??
                    previewShrinkageCents,
                )}
              </Badge>
              <Button
                type="button"
                variant="primary"
                size="compact"
                loading={busy}
                onClick={() => void handleCommitCycleCount()}
                data-testid="cycle-count-commit-btn"
              >
                Commit Cycle Count
              </Button>
            </div>
          </CardHeader>

          <div className="overflow-x-auto border border-[var(--border-subtle)] rounded-lg">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[var(--bg-surface-alt)] border-b border-[var(--border-strong)]">
                  <th className="py-2 px-3">SKU</th>
                  <th className="py-2 px-3">Description</th>
                  <th className="py-2 px-3 text-right">System On Hand</th>
                  <th className="py-2 px-3 text-right">Reserved</th>
                  <th className="py-2 px-3">Physical Count</th>
                  <th className="py-2 px-3 text-right">Variance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {items.map((item) => {
                  const raw = cycleCounts[item.id] ?? String(item.qty_on_hand);
                  const counted = Number.parseFloat(raw);
                  const variance = Number.isFinite(counted)
                    ? counted - item.qty_on_hand
                    : 0;
                  return (
                    <tr key={item.id} className="bg-[var(--bg-canvas)]">
                      <td className="py-2 px-3 mono-code font-bold">
                        {item.sku}
                      </td>
                      <td className="py-2 px-3">{item.description}</td>
                      <td className="py-2 px-3 text-right tabular-nums">
                        {item.qty_on_hand}
                      </td>
                      <td className="py-2 px-3 text-right tabular-nums">
                        {item.qty_reserved}
                      </td>
                      <td className="py-2 px-3 w-36">
                        <input
                          type="number"
                          step="1"
                          min="0"
                          value={raw}
                          onChange={(e) =>
                            setCycleCounts((prev) => ({
                              ...prev,
                              [item.id]: e.target.value,
                            }))
                          }
                          aria-label={`Count for ${item.sku}`}
                          data-testid={`cycle-count-input-${item.sku}`}
                          className="w-full min-h-[34px] rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 tabular-nums text-xs"
                        />
                      </td>
                      <td
                        data-testid={`cycle-count-variance-${item.sku}`}
                        className={[
                          'py-2 px-3 text-right tabular-nums font-bold',
                          variance < 0
                            ? 'text-[var(--urgent-fg)]'
                            : variance > 0
                              ? 'text-[var(--pass-fg)]'
                              : 'text-[var(--text-muted)]',
                        ].join(' ')}
                      >
                        {variance > 0 ? `+${variance}` : variance}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* TAB 3: IMMUTABLE MOVEMENTS LEDGER */}
      {activeTab === 'movements' && (
        <Card density="compact" padding="md" className="flex flex-col gap-3">
          <CardHeader className="mb-0">
            <CardTitle>Immutable Stockroom Movement Ledger</CardTitle>
            <Badge variant="outline" size="sm">
              Append-Only Audit Trail
            </Badge>
          </CardHeader>

          <div className="overflow-x-auto border border-[var(--border-subtle)] rounded-lg">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[var(--bg-surface-alt)] border-b border-[var(--border-strong)]">
                  <th className="py-2 px-3">Type</th>
                  <th className="py-2 px-3">SKU</th>
                  <th className="py-2 px-3 text-right">Delta</th>
                  <th className="py-2 px-3 text-right">After</th>
                  <th className="py-2 px-3 text-right">Reserved</th>
                  <th className="py-2 px-3">Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {movements.map((mov) => (
                  <tr key={mov.id} className="bg-[var(--bg-canvas)]">
                    <td className="py-2 px-3">
                      <Badge variant="accent" mono size="sm">
                        {mov.movement_type}
                      </Badge>
                    </td>
                    <td className="py-2 px-3 mono-code font-bold">
                      {mov.sku ?? mov.inventory_item_id.slice(0, 8)}
                    </td>
                    <td className="py-2 px-3 text-right tabular-nums font-bold">
                      {mov.qty_delta}
                    </td>
                    <td className="py-2 px-3 text-right tabular-nums">
                      {mov.qty_after}
                    </td>
                    <td className="py-2 px-3 text-right tabular-nums">
                      {mov.reserved_after}
                    </td>
                    <td className="py-2 px-3 text-[var(--text-secondary)]">
                      {mov.reason ?? '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* TAB 4: TIRES & 49 CFR § 574.5 DOT REGISTRATIONS */}
      {activeTab === 'tires' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          <Card density="compact" padding="md" className="lg:col-span-5">
            <CardHeader className="mb-2">
              <CardTitle>
                Register Tire DOT TIN (49 CFR § 574.5) &amp; TPMS
              </CardTitle>
            </CardHeader>

            <form
              onSubmit={(e) => void handleRegisterDot(e)}
              data-testid="dot-registration-form"
              className="flex flex-col gap-2.5"
            >
              <Select
                label="Vehicle *"
                value={dotVehicleId}
                onChange={(e) => setDotVehicleId(e.target.value)}
                options={vehicles.map((v) => ({
                  value: v.id,
                  label: `${v.year ?? ''} ${v.make ?? ''} ${v.model ?? ''} ${v.license_plate ? `(${v.license_plate})` : ''}`.trim(),
                }))}
                data-testid="dot-vehicle-select"
              />

              <div className="grid grid-cols-2 gap-2">
                <Select
                  label="Wheel Position *"
                  value={dotPosition}
                  onChange={(e) =>
                    setDotPosition(e.target.value as TirePosition)
                  }
                  options={[
                    { value: 'FL', label: 'Front Left (FL)' },
                    { value: 'FR', label: 'Front Right (FR)' },
                    { value: 'RL', label: 'Rear Left (RL)' },
                    { value: 'RR', label: 'Rear Right (RR)' },
                    { value: 'SPARE', label: 'Spare' },
                  ]}
                  data-testid="dot-position-select"
                />
                <Input
                  label="DOT TIN (WWYY) *"
                  mono
                  required
                  placeholder="DOT 1M8X XYZ 2425"
                  value={dotTin}
                  onChange={(e) => setDotTin(e.target.value.toUpperCase())}
                  data-testid="dot-tin-input"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Badge
                  variant={
                    !dotTin.trim()
                      ? 'neutral'
                      : parsedDotPreview.valid
                        ? parsedDotPreview.isAgedWarning
                          ? 'urgent'
                          : 'pass'
                        : 'urgent'
                  }
                  size="sm"
                  data-testid="dot-tin-validation-badge"
                >
                  {!dotTin.trim()
                    ? 'Enter 8–13 char DOT TIN ending in WWYY'
                    : parsedDotPreview.valid
                      ? `Valid TIN · Week ${parsedDotPreview.week}/${parsedDotPreview.year}${parsedDotPreview.isAgedWarning ? ' · AGED >= 6 YRS' : ''}`
                      : 'Invalid DOT TIN format (expected 8–13 chars + WWYY)'}
                </Badge>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <Input
                  label="Brand"
                  value={dotBrand}
                  onChange={(e) => setDotBrand(e.target.value)}
                  placeholder="Michelin"
                />
                <Input
                  label="Model"
                  value={dotModel}
                  onChange={(e) => setDotModel(e.target.value)}
                  placeholder="Defender 2"
                />
                <Input
                  label="Size"
                  mono
                  value={dotSize}
                  onChange={(e) => setDotSize(e.target.value)}
                  placeholder="225/65R17"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <Input
                  label="Tread Depth (32nds)"
                  type="number"
                  step="0.5"
                  value={dotTread}
                  onChange={(e) => setDotTread(e.target.value)}
                />
                <Input
                  label="Mounted Odometer"
                  type="number"
                  value={dotOdo}
                  onChange={(e) => setDotOdo(e.target.value)}
                  placeholder="54210"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <Select
                  label="TPMS Relearn Mode"
                  value={dotTpmsMode}
                  onChange={(e) =>
                    setDotTpmsMode(e.target.value as TpmsRelearnMode)
                  }
                  options={[
                    { value: 'OBD_TOOL', label: 'OBD-II Scan Tool' },
                    { value: 'AUTO_DRIVE', label: 'Auto Drive Relearn' },
                    { value: 'STATIONARY', label: 'Stationary Mode' },
                    { value: 'INDIRECT_ABS', label: 'Indirect ABS Reset' },
                  ]}
                  data-testid="dot-tpms-mode-select"
                />
                <Input
                  label="TPMS Sensor ID"
                  mono
                  value={dotTpmsSensor}
                  onChange={(e) => setDotTpmsSensor(e.target.value)}
                  placeholder="ID-99481A"
                />
              </div>

              <Input
                label="TPMS Reset Notes"
                value={dotTpmsNotes}
                onChange={(e) => setDotTpmsNotes(e.target.value)}
                placeholder="Write sensor IDs via OBD-II at 35 PSI cold"
                data-testid="dot-tpms-notes-input"
              />

              <label className="min-h-[36px] flex items-center gap-2 text-xs font-semibold cursor-pointer">
                <input
                  type="checkbox"
                  checked={dotRoadHazard}
                  onChange={(e) => setDotRoadHazard(e.target.checked)}
                  data-testid="dot-road-hazard-toggle"
                />
                <span>Enroll in Road Hazard Protection Plan</span>
              </label>

              <Button
                type="submit"
                variant="primary"
                size="md"
                loading={busy}
                data-testid="dot-register-submit-btn"
              >
                Register DOT Tire
              </Button>
            </form>
          </Card>

          <Card
            density="compact"
            padding="md"
            className="lg:col-span-7 flex flex-col gap-3"
          >
            <CardHeader className="mb-0">
              <CardTitle>
                Registered Tire DOTs &amp; Safety Age Monitoring (
                {dotRegs.length})
              </CardTitle>
            </CardHeader>

            <div className="flex flex-col gap-2">
              {dotRegs.map((reg) => (
                <div
                  key={reg.id}
                  data-testid={`dot-registration-row-${reg.id}`}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-1.5 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="accent" mono size="sm">
                        {reg.position}
                      </Badge>
                      <span className="mono-code font-bold">{reg.dot_tin}</span>
                      <Badge variant="outline" mono size="sm">
                        WWYY {reg.date_code_wwyy}
                      </Badge>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {reg.is_aged_warning && (
                        <Badge variant="urgent" solid size="sm">
                          <AlertTriangle
                            className="h-3 w-3 mr-1 inline-block"
                            aria-hidden="true"
                          />
                          6+ YR TIRE AGE ADVISORY
                        </Badge>
                      )}
                      {reg.road_hazard_enrolled && (
                        <Badge variant="pass" size="sm">
                          Road Hazard
                        </Badge>
                      )}
                    </div>
                  </div>
                  <div className="text-[11px] text-[var(--text-secondary)]">
                    {[reg.tire_brand, reg.tire_model, reg.tire_size]
                      .filter(Boolean)
                      .join(' · ') || 'Tire Registration'}{' '}
                    · TPMS: {reg.tpms_relearn_mode}
                    {reg.tpms_reset_notes ? ` (${reg.tpms_reset_notes})` : ''}
                  </div>
                </div>
              ))}
            </div>
          </Card>
        </div>
      )}

      {/* Adjust Stock Modal */}
      <ModalSheet
        open={Boolean(adjustItem)}
        onClose={() => setAdjustItem(null)}
        title={`Adjust Stock · ${adjustItem?.sku ?? ''}`}
        description={adjustItem?.description ?? ''}
        size="sm"
      >
        <form
          onSubmit={(e) => void handleAdjustSubmit(e)}
          data-testid="inventory-adjust-modal"
          className="flex flex-col gap-3"
        >
          <Input
            label="Quantity Delta (use negative to deduct)"
            type="number"
            step="1"
            required
            value={adjustDelta}
            onChange={(e) => setAdjustDelta(e.target.value)}
            data-testid="inventory-adjust-delta-input"
          />
          <Input
            label="Reason *"
            required
            value={adjustReason}
            onChange={(e) => setAdjustReason(e.target.value)}
            placeholder="Physical bin recount / damaged item"
            data-testid="inventory-adjust-reason-input"
          />
          <Input
            label="Bin Location (optional)"
            value={adjustBin}
            onChange={(e) => setAdjustBin(e.target.value)}
          />
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              size="compact"
              onClick={() => setAdjustItem(null)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="compact"
              loading={busy}
              data-testid="inventory-adjust-submit-btn"
            >
              Apply Adjustment
            </Button>
          </div>
        </form>
      </ModalSheet>

      {/* Add / Upsert SKU Modal */}
      <ModalSheet
        open={addModalOpen}
        onClose={() => setAddModalOpen(false)}
        title="Add or Update Stockroom SKU"
      >
        <form
          onSubmit={(e) => void handleAddItem(e)}
          className="flex flex-col gap-3"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <Input
              label="SKU *"
              mono
              required
              value={newSku}
              onChange={(e) => setNewSku(e.target.value.toUpperCase())}
              placeholder="TIRE-2256517"
            />
            <Input
              label="Brand"
              value={newBrand}
              onChange={(e) => setNewBrand(e.target.value)}
              placeholder="Michelin"
            />
          </div>
          <Input
            label="Description *"
            required
            value={newDesc}
            onChange={(e) => setNewDesc(e.target.value)}
            placeholder="All-Season Touring Tire"
          />
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <Select
              label="Category"
              value={newCategory}
              onChange={(e) =>
                setNewCategory(e.target.value as InventoryCategory)
              }
              options={[
                { value: 'PART', label: 'PART' },
                { value: 'TIRE', label: 'TIRE' },
                { value: 'FLUID', label: 'FLUID' },
                { value: 'BATTERY', label: 'BATTERY' },
                { value: 'SUPPLY', label: 'SUPPLY' },
                { value: 'CORE', label: 'CORE' },
              ]}
            />
            <Select
              label="Condition"
              value={newCond}
              onChange={(e) =>
                setNewCond(e.target.value as InventoryPartCondition)
              }
              options={[
                { value: 'NEW_AFTERMARKET', label: 'New Aftermarket' },
                { value: 'NEW_OEM', label: 'New OEM' },
                { value: 'REMAN', label: 'Reman' },
                { value: 'USED', label: 'Used' },
              ]}
            />
            <Input
              label="Bin Location"
              mono
              value={newBin}
              onChange={(e) => setNewBin(e.target.value)}
              placeholder="TIRE-R1"
            />
          </div>
          {newCategory === 'TIRE' && (
            <Input
              label="Tire Size"
              mono
              value={newTireSize}
              onChange={(e) => setNewTireSize(e.target.value)}
              placeholder="225/65R17"
            />
          )}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <Input
              label="Qty On Hand"
              type="number"
              min="0"
              value={newQty}
              onChange={(e) => setNewQty(e.target.value)}
            />
            <Input
              label="Reorder Point"
              type="number"
              min="0"
              value={newReorder}
              onChange={(e) => setNewReorder(e.target.value)}
            />
            <Input
              label="Avg Cost ($)"
              type="number"
              step="0.01"
              value={newCostDollars}
              onChange={(e) => setNewCostDollars(e.target.value)}
            />
            <Input
              label="Retail ($)"
              type="number"
              step="0.01"
              value={newRetailDollars}
              onChange={(e) => setNewRetailDollars(e.target.value)}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              size="compact"
              onClick={() => setAddModalOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="compact" loading={busy}>
              Save Stock SKU
            </Button>
          </div>
        </form>
      </ModalSheet>
    </div>
  );
}
