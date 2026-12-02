'use client';

import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Lock,
  Plus,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  JobOptionTier,
  LineItem,
  LineType,
  PartCondition,
} from '@openmechanic/contracts';
import { Badge, Button, Card, CurrencyInput, Input } from '@/components/ui';
import { formatCents, type CannedJobSummary } from '@/lib/api-client';
import {
  APPROVAL_STATUS_LABELS,
  JOB_TIER_LABELS,
  LINE_TYPE_LABELS,
  formatEnumDisplayLabel,
  parseCurrencyInputToCents,
} from '@/lib/display-labels';
import { getLineTypeBadge, type NormalizedRoDetail } from './ro-types';

type EditableCol = 'description' | 'qtyOrHours' | 'cost' | 'price' | 'tax';

const GRID_COLS: readonly EditableCol[] = [
  'description',
  'qtyOrHours',
  'cost',
  'price',
  'tax',
];

export interface RoLineItemGridProps {
  detail: NormalizedRoDetail;
  cannedJobs: CannedJobSummary[];
  cannedPickerOpen: boolean;
  onSetCannedPickerOpen: (open: boolean) => void;
  selectedJobId: string;
  onSelectJobId: (jobId: string) => void;
  busy: boolean;
  onCreateJob: (input: {
    title: string;
    option_tier: JobOptionTier;
  }) => Promise<void>;
  onApplyCannedJob: (cannedJobId: string, optionTier: JobOptionTier) => Promise<void>;
  onAddLineItem: (input: {
    job_id: string;
    line_type: LineType;
    part_condition: PartCondition;
    description: string;
    sku?: string | null;
    qty: number;
    billed_hours: number;
    unit_cost_cents: number;
    unit_price_cents?: number;
    core_price_cents?: number;
  }) => Promise<void>;
  onUpdateLineItem: (
    lineItem: LineItem,
    patch: Record<string, unknown>,
  ) => Promise<void>;
  onDeleteLineItem: (lineItem: LineItem) => Promise<void>;
}

function getOptionTierVariant(
  tier: JobOptionTier,
): 'neutral' | 'accent' | 'pass' | 'monitor' {
  switch (tier) {
    case 'GOOD':
      return 'neutral';
    case 'BETTER':
      return 'accent';
    case 'BEST':
      return 'pass';
    default:
      return 'neutral';
  }
}

/**
 * Keyboard-navigable RO Line-Item Grid (Z2-RO-GRID).
 * - Arrow keys navigate cells with a crisp 2px --focus-ring
 * - Enter enters inline edit mode (or commits & moves down one row)
 * - Tab advances horizontally across fields
 * - Esc cancels back to Navigation Mode
 * - `/` opens the Canned Job insertion combobox
 */
export function RoLineItemGrid({
  detail,
  cannedJobs,
  cannedPickerOpen,
  onSetCannedPickerOpen,
  selectedJobId,
  onSelectJobId,
  busy,
  onCreateJob,
  onApplyCannedJob,
  onAddLineItem,
  onUpdateLineItem,
  onDeleteLineItem,
}: RoLineItemGridProps) {
  const { jobs } = detail;

  // Ordered flat list of lines for keyboard grid traversal
  const orderedLines = useMemo(
    () => jobs.flatMap((j) => j.line_items),
    [jobs],
  );

  // Navigation Mode vs Edit Mode state
  const [navCell, setNavCell] = useState<{
    lineId: string;
    col: EditableCol;
  } | null>(null);
  const [editingCell, setEditingCell] = useState<{
    lineId: string;
    col: EditableCol;
  } | null>(null);
  const [editValue, setEditValue] = useState('');

  // Canned Job Combobox
  const [cannedQuery, setCannedQuery] = useState('');
  const [cannedOptionTier, setCannedOptionTier] =
    useState<JobOptionTier>('SINGLE');

  // Add Job form
  const [showAddJob, setShowAddJob] = useState(false);
  const [newJobTitle, setNewJobTitle] = useState('');
  const [newJobTier, setNewJobTier] = useState<JobOptionTier>('SINGLE');

  // Quick Add Line Item state (scoped per job)
  const [addTargetJobId, setAddTargetJobId] = useState<string | null>(null);
  const [newLineType, setNewLineType] = useState<LineType>('PART');
  const [newLineDesc, setNewLineDesc] = useState('');
  const [newLineSku, setNewLineSku] = useState('');
  const [newLineQtyOrHrs, setNewLineQtyOrHrs] = useState('1');
  const [newLineCostCents, setNewLineCostCents] = useState(0);
  const [newLinePrice, setNewLinePrice] = useState('');
  const [newLineCoreCents, setNewLineCoreCents] = useState(0);

  const filteredCannedJobs = useMemo(() => {
    const q = cannedQuery.trim().toLowerCase();
    if (!q) return cannedJobs;
    return cannedJobs.filter((cj) =>
      `${cj.code} ${cj.title} ${cj.category ?? ''}`.toLowerCase().includes(q),
    );
  }, [cannedJobs, cannedQuery]);

  function getCellDisplayValue(li: LineItem, col: EditableCol): string {
    const isLabor =
      li.line_type === 'REPAIR_LABOR' || li.line_type === 'DIAGNOSTIC_LABOR';
    switch (col) {
      case 'description':
        return li.description;
      case 'qtyOrHours':
        return isLabor ? li.billed_hours.toFixed(2) : String(li.qty);
      case 'cost':
        return (li.unit_cost_cents / 100).toFixed(2);
      case 'price':
        return (li.unit_price_cents / 100).toFixed(2);
      case 'tax':
        return li.is_taxable ? 'T' : '-';
    }
  }

  function startEditing(li: LineItem, col: EditableCol) {
    if (col === 'tax') {
      void onUpdateLineItem(li, { is_taxable: !li.is_taxable });
      return;
    }
    setNavCell({ lineId: li.id, col });
    setEditingCell({ lineId: li.id, col });
    setEditValue(getCellDisplayValue(li, col));
  }

  async function commitEdit(li: LineItem, col: EditableCol, move: 'down' | 'right' | 'none') {
    setEditingCell(null);
    const isLabor =
      li.line_type === 'REPAIR_LABOR' || li.line_type === 'DIAGNOSTIC_LABOR';

    const patch: Record<string, unknown> = {};
    if (col === 'description') {
      const trimmed = editValue.trim();
      if (trimmed && trimmed !== li.description) {
        patch.description = trimmed;
      }
    } else if (col === 'qtyOrHours') {
      const num = Number.parseFloat(editValue);
      if (Number.isFinite(num) && num >= 0) {
        if (isLabor) {
          if (num !== li.billed_hours) patch.billed_hours = num;
        } else if (num !== li.qty) {
          patch.qty = num;
        }
      }
    } else if (col === 'cost') {
      const parsed = parseCurrencyInputToCents(editValue);
      const cents = parsed !== null ? Number(parsed) : Number.NaN;
      if (Number.isFinite(cents) && cents >= 0 && cents !== li.unit_cost_cents) {
        patch.unit_cost_cents = cents;
      }
    } else if (col === 'price') {
      const parsed = parseCurrencyInputToCents(editValue);
      const cents = parsed !== null ? Number(parsed) : Number.NaN;
      if (Number.isFinite(cents) && cents >= 0 && cents !== li.unit_price_cents) {
        patch.unit_price_cents = cents;
      }
    }

    if (Object.keys(patch).length > 0) {
      await onUpdateLineItem(li, patch);
    }

    // Move focus cell after commit
    const rowIdx = orderedLines.findIndex((r) => r.id === li.id);
    const colIdx = GRID_COLS.indexOf(col);
    if (move === 'down' && rowIdx >= 0 && rowIdx + 1 < orderedLines.length) {
      setNavCell({ lineId: orderedLines[rowIdx + 1]!.id, col });
    } else if (move === 'right') {
      if (colIdx + 1 < GRID_COLS.length) {
        setNavCell({ lineId: li.id, col: GRID_COLS[colIdx + 1]! });
      } else if (rowIdx + 1 < orderedLines.length) {
        setNavCell({ lineId: orderedLines[rowIdx + 1]!.id, col: GRID_COLS[0]! });
      }
    }
  }

  function handleGridKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (editingCell) return;
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) {
      return;
    }
    if (orderedLines.length === 0) return;

    const currentLineId = navCell?.lineId ?? orderedLines[0]!.id;
    const currentCol = navCell?.col ?? 'description';
    const rowIdx = Math.max(
      0,
      orderedLines.findIndex((l) => l.id === currentLineId),
    );
    const colIdx = Math.max(0, GRID_COLS.indexOf(currentCol));

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = orderedLines[Math.min(orderedLines.length - 1, rowIdx + 1)]!;
      setNavCell({ lineId: next.id, col: currentCol });
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prev = orderedLines[Math.max(0, rowIdx - 1)]!;
      setNavCell({ lineId: prev.id, col: currentCol });
      return;
    }
    if (e.key === 'ArrowRight' || e.key === 'Tab') {
      if (e.key === 'ArrowRight' || !e.shiftKey) {
        e.preventDefault();
        if (colIdx + 1 < GRID_COLS.length) {
          setNavCell({ lineId: currentLineId, col: GRID_COLS[colIdx + 1]! });
        } else if (rowIdx + 1 < orderedLines.length) {
          setNavCell({
            lineId: orderedLines[rowIdx + 1]!.id,
            col: GRID_COLS[0]!,
          });
        }
      }
      return;
    }
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (colIdx > 0) {
        setNavCell({ lineId: currentLineId, col: GRID_COLS[colIdx - 1]! });
      }
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const target = orderedLines[rowIdx];
      if (target) startEditing(target, currentCol);
    }
  }

  async function handleQuickAddLine(jobId: string, e: React.FormEvent) {
    e.preventDefault();
    if (!newLineDesc.trim()) return;
    const isLabor =
      newLineType === 'REPAIR_LABOR' || newLineType === 'DIAGNOSTIC_LABOR';
    const numQtyOrHrs = Number.parseFloat(newLineQtyOrHrs) || 1;
    const costCents = Math.max(0, newLineCostCents);
    const parsedPrice =
      newLinePrice.trim() !== ''
        ? parseCurrencyInputToCents(newLinePrice)
        : null;
    const priceCents =
      parsedPrice !== null ? Number(parsedPrice) : undefined;
    const coreCents = Math.max(0, newLineCoreCents);

    await onAddLineItem({
      job_id: jobId,
      line_type: newLineType,
      part_condition: newLineType === 'PART' ? 'OEM' : 'NONE',
      description: newLineDesc.trim(),
      sku: newLineSku.trim() || null,
      qty: isLabor ? 1 : numQtyOrHrs,
      billed_hours: isLabor ? numQtyOrHrs : 0,
      unit_cost_cents: costCents,
      unit_price_cents: priceCents,
      core_price_cents: coreCents,
    });

    setNewLineDesc('');
    setNewLineSku('');
    setNewLineQtyOrHrs('1');
    setNewLineCostCents(0);
    setNewLinePrice('');
    setNewLineCoreCents(0);
    setAddTargetJobId(null);
  }

  return (
    <div
      data-testid="z2-ro-grid"
      tabIndex={0}
      onKeyDown={handleGridKeyDown}
      className="flex flex-col gap-3 min-w-0 w-full max-w-full outline-none focus-visible:outline-none"
    >
      {/* Top Grid Controls & `/` Canned Job Combobox */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant={cannedPickerOpen ? 'primary' : 'secondary'}
            size="compact"
            onClick={() => onSetCannedPickerOpen(!cannedPickerOpen)}
            leftIcon={<Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
            data-testid="open-canned-job-picker"
          >
            [/] Insert Canned Job
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="compact"
            onClick={() => setShowAddJob((prev) => !prev)}
            leftIcon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
            data-testid="add-job-toggle"
          >
            Add Blank Job
          </Button>
        </div>
        <span className="text-xs text-[var(--text-muted)]">
          Nav Mode: ↑↓←→ move · [Enter] edit · [Tab] next · [/] canned job
        </span>
      </div>

      {/* Inline Canned Job Insertion Combobox (`/`) */}
      {cannedPickerOpen && (
        <Card
          density="compact"
          padding="sm"
          className="min-w-0 w-full max-w-full border-2 border-[var(--focus-ring)] bg-[var(--bg-surface)]"
          data-testid="canned-job-combobox"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <div className="flex-1 min-w-0 basis-[200px]">
              <Input
                autoFocus
                value={cannedQuery}
                onChange={(e) => setCannedQuery(e.target.value)}
                placeholder="Type canned job name or code (e.g. Front Brake, Oil, Diag)..."
                leftAdornment={<Search className="h-4 w-4" aria-hidden="true" />}
                data-testid="canned-job-search-input"
              />
            </div>
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              <span className="text-xs font-semibold text-[var(--text-secondary)]">
                Option Tier:
              </span>
              {(['SINGLE', 'GOOD', 'BETTER', 'BEST'] as const).map((tier) => (
                <button
                  key={tier}
                  type="button"
                  onClick={() => setCannedOptionTier(tier)}
                  className={[
                    'px-2 py-1 rounded text-xs font-bold border cursor-pointer',
                    cannedOptionTier === tier
                      ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)] border-[var(--accent-solid)]'
                      : 'bg-[var(--bg-canvas)] text-[var(--text-secondary)] border-[var(--border-subtle)]',
                  ].join(' ')}
                >
                  {formatEnumDisplayLabel(JOB_TIER_LABELS, tier)}
                </button>
              ))}
            </div>
          </div>

          <div className="max-h-48 overflow-y-auto flex flex-col gap-1">
            {filteredCannedJobs.length === 0 ? (
              <div className="py-3 text-center text-xs text-[var(--text-muted)]">
                No canned jobs match &ldquo;{cannedQuery}&rdquo;.
              </div>
            ) : (
              filteredCannedJobs.map((cj) => (
                <button
                  key={cj.id}
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    await onApplyCannedJob(cj.id, cannedOptionTier);
                    onSetCannedPickerOpen(false);
                    setCannedQuery('');
                  }}
                  data-testid={`canned-job-option-${cj.code}`}
                  className="w-full text-left px-3 py-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--accent-primary)] hover:bg-[var(--bg-surface-alt)] flex items-center justify-between gap-2 cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-[var(--text-primary)] flex items-center gap-2">
                      <Badge variant="outline" mono size="sm">
                        {cj.code}
                      </Badge>
                      <span className="truncate">{cj.title}</span>
                    </div>
                    {cj.customer_description && (
                      <div className="text-xs text-[var(--text-muted)] truncate mt-0.5">
                        {cj.customer_description}
                      </div>
                    )}
                  </div>
                  <Badge variant="pass" size="sm">
                    <span className="tabular-nums">{cj.default_hours.toFixed(1)}h</span>
                  </Badge>
                </button>
              ))
            )}
          </div>
        </Card>
      )}

      {/* Add Blank Job Inline Form */}
      {showAddJob && (
        <Card density="compact" padding="sm" className="min-w-0 w-full max-w-full">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!newJobTitle.trim()) return;
              await onCreateJob({
                title: newJobTitle.trim(),
                option_tier: newJobTier,
              });
              setNewJobTitle('');
              setShowAddJob(false);
            }}
            className="flex flex-wrap items-end gap-2"
          >
            <div className="flex-1 min-w-0 basis-[200px]">
              <Input
                label="New Job Title"
                value={newJobTitle}
                onChange={(e) => setNewJobTitle(e.target.value)}
                placeholder="e.g. Rear Brake Pads & Rotors"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">Option Tier</label>
              <select
                value={newJobTier}
                onChange={(e) => setNewJobTier(e.target.value as JobOptionTier)}
                className="min-h-[40px] px-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-sm"
              >
                <option value="SINGLE">{JOB_TIER_LABELS.SINGLE}</option>
                <option value="GOOD">{JOB_TIER_LABELS.GOOD}</option>
                <option value="BETTER">{JOB_TIER_LABELS.BETTER}</option>
                <option value="BEST">{JOB_TIER_LABELS.BEST}</option>
              </select>
            </div>
            <Button type="submit" variant="primary" size="md" loading={busy}>
              Create Job
            </Button>
          </form>
        </Card>
      )}

      {/* Job Groups + Line-Item Grid */}
      {jobs.length === 0 ? (
        <Card density="compact" padding="lg" className="text-center">
          <p className="text-sm font-semibold text-[var(--text-secondary)]">
            No jobs on this Repair Order yet. Press{' '}
            <span className="mono-code">[/]</span> to insert a Canned Job or add a
            blank job.
          </p>
        </Card>
      ) : (
        jobs.map((job) => {
          const isSelectedJob = selectedJobId === job.id;
          const jobTotalCents = job.line_items.reduce(
            (sum, li) => sum + li.line_subtotal_cents + li.core_price_cents * li.qty,
            0,
          );

          return (
            <Card
              key={job.id}
              density="compact"
              padding="none"
              className={[
                'relative min-w-0 w-full max-w-full overflow-hidden',
                isSelectedJob
                  ? 'border-[var(--accent-primary)]'
                  : 'border-[var(--border-subtle)]',
              ].join(' ')}
            >
              {/* Job Header */}
              <div
                onClick={() => onSelectJobId(job.id)}
                className="px-3 py-2 bg-[var(--bg-surface-alt)] border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2 cursor-pointer"
              >
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <span className="text-sm font-bold text-[var(--text-primary)] truncate">
                    {job.title}
                  </span>
                  {job.option_tier !== 'SINGLE' && (
                    <Badge
                      variant={getOptionTierVariant(job.option_tier)}
                      solid
                      size="sm"
                    >
                      {formatEnumDisplayLabel(JOB_TIER_LABELS, job.option_tier)}
                    </Badge>
                  )}
                  <Badge
                    variant={
                      job.approval_status === 'AUTHORIZED'
                        ? 'pass'
                        : job.approval_status === 'DECLINED'
                          ? 'urgent'
                          : 'monitor'
                    }
                    size="sm"
                  >
                    {formatEnumDisplayLabel(APPROVAL_STATUS_LABELS, job.approval_status)}
                  </Badge>
                  {isSelectedJob && (
                    <Badge variant="accent" size="sm">
                      Target Job
                    </Badge>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <span className="tabular-nums text-xs font-bold text-[var(--text-primary)]">
                    {formatCents(jobTotalCents)}
                  </span>
                  <Button
                    type="button"
                    variant="secondary"
                    size="compact"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectJobId(job.id);
                      setAddTargetJobId((prev) => (prev === job.id ? null : job.id));
                    }}
                    leftIcon={<Plus className="h-3 w-3" aria-hidden="true" />}
                    data-testid={`add-line-btn-${job.id}`}
                  >
                    Add Line
                  </Button>
                </div>
              </div>

              {/* Line Items Table */}
              <div className="relative w-full max-w-full min-w-0 overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs text-[var(--text-muted)] uppercase">
                      <th className="py-1.5 px-2.5 w-[86px]">Type</th>
                      <th className="py-1.5 px-2.5">Description</th>
                      <th className="py-1.5 px-2 text-right w-[74px]">Qty/Hrs</th>
                      <th className="py-1.5 px-2 text-right w-[82px]">Cost</th>
                      <th className="py-1.5 px-2 text-right w-[86px]">Price</th>
                      <th className="py-1.5 px-2 text-center w-[42px]">Tax</th>
                      <th className="py-1.5 px-2.5 text-right w-[92px]">Total</th>
                      <th className="relative py-1.5 px-2 w-[40px]">
                        <span className="sr-only">Remove</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {job.line_items.length === 0 ? (
                      <tr>
                        <td
                          colSpan={8}
                          className="py-3 px-3 text-center text-xs text-[var(--text-muted)]"
                        >
                          No line items in this job. Click &ldquo;Add Line&rdquo; or use
                          Parts Lookup on the right pane.
                        </td>
                      </tr>
                    ) : (
                      job.line_items.map((li) => {
                        const typeBadge = getLineTypeBadge(li.line_type);
                        const isLabor =
                          li.line_type === 'REPAIR_LABOR' ||
                          li.line_type === 'DIAGNOSTIC_LABOR';
                        const lowMargin =
                          li.line_type === 'PART' &&
                          li.unit_cost_cents > 0 &&
                          li.unit_price_cents < li.unit_cost_cents;

                        const cellClass = (col: EditableCol) => {
                          const focused =
                            navCell?.lineId === li.id && navCell?.col === col;
                          return [
                            'py-1 px-2 transition-shadow cursor-pointer',
                            focused
                              ? 'ring-2 ring-inset ring-[var(--focus-ring)] bg-[var(--bg-surface-alt)]'
                              : '',
                          ].join(' ');
                        };

                        return (
                          <tr
                            key={li.id}
                            data-testid={`ro-line-row-${li.id}`}
                            className="border-b border-[var(--border-subtle)] hover:bg-[var(--bg-surface)] h-[36px]"
                          >
                            {/* Type Badges */}
                            <td className="py-1 px-2.5 whitespace-nowrap">
                              <div className="flex items-center gap-1">
                                <Badge variant={typeBadge.variant} size="sm">
                                  {typeBadge.label}
                                </Badge>
                                {li.core_price_cents > 0 && (
                                  <Badge variant="monitor" size="sm">
                                    CORE
                                  </Badge>
                                )}
                                {li.is_locked_by_auth && (
                                  <Lock
                                    className="h-3 w-3 text-[var(--pass-fg)]"
                                    aria-label="Authorized lock"
                                  />
                                )}
                              </div>
                            </td>

                            {/* Description Cell */}
                            <td
                              className={cellClass('description')}
                              onClick={() => setNavCell({ lineId: li.id, col: 'description' })}
                              onDoubleClick={() => startEditing(li, 'description')}
                            >
                              {editingCell?.lineId === li.id &&
                              editingCell.col === 'description' ? (
                                <input
                                  autoFocus
                                  value={editValue}
                                  onChange={(e) => setEditValue(e.target.value)}
                                  onBlur={() => void commitEdit(li, 'description', 'none')}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      void commitEdit(li, 'description', 'down');
                                    } else if (e.key === 'Tab') {
                                      e.preventDefault();
                                      void commitEdit(li, 'description', 'right');
                                    } else if (e.key === 'Escape') {
                                      setEditingCell(null);
                                    }
                                  }}
                                  className="w-full px-1.5 py-0.5 rounded border border-[var(--focus-ring)] bg-[var(--bg-canvas)] text-xs"
                                />
                              ) : (
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="font-medium text-[var(--text-primary)] truncate">
                                    {li.description}
                                  </span>
                                  {li.sku && (
                                    <span className="mono-code text-xs text-[var(--text-muted)] shrink-0">
                                      {li.sku}
                                    </span>
                                  )}
                                  {li.matrix_tier_label && (
                                    <Badge variant="neutral" size="sm">
                                      {li.matrix_tier_label}
                                    </Badge>
                                  )}
                                </div>
                              )}
                            </td>

                            {/* Qty / Hours Cell */}
                            <td
                              className={`text-right tabular-nums ${cellClass('qtyOrHours')}`}
                              onClick={() => setNavCell({ lineId: li.id, col: 'qtyOrHours' })}
                              onDoubleClick={() => startEditing(li, 'qtyOrHours')}
                            >
                              {editingCell?.lineId === li.id &&
                              editingCell.col === 'qtyOrHours' ? (
                                <input
                                  autoFocus
                                  type="number"
                                  step={isLabor ? '0.1' : '1'}
                                  value={editValue}
                                  onChange={(e) => setEditValue(e.target.value)}
                                  onBlur={() => void commitEdit(li, 'qtyOrHours', 'none')}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      void commitEdit(li, 'qtyOrHours', 'down');
                                    } else if (e.key === 'Tab') {
                                      e.preventDefault();
                                      void commitEdit(li, 'qtyOrHours', 'right');
                                    } else if (e.key === 'Escape') {
                                      setEditingCell(null);
                                    }
                                  }}
                                  className="w-16 text-right px-1 py-0.5 rounded border border-[var(--focus-ring)] bg-[var(--bg-canvas)] text-xs tabular-nums"
                                />
                              ) : (
                                <span>
                                  {isLabor
                                    ? `${li.billed_hours.toFixed(2)}h`
                                    : li.qty}
                                </span>
                              )}
                            </td>

                            {/* Cost Cell */}
                            <td
                              className={`text-right tabular-nums text-[var(--text-secondary)] ${cellClass('cost')}`}
                              onClick={() => setNavCell({ lineId: li.id, col: 'cost' })}
                              onDoubleClick={() => startEditing(li, 'cost')}
                            >
                              {editingCell?.lineId === li.id &&
                              editingCell.col === 'cost' ? (
                                <input
                                  autoFocus
                                  type="text"
                                  inputMode="decimal"
                                  value={editValue}
                                  onFocus={(e) => e.currentTarget.select()}
                                  onChange={(e) => setEditValue(e.target.value)}
                                  onBlur={() => void commitEdit(li, 'cost', 'none')}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      void commitEdit(li, 'cost', 'down');
                                    } else if (e.key === 'Tab') {
                                      e.preventDefault();
                                      void commitEdit(li, 'cost', 'right');
                                    } else if (e.key === 'Escape') {
                                      setEditingCell(null);
                                    }
                                  }}
                                  className="w-20 text-right px-1 py-0.5 rounded border border-[var(--focus-ring)] bg-[var(--bg-canvas)] text-xs tabular-nums"
                                />
                              ) : (
                                formatCents(li.unit_cost_cents)
                              )}
                            </td>

                            {/* Price Cell */}
                            <td
                              className={`text-right tabular-nums font-semibold ${cellClass('price')}`}
                              onClick={() => setNavCell({ lineId: li.id, col: 'price' })}
                              onDoubleClick={() => startEditing(li, 'price')}
                            >
                              {editingCell?.lineId === li.id &&
                              editingCell.col === 'price' ? (
                                <input
                                  autoFocus
                                  type="text"
                                  inputMode="decimal"
                                  value={editValue}
                                  onFocus={(e) => e.currentTarget.select()}
                                  onChange={(e) => setEditValue(e.target.value)}
                                  onBlur={() => void commitEdit(li, 'price', 'none')}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      void commitEdit(li, 'price', 'down');
                                    } else if (e.key === 'Tab') {
                                      e.preventDefault();
                                      void commitEdit(li, 'price', 'right');
                                    } else if (e.key === 'Escape') {
                                      setEditingCell(null);
                                    }
                                  }}
                                  className="w-20 text-right px-1 py-0.5 rounded border border-[var(--focus-ring)] bg-[var(--bg-canvas)] text-xs tabular-nums"
                                />
                              ) : (
                                <span className="inline-flex items-center gap-1 justify-end">
                                  {lowMargin && (
                                    <AlertTriangle
                                      className="h-3 w-3 text-[var(--urgent-fg)]"
                                      aria-label="Below cost margin warning"
                                    />
                                  )}
                                  <span>{formatCents(li.unit_price_cents)}</span>
                                </span>
                              )}
                            </td>

                            {/* Taxability T / - Badge */}
                            <td
                              className={`text-center ${cellClass('tax')}`}
                              onClick={() => startEditing(li, 'tax')}
                              title="Click to toggle taxability"
                            >
                              <Badge
                                variant={li.is_taxable ? 'accent' : 'outline'}
                                mono
                                size="sm"
                              >
                                {li.is_taxable ? 'T' : '-'}
                              </Badge>
                            </td>

                            {/* Line Subtotal */}
                            <td className="py-1 px-2.5 text-right tabular-nums font-bold text-[var(--text-primary)] whitespace-nowrap">
                              {formatCents(li.line_subtotal_cents)}
                              {li.core_price_cents > 0 && (
                                <div className="text-xs font-medium text-[var(--monitor-fg)]">
                                  +{formatCents(li.core_price_cents * li.qty)} core
                                </div>
                              )}
                            </td>

                            {/* Delete Action */}
                            <td className="py-1 px-2 text-right">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void onDeleteLineItem(li)}
                                aria-label={`Delete ${li.description}`}
                                className="min-h-[28px] min-w-[28px] inline-flex items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--urgent-fg)] hover:bg-[var(--urgent-bg)] cursor-pointer disabled:opacity-40"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              {/* Quick Add Line-Item Row */}
              {addTargetJobId === job.id && (
                <form
                  onSubmit={(e) => void handleQuickAddLine(job.id, e)}
                  className="p-2.5 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] grid grid-cols-2 sm:grid-cols-12 gap-2 items-end"
                >
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold mb-0.5">
                      Type
                    </label>
                    <select
                      value={newLineType}
                      onChange={(e) => setNewLineType(e.target.value as LineType)}
                      className="w-full min-h-[40px] px-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-xs"
                    >
                      <option value="PART">{LINE_TYPE_LABELS.PART}</option>
                      <option value="REPAIR_LABOR">{LINE_TYPE_LABELS.REPAIR_LABOR}</option>
                      <option value="DIAGNOSTIC_LABOR">{LINE_TYPE_LABELS.DIAGNOSTIC_LABOR}</option>
                      <option value="SUBLET">{LINE_TYPE_LABELS.SUBLET}</option>
                      <option value="SHOP_SUPPLY">{LINE_TYPE_LABELS.SHOP_SUPPLY}</option>
                      <option value="HAZMAT_FEE">{LINE_TYPE_LABELS.HAZMAT_FEE}</option>
                      <option value="CORE_DEPOSIT">{LINE_TYPE_LABELS.CORE_DEPOSIT}</option>
                    </select>
                  </div>
                  <div className="col-span-2 sm:col-span-4">
                    <label className="block text-xs font-semibold mb-0.5">
                      Description
                    </label>
                    <input
                      required
                      value={newLineDesc}
                      onChange={(e) => setNewLineDesc(e.target.value)}
                      placeholder="e.g. Reman Brake Caliper"
                      className="w-full min-h-[40px] px-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-xs"
                    />
                  </div>
                  <div className="sm:col-span-1">
                    <label className="block text-xs font-semibold mb-0.5">
                      {newLineType.includes('LABOR') ? 'Hrs' : 'Qty'}
                    </label>
                    <input
                      type="number"
                      step={newLineType.includes('LABOR') ? '0.1' : '1'}
                      min="0"
                      value={newLineQtyOrHrs}
                      onChange={(e) => setNewLineQtyOrHrs(e.target.value)}
                      className="w-full min-h-[40px] px-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-xs tabular-nums"
                    />
                  </div>
                  <div className="sm:col-span-1">
                    <CurrencyInput
                      label="Cost $"
                      valueCents={newLineCostCents}
                      onChangeCents={setNewLineCostCents}
                      data-testid="ro-quick-add-cost"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold mb-0.5">
                      Price $ (blank = auto)
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={newLinePrice}
                      onFocus={(e) => e.currentTarget.select()}
                      onChange={(e) => setNewLinePrice(e.target.value)}
                      placeholder="Auto"
                      data-testid="ro-quick-add-price"
                      className="w-full min-h-[40px] px-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-xs tabular-nums"
                    />
                  </div>
                  <div className="sm:col-span-1">
                    <CurrencyInput
                      label="Core $"
                      valueCents={newLineCoreCents}
                      onChangeCents={setNewLineCoreCents}
                      data-testid="ro-quick-add-core"
                    />
                  </div>
                  <div className="sm:col-span-1 flex justify-end">
                    <Button type="submit" variant="primary" size="compact" loading={busy}>
                      Add
                    </Button>
                  </div>
                </form>
              )}
            </Card>
          );
        })
      )}
    </div>
  );
}
