'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowLeft,
  BookOpenCheck,
  CheckCircle2,
  Cpu,
  FileCode2,
  FileUp,
  Gauge,
  GitBranch,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  Wrench,
  Zap,
} from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  CardTitle,
  Input,
  InteractiveWiringViewer,
  ModalSheet,
  Select,
} from '@/components/ui';
import {
  ApiError,
  dispatchApi,
  formatCents,
  getEventsStreamUrl,
  manualsApi,
  repairInfoApi,
  type CommercialHydrateMode,
  type CommercialHydrateResponse,
  type CommercialLaborProvider,
  type ConfirmedFixDto,
  type DtcBranchNode,
  type DtcDiagnosticTreeDto,
  type ProcedureSystemCategory,
  type ProcedureTorqueSpec,
  type RepairProcedureDto,
  type RoCompletedStep,
  type RoProcedureProgressDto,
  type RoRecordedTorque,
  type ShopFsmManual,
  type TorqueUnit,
  type WiringDiagramDto,
  type WiringSystemCategory,
} from '@/lib/api-client';
import {
  normalizeDispatchCards,
  type NormalizedDispatchCard,
} from '@/components/counter/ro-types';
import { useCounterShell } from '@/components/counter/CounterShell';
import { isHeavyDutyVehicleLabel } from '@/lib/display-labels';

type RepairInfoTab = 'wiring' | 'procedures' | 'fixes';

const WIRING_SYSTEM_CATEGORIES: Array<{
  value: '' | WiringSystemCategory;
  label: string;
}> = [
  { value: '', label: 'All Wiring Systems' },
  { value: 'OBD_DLC', label: 'OBD-II / J1962 DLC' },
  { value: 'CHARGING_STARTING', label: 'Charging & Starting' },
  { value: 'NETWORK_CAN', label: 'CAN Bus / Network' },
  { value: 'COOLING', label: 'Cooling & Fans' },
  { value: 'FUEL_SYSTEM', label: 'Fuel Pump & Delivery' },
  { value: 'ENGINE_CONTROLS', label: 'Engine Controls' },
  { value: 'POWER_DISTRIBUTION', label: 'Power Distribution' },
  { value: 'ABS_CHASSIS', label: 'ABS / Chassis' },
  { value: 'LIGHTING', label: 'Lighting' },
  { value: 'HVAC', label: 'HVAC' },
  { value: 'GENERAL', label: 'General' },
];

const PROCEDURE_SYSTEM_CATEGORIES: Array<{
  value: '' | ProcedureSystemCategory;
  label: string;
}> = [
  { value: '', label: 'All Repair Systems' },
  { value: 'BRAKES', label: 'Brakes & Calipers' },
  { value: 'ENGINE', label: 'Engine Mechanical' },
  { value: 'CHARGING_STARTING', label: 'Charging & Starting' },
  { value: 'COOLING', label: 'Cooling System' },
  { value: 'IGNITION', label: 'Ignition & Plugs' },
  { value: 'DRIVETRAIN', label: 'Drivetrain / Trans' },
  { value: 'SUSPENSION_HUB', label: 'Suspension & Hubs' },
  { value: 'EMISSIONS_EVAP', label: 'Emissions & EVAP' },
  { value: 'DIAGNOSTICS', label: 'Diagnostics' },
  { value: 'MAINTENANCE', label: 'Maintenance & Fluid' },
  { value: 'FUEL_SYSTEM', label: 'Fuel System' },
  { value: 'GENERAL', label: 'General' },
];

function computeTargetInUnit(
  spec: ProcedureTorqueSpec,
  unit: TorqueUnit,
): { target: number | null; targetLabel: string } {
  if (unit === 'FT_LB') {
    const val =
      spec.spec_ft_lb ??
      (spec.spec_nm !== null && spec.spec_nm !== undefined
        ? Number((spec.spec_nm * 0.737562).toFixed(1))
        : spec.spec_in_lb !== null && spec.spec_in_lb !== undefined
          ? Number((spec.spec_in_lb / 12).toFixed(1))
          : null);
    return {
      target: val,
      targetLabel: val !== null ? `${val} ft-lb` : 'Reference spec',
    };
  }
  if (unit === 'NM') {
    const val =
      spec.spec_nm ??
      (spec.spec_ft_lb !== null && spec.spec_ft_lb !== undefined
        ? Number((spec.spec_ft_lb * 1.35582).toFixed(1))
        : spec.spec_in_lb !== null && spec.spec_in_lb !== undefined
          ? Number((spec.spec_in_lb * 0.112985).toFixed(1))
          : null);
    return {
      target: val,
      targetLabel: val !== null ? `${val} Nm` : 'Reference spec',
    };
  }
  const val =
    spec.spec_in_lb ??
    (spec.spec_ft_lb !== null && spec.spec_ft_lb !== undefined
      ? Number((spec.spec_ft_lb * 12).toFixed(1))
      : spec.spec_nm !== null && spec.spec_nm !== undefined
        ? Number((spec.spec_nm * 8.85075).toFixed(1))
        : null);
  return {
    target: val,
    targetLabel: val !== null ? `${val} in-lb` : 'Reference spec',
  };
}

function isTorqueWithinSpec(
  actual: number,
  target: number | null,
): boolean {
  if (target === null || target <= 0) return actual > 0;
  const tolerance = Math.max(1.5, target * 0.08);
  return Math.abs(actual - target) <= tolerance;
}

export default function CounterRepairInfoPage() {
  const [activeTab, setActiveTab] = useState<RepairInfoTab>('wiring');
  const [activeRos, setActiveRos] = useState<NormalizedDispatchCard[]>([]);
  const [manuals, setManuals] = useState<ShopFsmManual[]>([]);
  const [selectedRoId, setSelectedRoId] = useState('');
  const [year, setYear] = useState('');
  const [make, setMake] = useState('');
  const [model, setModel] = useState('');
  const [engine, setEngine] = useState('');
  const [dtcCodeFilter, setDtcCodeFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Z57 Wiring State
  const [wiringCategory, setWiringCategory] = useState<string>('');
  const [wiringDiagrams, setWiringDiagrams] = useState<WiringDiagramDto[]>([]);
  const [selectedDiagramId, setSelectedDiagramId] = useState<string>('');
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadCategory, setUploadCategory] =
    useState<WiringSystemCategory>('GENERAL');
  const [uploadSvg, setUploadSvg] = useState('');
  const [uploadError, setUploadError] = useState<string | null>(null);

  // Z58 Procedures & Torque State
  const [procedureCategory, setProcedureCategory] = useState<string>('');
  const [procedures, setProcedures] = useState<RepairProcedureDto[]>([]);
  const [selectedProcedureId, setSelectedProcedureId] = useState<string>('');
  const [completedSteps, setCompletedSteps] = useState<RoCompletedStep[]>([]);
  const [torqueDrafts, setTorqueDrafts] = useState<
    Record<number, { value: string; unit: TorqueUnit }>
  >({});
  const [progressNotes, setProgressNotes] = useState('');
  const [progressRecord, setProgressRecord] =
    useState<RoProcedureProgressDto | null>(null);
  const [fsmImportOpen, setFsmImportOpen] = useState(false);
  const [fsmManualId, setFsmManualId] = useState('');
  const [fsmTitle, setFsmTitle] = useState('');
  const [fsmCategory, setFsmCategory] =
    useState<ProcedureSystemCategory>('GENERAL');

  // Z59 DTC Trees, Confirmed Fixes & Commercial Hydration
  const [dtcTrees, setDtcTrees] = useState<DtcDiagnosticTreeDto[]>([]);
  const [selectedTreeId, setSelectedTreeId] = useState<string>('');
  const [currentNodeId, setCurrentNodeId] = useState<string | null>(null);
  const [leafConclusion, setLeafConclusion] = useState<{
    outcome: 'PASS' | 'FAIL';
    text: string;
    fixTitle: string | null;
    parts: DtcBranchNode['recommended_parts_jsonb'];
    hours: number | null;
  } | null>(null);

  const [confirmedFixes, setConfirmedFixes] = useState<ConfirmedFixDto[]>([]);
  const [addedToRoBanner, setAddedToRoBanner] = useState<{
    roId: string;
    fixTitle: string;
    linesCount: number;
  } | null>(null);

  const [commercialProvider, setCommercialProvider] =
    useState<CommercialLaborProvider>('motor_daas');
  const [commercialMode, setCommercialMode] =
    useState<CommercialHydrateMode>('LIVE');
  const [commercialHydrating, setCommercialHydrating] = useState(false);
  const [commercial428Banner, setCommercial428Banner] = useState<string | null>(
    null,
  );
  const [commercialResult, setCommercialResult] =
    useState<CommercialHydrateResponse | null>(null);
  const [selectedHydratedDiagramIdx, setSelectedHydratedDiagramIdx] =
    useState<number>(0);

  // Read URL deep-link params once on mount
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const qs = new URLSearchParams(window.location.search);
      const qRo = qs.get('ro_id');
      const qMake = qs.get('make');
      const qModel = qs.get('model');
      const qYear = qs.get('year');
      const qEngine = qs.get('engine');
      const qDtc = qs.get('dtc');
      const qTab = qs.get('tab');
      const qSearch = qs.get('q');
      if (qRo) setSelectedRoId(qRo);
      if (qMake) setMake(qMake);
      if (qModel) setModel(qModel);
      if (qYear) setYear(qYear);
      if (qEngine) setEngine(qEngine);
      if (qDtc) setDtcCodeFilter(qDtc.toUpperCase());
      if (qSearch) setSearchQuery(qSearch);
      if (qTab === 'wiring' || qTab === 'procedures' || qTab === 'fixes') {
        setActiveTab(qTab);
      }
    }

    dispatchApi
      .list()
      .then((res) => setActiveRos(normalizeDispatchCards(res)))
      .catch(() => undefined);

    manualsApi
      .list()
      .then((res) => {
        setManuals(res.manuals);
        if (res.manuals[0]) setFsmManualId(res.manuals[0].id);
      })
      .catch(() => undefined);
  }, []);

  const loadAllRepairInfo = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const q = searchQuery.trim() || undefined;
      const mk = make.trim() || undefined;
      const md = model.trim() || undefined;
      const yr = year.trim() || undefined;
      const dtc = dtcCodeFilter.trim().toUpperCase() || undefined;

      const [wiringRes, procRes, treeRes, fixRes] = await Promise.all([
        repairInfoApi.listWiringDiagrams({
          system_category: wiringCategory || undefined,
          make: mk,
          model: md,
          year: yr,
          q,
          limit: 50,
        }),
        repairInfoApi.listProcedures({
          system_category: procedureCategory || undefined,
          make: mk,
          model: md,
          year: yr,
          q,
          limit: 50,
        }),
        repairInfoApi.listDtcTrees({
          dtc_code: dtc,
          make: mk,
          model: md,
          q,
        }),
        repairInfoApi.listConfirmedFixes({
          dtc_code: dtc,
          make: mk,
          model: md,
          year: yr,
          q,
          limit: 50,
        }),
      ]);

      setWiringDiagrams(wiringRes.items);
      setSelectedDiagramId((prev) =>
        prev && wiringRes.items.some((d) => d.id === prev)
          ? prev
          : (wiringRes.items[0]?.id ?? ''),
      );

      setProcedures(procRes.items);
      setSelectedProcedureId((prev) =>
        prev && procRes.items.some((p) => p.id === prev)
          ? prev
          : (procRes.items[0]?.id ?? ''),
      );

      setDtcTrees(treeRes.items);
      setSelectedTreeId((prev) =>
        prev && treeRes.items.some((t) => t.id === prev)
          ? prev
          : (treeRes.items[0]?.id ?? ''),
      );

      setConfirmedFixes(fixRes.items);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to load Repair Info Engine workspace.',
      );
    } finally {
      setLoading(false);
    }
  }, [
    dtcCodeFilter,
    make,
    model,
    procedureCategory,
    searchQuery,
    wiringCategory,
    year,
  ]);

  useEffect(() => {
    void loadAllRepairInfo();
  }, [loadAllRepairInfo]);

  useEffect(() => {
    let es: EventSource | null = null;
    try {
      es = new EventSource(getEventsStreamUrl(), { withCredentials: true });
      const onUpdate = () => {
        void loadAllRepairInfo();
      };
      es.addEventListener('repair_info.updated', onUpdate);
      return () => {
        es?.removeEventListener('repair_info.updated', onUpdate);
        es?.close();
      };
    } catch {
      return undefined;
    }
  }, [loadAllRepairInfo]);

  const selectedDiagram = useMemo(
    () => wiringDiagrams.find((d) => d.id === selectedDiagramId) ?? null,
    [wiringDiagrams, selectedDiagramId],
  );

  const selectedProcedure = useMemo(
    () => procedures.find((p) => p.id === selectedProcedureId) ?? null,
    [procedures, selectedProcedureId],
  );

  const selectedTree = useMemo(
    () => dtcTrees.find((t) => t.id === selectedTreeId) ?? null,
    [dtcTrees, selectedTreeId],
  );

  // Sync active node whenever tree changes
  useEffect(() => {
    setLeafConclusion(null);
    setCurrentNodeId(selectedTree?.branches_jsonb[0]?.node_id ?? null);
  }, [selectedTree]);

  // Load RO procedure progress when both RO & Procedure selected
  useEffect(() => {
    if (!selectedRoId || !selectedProcedure) {
      setProgressRecord(null);
      setCompletedSteps([]);
      setTorqueDrafts({});
      setProgressNotes('');
      return;
    }

    let cancelled = false;
    repairInfoApi
      .getRoProcedureProgress(selectedRoId, selectedProcedure.id)
      .then((res) => {
        if (cancelled) return;
        setProgressRecord(res.progress);
        setCompletedSteps(res.progress.completed_steps_jsonb);
        setProgressNotes(res.progress.notes ?? '');

        const nextDrafts: Record<number, { value: string; unit: TorqueUnit }> = {};
        selectedProcedure.torque_specs_jsonb.forEach((spec, idx) => {
          const existing = res.progress.recorded_torques_jsonb.find(
            (t) => t.fastener === spec.fastener,
          );
          if (existing) {
            nextDrafts[idx] = {
              value: String(existing.actual_value),
              unit: existing.unit,
            };
          } else {
            nextDrafts[idx] = {
              value: '',
              unit: spec.spec_ft_lb !== null && spec.spec_ft_lb !== undefined
                ? 'FT_LB'
                : spec.spec_nm !== null && spec.spec_nm !== undefined
                  ? 'NM'
                  : 'IN_LB',
            };
          }
        });
        setTorqueDrafts(nextDrafts);
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [selectedRoId, selectedProcedure]);

  async function handleUploadWiringSvg(e: React.FormEvent) {
    e.preventDefault();
    setUploadError(null);
    if (!uploadTitle.trim() || !uploadSvg.trim()) {
      setUploadError('Diagram title and SVG markup are both required.');
      return;
    }
    setBusy(true);
    try {
      const res = await repairInfoApi.createWiringDiagram({
        title: uploadTitle.trim(),
        system_category: uploadCategory,
        make: make.trim() || null,
        model: model.trim() || null,
        year_from: year.trim() ? Number.parseInt(year.trim(), 10) : null,
        year_to: year.trim() ? Number.parseInt(year.trim(), 10) : null,
        engine: engine.trim() || null,
        diagram_format: 'SVG',
        svg_content: uploadSvg,
        pinouts_jsonb: [],
        wire_legend_jsonb: [],
        source_type: 'SHOP_AUTHORED',
      });
      setUploadOpen(false);
      setUploadTitle('');
      setUploadSvg('');
      setSelectedDiagramId(res.diagram.id);
      setStatusMsg(`Saved custom schematic "${res.diagram.title}".`);
      await loadAllRepairInfo();
    } catch (err) {
      setUploadError(
        err instanceof ApiError
          ? `${err.code}: ${err.message}`
          : 'Unable to save wiring diagram SVG.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteCustomDiagram(id: string) {
    setBusy(true);
    setErrorMsg(null);
    try {
      await repairInfoApi.deleteWiringDiagram(id);
      setStatusMsg('Removed shop-authored schematic.');
      await loadAllRepairInfo();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Failed to delete schematic.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleImportFsm(e: React.FormEvent) {
    e.preventDefault();
    if (!fsmManualId) {
      setErrorMsg('Select an uploaded shop FSM PDF manual first.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await repairInfoApi.importFsmProcedure({
        fsm_document_id: fsmManualId,
        title: fsmTitle.trim() || undefined,
        system_category: fsmCategory,
        estimated_hours: 1.5,
      });
      setFsmImportOpen(false);
      setFsmTitle('');
      setSelectedProcedureId(res.procedure.id);
      setStatusMsg(
        `Imported "${res.procedure.title}" (${res.procedure.steps_jsonb.length} steps, ${res.procedure.torque_specs_jsonb.length} torque specs).`,
      );
      await loadAllRepairInfo();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to import FSM manual into procedure workspace.',
      );
    } finally {
      setBusy(false);
    }
  }

  function toggleStep(stepNumber: number) {
    setCompletedSteps((prev) => {
      const exists = prev.some((s) => s.step_number === stepNumber);
      if (exists) {
        return prev.filter((s) => s.step_number !== stepNumber);
      }
      return [
        ...prev,
        {
          step_number: stepNumber,
          completed_at: new Date().toISOString(),
        },
      ];
    });
  }

  async function handleSaveProgress() {
    if (!selectedRoId || !selectedProcedure) {
      setErrorMsg(
        'Select an active Repair Order in the top context bar to persist step completion and torque readings.',
      );
      return;
    }

    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const nowIso = new Date().toISOString();
      const recorded_torques_jsonb: RoRecordedTorque[] = [];

      selectedProcedure.torque_specs_jsonb.forEach((spec, idx) => {
        const draft = torqueDrafts[idx];
        const parsed = draft?.value ? Number.parseFloat(draft.value) : Number.NaN;
        if (!draft || !Number.isFinite(parsed) || parsed <= 0) return;
        const unit = draft.unit;
        const { target, targetLabel } = computeTargetInUnit(spec, unit);
        recorded_torques_jsonb.push({
          fastener: spec.fastener,
          target_spec: targetLabel,
          actual_value: parsed,
          unit,
          in_spec: isTorqueWithinSpec(parsed, target),
          recorded_at: nowIso,
        });
      });

      const res = await repairInfoApi.upsertRoProcedureProgress(
        selectedRoId,
        selectedProcedure.id,
        {
          completed_steps_jsonb: completedSteps,
          recorded_torques_jsonb,
          notes: progressNotes.trim() || null,
        },
      );
      setProgressRecord(res.progress);
      setStatusMsg(
        `Saved RO step & torque verification (${res.progress.completed_steps_jsonb.length}/${selectedProcedure.steps_jsonb.length} steps, ${res.progress.recorded_torques_jsonb.length} torques recorded).`,
      );
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Failed to persist RO procedure progress.',
      );
    } finally {
      setBusy(false);
    }
  }

  function handleDtcBranch(outcome: 'PASS' | 'FAIL') {
    if (!selectedTree) return;
    const node =
      selectedTree.branches_jsonb.find((n) => n.node_id === currentNodeId) ??
      selectedTree.branches_jsonb[0];
    if (!node) return;

    const nextId =
      outcome === 'PASS' ? node.pass_next_node_id : node.fail_next_node_id;
    const conclusionText =
      outcome === 'PASS' ? node.pass_conclusion : node.fail_conclusion;

    if (nextId && selectedTree.branches_jsonb.some((n) => n.node_id === nextId)) {
      setCurrentNodeId(nextId);
      setLeafConclusion(null);
    } else {
      setLeafConclusion({
        outcome,
        text:
          conclusionText ||
          (outcome === 'PASS'
            ? 'Circuit / component passed diagnostic check.'
            : 'Diagnostic check failed — repair or replace defective component.'),
        fixTitle: node.recommended_fix_title ?? null,
        parts: node.recommended_parts_jsonb ?? [],
        hours: node.typical_hours ?? null,
      });
    }
  }

  async function handleAddConfirmedFixToRo(fix: ConfirmedFixDto) {
    if (!selectedRoId) {
      setErrorMsg(
        'Select an active Repair Order in the top context bar before adding a Confirmed Fix to an estimate.',
      );
      return;
    }

    setBusy(true);
    setErrorMsg(null);
    setAddedToRoBanner(null);
    try {
      const targetRo = activeRos.find((r) => r.id === selectedRoId);
      const res = await repairInfoApi.addConfirmedFixToRo(fix.id, {
        ro_id: selectedRoId,
        expected_version: targetRo?.version,
      });
      setAddedToRoBanner({
        roId: res.ro_id,
        fixTitle: fix.fix_title,
        linesCount: res.added_lines_count,
      });
      dispatchApi
        .list()
        .then((d) => setActiveRos(normalizeDispatchCards(d)))
        .catch(() => undefined);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to add confirmed fix to repair order.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleCommercialHydrate() {
    setCommercialHydrating(true);
    setCommercial428Banner(null);
    setErrorMsg(null);
    try {
      const parsedYear = year.trim()
        ? Number.parseInt(year.trim(), 10)
        : 2020;
      const res = await repairInfoApi.hydrateCommercialRepairInfo({
        provider: commercialProvider,
        mode: commercialMode,
        kind: 'all',
        year: Number.isFinite(parsedYear) ? parsedYear : 2020,
        make: make.trim() || 'Honda',
        model: model.trim() || 'Accord',
        engine: engine.trim() || undefined,
        keyword: searchQuery.trim() || dtcCodeFilter.trim() || 'service',
      });
      setCommercialResult(res);
      setSelectedHydratedDiagramIdx(0);
    } catch (err) {
      if (err instanceof ApiError && err.status === 428) {
        setCommercial428Banner(err.message);
        setCommercialResult(null);
      } else {
        setErrorMsg(
          err instanceof ApiError
            ? err.message
            : 'Commercial repair adapter request failed.',
        );
      }
    } finally {
      setCommercialHydrating(false);
    }
  }

  const activeNode = useMemo(() => {
    if (!selectedTree || selectedTree.branches_jsonb.length === 0) return null;
    return (
      selectedTree.branches_jsonb.find((n) => n.node_id === currentNodeId) ??
      selectedTree.branches_jsonb[0] ??
      null
    );
  }, [selectedTree, currentNodeId]);

  const { session } = useCounterShell();
  const isTech = session?.activeShop.role_code === 'TECH';
  const completedStepCount = completedSteps.length;
  const totalStepCount = selectedProcedure?.steps_jsonb.length ?? 0;
  const isHdContext = isHeavyDutyVehicleLabel(make, model);
  const showTorqueSafetyBanner = Boolean(
    selectedProcedure &&
      (selectedProcedure.is_generic_sop ||
        selectedProcedure.torque_verified_for_vehicle === false ||
        isHdContext),
  );

  return (
    <div
      data-testid="z57-z59-repair-info"
      className="flex flex-col gap-4 min-w-0 overflow-x-clip"
    >
      {isTech && (
        <div
          data-testid="z70-back-to-bay-bar"
          className="rounded-lg border-2 border-[var(--accent-solid)] bg-[var(--bg-surface)] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2"
        >
          <Link
            href="/bay"
            className="min-h-[44px] px-3.5 py-2 rounded-lg bg-[var(--accent-solid)] text-[var(--accent-solid-fg)] text-sm font-bold inline-flex items-center gap-2 hover:opacity-95"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>← Back to Bay Workbench</span>
          </Link>
          <span className="text-xs sm:text-sm font-medium text-[var(--text-secondary)]">
            Shop Repair Library · Wiring, Torque &amp; Diagnostic Flowcharts
          </span>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-lg sm:text-xl font-bold text-[var(--text-primary)] flex items-center gap-2">
            <BookOpenCheck
              className="h-5 w-5 text-[var(--accent-primary)] shrink-0"
              aria-hidden="true"
            />
            <span>Repair Info &amp; Wiring Library</span>
          </h1>
          <p className="text-xs sm:text-sm text-[var(--text-secondary)]">
            Interactive wiring diagrams, step-by-step repair checklists &amp; torque specs, and diagnostic fault trees.
          </p>
        </div>

        <Button
          type="button"
          variant="secondary"
          size="md"
          loading={loading}
          onClick={() => void loadAllRepairInfo()}
          leftIcon={<RefreshCw className="h-4 w-4" aria-hidden="true" />}
          className="min-h-[44px]"
        >
          Refresh Workspace
        </Button>
      </div>

      {/* Top Vehicle & RO Context Bar */}
      <Card
        density="compact"
        padding="md"
        data-testid="repair-info-context-bar"
        className="flex flex-col gap-3 min-w-0"
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5 items-end">
          <div className="lg:col-span-3">
            <Select
              label="Active Repair Order (Progress & Add-to-RO)"
              touchSize
              value={selectedRoId}
              onChange={(e) => {
                const nextId = e.target.value;
                setSelectedRoId(nextId);
              }}
              data-testid="repair-info-ro-select"
              options={[
                { value: '', label: 'Reference Only (No RO Selected)' },
                ...activeRos.map((ro) => ({
                  value: ro.id,
                  label: `RO #${ro.ro_number} · ${ro.vehicle_label}`,
                })),
              ]}
            />
          </div>
          <div className="lg:col-span-1">
            <Input
              label="Year"
              touchSize
              type="number"
              mono
              placeholder="2020"
              value={year}
              onChange={(e) => setYear(e.target.value)}
              data-testid="repair-info-year-input"
            />
          </div>
          <div className="lg:col-span-2">
            <Input
              label="Make"
              touchSize
              placeholder="Honda"
              value={make}
              onChange={(e) => setMake(e.target.value)}
              data-testid="repair-info-make-input"
            />
          </div>
          <div className="lg:col-span-2">
            <Input
              label="Model"
              touchSize
              placeholder="Accord"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              data-testid="repair-info-model-input"
            />
          </div>
          <div className="lg:col-span-2">
            <Input
              label="DTC Code"
              touchSize
              mono
              placeholder="P0420"
              value={dtcCodeFilter}
              onChange={(e) => setDtcCodeFilter(e.target.value.toUpperCase())}
              data-testid="repair-info-dtc-input"
            />
          </div>
          <div className="lg:col-span-2">
            <Input
              label="Keyword"
              touchSize
              placeholder="Alternator, CAN, brake..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              data-testid="repair-info-search-input"
            />
          </div>
        </div>

        {/* Workspace Tab Bar */}
        <div
          role="tablist"
          aria-label="Repair Info Engine Sections"
          className="flex flex-wrap gap-2 pt-2 border-t border-[var(--border-subtle)]"
        >
          <Button
            type="button"
            role="tab"
            aria-selected={activeTab === 'wiring'}
            variant={activeTab === 'wiring' ? 'primary' : 'secondary'}
            size="md"
            onClick={() => setActiveTab('wiring')}
            leftIcon={<Zap className="h-4 w-4" aria-hidden="true" />}
            data-testid="repair-info-tab-wiring"
            className="min-h-[44px]"
          >
            Wiring Diagrams ({wiringDiagrams.length})
          </Button>
          <Button
            type="button"
            role="tab"
            aria-selected={activeTab === 'procedures'}
            variant={activeTab === 'procedures' ? 'primary' : 'secondary'}
            size="md"
            onClick={() => setActiveTab('procedures')}
            leftIcon={<Wrench className="h-4 w-4" aria-hidden="true" />}
            data-testid="repair-info-tab-procedures"
            className="min-h-[44px]"
          >
            Repair Procedures &amp; Torque ({procedures.length})
          </Button>
          <Button
            type="button"
            role="tab"
            aria-selected={activeTab === 'fixes'}
            variant={activeTab === 'fixes' ? 'primary' : 'secondary'}
            size="md"
            onClick={() => setActiveTab('fixes')}
            leftIcon={<GitBranch className="h-4 w-4" aria-hidden="true" />}
            data-testid="repair-info-tab-fixes"
            className="min-h-[44px]"
          >
            DTC Trees &amp; Confirmed Fixes ({confirmedFixes.length})
          </Button>
        </div>
      </Card>

      {errorMsg && (
        <div
          role="alert"
          className="rounded-md border border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-medium"
        >
          {errorMsg}
        </div>
      )}

      {statusMsg && (
        <div
          role="status"
          className="rounded-md border border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] px-3 py-2 text-xs font-medium"
        >
          {statusMsg}
        </div>
      )}

      {/* =================================================================== */}
      {/* Z57: Interactive Wiring Diagrams                                    */}
      {/* =================================================================== */}
      {activeTab === 'wiring' && (
        <section
          data-testid="z57-wiring-panel"
          className="flex flex-col gap-4 min-w-0"
        >
          <Card density="compact" padding="md" className="flex flex-col gap-3">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="w-full sm:w-64">
                <Select
                  label="System Filter"
                  touchSize
                  value={wiringCategory}
                  onChange={(e) => setWiringCategory(e.target.value)}
                  data-testid="wiring-category-select"
                  options={WIRING_SYSTEM_CATEGORIES}
                />
              </div>

              <Button
                type="button"
                variant="primary"
                size="md"
                onClick={() => {
                  setUploadError(null);
                  setUploadOpen(true);
                }}
                leftIcon={<FileCode2 className="h-4 w-4" aria-hidden="true" />}
                data-testid="wiring-upload-open-btn"
                className="min-h-[44px]"
              >
                Upload Custom SVG
              </Button>
            </div>

            <div
              data-testid="wiring-diagram-list"
              className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2"
            >
              {wiringDiagrams.map((diag) => {
                const selected = diag.id === selectedDiagramId;
                return (
                  <div
                    key={diag.id}
                    className={[
                      'rounded-md border p-2.5 flex items-start justify-between gap-2 transition-colors',
                      selected
                        ? 'border-[var(--accent-primary)] bg-[var(--bg-surface-alt)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]',
                    ].join(' ')}
                  >
                    <button
                      type="button"
                      data-testid={`wiring-diagram-item-${diag.id}`}
                      onClick={() => setSelectedDiagramId(diag.id)}
                      className="flex-1 min-w-0 text-left flex flex-col gap-1 cursor-pointer"
                    >
                      <span className="text-xs font-bold text-[var(--text-primary)] truncate">
                        {diag.title}
                      </span>
                      <div className="flex flex-wrap items-center gap-1">
                        <Badge variant="outline" size="sm" mono>
                          {diag.system_category}
                        </Badge>
                        <Badge
                          variant={diag.shop_id ? 'accent' : 'neutral'}
                          size="sm"
                          mono
                        >
                          {diag.source_type}
                        </Badge>
                      </div>
                    </button>
                    {diag.shop_id && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="compact"
                        disabled={busy}
                        onClick={() => void handleDeleteCustomDiagram(diag.id)}
                        aria-label={`Delete diagram ${diag.title}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
          </Card>

          <InteractiveWiringViewer diagram={selectedDiagram} />
        </section>
      )}

      {/* =================================================================== */}
      {/* Z58: Step-by-Step Repair Procedures & Torque Verification           */}
      {/* =================================================================== */}
      {activeTab === 'procedures' && (
        <section
          data-testid="z58-procedures-panel"
          className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start min-w-0"
        >
          {/* Left Procedure Selector */}
          <Card
            density="compact"
            padding="md"
            className="lg:col-span-4 flex flex-col gap-3 min-w-0"
          >
            <Select
              label="Procedure System"
              touchSize
              value={procedureCategory}
              onChange={(e) => setProcedureCategory(e.target.value)}
              data-testid="procedure-category-select"
              options={PROCEDURE_SYSTEM_CATEGORIES}
            />

            <Button
              type="button"
              variant="secondary"
              size="md"
              onClick={() => setFsmImportOpen(true)}
              leftIcon={<FileUp className="h-4 w-4" aria-hidden="true" />}
              data-testid="fsm-import-open-btn"
              className="min-h-[44px]"
            >
              Import from FSM Manual
            </Button>

            <div
              data-testid="procedure-list"
              className="flex flex-col gap-1.5 max-h-[540px] overflow-y-auto"
            >
              {procedures.map((proc) => {
                const selected = proc.id === selectedProcedureId;
                return (
                  <button
                    key={proc.id}
                    type="button"
                    data-testid={`procedure-item-${proc.id}`}
                    onClick={() => setSelectedProcedureId(proc.id)}
                    className={[
                      'w-full text-left rounded-md border p-2.5 min-h-[44px] flex flex-col gap-1 cursor-pointer transition-colors',
                      selected
                        ? 'border-[var(--accent-primary)] bg-[var(--bg-surface-alt)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-alt)]',
                    ].join(' ')}
                  >
                    <span className="text-[13px] font-bold text-[var(--text-primary)]">
                      {proc.title}
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      <Badge variant="outline" size="sm" mono>
                        {proc.system_category}
                      </Badge>
                      <Badge variant="neutral" size="sm" mono>
                        {proc.estimated_hours.toFixed(1)}h
                      </Badge>
                      {proc.shop_id && (
                        <Badge variant="accent" size="sm" mono>
                          {proc.source_type}
                        </Badge>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </Card>

          {/* Right Procedure Workspace */}
          <Card
            density="compact"
            padding="md"
            className="lg:col-span-8 flex flex-col gap-4 min-w-0"
          >
            {!selectedProcedure ? (
              <div className="p-6 text-center text-xs text-[var(--text-secondary)]">
                Select a repair procedure on the left or import one from a shop FSM PDF manual.
              </div>
            ) : (
              <>
                <CardHeader className="flex-wrap gap-2 mb-0 pb-2 border-b border-[var(--border-subtle)]">
                  <div className="min-w-0">
                    <CardTitle>{selectedProcedure.title}</CardTitle>
                    <div className="flex flex-wrap items-center gap-2 mt-1 text-xs text-[var(--text-secondary)]">
                      <Badge variant="outline" size="sm" mono>
                        {selectedProcedure.system_category}
                      </Badge>
                      <span className="tabular-nums">
                        Est. Labor: {selectedProcedure.estimated_hours.toFixed(2)} hr
                      </span>
                      <span
                        data-testid="procedure-progress-summary"
                        className="font-semibold text-[var(--text-primary)] tabular-nums"
                      >
                        Steps: {completedStepCount}/{totalStepCount} complete
                        {progressRecord?.updated_at
                          ? ` · Saved ${new Date(progressRecord.updated_at).toLocaleTimeString()}`
                          : ''}
                      </span>
                    </div>
                  </div>

                  <Button
                    type="button"
                    variant="primary"
                    size="md"
                    loading={busy}
                    disabled={!selectedRoId}
                    onClick={() => void handleSaveProgress()}
                    data-testid="procedure-save-progress-btn"
                    className="min-h-[44px]"
                  >
                    Save Progress to RO
                  </Button>
                </CardHeader>

                {showTorqueSafetyBanner && (
                  <div
                    role="alert"
                    data-testid="z70-torque-safety-banner"
                    className="rounded-lg border-2 border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)] px-3.5 py-2.5 flex items-start gap-2.5 text-xs sm:text-sm font-semibold"
                  >
                    <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <div>
                      <div>
                        Generic Shop Reference — Verify Vehicle-Specific Torque in OEM / ALLDATA / Mitchell 1 Before Tightening
                      </div>
                      {selectedProcedure?.torque_safety_warning && (
                        <div className="text-xs font-medium mt-0.5 opacity-90">
                          {selectedProcedure.torque_safety_warning}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Cautions & Warnings */}
                {selectedProcedure.cautions_jsonb.length > 0 && (
                  <div
                    data-testid="procedure-cautions-list"
                    className="flex flex-col gap-1.5"
                  >
                    {selectedProcedure.cautions_jsonb.map((c, idx) => (
                      <div
                        key={idx}
                        className={[
                          'rounded-md border px-3 py-2 text-xs flex items-start gap-2',
                          c.severity === 'WARNING'
                            ? 'border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)]'
                            : c.severity === 'CAUTION'
                              ? 'border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)]'
                              : 'border-[var(--border-strong)] bg-[var(--bg-surface-alt)] text-[var(--text-primary)]',
                        ].join(' ')}
                      >
                        <AlertTriangle
                          className="h-4 w-4 shrink-0 mt-0.5"
                          aria-hidden="true"
                        />
                        <span>
                          <strong>{c.severity}:</strong> {c.text}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {/* Special Tools */}
                {selectedProcedure.special_tools_jsonb.length > 0 && (
                  <div
                    data-testid="procedure-special-tools"
                    className="flex flex-wrap items-center gap-1.5 text-xs"
                  >
                    <span className="font-bold text-[var(--text-secondary)]">
                      Special Tools:
                    </span>
                    {selectedProcedure.special_tools_jsonb.map((tool, idx) => (
                      <Badge key={idx} variant="neutral" size="sm">
                        {tool}
                      </Badge>
                    ))}
                  </div>
                )}

                {/* Ordered Step Checklist */}
                <div
                  data-testid="procedure-steps-list"
                  className="flex flex-col gap-2"
                >
                  <div className="text-xs font-bold uppercase tracking-wide text-[var(--text-secondary)]">
                    Procedure Steps
                  </div>
                  {selectedProcedure.steps_jsonb.map((step) => {
                    const checked = completedSteps.some(
                      (s) => s.step_number === step.step_number,
                    );
                    return (
                      <label
                        key={step.step_number}
                        className={[
                          'rounded-md border p-3 flex items-start gap-3 cursor-pointer transition-colors',
                          checked
                            ? 'border-[var(--pass-solid)] bg-[var(--pass-bg)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]',
                        ].join(' ')}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleStep(step.step_number)}
                          data-testid={`procedure-step-toggle-${step.step_number}`}
                          className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--accent-primary)]"
                        />
                        <div className="min-w-0 flex-1 flex flex-col gap-1">
                          <div className="text-xs font-bold text-[var(--text-primary)]">
                            Step {step.step_number}: {step.title}
                          </div>
                          <p className="text-xs text-[var(--text-secondary)] whitespace-pre-wrap">
                            {step.instruction}
                          </p>
                          {(step.torque_key || step.tool_hint || step.verification_note) && (
                            <div className="flex flex-wrap items-center gap-1.5 pt-1 text-[13px]">
                              {step.torque_key && (
                                <Badge variant="accent" size="sm" mono>
                                  Torque: {step.torque_key}
                                </Badge>
                              )}
                              {step.tool_hint && (
                                <Badge variant="neutral" size="sm">
                                  Tool: {step.tool_hint}
                                </Badge>
                              )}
                              {step.verification_note && (
                                <span className="text-[var(--text-secondary)]">
                                  Verify: {step.verification_note}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </label>
                    );
                  })}
                </div>

                {/* Torque Specs & Actual Verification Table */}
                <div
                  data-testid="procedure-torque-table"
                  className="flex flex-col gap-2 pt-2 border-t border-[var(--border-subtle)]"
                >
                  <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-[var(--text-secondary)]">
                    <Gauge className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
                    <span>Fastener Torque Specifications &amp; RO Verification</span>
                  </div>

                  {selectedProcedure.torque_specs_jsonb.length === 0 ? (
                    <div className="text-xs text-[var(--text-muted)]">
                      No structured torque specifications defined on this template.
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs border-collapse">
                        <thead>
                          <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)]">
                            <th className="py-2 pr-3 font-semibold">Fastener</th>
                            <th className="py-2 pr-3 font-semibold">Target Spec</th>
                            <th className="py-2 pr-3 font-semibold">Actual Torque</th>
                            <th className="py-2 pr-3 font-semibold">Unit</th>
                            <th className="py-2 font-semibold">Spec Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {selectedProcedure.torque_specs_jsonb.map((spec, idx) => {
                            const draft = torqueDrafts[idx] ?? {
                              value: '',
                              unit: 'FT_LB' as TorqueUnit,
                            };
                            const { target } = computeTargetInUnit(spec, draft.unit);
                            const parsedActual = draft.value
                              ? Number.parseFloat(draft.value)
                              : Number.NaN;
                            const hasValue =
                              Number.isFinite(parsedActual) && parsedActual > 0;
                            const inSpec = hasValue
                              ? isTorqueWithinSpec(parsedActual, target)
                              : null;

                            return (
                              <tr
                                key={`${spec.fastener}-${idx}`}
                                className="border-b border-[var(--border-subtle)] last:border-b-0"
                              >
                                <td className="py-2 pr-3">
                                  <div className="font-bold text-[var(--text-primary)]">
                                    {spec.fastener}
                                  </div>
                                  {spec.sequence_note && (
                                    <div className="text-[13px] text-[var(--text-secondary)]">
                                      {spec.sequence_note}
                                    </div>
                                  )}
                                </td>
                                <td className="py-2 pr-3 mono-code tabular-nums">
                                  {[
                                    spec.spec_ft_lb !== null &&
                                    spec.spec_ft_lb !== undefined
                                      ? `${spec.spec_ft_lb} ft-lb`
                                      : null,
                                    spec.spec_nm !== null &&
                                    spec.spec_nm !== undefined
                                      ? `${spec.spec_nm} Nm`
                                      : null,
                                    spec.spec_in_lb !== null &&
                                    spec.spec_in_lb !== undefined
                                      ? `${spec.spec_in_lb} in-lb`
                                      : null,
                                  ]
                                    .filter(Boolean)
                                    .join(' / ') || 'Per spec'}
                                </td>
                                <td className="py-2 pr-3 w-32">
                                  <Input
                                    aria-label={`Actual torque for ${spec.fastener}`}
                                    touchSize
                                    type="number"
                                    step="0.1"
                                    mono
                                    value={draft.value}
                                    onChange={(e) =>
                                      setTorqueDrafts((prev) => ({
                                        ...prev,
                                        [idx]: {
                                          unit: prev[idx]?.unit ?? draft.unit,
                                          value: e.target.value,
                                        },
                                      }))
                                    }
                                    data-testid={`torque-actual-input-${idx}`}
                                  />
                                </td>
                                <td className="py-2 pr-3 w-32">
                                  <Select
                                    aria-label={`Torque unit for ${spec.fastener}`}
                                    touchSize
                                    value={draft.unit}
                                    onChange={(e) =>
                                      setTorqueDrafts((prev) => ({
                                        ...prev,
                                        [idx]: {
                                          value: prev[idx]?.value ?? draft.value,
                                          unit: e.target.value as TorqueUnit,
                                        },
                                      }))
                                    }
                                    data-testid={`torque-unit-select-${idx}`}
                                    options={[
                                      { value: 'FT_LB', label: 'ft-lb' },
                                      { value: 'NM', label: 'Nm' },
                                      { value: 'IN_LB', label: 'in-lb' },
                                    ]}
                                  />
                                </td>
                                <td className="py-2">
                                  <Badge
                                    variant={
                                      inSpec === null
                                        ? 'neutral'
                                        : inSpec
                                          ? 'pass'
                                          : 'urgent'
                                    }
                                    size="sm"
                                    mono
                                    data-testid={`torque-spec-badge-${idx}`}
                                  >
                                    {inSpec === null
                                      ? 'UNRECORDED'
                                      : inSpec
                                        ? 'In Spec'
                                        : 'Out of Spec'}
                                  </Badge>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </>
            )}
          </Card>
        </section>
      )}

      {/* =================================================================== */}
      {/* Z59: DTC Trees, Confirmed Fixes & Commercial Hydration              */}
      {/* =================================================================== */}
      {activeTab === 'fixes' && (
        <section
          data-testid="z59-fixes-panel"
          className="flex flex-col gap-4 min-w-0"
        >
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start min-w-0">
            {/* Left: Interactive DTC Decision Tree */}
            <Card
              density="compact"
              padding="md"
              className="lg:col-span-5 flex flex-col gap-3 min-w-0"
            >
              <CardHeader className="mb-0 pb-2 border-b border-[var(--border-subtle)]">
                <CardTitle className="flex items-center gap-2">
                  <GitBranch
                    className="h-4 w-4 text-[var(--accent-primary)]"
                    aria-hidden="true"
                  />
                  <span>Interactive DTC Diagnostic Tree</span>
                </CardTitle>
              </CardHeader>

              <Select
                label="Select DTC Diagnostic Flow"
                touchSize
                value={selectedTreeId}
                onChange={(e) => setSelectedTreeId(e.target.value)}
                data-testid="dtc-tree-selector"
                options={
                  dtcTrees.length === 0
                    ? [{ value: '', label: 'No matching DTC trees' }]
                    : dtcTrees.map((t) => ({
                        value: t.id,
                        label: `${t.dtc_code} · ${t.title}`,
                      }))
                }
              />

              {selectedTree && (
                <div className="flex flex-col gap-2.5">
                  <p className="text-xs text-[var(--text-secondary)]">
                    {selectedTree.summary}
                  </p>

                  {activeNode && !leafConclusion && (
                    <div
                      data-testid="dtc-tree-node-card"
                      className="rounded-lg border-2 border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <Badge variant="accent" size="sm" mono>
                          Step {activeNode.step_order} · {activeNode.test_type}
                        </Badge>
                        <Button
                          type="button"
                          variant="ghost"
                          size="md"
                          onClick={() => {
                            setLeafConclusion(null);
                            setCurrentNodeId(
                              selectedTree.branches_jsonb[0]?.node_id ?? null,
                            );
                          }}
                          data-testid="dtc-branch-reset-btn"
                          className="min-h-[44px]"
                        >
                          Reset Tree
                        </Button>
                      </div>

                      <div className="text-xs font-semibold text-[var(--text-primary)]">
                        {activeNode.instruction}
                      </div>
                      <div className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface-alt)] px-2.5 py-1.5 text-xs">
                        <strong>Expected Spec:</strong>{' '}
                        <span className="mono-code">{activeNode.expected_spec}</span>
                      </div>

                      <div className="flex flex-wrap gap-2 pt-1">
                        <Button
                          type="button"
                          variant="pass"
                          size="md"
                          onClick={() => handleDtcBranch('PASS')}
                          data-testid="dtc-branch-pass-btn"
                          className="min-h-[44px]"
                        >
                          Test Passed (Within Spec)
                        </Button>
                        <Button
                          type="button"
                          variant="danger"
                          size="md"
                          onClick={() => handleDtcBranch('FAIL')}
                          data-testid="dtc-branch-fail-btn"
                          className="min-h-[44px]"
                        >
                          Test Failed (Out of Spec)
                        </Button>
                      </div>
                    </div>
                  )}

                  {leafConclusion && (
                    <div
                      data-testid="dtc-tree-conclusion-card"
                      className={[
                        'rounded-lg border-2 p-3 flex flex-col gap-2 text-xs',
                        leafConclusion.outcome === 'PASS'
                          ? 'border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)]'
                          : 'border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)]',
                      ].join(' ')}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <Badge
                          variant={
                            leafConclusion.outcome === 'PASS' ? 'pass' : 'urgent'
                          }
                          size="sm"
                          mono
                        >
                          {leafConclusion.outcome} CONCLUSION
                        </Badge>
                        <Button
                          type="button"
                          variant="secondary"
                          size="compact"
                          onClick={() => {
                            setLeafConclusion(null);
                            setCurrentNodeId(
                              selectedTree.branches_jsonb[0]?.node_id ?? null,
                            );
                          }}
                          data-testid="dtc-branch-reset-btn"
                        >
                          Reset Tree
                        </Button>
                      </div>
                      <p className="font-semibold">{leafConclusion.text}</p>
                      {leafConclusion.fixTitle && (
                        <div>
                          <strong>Recommended Fix:</strong> {leafConclusion.fixTitle}
                          {leafConclusion.hours ? ` (${leafConclusion.hours}h)` : ''}
                        </div>
                      )}
                      {leafConclusion.parts.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {leafConclusion.parts.map((pt, i) => (
                            <Badge key={i} variant="neutral" size="sm">
                              {pt.description} x{pt.qty}
                            </Badge>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </Card>

            {/* Right: Shop Confirmed Fixes */}
            <Card
              density="compact"
              padding="md"
              className="lg:col-span-7 flex flex-col gap-3 min-w-0"
            >
              <CardHeader className="mb-0 pb-2 border-b border-[var(--border-subtle)]">
                <CardTitle className="flex items-center gap-2">
                  <CheckCircle2
                    className="h-4 w-4 text-[var(--pass-fg)]"
                    aria-hidden="true"
                  />
                  <span>Shop Confirmed Fixes (Verified Closed-RO History)</span>
                </CardTitle>
              </CardHeader>

              {addedToRoBanner && (
                <div
                  data-testid="confirmed-fix-added-banner"
                  role="status"
                  className="rounded-md border border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2"
                >
                  <span>
                    Added <strong>{addedToRoBanner.fixTitle}</strong> (
                    {addedToRoBanner.linesCount} job lines) to Repair Order.
                  </span>
                  <Link
                    href={`/counter/ro/${addedToRoBanner.roId}`}
                    className="font-bold underline hover:no-underline"
                  >
                    Open Updated RO →
                  </Link>
                </div>
              )}

              <div
                data-testid="confirmed-fixes-list"
                className="flex flex-col gap-2.5 max-h-[520px] overflow-y-auto"
              >
                {confirmedFixes.length === 0 ? (
                  <div className="rounded border border-dashed border-[var(--border-subtle)] p-4 text-center text-xs text-[var(--text-secondary)]">
                    No shop confirmed fixes matched your filter yet. Invoicing or closing an RO with active DTCs automatically harvests anonymized verified fixes here.
                  </div>
                ) : (
                  confirmedFixes.map((fix) => (
                    <div
                      key={fix.id}
                      data-testid={`confirmed-fix-card-${fix.id}`}
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2 text-xs"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex flex-col gap-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant="urgent" size="sm" mono>
                              {fix.dtc_code}
                            </Badge>
                            <Badge variant="outline" size="sm" mono>
                              {[
                                fix.year_from ?? fix.year_to ?? '',
                                fix.make,
                                fix.model,
                              ]
                                .filter(Boolean)
                                .join(' ')}
                            </Badge>
                            <Badge variant="pass" size="sm" mono>
                              {fix.success_count} Verified
                            </Badge>
                            <Badge variant="neutral" size="sm" mono>
                              {fix.median_labor_hours.toFixed(2)}h Median
                            </Badge>
                          </div>
                          <div className="text-sm font-bold text-[var(--text-primary)]">
                            {fix.fix_title}
                          </div>
                          <div className="text-[var(--text-secondary)]">
                            Symptom: {fix.symptom}
                          </div>
                        </div>

                        <Button
                          type="button"
                          variant="primary"
                          size="md"
                          loading={busy}
                          onClick={() => void handleAddConfirmedFixToRo(fix)}
                          leftIcon={<Plus className="h-4 w-4" aria-hidden="true" />}
                          data-testid={`confirmed-fix-add-to-ro-btn-${fix.id}`}
                          className="min-h-[44px]"
                        >
                          Add to RO Estimate
                        </Button>
                      </div>

                      {fix.verified_parts_jsonb.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-[var(--border-subtle)]">
                          <span className="font-semibold text-[var(--text-muted)]">
                            Verified Parts:
                          </span>
                          {fix.verified_parts_jsonb.map((p, idx) => (
                            <Badge key={idx} variant="neutral" size="sm">
                              {p.brand ? `${p.brand} ` : ''}
                              {p.description}
                              {p.sku ? ` (${p.sku})` : ''} x{p.qty}
                              {p.unit_price_cents !== null &&
                              p.unit_price_cents !== undefined
                                ? ` · ${formatCents(p.unit_price_cents)}`
                                : ''}
                            </Badge>
                          ))}
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            </Card>
          </div>

          {/* Commercial Adapter Hydration Panel */}
          <Card
            density="compact"
            padding="md"
            data-testid="commercial-hydrate-panel"
            className="flex flex-col gap-3 min-w-0"
          >
            <CardHeader className="flex-wrap gap-2 mb-0">
              <div className="flex flex-wrap items-center gap-2">
                <Cpu
                  className="h-4 w-4 text-[var(--accent-primary)] shrink-0"
                  aria-hidden="true"
                />
                <CardTitle>
                  BYO Commercial Adapter Hydration (MOTOR / Autodata / HaynesPro)
                </CardTitle>
                {(commercialMode === 'SANDBOX' || commercialResult?.is_sandbox) && (
                  <Badge
                    variant="warn"
                    size="sm"
                    mono
                    data-testid="commercial-sandbox-badge"
                  >
                    SANDBOX PREVIEW — NOT LIVE COMMERCIAL OEM DATA
                  </Badge>
                )}
              </div>

              <div className="flex flex-wrap items-end gap-2">
                <div className="w-40">
                  <Select
                    aria-label="Commercial Provider"
                    touchSize
                    value={commercialProvider}
                    onChange={(e) =>
                      setCommercialProvider(
                        e.target.value as CommercialLaborProvider,
                      )
                    }
                    data-testid="commercial-provider-select"
                    options={[
                      { value: 'motor_daas', label: 'MOTOR DaaS' },
                      { value: 'autodata', label: 'Autodata' },
                      { value: 'haynespro', label: 'HaynesPro' },
                    ]}
                  />
                </div>
                <div className="w-44">
                  <Select
                    aria-label="Commercial Hydration Mode"
                    touchSize
                    value={commercialMode}
                    onChange={(e) =>
                      setCommercialMode(e.target.value as CommercialHydrateMode)
                    }
                    data-testid="commercial-mode-select"
                    options={[
                      { value: 'LIVE', label: 'Live Account' },
                      { value: 'SANDBOX', label: 'Sandbox (Preview)' },
                    ]}
                  />
                </div>
                <Button
                  type="button"
                  variant="primary"
                  size="md"
                  loading={commercialHydrating}
                  onClick={() => void handleCommercialHydrate()}
                  leftIcon={<Search className="h-4 w-4" aria-hidden="true" />}
                  data-testid="commercial-hydrate-btn"
                  className="min-h-[44px]"
                >
                  Load Shop Repair Library
                </Button>
              </div>
            </CardHeader>

            {commercial428Banner && (
              <div
                data-testid="commercial-428-banner"
                role="alert"
                className="rounded-md border-2 border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)] px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    <strong>Repair Data Account Required:</strong>{' '}
                    {commercial428Banner} Switch mode to Sandbox to preview sample data.
                  </span>
                </div>
                <Link
                  href="/counter/settings"
                  className="font-bold underline hover:no-underline shrink-0"
                >
                  Configure Keys in Settings →
                </Link>
              </div>
            )}

            {commercialResult && (
              <div
                data-testid="commercial-results-list"
                className="flex flex-col gap-3 pt-2 border-t border-[var(--border-subtle)]"
              >
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {commercialResult.procedures.map((proc, idx) => (
                    <div
                      key={idx}
                      className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-xs flex flex-col gap-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-[var(--text-primary)]">
                          {proc.title}
                        </span>
                        <Badge variant="neutral" size="sm" mono>
                          {proc.estimated_hours.toFixed(2)}h
                        </Badge>
                      </div>
                      <div className="text-xs text-[var(--text-secondary)]">
                        {proc.source} · {proc.steps.length} steps ·{' '}
                        {proc.torque_specs.length} torque specs
                      </div>
                    </div>
                  ))}

                  {commercialResult.component_locations.map((loc, idx) => (
                    <div
                      key={idx}
                      className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-xs flex flex-col gap-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-[var(--text-primary)]">
                          {loc.component_name}
                        </span>
                        <Badge variant="outline" size="sm" mono>
                          {loc.bay_zone}
                        </Badge>
                      </div>
                      <div className="text-xs text-[var(--text-secondary)]">
                        {loc.access_notes}
                      </div>
                    </div>
                  ))}
                </div>

                {commercialResult.wiring_diagrams.length > 0 && (
                  <div className="flex flex-col gap-2">
                    <div className="flex flex-wrap gap-1.5">
                      {commercialResult.wiring_diagrams.map((wd, idx) => (
                        <Button
                          key={idx}
                          type="button"
                          size="compact"
                          variant={
                            selectedHydratedDiagramIdx === idx
                              ? 'primary'
                              : 'secondary'
                          }
                          onClick={() => setSelectedHydratedDiagramIdx(idx)}
                        >
                          {wd.title}
                        </Button>
                      ))}
                    </div>
                    {commercialResult.wiring_diagrams[selectedHydratedDiagramIdx] && (
                      <InteractiveWiringViewer
                        title={
                          commercialResult.wiring_diagrams[
                            selectedHydratedDiagramIdx
                          ]!.title
                        }
                        systemCategory={
                          commercialResult.wiring_diagrams[
                            selectedHydratedDiagramIdx
                          ]!.system_category
                        }
                        svgContent={
                          commercialResult.wiring_diagrams[
                            selectedHydratedDiagramIdx
                          ]!.svg_content
                        }
                        pinouts={
                          commercialResult.wiring_diagrams[
                            selectedHydratedDiagramIdx
                          ]!.pinouts
                        }
                        wireLegend={
                          commercialResult.wiring_diagrams[
                            selectedHydratedDiagramIdx
                          ]!.wire_legend
                        }
                      />
                    )}
                  </div>
                )}
              </div>
            )}
          </Card>
        </section>
      )}

      {/* Upload Custom SVG Modal */}
      <ModalSheet
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        title="Upload Shop-Authored Wiring SVG"
        description="Validated against the strict tag/attribute SVG allowlist (422 UNSAFE_SVG_CONTENT blocks script, foreignObject, on*, and external URIs)."
        size="lg"
      >
        <form
          onSubmit={(e) => void handleUploadWiringSvg(e)}
          className="flex flex-col gap-3"
        >
          {uploadError && (
            <div
              data-testid="wiring-upload-error-banner"
              role="alert"
              className="rounded-md border border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold"
            >
              {uploadError}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <Input
              label="Diagram Title *"
              placeholder="e.g. Custom Trailer Brake Controller Harness"
              value={uploadTitle}
              onChange={(e) => setUploadTitle(e.target.value)}
              data-testid="wiring-upload-title-input"
            />
            <Select
              label="Wiring System"
              value={uploadCategory}
              onChange={(e) =>
                setUploadCategory(e.target.value as WiringSystemCategory)
              }
              data-testid="wiring-upload-category-select"
              options={WIRING_SYSTEM_CATEGORIES.filter((c) => c.value !== '').map(
                (c) => ({ value: c.value, label: c.label }),
              )}
            />
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor="wiring-upload-svg-textarea"
              className="text-xs font-semibold text-[var(--text-primary)]"
            >
              SVG Schematic Markup *
            </label>
            <textarea
              id="wiring-upload-svg-textarea"
              rows={7}
              value={uploadSvg}
              onChange={(e) => setUploadSvg(e.target.value)}
              placeholder='<svg viewBox="0 0 400 160" xmlns="http://www.w3.org/2000/svg">...</svg>'
              data-testid="wiring-upload-svg-input"
              className="w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-xs text-[var(--text-primary)]"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
            <Button
              type="button"
              variant="secondary"
              size="compact"
              onClick={() => setUploadOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="compact"
              loading={busy}
              data-testid="wiring-upload-submit-btn"
            >
              Validate &amp; Save Schematic
            </Button>
          </div>
        </form>
      </ModalSheet>

      {/* Import from FSM Manual Modal */}
      <ModalSheet
        open={fsmImportOpen}
        onClose={() => setFsmImportOpen(false)}
        title="Import Repair Procedure from Shop FSM PDF"
        description="Parses your shop's uploaded Factory Service Manual chunks into structured cautions, torque specs, and step checklists."
        size="md"
      >
        <form
          onSubmit={(e) => void handleImportFsm(e)}
          className="flex flex-col gap-3"
        >
          <Select
            label="Shop FSM Document *"
            value={fsmManualId}
            onChange={(e) => setFsmManualId(e.target.value)}
            data-testid="fsm-import-manual-select"
            options={
              manuals.length === 0
                ? [{ value: '', label: 'No FSM manuals uploaded yet' }]
                : manuals.map((m) => ({
                    value: m.id,
                    label: `${m.title}${m.make ? ` (${m.make})` : ''}`,
                  }))
            }
          />
          <Input
            label="Procedure Title (optional override)"
            placeholder="e.g. Rear Caliper Bracket Service"
            value={fsmTitle}
            onChange={(e) => setFsmTitle(e.target.value)}
            data-testid="fsm-import-title-input"
          />
          <Select
            label="System Category"
            value={fsmCategory}
            onChange={(e) =>
              setFsmCategory(e.target.value as ProcedureSystemCategory)
            }
            data-testid="fsm-import-category-select"
            options={PROCEDURE_SYSTEM_CATEGORIES.filter((c) => c.value !== '').map(
              (c) => ({ value: c.value, label: c.label }),
            )}
          />

          <div className="flex justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
            <Button
              type="button"
              variant="secondary"
              size="compact"
              onClick={() => setFsmImportOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="compact"
              loading={busy}
              disabled={!fsmManualId}
              data-testid="fsm-import-submit-btn"
            >
              Parse &amp; Import Procedure
            </Button>
          </div>
        </form>
      </ModalSheet>
    </div>
  );
}
