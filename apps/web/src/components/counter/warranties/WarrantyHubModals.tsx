'use client';

import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Plus, Receipt, Save } from 'lucide-react';
import type { PaymentProviderType, Vendor } from '@openmechanic/contracts';
import { Badge, Button, Input, ModalSheet, Select } from '@/components/ui';
import {
  generateIdempotencyKey,
  type CreatePartsCoreReturnBody,
  type CreatePartsRmaClaimBody,
  type CreateSubletWorkOrderBody,
  type CreateWarrantyClaimBody,
  type DispatchCard,
  type ExtendedWarrantyClaimStatus,
  type PartsCoreReturnDto,
  type PartsCoreReturnStatus,
  type PartsRmaClaimDto,
  type PartsRmaClaimStatus,
  type PartsRmaClaimType,
  type PatchPartsCoreReturnBody,
  type PatchPartsRmaClaimBody,
  type PatchSubletWorkOrderBody,
  type PatchWarrantyClaimBody,
  type SubletCategory,
  type SubletWorkOrderDto,
  type SubletWorkOrderStatus,
  type WarrantyClaimDto,
  type WarrantySplitPayBody,
} from '@/lib/api-client';
import {
  formatBpsAsPercentBigInt,
  formatCentsBigInt,
  formatCentsPlainInput,
  parseDollarsToCentsInt,
} from '@/lib/payroll-format';
import {
  CORE_STATUS_OPTIONS,
  RMA_CLAIM_TYPE_OPTIONS,
  SUBLET_CATEGORY_OPTIONS,
  computeSubletMarginPreview,
  computeWarrantySplitPreview,
} from '@/lib/warranty-format';

function formatRoOptionLabel(ro: DispatchCard): string {
  return `RO #${ro.ro_number} · ${ro.customer_name} (${ro.vehicle_label})`;
}

// ============================================================================
// 1. Core Return Create & Update Modals
// ============================================================================

export function CoreCreateModal({
  open,
  onClose,
  ros,
  vendors,
  defaultRoId,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  ros: DispatchCard[];
  vendors: Vendor[];
  defaultRoId?: string;
  onSubmit: (body: CreatePartsCoreReturnBody) => Promise<void>;
}) {
  const [roId, setRoId] = useState('');
  const [vendorId, setVendorId] = useState('');
  const [partSku, setPartSku] = useState('');
  const [partDesc, setPartDesc] = useState('');
  const [qty, setQty] = useState('1');
  const [custCore, setCustCore] = useState('45.00');
  const [vendCore, setVendCore] = useState('45.00');
  const [deadline, setDeadline] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const plus30 = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    setRoId(defaultRoId || ros[0]?.id || '');
    setVendorId(vendors[0]?.id || '');
    setPartSku('');
    setPartDesc('');
    setQty('1');
    setCustCore('45.00');
    setVendCore('45.00');
    setDeadline(plus30);
    setNotes('');
    setErr(null);
  }, [open, defaultRoId, ros, vendors]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    const custCents = parseDollarsToCentsInt(custCore, false);
    const vendCents = parseDollarsToCentsInt(vendCore, false);
    const parsedQty = Number(qty || '1');
    if (!partDesc.trim()) {
      setErr('Part description is required.');
      return;
    }
    if (custCents === null || vendCents === null) {
      setErr('Core amounts must be valid non-negative dollars.');
      return;
    }
    if (!Number.isFinite(parsedQty) || parsedQty <= 0) {
      setErr('Quantity must be greater than zero.');
      return;
    }
    if (!deadline) {
      setErr('Return deadline date is required.');
      return;
    }
    setSaving(true);
    try {
      await onSubmit({
        ro_id: roId || null,
        vendor_id: vendorId || null,
        part_sku: partSku.trim() || null,
        part_description: partDesc.trim(),
        qty: parsedQty,
        customer_core_cents: custCents,
        customer_core_tax_cents: 0,
        vendor_core_cents: vendCents,
        return_deadline_date: deadline,
        status: 'IN_CORE_BIN',
        notes: notes.trim() || null,
      });
      onClose();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : 'Unable to log core return.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title="Log Parts Core Return"
      size="md"
      testId="z66-core-create-modal"
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="z66-core-create-form"
            variant="primary"
            loading={saving}
            leftIcon={<Plus className="h-4 w-4" aria-hidden="true" />}
          >
            Save Core Return
          </Button>
        </div>
      }
    >
      <form
        id="z66-core-create-form"
        onSubmit={(e) => void handleSave(e)}
        className="flex flex-col gap-3"
      >
        {err && (
          <div
            role="alert"
            className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold"
          >
            {err}
          </div>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Select label="Repair Order (Optional)" value={roId} onChange={(e) => setRoId(e.target.value)}>
            <option value="">None / Unlinked</option>
            {ros.map((r) => (
              <option key={r.id} value={r.id}>
                {formatRoOptionLabel(r)}
              </option>
            ))}
          </Select>
          <Select label="Vendor (Optional)" value={vendorId} onChange={(e) => setVendorId(e.target.value)}>
            <option value="">Select vendor...</option>
            {vendors.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </Select>
          <Input
            label="Part SKU"
            mono
            value={partSku}
            onChange={(e) => setPartSku(e.target.value)}
            placeholder="ALT-11384"
          />
          <Input
            label="Part Description"
            value={partDesc}
            onChange={(e) => setPartDesc(e.target.value)}
            placeholder="Reman Alternator Core"
            required
          />
          <Input
            label="Quantity"
            type="number"
            step="0.5"
            min="0.5"
            value={qty}
            onChange={(e) => setQty(e.target.value)}
          />
          <Input
            label="Vendor Return Deadline"
            type="date"
            value={deadline}
            onChange={(e) => setDeadline(e.target.value)}
            required
          />
          <Input
            label="Customer Core Deposit ($)"
            inputMode="decimal"
            value={custCore}
            onChange={(e) => setCustCore(e.target.value)}
          />
          <Input
            label="Vendor Core Cost ($)"
            inputMode="decimal"
            value={vendCore}
            onChange={(e) => setVendCore(e.target.value)}
          />
        </div>
        <Input label="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
      </form>
    </ModalSheet>
  );
}

export function CoreUpdateModal({
  open,
  onClose,
  core,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  core: PartsCoreReturnDto | null;
  onSubmit: (id: string, body: PatchPartsCoreReturnBody) => Promise<void>;
}) {
  const [status, setStatus] = useState<PartsCoreReturnStatus>('IN_CORE_BIN');
  const [rmaNumber, setRmaNumber] = useState('');
  const [creditMemoNo, setCreditMemoNo] = useState('');
  const [vendorCredited, setVendorCredited] = useState('0.00');
  const [pickupDriver, setPickupDriver] = useState('');
  const [deadline, setDeadline] = useState('');
  const [issueCustomerCredit, setIssueCustomerCredit] = useState(false);
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !core) return;
    setStatus(core.status);
    setRmaNumber(core.rma_number ?? '');
    setCreditMemoNo(core.vendor_credit_memo_no ?? '');
    setVendorCredited(
      core.vendor_credited_cents > 0
        ? formatCentsPlainInput(core.vendor_credited_cents)
        : formatCentsPlainInput(core.vendor_core_cents),
    );
    setPickupDriver(core.pickup_driver_name ?? '');
    setDeadline(core.return_deadline_date);
    setIssueCustomerCredit(false);
    setNotes(core.notes ?? '');
    setErr(null);
  }, [open, core]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!core) return;
    setErr(null);
    const creditedCents = parseDollarsToCentsInt(vendorCredited, false);
    if (creditedCents === null) {
      setErr('Vendor credited amount must be non-negative.');
      return;
    }
    setSaving(true);
    try {
      await onSubmit(core.id, {
        status,
        rma_number: rmaNumber.trim() || null,
        vendor_credit_memo_no: creditMemoNo.trim() || null,
        vendor_credited_cents: creditedCents,
        pickup_driver_name: pickupDriver.trim() || null,
        return_deadline_date: deadline || undefined,
        issue_customer_credit_memo: issueCustomerCredit,
        notes: notes.trim() || null,
      });
      onClose();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : 'Unable to update core return.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title={`Update Core Return · ${core?.part_description ?? ''}`}
      size="md"
      testId="z66-core-update-modal"
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="z66-core-update-form"
            variant="primary"
            loading={saving}
            leftIcon={<Save className="h-4 w-4" aria-hidden="true" />}
            data-testid="core-update-save-btn"
          >
            Save Core Update
          </Button>
        </div>
      }
    >
      <form
        id="z66-core-update-form"
        onSubmit={(e) => void handleSave(e)}
        className="flex flex-col gap-3"
      >
        {err && (
          <div
            role="alert"
            className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold"
          >
            {err}
          </div>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Select
            label="Core Return Status"
            value={status}
            onChange={(e) => setStatus(e.target.value as PartsCoreReturnStatus)}
            data-testid="core-status-select"
          >
            {CORE_STATUS_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
          <Input
            label="Vendor Credited ($)"
            inputMode="decimal"
            value={vendorCredited}
            onChange={(e) => setVendorCredited(e.target.value)}
          />
          <Input
            label="Vendor Credit Memo #"
            mono
            value={creditMemoNo}
            onChange={(e) => setCreditMemoNo(e.target.value)}
          />
          <Input
            label="RMA #"
            mono
            value={rmaNumber}
            onChange={(e) => setRmaNumber(e.target.value)}
          />
          <Input
            label="Pickup Driver"
            value={pickupDriver}
            onChange={(e) => setPickupDriver(e.target.value)}
          />
          <Input
            label="Return Deadline"
            type="date"
            value={deadline}
            onChange={(e) => setDeadline(e.target.value)}
          />
        </div>
        {core && !core.credit_memo_id && core.ro_id && (
          <label className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 flex items-center gap-2 text-xs font-semibold cursor-pointer">
            <input
              type="checkbox"
              checked={issueCustomerCredit}
              onChange={(e) => setIssueCustomerCredit(e.target.checked)}
              data-testid="core-issue-credit-memo-checkbox"
              className="h-4 w-4 accent-[var(--accent-primary)]"
            />
            <span>
              Issue Customer Core Credit Memo ({formatCentsBigInt(core.customer_core_cents)} + applicable tax)
            </span>
          </label>
        )}
        <Input label="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
      </form>
    </ModalSheet>
  );
}

// ============================================================================
// 2. Defective RMA & Labor Claim Modals
// ============================================================================

export function RmaCreateModal({
  open,
  onClose,
  ros,
  vendors,
  defaultRoId,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  ros: DispatchCard[];
  vendors: Vendor[];
  defaultRoId?: string;
  onSubmit: (body: CreatePartsRmaClaimBody) => Promise<void>;
}) {
  const [claimType, setClaimType] = useState<PartsRmaClaimType>('DEFECTIVE_RETURN');
  const [vendorId, setVendorId] = useState('');
  const [roId, setRoId] = useState('');
  const [partSku, setPartSku] = useState('');
  const [partDesc, setPartDesc] = useState('');
  const [failureReason, setFailureReason] = useState('');
  const [partsClaim, setPartsClaim] = useState('150.00');
  const [laborClaim, setLaborClaim] = useState('120.00');
  const [rmaNum, setRmaNum] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setClaimType('DEFECTIVE_RETURN');
    setVendorId(vendors[0]?.id || '');
    setRoId(defaultRoId || ros[0]?.id || '');
    setPartSku('');
    setPartDesc('');
    setFailureReason('');
    setPartsClaim('150.00');
    setLaborClaim('120.00');
    setRmaNum('');
    setErr(null);
  }, [open, defaultRoId, ros, vendors]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!vendorId) {
      setErr('Vendor is required.');
      return;
    }
    if (!partDesc.trim() || !failureReason.trim()) {
      setErr('Part description and failure reason are required.');
      return;
    }
    const pCents = parseDollarsToCentsInt(partsClaim, false);
    const lCents = parseDollarsToCentsInt(laborClaim, false);
    if (pCents === null || lCents === null) {
      setErr('Claim dollar amounts must be valid non-negative values.');
      return;
    }
    setSaving(true);
    try {
      await onSubmit({
        claim_type: claimType,
        vendor_id: vendorId,
        original_ro_id: roId || null,
        part_sku: partSku.trim() || null,
        part_description: partDesc.trim(),
        qty: 1,
        rma_number: rmaNum.trim() || null,
        failure_reason: failureReason.trim(),
        parts_claim_cents: pCents,
        labor_claim_cents: lCents,
      });
      onClose();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : 'Unable to create RMA claim.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title="New Vendor RMA / Defective Labor Claim"
      size="md"
      testId="z66-rma-create-modal"
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="z66-rma-create-form"
            variant="primary"
            loading={saving}
            leftIcon={<Plus className="h-4 w-4" aria-hidden="true" />}
            data-testid="rma-create-save-btn"
          >
            Submit RMA Claim
          </Button>
        </div>
      }
    >
      <form
        id="z66-rma-create-form"
        onSubmit={(e) => void handleSave(e)}
        className="flex flex-col gap-3"
      >
        {err && (
          <div
            role="alert"
            className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold"
          >
            {err}
          </div>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Select
            label="Claim Type"
            value={claimType}
            onChange={(e) => setClaimType(e.target.value as PartsRmaClaimType)}
          >
            {RMA_CLAIM_TYPE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
          <Select
            label="Vendor"
            value={vendorId}
            onChange={(e) => setVendorId(e.target.value)}
            required
          >
            <option value="">Select vendor...</option>
            {vendors.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </Select>
          <Select label="Original RO (Optional)" value={roId} onChange={(e) => setRoId(e.target.value)}>
            <option value="">Unlinked</option>
            {ros.map((r) => (
              <option key={r.id} value={r.id}>
                {formatRoOptionLabel(r)}
              </option>
            ))}
          </Select>
          <Input
            label="Vendor RMA # (Optional)"
            mono
            value={rmaNum}
            onChange={(e) => setRmaNum(e.target.value)}
          />
          <Input
            label="Part SKU"
            mono
            value={partSku}
            onChange={(e) => setPartSku(e.target.value)}
          />
          <Input
            label="Part Description"
            value={partDesc}
            onChange={(e) => setPartDesc(e.target.value)}
            required
          />
          <Input
            label="Parts Claim ($)"
            inputMode="decimal"
            value={partsClaim}
            onChange={(e) => setPartsClaim(e.target.value)}
          />
          <Input
            label="Warranty Labor Claim ($)"
            inputMode="decimal"
            value={laborClaim}
            onChange={(e) => setLaborClaim(e.target.value)}
          />
        </div>
        <Input
          label="Failure / Defect Reason"
          value={failureReason}
          onChange={(e) => setFailureReason(e.target.value)}
          placeholder="Bearing noise / internal leak within 90 days"
          required
        />
      </form>
    </ModalSheet>
  );
}

export function RmaUpdateModal({
  open,
  onClose,
  rma,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  rma: PartsRmaClaimDto | null;
  onSubmit: (id: string, body: PatchPartsRmaClaimBody) => Promise<void>;
}) {
  const [status, setStatus] = useState<PartsRmaClaimStatus>('OPEN');
  const [rmaNumber, setRmaNumber] = useState('');
  const [tracking, setTracking] = useState('');
  const [creditMemoNo, setCreditMemoNo] = useState('');
  const [credited, setCredited] = useState('0.00');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !rma) return;
    setStatus(rma.status);
    setRmaNumber(rma.rma_number ?? '');
    setTracking(rma.tracking_number ?? '');
    setCreditMemoNo(rma.vendor_credit_memo_no ?? '');
    setCredited(formatCentsPlainInput(rma.credited_cents || rma.total_claim_cents));
    setNotes(rma.notes ?? '');
    setErr(null);
  }, [open, rma]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!rma) return;
    const creditedCents = parseDollarsToCentsInt(credited, false);
    if (creditedCents === null) {
      setErr('Credited dollar amount must be non-negative.');
      return;
    }
    setSaving(true);
    setErr(null);
    try {
      await onSubmit(rma.id, {
        status,
        rma_number: rmaNumber.trim() || null,
        tracking_number: tracking.trim() || null,
        vendor_credit_memo_no: creditMemoNo.trim() || null,
        credited_cents: creditedCents,
        notes: notes.trim() || null,
      });
      onClose();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : 'Unable to update RMA claim.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title={`Reconcile RMA · ${rma?.claim_number ?? ''}`}
      size="md"
      testId="z66-rma-update-modal"
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="z66-rma-update-form"
            variant="primary"
            loading={saving}
            leftIcon={<Save className="h-4 w-4" aria-hidden="true" />}
          >
            Save Reconciliation
          </Button>
        </div>
      }
    >
      <form
        id="z66-rma-update-form"
        onSubmit={(e) => void handleSave(e)}
        className="flex flex-col gap-3"
      >
        {err && (
          <div
            role="alert"
            className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold"
          >
            {err}
          </div>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Select
            label="RMA Status"
            value={status}
            onChange={(e) => setStatus(e.target.value as PartsRmaClaimStatus)}
          >
            <option value="OPEN">Open</option>
            <option value="SHIPPED">Shipped to Vendor</option>
            <option value="CREDIT_PENDING">Credit Pending</option>
            <option value="CREDITED">Credited / Settled</option>
            <option value="DENIED">Denied</option>
          </Select>
          <Input
            label="Credited ($)"
            inputMode="decimal"
            value={credited}
            onChange={(e) => setCredited(e.target.value)}
          />
          <Input
            label="Vendor Credit Memo #"
            mono
            value={creditMemoNo}
            onChange={(e) => setCreditMemoNo(e.target.value)}
          />
          <Input
            label="RMA #"
            mono
            value={rmaNumber}
            onChange={(e) => setRmaNumber(e.target.value)}
          />
          <Input
            label="Tracking #"
            mono
            value={tracking}
            onChange={(e) => setTracking(e.target.value)}
          />
          <Input label="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
      </form>
    </ModalSheet>
  );
}

// ============================================================================
// 3. Extended Warranty Claim & Split-Pay Modals
// ============================================================================

export function WarrantyClaimModal({
  open,
  onClose,
  ros,
  editingClaim,
  defaultRoId,
  onCreate,
  onPatch,
}: {
  open: boolean;
  onClose: () => void;
  ros: DispatchCard[];
  editingClaim: WarrantyClaimDto | null;
  defaultRoId?: string;
  onCreate: (body: CreateWarrantyClaimBody) => Promise<void>;
  onPatch: (id: string, body: PatchWarrantyClaimBody) => Promise<void>;
}) {
  const [roId, setRoId] = useState('');
  const [providerName, setProviderName] = useState('');
  const [contractNo, setContractNo] = useState('');
  const [claimNo, setClaimNo] = useState('');
  const [adjusterName, setAdjusterName] = useState('');
  const [authCode, setAuthCode] = useState('');
  const [deductible, setDeductible] = useState('100.00');
  const [authParts, setAuthParts] = useState('0.00');
  const [authLabor, setAuthLabor] = useState('0.00');
  const [authSublet, setAuthSublet] = useState('0.00');
  const [authTax, setAuthTax] = useState('0.00');
  const [status, setStatus] = useState<ExtendedWarrantyClaimStatus>('APPROVED');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErr(null);
    if (editingClaim) {
      setRoId(editingClaim.ro_id);
      setProviderName(editingClaim.provider_name);
      setContractNo(editingClaim.contract_number);
      setClaimNo(editingClaim.claim_number ?? '');
      setAdjusterName(editingClaim.adjuster_name ?? '');
      setAuthCode(editingClaim.authorization_code ?? '');
      setDeductible(formatCentsPlainInput(editingClaim.deductible_cents));
      setAuthParts(formatCentsPlainInput(editingClaim.authorized_parts_cents));
      setAuthLabor(formatCentsPlainInput(editingClaim.authorized_labor_cents));
      setAuthSublet(formatCentsPlainInput(editingClaim.authorized_sublet_cents));
      setAuthTax(formatCentsPlainInput(editingClaim.authorized_tax_cents));
      setStatus(editingClaim.status);
      setNotes(editingClaim.notes ?? '');
    } else {
      setRoId(defaultRoId || ros[0]?.id || '');
      setProviderName('Assurant Vehicle Care');
      setContractNo('');
      setClaimNo('');
      setAdjusterName('');
      setAuthCode('');
      setDeductible('100.00');
      setAuthParts('0.00');
      setAuthLabor('0.00');
      setAuthSublet('0.00');
      setAuthTax('0.00');
      setStatus('APPROVED');
      setNotes('');
    }
  }, [open, editingClaim, defaultRoId, ros]);

  const selectedRo = ros.find((r) => r.id === roId);
  const referenceGrandTotalCents =
    editingClaim?.invoice_grand_total_cents || selectedRo?.grand_total_cents || 0;
  const dedCents = parseDollarsToCentsInt(deductible, false) ?? 0;
  const pCents = parseDollarsToCentsInt(authParts, false) ?? 0;
  const lCents = parseDollarsToCentsInt(authLabor, false) ?? 0;
  const sCents = parseDollarsToCentsInt(authSublet, false) ?? 0;
  const tCents = parseDollarsToCentsInt(authTax, false) ?? 0;
  const authorizedTotal = pCents + lCents + sCents + tCents;
  const split = computeWarrantySplitPreview(
    referenceGrandTotalCents,
    authorizedTotal,
    dedCents,
  );

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!providerName.trim() || !contractNo.trim()) {
      setErr('Warranty provider and contract # are required.');
      return;
    }
    setSaving(true);
    try {
      if (editingClaim) {
        await onPatch(editingClaim.id, {
          provider_name: providerName.trim(),
          contract_number: contractNo.trim(),
          claim_number: claimNo.trim() || null,
          adjuster_name: adjusterName.trim() || null,
          authorization_code: authCode.trim() || null,
          deductible_cents: dedCents,
          authorized_parts_cents: pCents,
          authorized_labor_cents: lCents,
          authorized_sublet_cents: sCents,
          authorized_tax_cents: tCents,
          status,
          notes: notes.trim() || null,
        });
      } else {
        if (!roId) {
          setErr('Select a Repair Order.');
          setSaving(false);
          return;
        }
        await onCreate({
          ro_id: roId,
          provider_name: providerName.trim(),
          contract_number: contractNo.trim(),
          claim_number: claimNo.trim() || null,
          adjuster_name: adjusterName.trim() || null,
          authorization_code: authCode.trim() || null,
          deductible_cents: dedCents,
          authorized_parts_cents: pCents,
          authorized_labor_cents: lCents,
          authorized_sublet_cents: sCents,
          authorized_tax_cents: tCents,
          status,
          notes: notes.trim() || null,
        });
      }
      onClose();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : 'Unable to save warranty claim.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title={editingClaim ? `Edit Warranty Claim · ${editingClaim.provider_name}` : 'New Extended Warranty Claim'}
      size="lg"
      testId="z66-warranty-claim-modal"
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="z66-warranty-claim-form"
            variant="primary"
            loading={saving}
            leftIcon={<Save className="h-4 w-4" aria-hidden="true" />}
            data-testid="warranty-claim-save-btn"
          >
            Save Warranty Claim
          </Button>
        </div>
      }
    >
      <form
        id="z66-warranty-claim-form"
        onSubmit={(e) => void handleSave(e)}
        className="flex flex-col gap-3"
      >
        {err && (
          <div
            role="alert"
            className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold"
          >
            {err}
          </div>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {!editingClaim && (
            <div className="sm:col-span-2 lg:col-span-3">
              <Select
                label="Repair Order"
                value={roId}
                onChange={(e) => setRoId(e.target.value)}
                required
              >
                <option value="">Select Repair Order...</option>
                {ros.map((r) => (
                  <option key={r.id} value={r.id}>
                    {formatRoOptionLabel(r)}
                  </option>
                ))}
              </Select>
            </div>
          )}
          <Input
            label="Warranty Provider"
            value={providerName}
            onChange={(e) => setProviderName(e.target.value)}
            required
          />
          <Input
            label="Contract #"
            mono
            value={contractNo}
            onChange={(e) => setContractNo(e.target.value)}
            required
          />
          <Input
            label="Claim #"
            mono
            value={claimNo}
            onChange={(e) => setClaimNo(e.target.value)}
          />
          <Input
            label="Adjuster Name"
            value={adjusterName}
            onChange={(e) => setAdjusterName(e.target.value)}
          />
          <Input
            label="Authorization Code"
            mono
            value={authCode}
            onChange={(e) => setAuthCode(e.target.value)}
          />
          <Select
            label="Claim Status"
            value={status}
            onChange={(e) => setStatus(e.target.value as ExtendedWarrantyClaimStatus)}
          >
            <option value="DRAFT">Draft</option>
            <option value="SUBMITTED">Submitted</option>
            <option value="ADJUSTER_REVIEW">Adjuster Review</option>
            <option value="APPROVED">Approved</option>
            <option value="DENIED">Denied</option>
          </Select>
          <Input
            label="Deductible ($)"
            inputMode="decimal"
            value={deductible}
            onChange={(e) => setDeductible(e.target.value)}
          />
          <Input
            label="Authorized Parts ($)"
            inputMode="decimal"
            value={authParts}
            onChange={(e) => setAuthParts(e.target.value)}
          />
          <Input
            label="Authorized Labor ($)"
            inputMode="decimal"
            value={authLabor}
            onChange={(e) => setAuthLabor(e.target.value)}
          />
          <Input
            label="Authorized Sublet ($)"
            inputMode="decimal"
            value={authSublet}
            onChange={(e) => setAuthSublet(e.target.value)}
          />
          <Input
            label="Authorized Tax ($)"
            inputMode="decimal"
            value={authTax}
            onChange={(e) => setAuthTax(e.target.value)}
          />
          <Input label="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>

        {/* Live Split Billing Preview */}
        <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-3 grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs tabular-nums">
          <div>
            <div className="text-[var(--text-muted)]">RO / Inv Total</div>
            <div className="font-bold text-[var(--text-primary)]">
              {formatCentsBigInt(referenceGrandTotalCents)}
            </div>
          </div>
          <div>
            <div className="text-[var(--text-muted)]">Authorized Total</div>
            <div className="font-bold text-[var(--text-primary)]">
              {formatCentsBigInt(authorizedTotal)}
            </div>
          </div>
          <div>
            <div className="text-[var(--text-muted)]">Warranty Payable (WARRANTY_ESC)</div>
            <div className="font-extrabold text-[var(--pass-fg)]">
              {formatCentsBigInt(split.warrantyPayableCents)}
            </div>
          </div>
          <div>
            <div className="text-[var(--text-muted)]">Customer Share</div>
            <div className="font-extrabold text-[var(--accent-primary)]">
              {formatCentsBigInt(split.customerResponsibilityCents)}
            </div>
          </div>
        </div>
      </form>
    </ModalSheet>
  );
}

export function WarrantySplitPayModal({
  open,
  onClose,
  claim,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  claim: WarrantyClaimDto | null;
  onSubmit: (
    claimId: string,
    body: WarrantySplitPayBody,
    idempotencyKey: string,
  ) => Promise<void>;
}) {
  const [warrantyProvider, setWarrantyProvider] = useState<'ACH' | 'CHECK' | 'MANUAL_TERMINAL' | 'CARD'>('ACH');
  const [warrantyRef, setWarrantyRef] = useState('');
  const [collectCust, setCollectCust] = useState(true);
  const [custTender, setCustTender] = useState<'CARD' | 'CASH' | 'CHECK' | 'ACH' | 'FLEET_ON_ACCOUNT'>('CARD');
  const [custLast4, setCustLast4] = useState('4242');
  const [idempotencyKey, setIdempotencyKey] = useState(() => generateIdempotencyKey());
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !claim) return;
    setWarrantyProvider('ACH');
    setWarrantyRef(claim.authorization_code ?? claim.claim_number ?? '');
    setCollectCust(claim.customer_responsibility_cents > 0);
    setCustTender('CARD');
    setCustLast4('4242');
    setIdempotencyKey(generateIdempotencyKey());
    setErr(null);
  }, [open, claim]);

  if (!claim) return null;

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!claim) return;
    setSaving(true);
    setErr(null);
    try {
      const custProvider: PaymentProviderType =
        custTender === 'CARD'
          ? 'MANUAL_TERMINAL'
          : custTender === 'FLEET_ON_ACCOUNT'
            ? 'FLEET_AR'
            : custTender;
      await onSubmit(
        claim.id,
        {
          idempotency_key: idempotencyKey,
          warranty_provider: warrantyProvider,
          warranty_ref_number: warrantyRef.trim() || null,
          collect_customer_share: collectCust,
          customer_payment: collectCust
            ? {
                provider: custProvider,
                tender_type: custTender,
                card_last4: custTender === 'CARD' && /^\d{4}$/.test(custLast4) ? custLast4 : null,
                auth_code: null,
              }
            : null,
        },
        idempotencyKey,
      );
      onClose();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : 'Unable to post warranty split payment.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title={`Post Warranty Split Payment · RO #${claim.ro_number}`}
      description={`${claim.provider_name} · Contract ${claim.contract_number}`}
      size="md"
      testId="z66-warranty-split-pay-modal"
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="z66-warranty-split-pay-form"
            variant="pass"
            loading={saving}
            leftIcon={<Receipt className="h-4 w-4" aria-hidden="true" />}
            data-testid="warranty-split-pay-confirm-btn"
          >
            Post WARRANTY_ESC Split Payment
          </Button>
        </div>
      }
    >
      <form
        id="z66-warranty-split-pay-form"
        onSubmit={(e) => void handleSave(e)}
        className="flex flex-col gap-3"
      >
        {err && (
          <div
            role="alert"
            className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold"
          >
            {err}
          </div>
        )}

        <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] p-3 grid grid-cols-3 gap-2 text-xs tabular-nums">
          <div>
            <div className="text-[var(--text-muted)]">Invoice Balance</div>
            <div className="font-bold text-[var(--text-primary)]">
              {formatCentsBigInt(claim.invoice_balance_due_cents)}
            </div>
          </div>
          <div>
            <div className="text-[var(--text-muted)]">Warranty (WARRANTY_ESC)</div>
            <div className="font-extrabold text-[var(--pass-fg)]">
              {formatCentsBigInt(claim.warranty_payable_cents)}
            </div>
          </div>
          <div>
            <div className="text-[var(--text-muted)]">Customer Share</div>
            <div className="font-extrabold text-[var(--accent-primary)]">
              {formatCentsBigInt(claim.customer_responsibility_cents)}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Select
            label="Warranty Payout Method"
            value={warrantyProvider}
            onChange={(e) =>
              setWarrantyProvider(e.target.value as 'ACH' | 'CHECK' | 'MANUAL_TERMINAL' | 'CARD')
            }
          >
            <option value="ACH">ACH Escrow</option>
            <option value="CHECK">Check</option>
            <option value="CARD">Warranty Virtual Card</option>
            <option value="MANUAL_TERMINAL">Manual Terminal</option>
          </Select>
          <Input
            label="Authorization / Reference #"
            mono
            value={warrantyRef}
            onChange={(e) => setWarrantyRef(e.target.value)}
          />
        </div>

        <label className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 flex items-center gap-2 text-xs font-semibold cursor-pointer">
          <input
            type="checkbox"
            checked={collectCust}
            onChange={(e) => setCollectCust(e.target.checked)}
            data-testid="warranty-collect-customer-share-checkbox"
            className="h-4 w-4 accent-[var(--accent-primary)]"
          />
          <span>
            Also collect customer deductible / uncovered share ({formatCentsBigInt(claim.customer_responsibility_cents)}) now
          </span>
        </label>

        {collectCust && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Select
              label="Customer Tender Type"
              value={custTender}
              onChange={(e) =>
                setCustTender(
                  e.target.value as 'CARD' | 'CASH' | 'CHECK' | 'ACH' | 'FLEET_ON_ACCOUNT',
                )
              }
            >
              <option value="CARD">Card</option>
              <option value="CASH">Cash</option>
              <option value="CHECK">Check</option>
              <option value="ACH">ACH</option>
              <option value="FLEET_ON_ACCOUNT">Fleet A/R</option>
            </Select>
            {custTender === 'CARD' && (
              <Input
                label="Card Last 4"
                mono
                maxLength={4}
                value={custLast4}
                onChange={(e) => setCustLast4(e.target.value)}
              />
            )}
          </div>
        )}
      </form>
    </ModalSheet>
  );
}

// ============================================================================
// 4. Sublet Work Order Modal
// ============================================================================

export function SubletModal({
  open,
  onClose,
  ros,
  vendors,
  editingSublet,
  defaultRoId,
  onCreate,
  onPatch,
}: {
  open: boolean;
  onClose: () => void;
  ros: DispatchCard[];
  vendors: Vendor[];
  editingSublet: SubletWorkOrderDto | null;
  defaultRoId?: string;
  onCreate: (body: CreateSubletWorkOrderBody) => Promise<void>;
  onPatch: (id: string, body: PatchSubletWorkOrderBody) => Promise<void>;
}) {
  const [roId, setRoId] = useState('');
  const [vendorId, setVendorId] = useState('');
  const [category, setCategory] = useState<SubletCategory>('ALIGNMENT');
  const [description, setDescription] = useState('');
  const [vendorInv, setVendorInv] = useState('');
  const [vendorCost, setVendorCost] = useState('120.00');
  const [custPrice, setCustPrice] = useState('185.00');
  const [isTaxable, setIsTaxable] = useState(false);
  const [status, setStatus] = useState<SubletWorkOrderStatus>('REQUESTED');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErr(null);
    if (editingSublet) {
      setRoId(editingSublet.ro_id);
      setVendorId(editingSublet.vendor_id);
      setCategory(editingSublet.category);
      setDescription(editingSublet.description);
      setVendorInv(editingSublet.vendor_invoice_no ?? '');
      setVendorCost(formatCentsPlainInput(editingSublet.vendor_cost_cents));
      setCustPrice(formatCentsPlainInput(editingSublet.customer_price_cents));
      setIsTaxable(editingSublet.is_taxable);
      setStatus(editingSublet.status);
      setNotes(editingSublet.notes ?? '');
    } else {
      setRoId(defaultRoId || ros[0]?.id || '');
      setVendorId(vendors[0]?.id || '');
      setCategory('ALIGNMENT');
      setDescription('');
      setVendorInv('');
      setVendorCost('120.00');
      setCustPrice('185.00');
      setIsTaxable(false);
      setStatus('REQUESTED');
      setNotes('');
    }
  }, [open, editingSublet, defaultRoId, ros, vendors]);

  const costCents = parseDollarsToCentsInt(vendorCost, false) ?? 0;
  const priceCents = parseDollarsToCentsInt(custPrice, false) ?? 0;
  const margin = computeSubletMarginPreview(costCents, priceCents);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!vendorId || !description.trim()) {
      setErr('Vendor and sublet description are required.');
      return;
    }
    setSaving(true);
    try {
      if (editingSublet) {
        await onPatch(editingSublet.id, {
          vendor_id: vendorId,
          category,
          description: description.trim(),
          vendor_invoice_no: vendorInv.trim() || null,
          vendor_cost_cents: costCents,
          customer_price_cents: priceCents,
          is_taxable: isTaxable,
          status,
          notes: notes.trim() || null,
        });
      } else {
        if (!roId) {
          setErr('Select a Repair Order.');
          setSaving(false);
          return;
        }
        await onCreate({
          ro_id: roId,
          vendor_id: vendorId,
          category,
          description: description.trim(),
          vendor_invoice_no: vendorInv.trim() || null,
          vendor_cost_cents: costCents,
          customer_price_cents: priceCents,
          is_taxable: isTaxable,
          notes: notes.trim() || null,
        });
      }
      onClose();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : 'Unable to save sublet work order.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title={editingSublet ? `Edit Sublet · ${editingSublet.sublet_po_number}` : 'New Sublet Work Order'}
      size="md"
      testId="z66-sublet-modal"
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="z66-sublet-form"
            variant="primary"
            loading={saving}
            leftIcon={<Save className="h-4 w-4" aria-hidden="true" />}
            data-testid="sublet-save-btn"
          >
            Save Sublet PO
          </Button>
        </div>
      }
    >
      <form
        id="z66-sublet-form"
        onSubmit={(e) => void handleSave(e)}
        className="flex flex-col gap-3"
      >
        {err && (
          <div
            role="alert"
            className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold"
          >
            {err}
          </div>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {!editingSublet && (
            <div className="sm:col-span-2">
              <Select label="Repair Order" value={roId} onChange={(e) => setRoId(e.target.value)} required>
                <option value="">Select Repair Order...</option>
                {ros.map((r) => (
                  <option key={r.id} value={r.id}>
                    {formatRoOptionLabel(r)}
                  </option>
                ))}
              </Select>
            </div>
          )}
          <Select label="Sublet Vendor" value={vendorId} onChange={(e) => setVendorId(e.target.value)} required>
            <option value="">Select vendor...</option>
            {vendors.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </Select>
          <Select
            label="Sublet Category"
            value={category}
            onChange={(e) => setCategory(e.target.value as SubletCategory)}
          >
            {SUBLET_CATEGORY_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
          <div className="sm:col-span-2">
            <Input
              label="Work Description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="4-Wheel ADAS Alignment & Steering Angle Reset"
              required
            />
          </div>
          <Input
            label="Vendor Cost ($)"
            inputMode="decimal"
            value={vendorCost}
            onChange={(e) => setVendorCost(e.target.value)}
          />
          <Input
            label="Customer Price ($)"
            inputMode="decimal"
            value={custPrice}
            onChange={(e) => setCustPrice(e.target.value)}
          />
          <Input
            label="Vendor Invoice #"
            mono
            value={vendorInv}
            onChange={(e) => setVendorInv(e.target.value)}
          />
          {editingSublet && (
            <Select
              label="Status"
              value={status}
              onChange={(e) => setStatus(e.target.value as SubletWorkOrderStatus)}
            >
              <option value="REQUESTED">Requested</option>
              <option value="DISPATCHED">Dispatched</option>
              <option value="COMPLETED">Completed</option>
              <option value="INVOICED_ON_RO">Synced to RO</option>
              <option value="CANCELLED">Cancelled</option>
            </Select>
          )}
        </div>

        {/* Live Sublet GP% Floor Preview */}
        <div
          className={[
            'rounded-lg border px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2 tabular-nums',
            margin.meetsFloor
              ? 'border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)]'
              : 'border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)]',
          ].join(' ')}
        >
          <span className="inline-flex items-center gap-1.5 font-semibold">
            {margin.meetsFloor ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            <span>
              Sublet Profit: {formatCentsBigInt(margin.profitCents)} · GP:{' '}
              {formatBpsAsPercentBigInt(margin.gpBps)}
            </span>
          </span>
          <Badge variant={margin.meetsFloor ? 'pass' : 'monitor'} size="sm">
            {margin.meetsFloor ? 'Meets >= 20% GP Floor' : 'Below 20.0% Advisory GP Floor'}
          </Badge>
        </div>

        <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer">
          <input
            type="checkbox"
            checked={isTaxable}
            onChange={(e) => setIsTaxable(e.target.checked)}
            className="h-4 w-4 accent-[var(--accent-primary)]"
          />
          <span>Taxable Sublet on Customer RO</span>
        </label>
        <Input label="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
      </form>
    </ModalSheet>
  );
}
