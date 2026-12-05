'use client';

import React, { useEffect, useState } from 'react';
import { CheckCircle2, Flag, Settings } from 'lucide-react';
import { Button, Input, ModalSheet } from '@/components/ui';
import type {
  CloseoutRoEntryDto,
  ShopCloseoutSettings,
  UpdateShopCloseoutSettingsBody,
} from '@/lib/api-client';

export interface QbdAccountSettingsModalProps {
  open: boolean;
  onClose: () => void;
  settings: ShopCloseoutSettings | null;
  onSave: (body: UpdateShopCloseoutSettingsBody) => Promise<void>;
}

export function QbdAccountSettingsModal({
  open,
  onClose,
  settings,
  onSave,
}: QbdAccountSettingsModalProps) {
  const [bankAccount, setBankAccount] = useState('Checking');
  const [undepositedFunds, setUndepositedFunds] = useState('Undeposited Funds');
  const [ccClearing, setCcClearing] = useState('Merchant Card Batch');
  const [partsSales, setPartsSales] = useState('Parts Sales');
  const [partsCogs, setPartsCogs] = useState('Cost of Goods Sold:Parts');
  const [inventoryAsset, setInventoryAsset] = useState('Inventory Asset');
  const [laborSales, setLaborSales] = useState('Labor Income');
  const [subletSales, setSubletSales] = useState('Sublet Labor Income');
  const [shopSupplies, setShopSupplies] = useState('Shop Supplies');
  const [hazmatFees, setHazmatFees] = useState('Hazmat Fees');
  const [salesTaxPayable, setSalesTaxPayable] = useState('Sales Tax Payable');
  const [discountsGiven, setDiscountsGiven] = useState('Discounts Given');
  const [sellersPermitNo, setSellersPermitNo] = useState('');
  const [includeCogsJournal, setIncludeCogsJournal] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !settings) return;
    setErrorMsg(null);
    setBankAccount(settings.bank_account_name);
    setUndepositedFunds(settings.undeposited_funds_account);
    setCcClearing(settings.cc_clearing_account);
    setPartsSales(settings.parts_sales_account);
    setPartsCogs(settings.parts_cogs_account);
    setInventoryAsset(settings.inventory_asset_account);
    setLaborSales(settings.labor_sales_account);
    setSubletSales(settings.sublet_sales_account);
    setShopSupplies(settings.shop_supplies_account);
    setHazmatFees(settings.hazmat_fees_account);
    setSalesTaxPayable(settings.sales_tax_payable_account);
    setDiscountsGiven(settings.discounts_given_account);
    setSellersPermitNo(settings.cdtfa_sellers_permit_no ?? '');
    setIncludeCogsJournal(Boolean(settings.include_cogs_journal_in_iif));
  }, [open, settings]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setSaving(true);
    try {
      await onSave({
        bank_account_name: bankAccount.trim(),
        undeposited_funds_account: undepositedFunds.trim(),
        cc_clearing_account: ccClearing.trim(),
        parts_sales_account: partsSales.trim(),
        parts_cogs_account: partsCogs.trim(),
        inventory_asset_account: inventoryAsset.trim(),
        labor_sales_account: laborSales.trim(),
        sublet_sales_account: subletSales.trim(),
        shop_supplies_account: shopSupplies.trim(),
        hazmat_fees_account: hazmatFees.trim(),
        sales_tax_payable_account: salesTaxPayable.trim(),
        discounts_given_account: discountsGiven.trim(),
        cdtfa_sellers_permit_no: sellersPermitNo.trim() || null,
        include_cogs_journal_in_iif: includeCogsJournal,
      });
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save QBD GL account settings.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title="QuickBooks Desktop GL & CDTFA Settings"
      description="Map your QuickBooks Desktop Chart of Accounts for daily .iif bank deposits and store your California CDTFA Seller's Permit number."
      size="lg"
      testId="z71-closeout-settings-modal"
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="z71-closeout-settings-form"
            variant="primary"
            loading={saving}
            leftIcon={<Settings className="h-4 w-4" aria-hidden="true" />}
            data-testid="closeout-settings-save-btn"
          >
            Save GL Mapping
          </Button>
        </div>
      }
    >
      <form
        id="z71-closeout-settings-form"
        onSubmit={(e) => void handleSubmit(e)}
        className="flex flex-col gap-3"
      >
        {errorMsg && (
          <div
            role="alert"
            className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold"
          >
            {errorMsg}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input
            label="Bank Account (QBD Deposit To)"
            value={bankAccount}
            onChange={(e) => setBankAccount(e.target.value)}
            required
          />
          <Input
            label="CDTFA Seller's Permit #"
            placeholder="e.g. SR-EA-102-994812"
            value={sellersPermitNo}
            onChange={(e) => setSellersPermitNo(e.target.value)}
          />
          <Input
            label="Undeposited Funds Account"
            value={undepositedFunds}
            onChange={(e) => setUndepositedFunds(e.target.value)}
            required
          />
          <Input
            label="Credit Card Clearing Account"
            value={ccClearing}
            onChange={(e) => setCcClearing(e.target.value)}
            required
          />
          <Input
            label="Parts Sales Account"
            value={partsSales}
            onChange={(e) => setPartsSales(e.target.value)}
            required
          />
          <Input
            label="Labor Income Account"
            value={laborSales}
            onChange={(e) => setLaborSales(e.target.value)}
            required
          />
          <Input
            label="Sublet Income Account"
            value={subletSales}
            onChange={(e) => setSubletSales(e.target.value)}
            required
          />
          <Input
            label="Shop Supplies Account"
            value={shopSupplies}
            onChange={(e) => setShopSupplies(e.target.value)}
            required
          />
          <Input
            label="Hazmat / Environmental Account"
            value={hazmatFees}
            onChange={(e) => setHazmatFees(e.target.value)}
            required
          />
          <Input
            label="Sales Tax Payable Account"
            value={salesTaxPayable}
            onChange={(e) => setSalesTaxPayable(e.target.value)}
            required
          />
          <Input
            label="Discounts Given Account"
            value={discountsGiven}
            onChange={(e) => setDiscountsGiven(e.target.value)}
            required
          />
          <Input
            label="Parts COGS Account"
            value={partsCogs}
            onChange={(e) => setPartsCogs(e.target.value)}
            required
          />
          <Input
            label="Inventory Asset Account"
            value={inventoryAsset}
            onChange={(e) => setInventoryAsset(e.target.value)}
            required
          />
        </div>

        <label className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2.5 flex items-start gap-2.5 text-xs cursor-pointer">
          <input
            type="checkbox"
            checked={includeCogsJournal}
            onChange={(e) => setIncludeCogsJournal(e.target.checked)}
            className="mt-0.5 h-4 w-4 accent-[var(--accent-primary)]"
          />
          <span>
            <strong className="text-[var(--text-primary)] block">
              Include Zero-Net Parts COGS / Inventory Asset Pair in Deposit .iif
            </strong>
            <span className="text-[var(--text-secondary)]">
              When unchecked, Parts COGS appears in the line memo only so your bank deposit total matches your statement penny-for-penny.
            </span>
          </span>
        </label>
      </form>
    </ModalSheet>
  );
}

export interface FlagOwnerModalProps {
  ro: CloseoutRoEntryDto | null;
  onClose: () => void;
  onSubmit: (roId: string, note: string) => Promise<void>;
}

export function FlagOwnerModal({ ro, onClose, onSubmit }: FlagOwnerModalProps) {
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!ro) return;
    setErrorMsg(null);
    setNote(ro.owner_flag_note ?? '');
  }, [ro]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!ro) return;
    if (!note.trim()) {
      setErrorMsg('Please describe what the owner needs to review.');
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    try {
      await onSubmit(ro.ro_id, note.trim());
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to flag RO for owner.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalSheet
      open={Boolean(ro)}
      onClose={onClose}
      title={ro ? `Flag RO #${ro.ro_number} for Owner Review` : 'Flag RO for Owner'}
      description="Escalate cash/tender discrepancies, unapproved discounts, or missing reseller certificates before closing the daily batch."
      size="sm"
      testId="z71-closeout-flag-modal"
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="z71-closeout-flag-form"
            variant="danger"
            loading={saving}
            leftIcon={<Flag className="h-4 w-4" aria-hidden="true" />}
            data-testid="closeout-flag-submit-btn"
          >
            Flag for Owner
          </Button>
        </div>
      }
    >
      <form
        id="z71-closeout-flag-form"
        onSubmit={(e) => void handleSubmit(e)}
        className="flex flex-col gap-3"
      >
        {errorMsg && (
          <div
            role="alert"
            className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold"
          >
            {errorMsg}
          </div>
        )}
        <Input
          label="What Needs Owner Review? (Required)"
          placeholder="e.g. Cash drawer $5.00 short vs invoice total"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          data-testid="closeout-flag-note-input"
          required
        />
      </form>
    </ModalSheet>
  );
}

export interface ResolveFlagModalProps {
  ro: CloseoutRoEntryDto | null;
  onClose: () => void;
  onSubmit: (roId: string, resolutionNote: string) => Promise<void>;
}

export function ResolveFlagModal({ ro, onClose, onSubmit }: ResolveFlagModalProps) {
  const [resolutionNote, setResolutionNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!ro) return;
    setErrorMsg(null);
    setResolutionNote(ro.owner_resolution_note ?? '');
  }, [ro]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!ro) return;
    setSaving(true);
    setErrorMsg(null);
    try {
      await onSubmit(ro.ro_id, resolutionNote.trim());
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to resolve RO flag.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalSheet
      open={Boolean(ro)}
      onClose={onClose}
      title={ro ? `Resolve Owner Flag · RO #${ro.ro_number}` : 'Resolve Flag'}
      description={ro?.owner_flag_note ? `Bookkeeper note: "${ro.owner_flag_note}"` : undefined}
      size="sm"
      testId="z71-closeout-resolve-modal"
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="z71-closeout-resolve-form"
            variant="pass"
            loading={saving}
            leftIcon={<CheckCircle2 className="h-4 w-4" aria-hidden="true" />}
            data-testid="closeout-resolve-submit-btn"
          >
            Mark Resolved
          </Button>
        </div>
      }
    >
      <form
        id="z71-closeout-resolve-form"
        onSubmit={(e) => void handleSubmit(e)}
        className="flex flex-col gap-3"
      >
        {errorMsg && (
          <div
            role="alert"
            className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold"
          >
            {errorMsg}
          </div>
        )}
        <Input
          label="Owner Resolution Note (Optional)"
          placeholder="e.g. Verified till over/short log, cleared"
          value={resolutionNote}
          onChange={(e) => setResolutionNote(e.target.value)}
          data-testid="closeout-resolve-note-input"
        />
      </form>
    </ModalSheet>
  );
}

export interface CloseDayModalProps {
  open: boolean;
  batchDate: string;
  flaggedCount: number;
  mismatchCount: number;
  existingNotes: string | null;
  onClose: () => void;
  onConfirm: (notes: string, acknowledgeFlags: boolean) => Promise<void>;
}

export function CloseDayModal({
  open,
  batchDate,
  flaggedCount,
  mismatchCount,
  existingNotes,
  onClose,
  onConfirm,
}: CloseDayModalProps) {
  const [notes, setNotes] = useState('');
  const [acknowledgeFlags, setAcknowledgeFlags] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setNotes(existingNotes ?? '');
    setAcknowledgeFlags(false);
  }, [open, existingNotes]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (flaggedCount > 0 && !acknowledgeFlags) {
      setErrorMsg('Resolve open owner flags first or check the acknowledgement box below.');
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    try {
      await onConfirm(notes.trim(), acknowledgeFlags);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to close daily batch.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title={`Close Daily Batch · ${batchDate}`}
      description="Locks daily bank deposit totals after visual RO audit and QuickBooks Desktop reconciliation."
      size="sm"
      testId="z71-closeout-close-day-modal"
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="z71-closeout-close-day-form"
            variant="primary"
            loading={saving}
            data-testid="closeout-confirm-close-day-btn"
          >
            Confirm Close Day
          </Button>
        </div>
      }
    >
      <form
        id="z71-closeout-close-day-form"
        onSubmit={(e) => void handleSubmit(e)}
        className="flex flex-col gap-3"
      >
        {errorMsg && (
          <div
            role="alert"
            className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold"
          >
            {errorMsg}
          </div>
        )}

        {(flaggedCount > 0 || mismatchCount > 0) && (
          <div className="rounded-lg border border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)] px-3 py-2 text-xs font-semibold">
            {flaggedCount > 0 && (
              <div>{flaggedCount} RO(s) are currently Flagged for Owner Review.</div>
            )}
            {mismatchCount > 0 && (
              <div>{mismatchCount} RO(s) have an Out-of-Balance payment mismatch.</div>
            )}
          </div>
        )}

        {flaggedCount > 0 && (
          <label className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 flex items-start gap-2 text-xs cursor-pointer">
            <input
              type="checkbox"
              checked={acknowledgeFlags}
              onChange={(e) => setAcknowledgeFlags(e.target.checked)}
              data-testid="closeout-acknowledge-flags-checkbox"
              className="mt-0.5 h-4 w-4 accent-[var(--accent-primary)]"
            />
            <span>
              <strong className="text-[var(--text-primary)] block">
                Acknowledge Open Flags &amp; Close Day Anyway
              </strong>
              <span className="text-[var(--text-secondary)]">
                Required when closing a day that still has unresolved owner flags.
              </span>
            </span>
          </label>
        )}

        <Input
          label="Bookkeeper Closeout Notes (Optional)"
          placeholder="e.g. CC batch #0412 settled cleanly; $5 cash short flagged for owner"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          data-testid="closeout-notes-input"
        />
      </form>
    </ModalSheet>
  );
}
