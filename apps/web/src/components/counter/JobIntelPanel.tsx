'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Clock,
  Cpu,
  Plus,
  Search,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import type { JobIntelSourceType } from '@openmechanic/contracts';
import {
  Badge,
  Button,
  Input,
  ModalSheet,
} from '@/components/ui';
import {
  ApiError,
  formatCents,
  jobIntelApi,
  type JobIntelLookupResponse,
  type JobIntelPlaybookRecord,
} from '@/lib/api-client';

export interface JobIntelPanelProps {
  roId?: string;
  year?: number | null;
  make?: string | null;
  model?: string | null;
  engine?: string | null;
  initialDtc?: string;
  initialQuery?: string;
  selectedJobId?: string;
  compact?: boolean;
  onAddCompanionPart?: (part: {
    description: string;
    sku?: string | null;
    unit_cost_cents: number;
    unit_price_cents: number;
  }) => Promise<void>;
  onAddLaborLine?: (hours: number, title: string) => Promise<void>;
}

export function JobIntelPanel({
  roId,
  year,
  make,
  model,
  engine,
  initialDtc = '',
  initialQuery = '',
  selectedJobId,
  compact = false,
  onAddCompanionPart,
  onAddLaborLine,
}: JobIntelPanelProps) {
  const [dtcInput, setDtcInput] = useState(initialDtc);
  const [keywordInput, setKeywordInput] = useState(initialQuery);
  const [loading, setLoading] = useState(false);
  const [intel, setIntel] = useState<JobIntelLookupResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [busyPlaybookId, setBusyPlaybookId] = useState<string | null>(null);

  // Create Playbook / Save Tech Tip Modal
  const [createOpen, setCreateOpen] = useState(false);
  const [pbTitle, setPbTitle] = useState('');
  const [pbKeyword, setPbKeyword] = useState('');
  const [pbDtc, setPbDtc] = useState(initialDtc);
  const [pbHours, setPbHours] = useState('1.5');
  const [pbGotchas, setPbGotchas] = useState('');
  const [pbSteps, setPbSteps] = useState('');
  const [pbSourceType, setPbSourceType] =
    useState<JobIntelSourceType>('SHOP_AUTHORED');
  const [pbAttribution, setPbAttribution] = useState('');
  const [savingPb, setSavingPb] = useState(false);

  useEffect(() => {
    if (initialDtc) setDtcInput(initialDtc);
  }, [initialDtc]);

  const runLookup = useCallback(
    async (overrideDtc?: string, overrideQ?: string) => {
      setLoading(true);
      setErrorMsg(null);
      try {
        const res = await jobIntelApi.lookup({
          ro_id: roId || undefined,
          year: year ?? undefined,
          make: make || undefined,
          model: model || undefined,
          engine: engine || undefined,
          dtc: (overrideDtc ?? dtcInput).trim().toUpperCase() || undefined,
          q: (overrideQ ?? keywordInput).trim() || undefined,
        });
        setIntel(res);
      } catch (err) {
        setErrorMsg(
          err instanceof ApiError
            ? err.message
            : 'Job intelligence lookup unavailable.',
        );
      } finally {
        setLoading(false);
      }
    },
    [roId, year, make, model, engine, dtcInput, keywordInput],
  );

  useEffect(() => {
    void runLookup(initialDtc, initialQuery);
    // Initial vehicle/RO intel load
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roId, initialDtc, make, model, year]);

  async function handleVerifyPlaybook(pb: JobIntelPlaybookRecord) {
    setBusyPlaybookId(pb.id);
    setActionMsg(null);
    setErrorMsg(null);
    try {
      const res = await jobIntelApi.verifyPlaybook(pb.id);
      setIntel((prev) =>
        prev
          ? {
              ...prev,
              playbooks: prev.playbooks.map((p) =>
                p.id === pb.id ? res.playbook : p,
              ),
            }
          : prev,
      );
      setActionMsg(`Verified "${pb.title}" helped (${res.playbook.verified_count} total).`);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Unable to verify playbook.',
      );
    } finally {
      setBusyPlaybookId(null);
    }
  }

  async function handleSavePlaybook(e: React.FormEvent) {
    e.preventDefault();
    if (!pbTitle.trim() || !pbKeyword.trim()) {
      setErrorMsg('Enter both a playbook title and job keyword.');
      return;
    }
    setSavingPb(true);
    setErrorMsg(null);
    setActionMsg(null);
    try {
      const hoursNum = pbHours.trim() ? Number.parseFloat(pbHours) : null;
      await jobIntelApi.createPlaybook({
        make: make || null,
        model: model || null,
        year_from: year ?? null,
        year_to: year ?? null,
        engine_pattern: engine || null,
        dtc_code: pbDtc.trim().toUpperCase() || null,
        job_keyword: pbKeyword.trim(),
        title: pbTitle.trim(),
        likely_causes_jsonb: [],
        pre_bid_gotchas: pbGotchas
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean),
        companion_parts_jsonb: [],
        tech_steps_jsonb: pbSteps
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean),
        typical_hours:
          hoursNum !== null && Number.isFinite(hoursNum) ? hoursNum : null,
        source_type: pbSourceType,
        attribution_text: pbAttribution.trim() || null,
      });
      setCreateOpen(false);
      setPbTitle('');
      setPbKeyword('');
      setPbGotchas('');
      setPbSteps('');
      setActionMsg('Saved shop playbook to team intelligence library.');
      await runLookup();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to save shop playbook.',
      );
    } finally {
      setSavingPb(false);
    }
  }

  const labor = intel?.historical_labor;
  const playbooks = intel?.playbooks ?? [];
  const clusters = intel?.nhtsa_signals.complaint_clusters ?? [];
  const dtcClass = intel?.dtc_classification;

  return (
    <div data-testid="z36-job-intel" className="flex flex-col gap-3 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Sparkles
            className="h-4 w-4 text-[var(--accent-primary)] shrink-0"
            aria-hidden="true"
          />
          <h3 className="text-xs font-bold uppercase tracking-wide text-[var(--text-primary)]">
            Job-Bidding Intelligence &amp; Tech Playbooks
          </h3>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="compact"
          onClick={() => {
            setPbDtc(dtcInput.trim().toUpperCase());
            setPbKeyword(keywordInput.trim() || 'Diagnostic');
            setCreateOpen(true);
          }}
          leftIcon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
          data-testid="open-save-playbook-btn"
        >
          + Save Tech Tip
        </Button>
      </div>

      {/* Filter / Lookup Row */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void runLookup();
        }}
        className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end"
      >
        <div className="sm:col-span-4">
          <Input
            label="OBD-II DTC"
            mono
            maxLength={5}
            value={dtcInput}
            onChange={(e) => setDtcInput(e.target.value.toUpperCase())}
            placeholder="P0420"
            data-testid="job-intel-dtc-input"
          />
        </div>
        <div className="sm:col-span-5">
          <Input
            label="Job / Keyword"
            value={keywordInput}
            onChange={(e) => setKeywordInput(e.target.value)}
            placeholder="brake, timing, misfire..."
            leftAdornment={<Search className="h-3.5 w-3.5" aria-hidden="true" />}
            data-testid="job-intel-keyword-input"
          />
        </div>
        <div className="sm:col-span-3">
          <Button
            type="submit"
            variant="primary"
            size="md"
            fullWidth
            loading={loading}
            data-testid="job-intel-search-btn"
          >
            Lookup
          </Button>
        </div>
      </form>

      {errorMsg && (
        <div
          role="alert"
          className="rounded border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-2.5 py-1.5 text-xs font-semibold"
        >
          {errorMsg}
        </div>
      )}

      {actionMsg && (
        <Badge variant="pass" size="sm" data-testid="job-intel-action-feedback">
          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{actionMsg}</span>
        </Badge>
      )}

      {/* SAE J2012 Classification Pill */}
      {dtcClass && (
        <div className="rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-2 text-xs flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <Cpu className="h-3.5 w-3.5 text-[var(--accent-primary)] shrink-0" aria-hidden="true" />
            <span className="mono-code font-bold">{dtcClass.code}</span>
            <Badge variant="outline" size="sm">
              {dtcClass.system}
            </Badge>
            <span className="text-[var(--text-secondary)] truncate">
              {dtcClass.subsystem_hint}
            </span>
          </div>
          <Badge variant="neutral" size="sm">
            {dtcClass.is_generic ? 'SAE Generic' : 'OEM-Specific'}
          </Badge>
        </div>
      )}

      {/* Historical Shop Labor Card */}
      {labor && (
        <div
          data-testid="job-intel-labor-benchmark"
          className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-2.5 flex flex-col gap-1.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--text-primary)]">
              <Clock className="h-3.5 w-3.5 text-[var(--accent-primary)]" aria-hidden="true" />
              <span>
                Historical Shop Labor ({labor.scope === 'YMM' ? 'Same YMM' : 'Shop-Wide'})
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              {labor.underbilled_warning && (
                <Badge
                  variant="monitor"
                  solid
                  size="sm"
                  data-testid="job-intel-underbilled-badge"
                >
                  <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                  <span>Under-Billed Historically</span>
                </Badge>
              )}
              <Badge variant="outline" size="sm">
                {labor.sample_count} job{labor.sample_count === 1 ? '' : 's'} ·{' '}
                {labor.confidence}
              </Badge>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
            <span className="text-[var(--text-secondary)]">
              {labor.actual_median_hours !== null ? (
                <>
                  Median Actual{' '}
                  <strong className="text-[var(--text-primary)]">
                    {labor.actual_median_hours.toFixed(1)}h
                  </strong>
                  {labor.actual_p25_hours !== null &&
                    labor.actual_p75_hours !== null &&
                    ` · IQR ${labor.actual_p25_hours.toFixed(1)}–${labor.actual_p75_hours.toFixed(1)}h`}
                  {labor.billed_median_hours !== null &&
                    ` · Billed ${labor.billed_median_hours.toFixed(1)}h`}
                </>
              ) : (
                'No historical clocked timecards recorded for this keyword yet.'
              )}
            </span>

            {onAddLaborLine &&
              selectedJobId &&
              labor.actual_median_hours !== null && (
                <Button
                  type="button"
                  variant="secondary"
                  size="compact"
                  onClick={() =>
                    void onAddLaborLine(
                      labor.actual_median_hours!,
                      labor.matched_keyword
                        ? `${labor.matched_keyword} Labor (Hist. Median)`
                        : 'Repair Labor (Hist. Median)',
                    )
                  }
                >
                  + Apply {labor.actual_median_hours.toFixed(1)}h Labor
                </Button>
              )}
          </div>
        </div>
      )}

      {/* Ranked Playbooks & Pre-Bid Gotchas */}
      <div className="flex flex-col gap-2">
        {playbooks.length === 0 ? (
          <div className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-xs text-[var(--text-muted)] text-center">
            No matching shop playbooks yet. Click <strong>+ Save Tech Tip</strong> to record original shop pre-bid checklists.
          </div>
        ) : (
          playbooks.map((pb) => (
            <div
              key={pb.id}
              data-testid={`playbook-card-${pb.id}`}
              className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-2.5 flex flex-col gap-2"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="accent" size="sm">
                      {pb.source_type.replace(/_/g, ' ')}
                    </Badge>
                    {pb.dtc_code && (
                      <Badge variant="monitor" mono size="sm">
                        {pb.dtc_code}
                      </Badge>
                    )}
                    {pb.typical_hours !== null && (
                      <Badge variant="outline" size="sm">
                        <span className="tabular-nums">
                          Typ. {pb.typical_hours.toFixed(1)}h
                        </span>
                      </Badge>
                    )}
                  </div>
                  <div className="text-xs sm:text-sm font-bold text-[var(--text-primary)] mt-1">
                    {pb.title}
                  </div>
                </div>

                <Button
                  type="button"
                  variant="secondary"
                  size="compact"
                  loading={busyPlaybookId === pb.id}
                  onClick={() => void handleVerifyPlaybook(pb)}
                  data-testid={`verify-playbook-${pb.id}`}
                >
                  Verify Helped ({pb.verified_count})
                </Button>
              </div>

              {pb.pre_bid_gotchas.length > 0 && (
                <div className="rounded border border-[var(--dispatch-waitparts-rail)] bg-[var(--dispatch-waitparts-bg)] text-[var(--dispatch-waitparts-fg)] px-2.5 py-1.5 text-[11px] flex flex-col gap-0.5">
                  <div className="font-bold flex items-center gap-1">
                    <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span>Pre-Bid Gotchas</span>
                  </div>
                  {pb.pre_bid_gotchas.map((g, i) => (
                    <div key={i}>• {g}</div>
                  ))}
                </div>
              )}

              {!compact && pb.tech_steps_jsonb.length > 0 && (
                <div className="text-[11px] text-[var(--text-secondary)] flex flex-col gap-0.5">
                  <div className="font-bold text-[var(--text-primary)] flex items-center gap-1">
                    <BookOpen className="h-3 w-3" aria-hidden="true" />
                    <span>Tech Checklist</span>
                  </div>
                  {pb.tech_steps_jsonb.map((step, i) => (
                    <div key={i}>
                      {i + 1}. {step}
                    </div>
                  ))}
                </div>
              )}

              {pb.companion_parts_jsonb.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-[var(--border-subtle)]">
                  <span className="text-[11px] font-semibold text-[var(--text-muted)]">
                    Companion Parts:
                  </span>
                  {pb.companion_parts_jsonb.map((part, idx) => (
                    <button
                      key={`${part.description}-${idx}`}
                      type="button"
                      disabled={!onAddCompanionPart || !selectedJobId}
                      onClick={() =>
                        onAddCompanionPart &&
                        void onAddCompanionPart({
                          description: part.description,
                          sku: part.sku ?? null,
                          unit_cost_cents: 0,
                          unit_price_cents: 1500,
                        })
                      }
                      className="inline-flex items-center gap-1 min-h-[26px] px-2 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-alt)] text-[11px] font-semibold text-[var(--text-primary)] disabled:opacity-50 cursor-pointer"
                    >
                      <Plus className="h-3 w-3" aria-hidden="true" />
                      <span>
                        {part.description}
                        {part.qty > 1 ? ` (×${part.qty})` : ''}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {pb.attribution_text && (
                <div className="text-[10px] text-[var(--text-muted)]">
                  Attribution: {pb.attribution_text}
                </div>
              )}
            </div>
          ))
        )}
      </div>

      {/* NHTSA ODI Complaint Clusters */}
      {clusters.length > 0 && (
        <div className="pt-2 border-t border-[var(--border-subtle)] flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold uppercase tracking-wide text-[var(--text-secondary)] flex items-center gap-1.5">
              <ShieldAlert
                className="h-3.5 w-3.5 text-[var(--monitor-fg)]"
                aria-hidden="true"
              />
              <span>Public NHTSA ODI Complaint Clusters</span>
            </span>
            <Badge variant="outline" size="sm">
              17 U.S.C. § 105
            </Badge>
          </div>
          {clusters.slice(0, 3).map((cluster) => (
            <div
              key={cluster.component}
              className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 text-[11px]"
            >
              <div className="flex items-center justify-between gap-2 font-bold text-[var(--text-primary)]">
                <span className="truncate">{cluster.component}</span>
                <span className="tabular-nums shrink-0">
                  {cluster.count} report{cluster.count === 1 ? '' : 's'}
                </span>
              </div>
              {cluster.sample_summaries[0] && (
                <p className="text-[var(--text-secondary)] mt-0.5 line-clamp-2">
                  {cluster.sample_summaries[0]}
                </p>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Save Shop Playbook / Tech Tip Modal */}
      <ModalSheet
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Save Shop Tech Tip & Pre-Bid Playbook"
        description="Build your team's legal, shop-owned repair playbook library."
      >
        <form
          onSubmit={(e) => void handleSavePlaybook(e)}
          className="flex flex-col gap-3"
        >
          <div className="rounded-md border border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)] p-2.5 text-xs font-medium">
            Enter original shop observations and factual checklists (
            <strong>SHOP_AUTHORED</strong>) or attributed{' '}
            <strong>CC-BY-SA 4.0</strong> content. Do not paste copyrighted OEM manual text or diagrams.
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <Input
              label="Playbook Title *"
              required
              value={pbTitle}
              onChange={(e) => setPbTitle(e.target.value)}
              placeholder="Front Hub Bearing Seized Axle Gotcha"
              data-testid="playbook-title-input"
            />
            <Input
              label="Job Keyword *"
              required
              value={pbKeyword}
              onChange={(e) => setPbKeyword(e.target.value)}
              placeholder="wheel bearing, brake, P0420"
              data-testid="playbook-keyword-input"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <Input
              label="DTC Code (optional)"
              mono
              maxLength={5}
              value={pbDtc}
              onChange={(e) => setPbDtc(e.target.value.toUpperCase())}
              placeholder="P0420"
            />
            <Input
              label="Typical Real Hours"
              type="number"
              step="0.25"
              min="0.25"
              className="tabular-nums"
              value={pbHours}
              onChange={(e) => setPbHours(e.target.value)}
            />
            <div className="flex flex-col gap-1">
              <label
                htmlFor="pb-source-type"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                Content Provenance
              </label>
              <select
                id="pb-source-type"
                value={pbSourceType}
                onChange={(e) =>
                  setPbSourceType(e.target.value as JobIntelSourceType)
                }
                className="min-h-[40px] px-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-xs font-semibold text-[var(--text-primary)]"
              >
                <option value="SHOP_AUTHORED">Shop Authored (Original)</option>
                <option value="COMMUNITY_CC_BY_SA">Community CC-BY-SA 4.0</option>
              </select>
            </div>
          </div>

          {pbSourceType === 'COMMUNITY_CC_BY_SA' && (
            <Input
              label="CC-BY-SA Attribution *"
              required
              value={pbAttribution}
              onChange={(e) => setPbAttribution(e.target.value)}
              placeholder="Author / License URL (CC-BY-SA 4.0)"
            />
          )}

          <div className="flex flex-col gap-1">
            <label
              htmlFor="pb-gotchas-textarea"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              Pre-Bid Gotchas (one per line)
            </label>
            <textarea
              id="pb-gotchas-textarea"
              rows={3}
              value={pbGotchas}
              onChange={(e) => setPbGotchas(e.target.value)}
              placeholder="Check caliper slide pins for seizure before quoting flat pad slap..."
              className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-2 text-xs text-[var(--text-primary)]"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor="pb-steps-textarea"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              Tech Verification Checklist (one step per line)
            </label>
            <textarea
              id="pb-steps-textarea"
              rows={3}
              value={pbSteps}
              onChange={(e) => setPbSteps(e.target.value)}
              placeholder="Smoke test exhaust upstream of converter..."
              className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-2 text-xs text-[var(--text-primary)]"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              size="md"
              onClick={() => setCreateOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="md"
              loading={savingPb}
              data-testid="submit-save-playbook-btn"
            >
              Save Shop Playbook
            </Button>
          </div>
        </form>
      </ModalSheet>
    </div>
  );
}
