'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BarChart3,
  BellRing,
  CalendarClock,
  Command,
  FileDown,
  FilePlus2,
  LayoutGrid,
  Package,
  Printer,
  Search,
  Send,
  Settings,
  ShieldCheck,
  Sparkles,
  SunMoon,
  Tag,
  Upload,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import { Badge } from '@/components/ui';
import type { NormalizedDispatchCard } from './ro-types';

export interface CommandActionItem {
  id: string;
  group: 'Scoped RO' | 'Navigation' | 'Quick Jump (RO)' | 'Exports & Tools';
  title: string;
  subtitle?: string;
  shortcut?: string;
  icon: React.ReactNode;
  onSelect: () => void;
}

export interface ScopedRoCommandContext {
  roId: string;
  roNumber: number;
  vehicleLabel: string;
  onInsertCannedJob: () => void;
  onOpenPartsLookup: () => void;
  onOpenRepairInfo: () => void;
  onOpenDviEvidence: () => void;
  onSendApproval: () => void;
  onOpenFinalize: () => void;
  onPrintRo?: () => void;
}

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  shortcutLabel: string;
  intakeLabel: string;
  dispatchLabel: string;
  roContext?: ScopedRoCommandContext | null;
  recentRos?: NormalizedDispatchCard[];
  onNavigate: (href: string) => void;
  onToggleTheme: () => void;
  onDownloadExport: (kind: 'csv' | 'iif' | 'backup') => void;
}

export function CommandPalette({
  open,
  onClose,
  shortcutLabel,
  intakeLabel,
  dispatchLabel,
  roContext,
  recentRos = [],
  onNavigate,
  onToggleTheme,
  onDownloadExport,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setSelectedIndex(0);
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [open]);

  const actions = useMemo<CommandActionItem[]>(() => {
    const items: CommandActionItem[] = [];

    if (roContext) {
      items.push(
        {
          id: 'ro-canned-job',
          group: 'Scoped RO',
          title: `Insert Canned Job into RO #${roContext.roNumber}`,
          subtitle: roContext.vehicleLabel,
          shortcut: '/',
          icon: <Sparkles className="h-4 w-4 text-[var(--accent-primary)]" />,
          onSelect: () => {
            onClose();
            roContext.onInsertCannedJob();
          },
        },
        {
          id: 'ro-parts',
          group: 'Scoped RO',
          title: 'Launch Parts Lookup & Stock Check',
          subtitle: `RO #${roContext.roNumber} right split-pane`,
          icon: <Package className="h-4 w-4 text-[var(--accent-primary)]" />,
          onSelect: () => {
            onClose();
            roContext.onOpenPartsLookup();
          },
        },
        {
          id: 'ro-repair-info',
          group: 'Scoped RO',
          title: 'Open Repair Info (Recalls / ALLDATA / ProDemand)',
          subtitle: roContext.vehicleLabel,
          icon: <Wrench className="h-4 w-4 text-[var(--accent-primary)]" />,
          onSelect: () => {
            onClose();
            roContext.onOpenRepairInfo();
          },
        },
        {
          id: 'ro-dvi',
          group: 'Scoped RO',
          title: 'View Bay DVI Evidence & Photos',
          subtitle: `RO #${roContext.roNumber}`,
          icon: <ShieldCheck className="h-4 w-4 text-[var(--pass-fg)]" />,
          onSelect: () => {
            onClose();
            roContext.onOpenDviEvidence();
          },
        },
        {
          id: 'ro-send-approval',
          group: 'Scoped RO',
          title: 'Send Customer Approval Link (BAR Lock)',
          subtitle: 'Generate /approve/:token magic link & SMS',
          icon: <Send className="h-4 w-4 text-[var(--monitor-fg)]" />,
          onSelect: () => {
            onClose();
            roContext.onSendApproval();
          },
        },
        {
          id: 'ro-finalize',
          group: 'Scoped RO',
          title: 'Finalize Invoice & Split-Tender Payment',
          subtitle: `Close out RO #${roContext.roNumber}`,
          icon: <FileDown className="h-4 w-4 text-[var(--pass-fg)]" />,
          onSelect: () => {
            onClose();
            roContext.onOpenFinalize();
          },
        },
        {
          id: 'ro-print',
          group: 'Scoped RO',
          title: `Print BAR Estimate / Invoice · RO #${roContext.roNumber}`,
          subtitle: 'Statutory print & PDF view (redacts internal cost/GP%)',
          icon: <Printer className="h-4 w-4 text-[var(--text-primary)]" />,
          onSelect: () => {
            onClose();
            if (roContext.onPrintRo) {
              roContext.onPrintRo();
            } else {
              onNavigate(`/counter/ro/${roContext.roId}/print`);
            }
          },
        },
        {
          id: 'ro-sticker',
          group: 'Scoped RO',
          title: `Print 2×1 Oil Service Sticker · RO #${roContext.roNumber}`,
          subtitle: 'Direct thermal next-service reminder label',
          icon: <Tag className="h-4 w-4 text-[var(--accent-primary)]" />,
          onSelect: () => {
            onClose();
            onNavigate(`/counter/ro/${roContext.roId}/stickers`);
          },
        },
      );
    }

    items.push(
      {
        id: 'nav-intake',
        group: 'Navigation',
        title: 'New 30-Second Vehicle Intake',
        subtitle: 'VIN decode, NHTSA recalls & customer intake',
        shortcut: intakeLabel,
        icon: <FilePlus2 className="h-4 w-4 text-[var(--accent-primary)]" />,
        onSelect: () => {
          onClose();
          onNavigate('/counter/intake');
        },
      },
      {
        id: 'nav-dispatch',
        group: 'Navigation',
        title: 'Dispatch & Bay Board',
        subtitle: 'Kanban lanes, waiters & bay assignments',
        shortcut: 'D',
        icon: <LayoutGrid className="h-4 w-4 text-[var(--accent-primary)]" />,
        onSelect: () => {
          onClose();
          onNavigate('/counter');
        },
      },
      {
        id: 'nav-schedule',
        group: 'Navigation',
        title: 'Schedule & 2-Way Comms Inbox',
        subtitle: 'Bay capacity, appointments, check-in & advisor SMS',
        shortcut: dispatchLabel,
        icon: <CalendarClock className="h-4 w-4 text-[var(--accent-primary)]" />,
        onSelect: () => {
          onClose();
          onNavigate('/counter/schedule');
        },
      },
      {
        id: 'nav-followups',
        group: 'Navigation',
        title: 'Retention & Declined-Work Follow-Ups',
        subtitle: 'Declined jobs, overdue oil service, SMS outreach & booking',
        icon: <BellRing className="h-4 w-4 text-[var(--accent-primary)]" />,
        onSelect: () => {
          onClose();
          onNavigate('/counter/followups');
        },
      },
      {
        id: 'nav-customers',
        group: 'Navigation',
        title: 'CRM & Fleet Timeline',
        subtitle: 'Customers, vehicle labor overrides & declined re-quotes',
        icon: <Users className="h-4 w-4 text-[var(--accent-primary)]" />,
        onSelect: () => {
          onClose();
          onNavigate('/counter/customers');
        },
      },
      {
        id: 'nav-reports',
        group: 'Navigation',
        title: 'Owner Reports, Payroll & Unpaid Balances',
        subtitle: 'Average repair order, profit margins, payroll & overdue accounts',
        icon: <BarChart3 className="h-4 w-4 text-[var(--accent-primary)]" />,
        onSelect: () => {
          onClose();
          onNavigate('/counter/reports');
        },
      },
      {
        id: 'nav-parts',
        group: 'Navigation',
        title: 'Parts Procurement & Core Returns Hub',
        subtitle: 'To Order, Open POs, Receiving & Core Ledger',
        shortcut: 'P',
        icon: <Package className="h-4 w-4 text-[var(--accent-primary)]" />,
        onSelect: () => {
          onClose();
          onNavigate('/counter/parts');
        },
      },
      {
        id: 'nav-import',
        group: 'Navigation',
        title: 'Import Legacy Data (CSV / SMS Migration)',
        subtitle: 'Dry-run, commit & legacy RO archive search',
        icon: <Upload className="h-4 w-4 text-[var(--accent-primary)]" />,
        onSelect: () => {
          onClose();
          onNavigate('/counter/import');
        },
      },
      {
        id: 'nav-settings',
        group: 'Navigation',
        title: 'Shop Settings & BAR Disclosures',
        subtitle: 'Profile, Tax & Matrices, Canned Jobs, Adapters',
        icon: <Settings className="h-4 w-4 text-[var(--accent-primary)]" />,
        onSelect: () => {
          onClose();
          onNavigate('/counter/settings');
        },
      },
    );

    for (const ro of recentRos.slice(0, 12)) {
      items.push({
        id: `jump-${ro.id}`,
        group: 'Quick Jump (RO)',
        title: `RO #${ro.ro_number} · ${ro.vehicle_label}`,
        subtitle: `${ro.customer_name}${ro.license_plate ? ` · ${ro.license_plate}` : ''}${ro.vin ? ` · ${ro.vin.slice(-6)}` : ''}`,
        icon: <ArrowRight className="h-4 w-4 text-[var(--text-muted)]" />,
        onSelect: () => {
          onClose();
          onNavigate(`/counter/ro/${ro.id}`);
        },
      });
    }

    items.push(
      {
        id: 'tool-theme',
        group: 'Exports & Tools',
        title: 'Toggle Daylight / Under-Lift Theme',
        subtitle: 'Switch high-contrast light & dark mode',
        icon: <SunMoon className="h-4 w-4 text-[var(--monitor-fg)]" />,
        onSelect: () => {
          onToggleTheme();
          onClose();
        },
      },
      {
        id: 'export-csv',
        group: 'Exports & Tools',
        title: 'Export Accounting Ledger (CSV)',
        subtitle: 'Zero-paywall free export',
        icon: <FileDown className="h-4 w-4 text-[var(--text-secondary)]" />,
        onSelect: () => {
          onClose();
          onDownloadExport('csv');
        },
      },
      {
        id: 'export-iif',
        group: 'Exports & Tools',
        title: 'Export QuickBooks Desktop (IIF)',
        subtitle: 'Free IIF accounting journal export',
        icon: <FileDown className="h-4 w-4 text-[var(--text-secondary)]" />,
        onSelect: () => {
          onClose();
          onDownloadExport('iif');
        },
      },
      {
        id: 'export-backup',
        group: 'Exports & Tools',
        title: 'Download Full Shop JSON Backup',
        subtitle: 'Complete relational shop data export',
        icon: <FileDown className="h-4 w-4 text-[var(--text-secondary)]" />,
        onSelect: () => {
          onClose();
          onDownloadExport('backup');
        },
      },
    );

    return items;
  }, [
    roContext,
    recentRos,
    intakeLabel,
    dispatchLabel,
    onClose,
    onNavigate,
    onToggleTheme,
    onDownloadExport,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter((item) => {
      const hay = `${item.group} ${item.title} ${item.subtitle ?? ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [actions, query]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  if (!open) return null;

  const activeIndex = Math.min(selectedIndex, Math.max(0, filtered.length - 1));

  function handleKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((prev) => (filtered.length === 0 ? 0 : (prev + 1) % filtered.length));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((prev) =>
        filtered.length === 0 ? 0 : (prev - 1 + filtered.length) % filtered.length,
      );
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const target = filtered[activeIndex];
      if (target) {
        target.onSelect();
      }
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 pt-12 sm:pt-20 px-3"
      role="dialog"
      aria-modal="true"
      aria-label="Counter Command Palette"
      data-testid="command-palette"
      onKeyDown={handleKeyDown}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-xl rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-2xl overflow-hidden">
        <div className="flex items-center gap-2.5 px-3.5 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]">
          <Search className="h-4 w-4 text-[var(--text-muted)] shrink-0" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              roContext
                ? `Search RO #${roContext.roNumber} actions, jump to RO, or export...`
                : 'Jump to RO #, VIN, plate, or counter action...'
            }
            aria-label="Command palette search"
            className="flex-1 bg-transparent text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none min-h-[32px]"
          />
          <Badge variant="neutral" mono>
            {shortcutLabel}
          </Badge>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close command palette"
            className="min-h-[32px] min-w-[32px] inline-flex items-center justify-center rounded-md border border-[var(--border-subtle)] hover:bg-[var(--bg-surface-alt)] cursor-pointer"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="max-h-[60dvh] overflow-y-auto p-2 flex flex-col gap-1">
          {filtered.length === 0 ? (
            <div className="py-8 text-center text-sm text-[var(--text-muted)]">
              No matching commands for &ldquo;{query}&rdquo;.
            </div>
          ) : (
            filtered.map((item, idx) => {
              const isSelected = idx === activeIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onClick={item.onSelect}
                  className={[
                    'w-full flex items-center justify-between gap-3 px-3 py-2 rounded-lg text-left transition-colors cursor-pointer min-h-[40px]',
                    isSelected
                      ? 'bg-[var(--bg-surface-alt)] ring-2 ring-[var(--focus-ring)]'
                      : 'hover:bg-[var(--bg-surface)]',
                  ].join(' ')}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="shrink-0 inline-flex items-center justify-center">
                      {item.icon}
                    </span>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-[var(--text-primary)] truncate">
                        {item.title}
                      </div>
                      {item.subtitle && (
                        <div className="text-xs text-[var(--text-muted)] truncate">
                          {item.subtitle}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-[11px] font-medium text-[var(--text-muted)] hidden sm:inline">
                      {item.group}
                    </span>
                    {item.shortcut && (
                      <Badge variant="outline" mono>
                        {item.shortcut}
                      </Badge>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="px-3.5 py-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
          <span className="inline-flex items-center gap-1.5">
            <Command className="h-3.5 w-3.5" aria-hidden="true" />
            <span>[↑↓] Navigate · [Enter] Run · [Esc] Close</span>
          </span>
          <span className="mono-code">OS Shortcut: {shortcutLabel}</span>
        </div>
      </div>
    </div>
  );
}
