'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { PackagePlus, Plus, Trash2 } from 'lucide-react';
import { Button, Input, ModalSheet, Select } from '@/components/ui';
import {
  ApiError,
  enterpriseApi,
  type CreateInterShopTransferBody,
  type EnterpriseAuthorizedShopDto,
  type EnterpriseSourceStockItemDto,
  type InterShopTransferDto,
} from '@/lib/api-client';
import { extractSourceStockList } from '@/lib/enterprise-format';
import { formatCentsBigInt } from '@/lib/payroll-format';

interface DraftTransferLine {
  source_stock_item_id: string;
  qty: string;
}

export function CreateTransferModal({
  open,
  onClose,
  shops,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  shops: EnterpriseAuthorizedShopDto[];
  onSubmit: (body: CreateInterShopTransferBody) => Promise<void>;
}) {
  const [fromShopId, setFromShopId] = useState('');
  const [toShopId, setToShopId] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<DraftTransferLine[]>([]);
  const [stockItems, setStockItems] = useState<EnterpriseSourceStockItemDto[]>(
    [],
  );
  const [loadingStock, setLoadingStock] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open || shops.length < 2) return;
    setErrorMsg(null);
    const first = shops[0]!.shop_id;
    const second = shops.find((s) => s.shop_id !== first)?.shop_id ?? '';
    setFromShopId((prev) => (prev && shops.some((s) => s.shop_id === prev) ? prev : first));
    setToShopId((prev) =>
      prev && prev !== first && shops.some((s) => s.shop_id === prev)
        ? prev
        : second,
    );
    setNotes('');
  }, [open, shops]);

  useEffect(() => {
    if (!open || !fromShopId) return;
    let cancelled = false;
    setLoadingStock(true);
    setErrorMsg(null);
    enterpriseApi
      .listSourceStock(fromShopId)
      .then((res) => {
        if (cancelled) return;
        const items = extractSourceStockList(res).filter((i) => i.qty_available > 0);
        setStockItems(items);
        if (items[0]) {
          setLines([{ source_stock_item_id: items[0].id, qty: '1' }]);
        } else {
          setLines([]);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setStockItems([]);
        setLines([]);
        setErrorMsg(
          err instanceof ApiError
            ? err.message
            : 'Unable to load source shop stockroom items.',
        );
      })
      .finally(() => {
        if (!cancelled) setLoadingStock(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, fromShopId]);

  const stockMap = useMemo(() => {
    const m = new Map<string, EnterpriseSourceStockItemDto>();
    for (const item of stockItems) m.set(item.id, item);
    return m;
  }, [stockItems]);

  function handleFromShopChange(nextFromId: string) {
    setFromShopId(nextFromId);
    if (toShopId === nextFromId) {
      const alt = shops.find((s) => s.shop_id !== nextFromId)?.shop_id ?? '';
      setToShopId(alt);
    }
  }

  function handleAddLine() {
    const usedIds = new Set(lines.map((l) => l.source_stock_item_id));
    const unused = stockItems.find((i) => !usedIds.has(i.id));
    if (!unused) {
      setErrorMsg('All available source SKUs have already been added.');
      return;
    }
    setErrorMsg(null);
    setLines((prev) => [...prev, { source_stock_item_id: unused.id, qty: '1' }]);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!fromShopId || !toShopId || fromShopId === toShopId) {
      setErrorMsg('Select distinct source and destination shops.');
      return;
    }
    if (lines.length === 0) {
      setErrorMsg('Add at least one available SKU line to transfer.');
      return;
    }

    const seen = new Set<string>();
    const payloadLines: CreateInterShopTransferBody['lines'] = [];
    for (const line of lines) {
      if (!line.source_stock_item_id) {
        setErrorMsg('Choose an inventory SKU for every line.');
        return;
      }
      if (seen.has(line.source_stock_item_id)) {
        setErrorMsg('Duplicate SKU lines are not allowed in a single transfer.');
        return;
      }
      seen.add(line.source_stock_item_id);

      const qtyNum = Number.parseFloat(line.qty);
      if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
        setErrorMsg('Transfer quantities must be positive numbers.');
        return;
      }
      const stock = stockMap.get(line.source_stock_item_id);
      if (stock && qtyNum > stock.qty_available) {
        setErrorMsg(
          `${stock.sku} only has ${stock.qty_available} unreserved unit(s) available.`,
        );
        return;
      }
      payloadLines.push({
        source_stock_item_id: line.source_stock_item_id,
        qty_requested: qtyNum,
      });
    }

    setSaving(true);
    setErrorMsg(null);
    try {
      await onSubmit({
        from_shop_id: fromShopId,
        to_shop_id: toShopId,
        notes: notes.trim() || null,
        lines: payloadLines,
      });
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Unable to create transfer.',
      );
    } finally {
      setSaving(false);
    }
  }

  const destinationShops = shops.filter((s) => s.shop_id !== fromShopId);

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title="New Inter-Shop Parts Transfer"
      description="Move unreserved inventory between locations inside your organization with weighted-average cost tracking."
      size="lg"
      testId="create-transfer-modal"
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" size="md" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="create-transfer-form"
            variant="primary"
            size="md"
            loading={saving}
            disabled={loadingStock || lines.length === 0 || destinationShops.length === 0}
            leftIcon={<PackagePlus className="h-4 w-4" aria-hidden="true" />}
            data-testid="submit-create-transfer-btn"
          >
            Create Transfer Request
          </Button>
        </div>
      }
    >
      <form
        id="create-transfer-form"
        onSubmit={handleSave}
        className="flex flex-col gap-3"
      >
        {errorMsg && (
          <div
            role="alert"
            className="rounded-lg border border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold"
          >
            {errorMsg}
          </div>
        )}

        {shops.length < 2 && (
          <div className="rounded-lg border border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)] px-3 py-2 text-xs font-semibold">
            At least two authorized locations in the same organization are required for inter-shop transfers.
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Select
            label="From Shop (Source) *"
            value={fromShopId}
            onChange={(e) => handleFromShopChange(e.target.value)}
            data-testid="transfer-from-shop-select"
          >
            {shops.map((s) => (
              <option key={s.shop_id} value={s.shop_id}>
                {s.shop_name} ({s.state_code})
              </option>
            ))}
          </Select>

          <Select
            label="To Shop (Destination) *"
            value={toShopId}
            onChange={(e) => setToShopId(e.target.value)}
            data-testid="transfer-to-shop-select"
          >
            {destinationShops.map((s) => (
              <option key={s.shop_id} value={s.shop_id}>
                {s.shop_name} ({s.state_code})
              </option>
            ))}
          </Select>
        </div>

        <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] p-3 flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-[var(--text-primary)]">
              Transfer Line Items ({lines.length})
            </span>
            <Button
              type="button"
              size="compact"
              variant="secondary"
              disabled={loadingStock || stockItems.length === 0}
              onClick={handleAddLine}
              leftIcon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="transfer-add-line-btn"
            >
              Add SKU
            </Button>
          </div>

          {loadingStock ? (
            <div className="text-xs text-[var(--text-muted)] py-2">
              Loading source stockroom inventory...
            </div>
          ) : stockItems.length === 0 ? (
            <div className="text-xs text-[var(--text-muted)] py-2">
              No unreserved stock available at the selected source location.
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {lines.map((line, idx) => {
                const selectedStock = stockMap.get(line.source_stock_item_id);
                return (
                  <div
                    key={`${idx}-${line.source_stock_item_id}`}
                    className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2"
                  >
                    <div className="sm:col-span-8">
                      <Select
                        label={idx === 0 ? 'SKU *' : undefined}
                        value={line.source_stock_item_id}
                        onChange={(e) => {
                          const nextId = e.target.value;
                          setLines((prev) =>
                            prev.map((row, i) =>
                              i === idx ? { ...row, source_stock_item_id: nextId } : row,
                            ),
                          );
                        }}
                        data-testid={`transfer-line-sku-select-${idx}`}
                      >
                        {stockItems.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.sku} — {item.description} ({item.qty_available} avail •{' '}
                            {formatCentsBigInt(item.avg_cost_cents)})
                          </option>
                        ))}
                      </Select>
                    </div>
                    <div className="sm:col-span-3">
                      <Input
                        label={idx === 0 ? 'Qty *' : undefined}
                        inputMode="decimal"
                        value={line.qty}
                        onChange={(e) => {
                          const nextQty = e.target.value;
                          setLines((prev) =>
                            prev.map((row, i) =>
                              i === idx ? { ...row, qty: nextQty } : row,
                            ),
                          );
                        }}
                        hint={
                          selectedStock
                            ? `Max ${selectedStock.qty_available}`
                            : undefined
                        }
                        data-testid={`transfer-line-qty-input-${idx}`}
                      />
                    </div>
                    <div className="sm:col-span-1 flex justify-end pb-1">
                      <button
                        type="button"
                        disabled={lines.length <= 1}
                        onClick={() =>
                          setLines((prev) => prev.filter((_, i) => i !== idx))
                        }
                        aria-label="Remove transfer line"
                        className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-md border border-[var(--border-subtle)] text-[var(--urgent-fg)] disabled:opacity-40 cursor-pointer"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <Input
          label="Transfer Notes"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Stock replenishment for scheduled branch bay job"
          data-testid="transfer-notes-input"
        />
      </form>
    </ModalSheet>
  );
}

export function CancelTransferModal({
  transfer,
  onClose,
  onConfirm,
}: {
  transfer: InterShopTransferDto | null;
  onClose: () => void;
  onConfirm: (transferId: string, reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState('Cancelled by shop dispatch');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!transfer) return;
    setErrorMsg(null);
    setReason('Cancelled by shop dispatch');
  }, [transfer]);

  async function handleConfirm(e: React.FormEvent) {
    e.preventDefault();
    if (!transfer) return;
    if (reason.trim().length < 2) {
      setErrorMsg('Enter a cancellation reason (at least 2 characters).');
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    try {
      await onConfirm(transfer.id, reason.trim());
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Unable to cancel transfer.',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalSheet
      open={Boolean(transfer)}
      onClose={onClose}
      title={
        transfer ? `Cancel Transfer ${transfer.transfer_number}` : 'Cancel Transfer'
      }
      description="Provide an audit reason for cancelling this inter-shop parts transfer."
      size="sm"
      testId="cancel-transfer-modal"
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" size="md" onClick={onClose}>
            Keep Transfer
          </Button>
          <Button
            type="submit"
            form="cancel-transfer-form"
            variant="danger"
            size="md"
            loading={saving}
            data-testid="confirm-cancel-transfer-btn"
          >
            Confirm Cancel
          </Button>
        </div>
      }
    >
      <form
        id="cancel-transfer-form"
        onSubmit={handleConfirm}
        className="flex flex-col gap-3"
      >
        {errorMsg && (
          <div
            role="alert"
            className="rounded-lg border border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold"
          >
            {errorMsg}
          </div>
        )}
        <Input
          label="Cancellation Reason *"
          required
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          data-testid="cancel-transfer-reason-input"
        />
      </form>
    </ModalSheet>
  );
}
