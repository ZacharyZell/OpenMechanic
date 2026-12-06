'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowLeft,
  BatteryCharging,
  BookOpen,
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Cpu,
  Disc,
  Gauge,
  Mic,
  MicOff,
  MinusCircle,
  OctagonAlert,
  Plus,
  Save,
  Send,
  Trash2,
  Video,
  Wrench,
} from 'lucide-react';
import type {
  BatteryHealthStatus,
  DiagnosticTroubleCode,
  DtcSeverity,
  DtcSystem,
  Inspection,
  InspectionCondition,
  InspectionItem,
  InspectionMedia,
  SparseInspectionItemPatch,
  VehicleHealthMeasurements,
} from '@openmechanic/contracts';
import {
  Badge,
  Button,
  Card,
  Input,
  ModalSheet,
  VehicleHealthVisualCard,
} from '@/components/ui';
import {
  ApiError,
  buildApiUrl,
  dviApi,
  obdApi,
  roApi,
  type ListObdScansResponse,
  type RepairOrderDetailResponse,
} from '@/lib/api-client';
import {
  DTC_STATUS_BADGE_MAP,
  VIN_MATCH_LABELS,
  formatBatteryMv,
  resolveEffectiveVinMatchStatus,
} from '@/lib/obd-client';
import {
  getOrCreateDeviceId,
  validateVideoFile,
} from '@/lib/offline/outbox';
import { useOfflineOutbox } from './OfflineOutboxContext';
import { ObdLiveScannerModal } from './ObdLiveScannerModal';
import { PhotoAnnotatorModal } from './PhotoAnnotatorModal';
import { JobIntelPanel } from '@/components/counter/JobIntelPanel';
import { VehicleQuickSpecsCard } from '@/components/counter/VehicleQuickSpecsCard';

const BRAKE_MEASUREMENT_CHIPS = [
  '2mm',
  '3mm',
  '4mm',
  '6mm',
  '8mm',
  '10mm',
  'Good / Clean',
];

const TIRE_MEASUREMENT_CHIPS = [
  '2/32"',
  '4/32"',
  '5/32"',
  '8/32"',
  '10/32"',
  '35 PSI',
  'Good / Clean',
];

const BATTERY_MEASUREMENT_CHIPS = [
  '12.6V',
  '12.4V',
  '12.1V',
  '11.8V',
  'Good / Clean',
];

const GENERAL_MEASUREMENT_CHIPS = [
  'Good / Clean',
  'Leaking / Worn',
  'Needs Service',
];

function getMeasurementChipsForItem(item: {
  category?: string | null;
  label?: string | null;
}): string[] {
  const haystack = `${item.category ?? ''} ${item.label ?? ''}`.toLowerCase();
  if (/brake|pad|rotor|shoe|drum|caliper/.test(haystack)) {
    return BRAKE_MEASUREMENT_CHIPS;
  }
  if (/tire|tread|wheel|psi|alignment/.test(haystack)) {
    return TIRE_MEASUREMENT_CHIPS;
  }
  if (/battery|12v|alternator|starter|charging/.test(haystack)) {
    return BATTERY_MEASUREMENT_CHIPS;
  }
  return GENERAL_MEASUREMENT_CHIPS;
}

const PHRASE_CHIPS = [
  'Metal-on-metal',
  'Lip on rotor',
  'Fluid dark/burnt',
  'Seeping',
  'Cracked',
  'Play in joint',
];

function extractInspectionPayload(raw: unknown): {
  inspection: Inspection | null;
  items: InspectionItem[];
  media: InspectionMedia[];
  measurements: VehicleHealthMeasurements;
  dtcs: DiagnosticTroubleCode[];
} {
  if (!raw || typeof raw !== 'object') {
    return {
      inspection: null,
      items: [],
      media: [],
      measurements: {},
      dtcs: [],
    };
  }
  const obj = raw as Record<string, unknown>;
  const inspObj = obj.inspection as
    | (Inspection & {
        items?: InspectionItem[];
        media?: InspectionMedia[];
        measurements_jsonb?: VehicleHealthMeasurements;
      })
    | null
    | undefined;
  if (!inspObj) {
    return {
      inspection: null,
      items: [],
      media: [],
      measurements: {},
      dtcs: [],
    };
  }
  const items = Array.isArray(obj.items)
    ? (obj.items as InspectionItem[])
    : Array.isArray(inspObj.items)
      ? inspObj.items
      : [];
  const media = Array.isArray(obj.media)
    ? (obj.media as InspectionMedia[])
    : Array.isArray(inspObj.media)
      ? inspObj.media
      : [];
  const measurements =
    (obj.measurements as VehicleHealthMeasurements | undefined) ??
    inspObj.measurements_jsonb ??
    {};
  const dtcs = Array.isArray(obj.dtcs)
    ? (obj.dtcs as DiagnosticTroubleCode[])
    : [];
  return { inspection: inspObj, items, media, measurements, dtcs };
}

function OutboxThumb({ blob, mediaType, label }: { blob: Blob; mediaType: 'PHOTO' | 'VIDEO'; label: string }) {
  const url = useMemo(() => URL.createObjectURL(blob), [blob]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);

  if (mediaType === 'VIDEO') {
    return (
      <div className="h-20 w-24 rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface-alt)] flex flex-col items-center justify-center text-xs font-bold">
        <Video className="h-5 w-5 mb-1" aria-hidden="true" />
        <span>Video</span>
      </div>
    );
  }
  return (
    <img
      src={url}
      alt={label}
      className="h-20 w-24 rounded-xl border-2 border-[var(--border-strong)] object-cover bg-[var(--bg-surface-alt)]"
    />
  );
}

export function DviBuilder({ roId }: { roId: string }) {
  const {
    isOnline,
    mediaItems: outboxMedia,
    enqueueMedia,
    queuePatch,
    flushNow,
    onMediaSyncedSubscribe,
  } = useOfflineOutbox();

  const [roDetail, setRoDetail] = useState<RepairOrderDetailResponse | null>(null);
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const [items, setItems] = useState<InspectionItem[]>([]);
  const [serverMedia, setServerMedia] = useState<InspectionMedia[]>([]);
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [activeItemId, setActiveItemId] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [conflictBanner, setConflictBanner] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [measureDraft, setMeasureDraft] = useState('');

  // Camera / Annotator state
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const [pendingPhotoFile, setPendingPhotoFile] = useState<Blob | null>(null);

  // Voice dictation state
  const [isListening, setIsListening] = useState(false);

  // Submit Pre-flight modal
  const [submitModalOpen, setSubmitModalOpen] = useState(false);
  const [submittingDvi, setSubmittingDvi] = useState(false);
  const [submittedNotice, setSubmittedNotice] = useState<string | null>(null);

  // V1.5 Tire/Brake/Battery Measurements & OBD-II DTC state
  const [measurements, setMeasurements] = useState<VehicleHealthMeasurements>(
    {},
  );
  const [savingMeasurements, setSavingMeasurements] = useState(false);
  const [measureStatusMsg, setMeasureStatusMsg] = useState<string | null>(null);
  const [dtcs, setDtcs] = useState<DiagnosticTroubleCode[]>([]);
  const [dtcCode, setDtcCode] = useState('');
  const [dtcDesc, setDtcDesc] = useState('');
  const [dtcSystem, setDtcSystem] = useState<DtcSystem>('POWERTRAIN');
  const [dtcSeverity, setDtcSeverity] = useState<DtcSeverity>('WARNING');
  const [dtcNote, setDtcNote] = useState('');
  const [scanText, setScanText] = useState('');
  const [dtcBusy, setDtcBusy] = useState(false);
  const [dtcStatusMsg, setDtcStatusMsg] = useState<string | null>(null);
  const [expandedIntelDtc, setExpandedIntelDtc] = useState<string | null>(null);
  const [obdModalOpen, setObdModalOpen] = useState(false);
  const [obdScansData, setObdScansData] = useState<ListObdScansResponse | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('openObd') === '1') {
      setObdModalOpen(true);
    }
  }, []);

  const loadInspection = useCallback(async () => {
    setErrorMsg(null);
    try {
      const [roRes, inspRes] = await Promise.all([
        roApi.get(roId),
        dviApi.getOrCreateForRo(roId),
      ]);
      setRoDetail(roRes);
      let extracted = extractInspectionPayload(inspRes);
      if (!extracted.inspection) {
        const created = await dviApi.createForRo(roId, {
          template_name: 'Standard 27-Point Safety DVI',
          mode: 'FULL_DVI',
        });
        extracted = extractInspectionPayload(created);
      }
      setInspection(extracted.inspection);
      setItems(extracted.items);
      setServerMedia(extracted.media);
      setMeasurements(extracted.measurements);
      setDtcs(extracted.dtcs);
      if (extracted.inspection) {
        obdApi
          .listScans(extracted.inspection.id)
          .then((obdRes) => setObdScansData(obdRes))
          .catch(() => undefined);
      }
      setActiveItemId((prev) => {
        if (prev && extracted.items.some((i) => i.id === prev)) return prev;
        return extracted.items[0]?.id ?? null;
      });
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Unable to load inspection',
      );
    } finally {
      setLoading(false);
    }
  }, [roId]);

  useEffect(() => {
    void loadInspection();
  }, [loadInspection]);

  // Refresh server media list whenever outbox finishes syncing an item for this inspection
  useEffect(() => {
    return onMediaSyncedSubscribe((synced) => {
      if (inspection && synced.some((s) => s.inspectionId === inspection.id)) {
        void dviApi.getOrCreateForRo(roId).then((res) => {
          const ext = extractInspectionPayload(res);
          if (ext.media.length > 0) setServerMedia(ext.media);
        }).catch(() => undefined);
      }
    });
  }, [inspection, roId, onMediaSyncedSubscribe]);

  function parseOptionalNumber(raw: string): number | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }

  function updateTireField(
    wheel: 'fl' | 'fr' | 'rl' | 'rr',
    field: 'tread_32nds' | 'pressure_psi' | 'dot_code',
    raw: string,
  ) {
    setMeasurements((prev) => ({
      ...prev,
      tires: {
        ...(prev.tires ?? {}),
        [wheel]: {
          ...(prev.tires?.[wheel] ?? {}),
          [field]:
            field === 'dot_code'
              ? raw.trim() || null
              : parseOptionalNumber(raw),
        },
      },
    }));
  }

  function updateBrakeField(
    wheelKey: 'fl_mm' | 'fr_mm' | 'rl_mm' | 'rr_mm',
    raw: string,
  ) {
    setMeasurements((prev) => ({
      ...prev,
      brakes: {
        ...(prev.brakes ?? {}),
        [wheelKey]: parseOptionalNumber(raw),
      },
    }));
  }

  function updateBatteryField(
    field: 'measured_cca' | 'rated_cca' | 'voltage' | 'health_status',
    raw: string,
  ) {
    setMeasurements((prev) => ({
      ...prev,
      battery: {
        ...(prev.battery ?? {}),
        [field]:
          field === 'health_status'
            ? ((raw || null) as BatteryHealthStatus | null)
            : field === 'voltage'
              ? parseOptionalNumber(raw)
              : (() => {
                  const n = parseOptionalNumber(raw);
                  return n !== null ? Math.round(n) : null;
                })(),
      },
    }));
  }

  async function handleSaveMeasurements() {
    if (!inspection) return;
    setSavingMeasurements(true);
    setMeasureStatusMsg(null);
    setErrorMsg(null);
    try {
      const res = await dviApi.updateMeasurements(inspection.id, measurements);
      setMeasurements(res.measurements ?? measurements);
      setMeasureStatusMsg('Saved Tire, Brake & Battery measurements.');
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Failed to save vehicle measurements.',
      );
    } finally {
      setSavingMeasurements(false);
    }
  }

  async function handleAddSingleDtc(e: React.FormEvent) {
    e.preventDefault();
    if (!inspection || !dtcCode.trim()) return;
    setDtcBusy(true);
    setDtcStatusMsg(null);
    setErrorMsg(null);
    try {
      const res = await dviApi.addDtcs(inspection.id, {
        code: dtcCode.trim().toUpperCase(),
        description: dtcDesc.trim() || undefined,
        system: dtcSystem,
        severity: dtcSeverity,
        freeze_frame_note: dtcNote.trim() || null,
      });
      setDtcs(res.dtcs);
      setDtcCode('');
      setDtcDesc('');
      setDtcNote('');
      setDtcStatusMsg(`Added ${res.added_count} DTC code(s).`);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Unable to add OBD-II DTC.',
      );
    } finally {
      setDtcBusy(false);
    }
  }

  async function handleParseScanReport() {
    if (!inspection || !scanText.trim()) return;
    setDtcBusy(true);
    setDtcStatusMsg(null);
    setErrorMsg(null);
    try {
      const res = await dviApi.addDtcs(inspection.id, {
        scan_text: scanText,
        scan_tool_source: 'Bay OBD-II Scan Report',
      });
      setDtcs(res.dtcs);
      setScanText('');
      setDtcStatusMsg(
        `Parsed scan report: added ${res.added_count} OBD-II fault code(s).`,
      );
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'No valid OBD-II codes (e.g. P0420) found in scan text.',
      );
    } finally {
      setDtcBusy(false);
    }
  }

  async function handleDeleteDtc(dtcId: string) {
    if (!inspection) return;
    setDtcBusy(true);
    setErrorMsg(null);
    try {
      await dviApi.deleteDtc(inspection.id, dtcId);
      setDtcs((prev) => prev.filter((d) => d.id !== dtcId));
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to remove DTC.',
      );
    } finally {
      setDtcBusy(false);
    }
  }

  async function handleCreateJobFromDtc(dtcId: string) {
    if (!inspection) return;
    setDtcBusy(true);
    setDtcStatusMsg(null);
    setErrorMsg(null);
    try {
      const res = await dviApi.createJobFromDtc(inspection.id, dtcId, {
        billed_hours: 1,
      });
      setDtcs((prev) => prev.map((d) => (d.id === dtcId ? res.dtc : d)));
      setDtcStatusMsg(`Added Diagnostic Labor job for ${res.dtc.code}.`);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Failed to create diagnostic job.',
      );
    } finally {
      setDtcBusy(false);
    }
  }

  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const item of items) set.add(item.category);
    return ['ALL', ...Array.from(set)];
  }, [items]);

  const filteredItems = useMemo(() => {
    if (selectedCategory === 'ALL') return items;
    return items.filter((i) => i.category === selectedCategory);
  }, [items, selectedCategory]);

  const activeItem = useMemo(
    () =>
      filteredItems.find((i) => i.id === activeItemId) ??
      filteredItems[0] ??
      null,
    [filteredItems, activeItemId],
  );

  // Sync local text inputs when active item changes
  useEffect(() => {
    setNoteDraft(activeItem?.tech_note ?? '');
    setMeasureDraft(activeItem?.measurement_text ?? '');
  }, [activeItem?.id, activeItem?.tech_note, activeItem?.measurement_text]);

  const checkedCount = items.filter((i) => i.condition !== 'UNCHECKED').length;
  const uncheckedItems = items.filter((i) => i.condition === 'UNCHECKED');
  const progressPct =
    items.length > 0 ? Math.round((checkedCount / items.length) * 100) : 0;

  /**
   * Sends a sparse dirty-field PATCH for ONLY the modified field(s).
   * Falls back seamlessly to IndexedDB offline patch queue if offline or network fails.
   */
  async function patchActiveItemFields(
    item: InspectionItem,
    fields: {
      condition?: InspectionCondition;
      measurement_text?: string | null;
      tech_note?: string | null;
    },
  ) {
    if (!inspection) return;
    const nowIso = new Date().toISOString();
    const fieldUpdatedAt: SparseInspectionItemPatch['field_updated_at'] = {};

    if (fields.condition !== undefined) fieldUpdatedAt.condition = nowIso;
    if (fields.measurement_text !== undefined)
      fieldUpdatedAt.measurement_text = nowIso;
    if (fields.tech_note !== undefined) fieldUpdatedAt.tech_note = nowIso;

    const patch: SparseInspectionItemPatch = {
      ...(fields.condition !== undefined ? { condition: fields.condition } : {}),
      ...(fields.measurement_text !== undefined
        ? { measurement_text: fields.measurement_text }
        : {}),
      ...(fields.tech_note !== undefined ? { tech_note: fields.tech_note } : {}),
      field_updated_at: fieldUpdatedAt,
      updated_by_device_id: getOrCreateDeviceId(),
      expected_version: item.version,
    };

    // Optimistic local state update
    setItems((prev) =>
      prev.map((row) =>
        row.id === item.id
          ? {
              ...row,
              ...(fields.condition !== undefined
                ? { condition: fields.condition }
                : {}),
              ...(fields.measurement_text !== undefined
                ? { measurement_text: fields.measurement_text }
                : {}),
              ...(fields.tech_note !== undefined
                ? { tech_note: fields.tech_note }
                : {}),
            }
          : row,
      ),
    );

    if (!isOnline) {
      await queuePatch({
        roId,
        inspectionId: inspection.id,
        itemId: item.id,
        patch,
      });
      return;
    }

    try {
      const res = await dviApi.patchItem(inspection.id, item.id, patch);
      setItems((prev) =>
        prev.map((row) => (row.id === item.id ? res.item : row)),
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setConflictBanner(
          'This RO is invoiced/closed — your DVI update was routed to Needs Advisor Review without losing data.',
        );
        return;
      }
      await queuePatch({
        roId,
        inspectionId: inspection.id,
        itemId: item.id,
        patch,
      });
    }
  }

  async function handleFileSelected(files: FileList | null) {
    if (!files || files.length === 0 || !activeItem || !inspection) return;
    const file = files[0]!;
    setErrorMsg(null);

    if (file.type.startsWith('video/')) {
      const check = await validateVideoFile(file);
      if (!check.ok) {
        setErrorMsg(check.error);
        return;
      }
      await enqueueMedia({
        roId,
        inspectionId: inspection.id,
        inspectionItemId: activeItem.id,
        itemLabel: activeItem.label,
        mediaType: 'VIDEO',
        mimeType: file.type || 'video/mp4',
        blob: file,
        durationSec: check.durationSec,
      });
      return;
    }

    // Open full-screen glove-friendly Photo Annotator Overlay
    setPendingPhotoFile(file);
  }

  async function handleSaveAnnotatedPhoto(result: {
    blob: Blob;
    annotationJson: Record<string, unknown>;
  }) {
    if (!inspection || !activeItem) return;
    await enqueueMedia({
      roId,
      inspectionId: inspection.id,
      inspectionItemId: activeItem.id,
      itemLabel: activeItem.label,
      mediaType: 'PHOTO',
      mimeType: 'image/jpeg',
      blob: result.blob,
      annotationJson: result.annotationJson,
    });
    setPendingPhotoFile(null);
  }

  function handleVoiceDictation() {
    if (typeof window === 'undefined' || !activeItem) return;
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => unknown })
        .SpeechRecognition ??
      (window as unknown as { webkitSpeechRecognition?: new () => unknown })
        .webkitSpeechRecognition;

    if (!SpeechRec) {
      setErrorMsg(
        'Voice dictation is not supported in this browser — use keyboard mic or quick phrase chips.',
      );
      return;
    }

    type RecInstance = {
      lang: string;
      interimResults: boolean;
      maxAlternatives: number;
      onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
      onerror: () => void;
      onend: () => void;
      start: () => void;
    };

    const rec = new SpeechRec() as RecInstance;
    rec.lang = 'en-US';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    setIsListening(true);

    rec.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript?.trim();
      if (transcript && activeItem) {
        const nextNote = noteDraft
          ? `${noteDraft.trim()} ${transcript}`
          : transcript;
        setNoteDraft(nextNote);
        void patchActiveItemFields(activeItem, { tech_note: nextNote });
      }
    };
    rec.onerror = () => setIsListening(false);
    rec.onend = () => setIsListening(false);
    rec.start();
  }

  async function handleConfirmSubmit(markUncheckedAsNa: boolean) {
    if (!inspection) return;
    setSubmittingDvi(true);
    setErrorMsg(null);
    try {
      if (markUncheckedAsNa) {
        for (const item of uncheckedItems) {
          await patchActiveItemFields(item, { condition: 'NA' });
        }
      }
      if (isOnline) {
        await flushNow();
      }
      const res = await dviApi.submit(inspection.id);
      setInspection(res.inspection);
      setSubmitModalOpen(false);
      setSubmittedNotice(
        'DVI submitted to Service Advisor. Any queued offline media will continue syncing automatically.',
      );
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Could not submit DVI right now — queued changes remain safe locally.',
      );
    } finally {
      setSubmittingDvi(false);
    }
  }

  const activeIdx = activeItem
    ? filteredItems.findIndex((i) => i.id === activeItem.id)
    : -1;

  const activeServerMedia = activeItem
    ? serverMedia.filter((m) => m.inspection_item_id === activeItem.id)
    : [];
  const activeQueuedMedia = activeItem
    ? outboxMedia.filter(
        (m) =>
          m.inspectionId === inspection?.id &&
          m.inspectionItemId === activeItem.id,
      )
    : [];

  if (loading) {
    return (
      <Card density="touch" padding="lg">
        <div className="text-base font-semibold text-[var(--text-secondary)]">
          Loading Mobile DVI Builder...
        </div>
      </Card>
    );
  }

  if (!inspection) {
    return (
      <Card density="touch" padding="lg" className="flex flex-col gap-3">
        <h1 className="text-lg font-bold text-[var(--urgent-fg)]">
          Unable to initialize DVI
        </h1>
        <p className="text-sm text-[var(--text-secondary)]">
          {errorMsg || 'Repair order inspection not found.'}
        </p>
        <Link href="/bay" className="inline-flex">
          <Button variant="secondary" size="touch-lg">
            Back to Bay Queue
          </Button>
        </Link>
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-4 pb-24">
      {/* Top Inspection Header + Progress */}
      <Card density="touch" padding="md" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-[14px]">
          <div className="flex items-center gap-[14px] min-w-0">
            <Link
              href="/bay"
              className="min-h-[48px] min-w-[48px] px-3 rounded-lg border-2 border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 font-semibold text-sm hover:bg-[var(--bg-surface-alt)] shrink-0"
            >
              <ArrowLeft className="h-5 w-5" aria-hidden="true" />
              <span>Bay</span>
            </Link>
            <div className="min-w-0">
              <h1 className="text-base sm:text-lg font-bold text-[var(--text-primary)] truncate">
                RO #{roDetail?.ro.ro_number ?? '—'} ·{' '}
                {roDetail
                  ? `${roDetail.vehicle.year ?? ''} ${roDetail.vehicle.make ?? ''} ${roDetail.vehicle.model ?? ''}`.trim()
                  : 'Vehicle DVI'}
              </h1>
              <div className="text-xs sm:text-sm text-[var(--text-secondary)] tabular-nums">
                {inspection.template_name} · {checkedCount}/{items.length} Checked (
                {progressPct}%)
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <Button
              type="button"
              variant="secondary"
              size="touch-lg"
              className="min-h-[48px]"
              onClick={() => setObdModalOpen(true)}
              data-testid="dvi-live-obd-btn"
              leftIcon={<Cpu className="h-5 w-5 text-[var(--accent-primary)]" aria-hidden="true" />}
            >
              Live OBD-II Scan
            </Button>
            <Button
              variant="primary"
              size="touch-lg"
              onClick={() => setSubmitModalOpen(true)}
              data-testid="submit-dvi-btn"
              leftIcon={<Send className="h-5 w-5" aria-hidden="true" />}
            >
              Submit DVI to Advisor
            </Button>
          </div>
        </div>

        {/* Progress Bar */}
        <div
          className="w-full h-3 rounded-full border-2 border-[var(--border-strong)] bg-[var(--bg-canvas)] overflow-hidden"
          role="progressbar"
          aria-label="Inspection progress"
          aria-valuenow={progressPct}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div
            className="h-full bg-[var(--pass-solid)] transition-all"
            style={{ width: `${progressPct}%` }}
          />
        </div>

        {/* Category Filter: collapsed dropdown on < 640px so PASS/MONITOR/URGENT sit above fold */}
        <div className="sm:hidden">
          <label
            htmlFor="dvi-mobile-category-select"
            className="sr-only"
          >
            Filter Category
          </label>
          <select
            id="dvi-mobile-category-select"
            data-testid="dvi-mobile-category-filter"
            value={selectedCategory}
            onChange={(e) => {
              const cat = e.target.value;
              setSelectedCategory(cat);
              const first =
                cat === 'ALL'
                  ? items[0]
                  : items.find((i) => i.category === cat);
              if (first) setActiveItemId(first.id);
            }}
            className="w-full min-h-[48px] px-3 rounded-lg border-2 border-[var(--border-strong)] bg-[var(--bg-canvas)] text-base font-semibold text-[var(--text-primary)]"
          >
            {categories.map((cat) => (
              <option key={cat} value={cat}>
                {cat === 'ALL'
                  ? `Filter Category (All · ${items.length})`
                  : `Category: ${cat}`}
              </option>
            ))}
          </select>
        </div>

        {/* Desktop/Tablet Category Filter Pills (>=48px touch targets, 14px gaps) */}
        <div className="hidden sm:flex flex-wrap gap-[14px]">
          {categories.map((cat) => (
            <Button
              key={cat}
              variant={selectedCategory === cat ? 'primary' : 'secondary'}
              size="touch"
              onClick={() => {
                setSelectedCategory(cat);
                const first =
                  cat === 'ALL'
                    ? items[0]
                    : items.find((i) => i.category === cat);
                if (first) setActiveItemId(first.id);
              }}
            >
              {cat === 'ALL' ? `All (${items.length})` : cat}
            </Button>
          ))}
        </div>
      </Card>

      {submittedNotice && (
        <div
          role="status"
          className="rounded-xl border-2 border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] p-3.5 flex items-center gap-2.5 text-sm sm:text-base font-semibold"
        >
          <CheckCircle2 className="h-5 w-5 shrink-0" aria-hidden="true" />
          <span>{submittedNotice}</span>
        </div>
      )}

      {conflictBanner && (
        <div
          role="alert"
          className="rounded-xl border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] p-3.5 flex items-center gap-2.5 text-sm sm:text-base font-semibold"
        >
          <OctagonAlert className="h-5 w-5 shrink-0" aria-hidden="true" />
          <span>{conflictBanner}</span>
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="rounded-xl border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] p-3.5 flex items-center gap-2.5 text-sm sm:text-base font-semibold"
        >
          <OctagonAlert className="h-5 w-5 shrink-0" aria-hidden="true" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Active Inspection Item Builder (data-testid="z4-dvi-touch") */}
      {activeItem && (
        <Card
          density="touch"
          padding="md"
          data-testid="z4-dvi-touch"
          className="flex flex-col gap-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="text-xs font-bold uppercase tracking-wide text-[var(--text-muted)]">
                {activeItem.category} · Point {activeIdx + 1} of{' '}
                {filteredItems.length}
              </div>
              <h2 className="text-xl font-bold text-[var(--text-primary)] mt-0.5">
                {activeItem.label}
              </h2>
            </div>

            <Button
              variant={activeItem.condition === 'NA' ? 'primary' : 'secondary'}
              size="touch"
              onClick={() =>
                void patchActiveItemFields(activeItem, { condition: 'NA' })
              }
              leftIcon={<MinusCircle className="h-4 w-4" aria-hidden="true" />}
            >
              Mark N/A
            </Button>
          </div>

          {/* 60px-tall [✓ PASS], [! MONITOR], [✕ URGENT] Cluster with 14px Dead-Zone Gutters */}
          <div
            role="radiogroup"
            aria-label={`Condition for ${activeItem.label}`}
            className="grid grid-cols-1 sm:grid-cols-3 gap-[14px]"
          >
            {(
              [
                {
                  value: 'PASS' as const,
                  label: 'PASS',
                  Icon: CheckCircle2,
                  activeClass:
                    'bg-[var(--pass-solid)] text-[var(--pass-solid-fg)] border-[var(--pass-solid)]',
                  idleClass:
                    'bg-[var(--bg-canvas)] text-[var(--pass-fg)] border-[var(--border-strong)] hover:bg-[var(--pass-bg)]',
                },
                {
                  value: 'MONITOR' as const,
                  label: 'MONITOR',
                  Icon: AlertTriangle,
                  activeClass:
                    'bg-[var(--monitor-solid)] text-[var(--monitor-solid-fg)] border-[var(--monitor-solid)]',
                  idleClass:
                    'bg-[var(--bg-canvas)] text-[var(--monitor-fg)] border-[var(--border-strong)] hover:bg-[var(--monitor-bg)]',
                },
                {
                  value: 'URGENT' as const,
                  label: 'URGENT',
                  Icon: OctagonAlert,
                  activeClass:
                    'bg-[var(--urgent-solid)] text-[var(--urgent-solid-fg)] border-[var(--urgent-solid)]',
                  idleClass:
                    'bg-[var(--bg-canvas)] text-[var(--urgent-fg)] border-[var(--border-strong)] hover:bg-[var(--urgent-bg)]',
                },
              ] as const
            ).map(({ value, label, Icon, activeClass, idleClass }) => {
              const selected = activeItem.condition === value;
              return (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  data-testid={`dvi-condition-${value}`}
                  onClick={() =>
                    void patchActiveItemFields(activeItem, { condition: value })
                  }
                  className={[
                    'min-h-[60px] h-[60px] px-4 rounded-xl border-2 font-bold text-base sm:text-lg',
                    'inline-flex items-center justify-center gap-2.5 cursor-pointer select-none',
                    'active:scale-[0.98] transition-transform',
                    selected ? activeClass : idleClass,
                  ].join(' ')}
                >
                  <Icon className="h-6 w-6 shrink-0" aria-hidden="true" />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>

          {/* Quick-Tap Measurement Chips + Input */}
          <div className="flex flex-col gap-2.5">
            <div className="text-sm font-bold text-[var(--text-primary)]">
              Measurements (Quick Tap)
            </div>
            <div className="flex flex-wrap gap-2.5 sm:gap-[14px]">
              {getMeasurementChipsForItem(activeItem).map((chip) => {
                const selected = measureDraft === chip;
                return (
                  <Button
                    key={chip}
                    variant={selected ? 'primary' : 'secondary'}
                    size="touch"
                    onClick={() => {
                      setMeasureDraft(chip);
                      void patchActiveItemFields(activeItem, {
                        measurement_text: chip,
                      });
                    }}
                  >
                    <span className="tabular-nums">{chip}</span>
                  </Button>
                );
              })}
            </div>
            <Input
              touchSize
              label="Custom Measurement"
              placeholder="e.g. LF 2mm / RF 3mm / 12.4V"
              value={measureDraft}
              onChange={(e) => setMeasureDraft(e.target.value)}
              onBlur={() => {
                if (measureDraft !== (activeItem.measurement_text ?? '')) {
                  void patchActiveItemFields(activeItem, {
                    measurement_text: measureDraft.trim() || null,
                  });
                }
              }}
            />
          </div>

          {/* Camera & Offline Media Capture */}
          <div className="flex flex-col gap-3">
            <div className="text-sm font-bold text-[var(--text-primary)]">
              Inspection Photos &amp; Video (Auto-Syncs When Online)
            </div>

            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(e) => {
                void handleFileSelected(e.target.files);
                e.currentTarget.value = '';
              }}
            />
            <input
              ref={galleryInputRef}
              type="file"
              accept="image/*,video/*"
              data-testid="dvi-media-file-input"
              className="hidden"
              onChange={(e) => {
                void handleFileSelected(e.target.files);
                e.currentTarget.value = '';
              }}
            />

            <div className="flex flex-wrap gap-[14px]">
              <Button
                variant="primary"
                size="touch-lg"
                onClick={() => cameraInputRef.current?.click()}
                leftIcon={<Camera className="h-5 w-5" aria-hidden="true" />}
              >
                Take &amp; Annotate Photo
              </Button>
              <Button
                variant="secondary"
                size="touch-lg"
                onClick={() => galleryInputRef.current?.click()}
                data-testid="dvi-attach-media-btn"
                leftIcon={<Video className="h-5 w-5" aria-hidden="true" />}
              >
                Upload Photo / Video (≤60s)
              </Button>
            </div>

            {(activeQueuedMedia.length > 0 || activeServerMedia.length > 0) && (
              <div className="flex flex-wrap gap-[14px] pt-1">
                {activeQueuedMedia.map((m) => (
                  <div
                    key={m.clientMediaUuid}
                    className="flex flex-col items-start gap-1.5"
                  >
                    <OutboxThumb
                      blob={m.blob}
                      mediaType={m.mediaType}
                      label={m.itemLabel}
                    />
                    <Badge
                      variant={
                        m.status === 'FAILED' || m.status === 'CONFLICT_REVIEW'
                          ? 'urgent'
                          : m.status === 'UPLOADING'
                            ? 'accent'
                            : 'monitor'
                      }
                      solid
                    >
                      {m.status === 'UPLOADING'
                        ? `Uploading ${m.progressPct}%`
                        : m.status === 'CONFLICT_REVIEW'
                          ? 'Review'
                          : m.status === 'FAILED'
                            ? 'Failed'
                            : 'Queued'}
                    </Badge>
                  </div>
                ))}

                {activeServerMedia.map((m) => (
                  <div key={m.id} className="flex flex-col items-start gap-1.5">
                    {m.media_type === 'VIDEO' ? (
                      <video
                        src={buildApiUrl(`/v1/media/${m.id}/blob`)}
                        controls
                        className="h-20 w-28 rounded-xl border-2 border-[var(--border-strong)] bg-black"
                      />
                    ) : (
                      <img
                        src={buildApiUrl(`/v1/media/${m.id}/blob`)}
                        alt={activeItem.label}
                        className="h-20 w-24 rounded-xl border-2 border-[var(--border-strong)] object-cover bg-[var(--bg-surface-alt)]"
                      />
                    )}
                    <Badge variant="pass" solid>
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Synced</span>
                    </Badge>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Tech-Note Phrase Chips + Voice Dictation */}
          <div className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-[14px]">
              <span className="text-sm font-bold text-[var(--text-primary)]">
                Tech Notes (Private to Shop)
              </span>
              <Button
                variant={isListening ? 'urgent' : 'secondary'}
                size="touch"
                onClick={handleVoiceDictation}
                leftIcon={
                  isListening ? (
                    <MicOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Mic className="h-4 w-4" aria-hidden="true" />
                  )
                }
              >
                {isListening ? 'Listening...' : 'Voice Note'}
              </Button>
            </div>

            <div className="flex flex-wrap gap-[14px]">
              {PHRASE_CHIPS.map((phrase) => (
                <Button
                  key={phrase}
                  variant="secondary"
                  size="touch"
                  onClick={() => {
                    const next = noteDraft
                      ? `${noteDraft.trim()}; ${phrase}`
                      : phrase;
                    setNoteDraft(next);
                    void patchActiveItemFields(activeItem, { tech_note: next });
                  }}
                >
                  + {phrase}
                </Button>
              ))}
            </div>

            <textarea
              rows={3}
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
              onBlur={() => {
                if (noteDraft !== (activeItem.tech_note ?? '')) {
                  void patchActiveItemFields(activeItem, {
                    tech_note: noteDraft.trim() || null,
                  });
                }
              }}
              placeholder="Tap phrase chips, dictate, or type inspection findings..."
              className="w-full rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] p-3 text-base placeholder:text-[var(--text-muted)]"
            />
          </div>
        </Card>
      )}

      {/* V1.8 Objective Vehicle Quick Service Specs & Repair Data Launcher */}
      <VehicleQuickSpecsCard
        year={roDetail?.vehicle?.year}
        make={roDetail?.vehicle?.make}
        model={roDetail?.vehicle?.model}
        engine={roDetail?.vehicle?.engine}
        vin={roDetail?.vehicle?.vin}
        repairLinks={
          (
            roDetail as {
              repair_links?: React.ComponentProps<typeof VehicleQuickSpecsCard>['repairLinks'];
            } | null
          )?.repair_links ?? []
        }
      />

      {/* V1.5 Tire, Brake & 12V Battery Health Matrix */}
      {inspection && (
        <Card
          density="touch"
          padding="md"
          className="flex flex-col gap-4"
          data-testid="z22-dvi-measurements"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Gauge
                className="h-5 w-5 text-[var(--accent-primary)] shrink-0"
                aria-hidden="true"
              />
              <h2 className="text-base sm:text-lg font-bold text-[var(--text-primary)]">
                Tire, Brake &amp; 12V Battery Measurements
              </h2>
            </div>
            <Button
              type="button"
              variant="primary"
              size="touch"
              loading={savingMeasurements}
              onClick={() => void handleSaveMeasurements()}
              leftIcon={<Save className="h-4 w-4" aria-hidden="true" />}
              data-testid="save-dvi-measurements-btn"
            >
              Save Measurements
            </Button>
          </div>

          {measureStatusMsg && (
            <Badge variant="pass" size="md" data-testid="dvi-measurements-saved">
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              <span>{measureStatusMsg}</span>
            </Badge>
          )}

          {/* Tires 4-Corner Grid */}
          <div className="flex flex-col gap-2">
            <div className="text-xs font-bold uppercase tracking-wide text-[var(--text-secondary)]">
              Tires (Tread 32nds &amp; PSI)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {(
                [
                  { key: 'fl', label: 'Front Left (FL)' },
                  { key: 'fr', label: 'Front Right (FR)' },
                  { key: 'rl', label: 'Rear Left (RL)' },
                  { key: 'rr', label: 'Rear Right (RR)' },
                ] as const
              ).map(({ key, label }) => {
                const tire = measurements.tires?.[key];
                return (
                  <div
                    key={key}
                    className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-2.5 flex flex-col gap-2"
                  >
                    <div className="text-xs font-bold text-[var(--text-primary)]">
                      {label}
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <Input
                        touchSize
                        label="32nds"
                        type="number"
                        min={0}
                        max={32}
                        mono
                        value={
                          tire?.tread_32nds !== null &&
                          tire?.tread_32nds !== undefined
                            ? String(tire.tread_32nds)
                            : ''
                        }
                        onChange={(e) =>
                          updateTireField(key, 'tread_32nds', e.target.value)
                        }
                        data-testid={`tire-${key}-tread`}
                      />
                      <Input
                        touchSize
                        label="PSI"
                        type="number"
                        min={0}
                        max={150}
                        mono
                        value={
                          tire?.pressure_psi !== null &&
                          tire?.pressure_psi !== undefined
                            ? String(tire.pressure_psi)
                            : ''
                        }
                        onChange={(e) =>
                          updateTireField(key, 'pressure_psi', e.target.value)
                        }
                        data-testid={`tire-${key}-psi`}
                      />
                    </div>
                    <Input
                      touchSize
                      label="DOT Code"
                      mono
                      value={tire?.dot_code ?? ''}
                      onChange={(e) =>
                        updateTireField(key, 'dot_code', e.target.value)
                      }
                      placeholder="DOT..."
                    />
                  </div>
                );
              })}
            </div>
          </div>

          {/* Brakes 4-Corner Grid */}
          <div className="flex flex-col gap-2">
            <div className="text-xs font-bold uppercase tracking-wide text-[var(--text-secondary)] flex items-center gap-1.5">
              <Disc className="h-4 w-4" aria-hidden="true" />
              <span>Brake Pads (mm)</span>
            </div>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              {(
                [
                  { key: 'fl_mm', label: 'FL Pad (mm)' },
                  { key: 'fr_mm', label: 'FR Pad (mm)' },
                  { key: 'rl_mm', label: 'RL Pad (mm)' },
                  { key: 'rr_mm', label: 'RR Pad (mm)' },
                ] as const
              ).map(({ key, label }) => {
                const val = measurements.brakes?.[key];
                return (
                  <Input
                    key={key}
                    touchSize
                    label={label}
                    type="number"
                    min={0}
                    max={30}
                    step="0.5"
                    mono
                    value={val !== null && val !== undefined ? String(val) : ''}
                    onChange={(e) => updateBrakeField(key, e.target.value)}
                    data-testid={`brake-${key}`}
                  />
                );
              })}
            </div>
          </div>

          {/* 12V Battery */}
          <div className="flex flex-col gap-2">
            <div className="text-xs font-bold uppercase tracking-wide text-[var(--text-secondary)] flex items-center gap-1.5">
              <BatteryCharging className="h-4 w-4" aria-hidden="true" />
              <span>12V Battery Load Test</span>
            </div>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 items-end">
              <Input
                touchSize
                label="Measured CCA"
                type="number"
                min={0}
                mono
                value={
                  measurements.battery?.measured_cca !== null &&
                  measurements.battery?.measured_cca !== undefined
                    ? String(measurements.battery.measured_cca)
                    : ''
                }
                onChange={(e) =>
                  updateBatteryField('measured_cca', e.target.value)
                }
                data-testid="battery-measured-cca"
              />
              <Input
                touchSize
                label="Rated CCA"
                type="number"
                min={0}
                mono
                value={
                  measurements.battery?.rated_cca !== null &&
                  measurements.battery?.rated_cca !== undefined
                    ? String(measurements.battery.rated_cca)
                    : ''
                }
                onChange={(e) =>
                  updateBatteryField('rated_cca', e.target.value)
                }
                data-testid="battery-rated-cca"
              />
              <Input
                touchSize
                label="Resting Volts"
                type="number"
                step="0.1"
                min={0}
                max={48}
                mono
                value={
                  measurements.battery?.voltage !== null &&
                  measurements.battery?.voltage !== undefined
                    ? String(measurements.battery.voltage)
                    : ''
                }
                onChange={(e) => updateBatteryField('voltage', e.target.value)}
                data-testid="battery-voltage"
              />
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="battery-health-status"
                  className="text-[13px] font-semibold text-[var(--text-secondary)]"
                >
                  Battery Health
                </label>
                <select
                  id="battery-health-status"
                  value={measurements.battery?.health_status ?? ''}
                  onChange={(e) =>
                    updateBatteryField('health_status', e.target.value)
                  }
                  data-testid="battery-health-select"
                  className="min-h-[48px] px-3 rounded-lg border-2 border-[var(--border-strong)] bg-[var(--bg-canvas)] text-base md:text-sm font-semibold text-[var(--text-primary)]"
                >
                  <option value="">Not Tested</option>
                  <option value="GOOD">GOOD</option>
                  <option value="MARGINAL">MARGINAL</option>
                  <option value="REPLACE">REPLACE</option>
                </select>
              </div>
            </div>
          </div>

          <VehicleHealthVisualCard
            measurements={measurements}
            density="touch"
            title="Customer-Ready Vehicle Health Preview"
          />
        </Card>
      )}

      {/* V1.5 OBD-II Diagnostic Trouble Codes (DTCs) */}
      {inspection && (
        <Card
          density="touch"
          padding="md"
          className="flex flex-col gap-4"
          data-testid="z23-dvi-dtcs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Cpu
                className="h-5 w-5 text-[var(--accent-primary)] shrink-0"
                aria-hidden="true"
              />
              <h2 className="text-base sm:text-lg font-bold text-[var(--text-primary)]">
                OBD-II Trouble Codes ({dtcs.length})
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {dtcStatusMsg && (
                <Badge variant="pass" size="sm">
                  {dtcStatusMsg}
                </Badge>
              )}
              <Button
                type="button"
                variant="secondary"
                size="touch"
                className="min-h-[48px]"
                onClick={() => setObdModalOpen(true)}
                leftIcon={<Cpu className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />}
              >
                Open Live OBD-II Scanner
              </Button>
            </div>
          </div>

          {obdScansData && obdScansData.scans.length > 0 && (() => {
            const latestObd = obdScansData.scans[0]!;
            const resolvedVehVin = obdScansData.vehicle_vin ?? roDetail?.vehicle.vin ?? null;
            const effectiveVinStatus = resolveEffectiveVinMatchStatus(
              latestObd.ecu_vin,
              latestObd.vin_match_status,
              resolvedVehVin,
            );
            return (
              <div
                data-testid="dvi-obd-summary-strip"
                className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2 text-xs sm:text-sm"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="accent" size="sm">
                      Latest: {latestObd.scan_phase.replace('_', '-')}
                    </Badge>
                    <Badge
                      variant={latestObd.mil_on ? 'urgent' : 'pass'}
                      size="sm"
                    >
                      {latestObd.mil_on ? 'MIL ON' : 'MIL OFF'}
                    </Badge>
                    <span className="tabular-nums font-semibold text-[var(--text-primary)]">
                      {formatBatteryMv(latestObd.battery_voltage_mv)}
                    </span>
                    <Badge
                      variant={VIN_MATCH_LABELS[effectiveVinStatus].variant}
                      size="sm"
                    >
                      {VIN_MATCH_LABELS[effectiveVinStatus].label}
                    </Badge>
                  </div>
                  {obdScansData.pre_vs_post_diff && (
                    <div className="flex flex-wrap items-center gap-1.5 tabular-nums">
                      <Badge variant="pass" size="sm">
                        Resolved: {obdScansData.pre_vs_post_diff.resolved_codes.length}
                      </Badge>
                      <Badge variant="neutral" size="sm">
                        Remaining: {obdScansData.pre_vs_post_diff.remaining_codes.length}
                      </Badge>
                    </div>
                  )}
                </div>
                {effectiveVinStatus === 'MISMATCH' && (
                  <div className="rounded-lg border border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-2.5 py-1.5 text-xs font-semibold flex flex-wrap items-center justify-between gap-2">
                    <span>
                      ECU VIN ({latestObd.ecu_vin}) differs from RO Vehicle VIN ({resolvedVehVin}). Open Live OBD-II Scanner to verify or apply ECU VIN.
                    </span>
                  </div>
                )}
              </div>
            );
          })()}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Manual Single DTC Add */}
            <form
              onSubmit={(e) => void handleAddSingleDtc(e)}
              className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2.5"
            >
              <div className="text-xs font-bold uppercase tracking-wide text-[var(--text-secondary)]">
                Add Single Fault Code
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <Input
                  touchSize
                  label="DTC Code"
                  mono
                  maxLength={5}
                  value={dtcCode}
                  onChange={(e) => setDtcCode(e.target.value.toUpperCase())}
                  placeholder="P0420"
                  data-testid="dtc-code-input"
                />
                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="dtc-system-select"
                    className="text-[13px] font-semibold text-[var(--text-secondary)]"
                  >
                    System
                  </label>
                  <select
                    id="dtc-system-select"
                    value={dtcSystem}
                    onChange={(e) => setDtcSystem(e.target.value as DtcSystem)}
                    className="min-h-[48px] px-2.5 rounded-lg border-2 border-[var(--border-strong)] bg-[var(--bg-canvas)] text-base md:text-sm font-semibold text-[var(--text-primary)]"
                  >
                    <option value="POWERTRAIN">POWERTRAIN</option>
                    <option value="BODY">BODY</option>
                    <option value="CHASSIS">CHASSIS</option>
                    <option value="NETWORK">NETWORK</option>
                  </select>
                </div>
                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="dtc-severity-select"
                    className="text-[13px] font-semibold text-[var(--text-secondary)]"
                  >
                    Severity
                  </label>
                  <select
                    id="dtc-severity-select"
                    value={dtcSeverity}
                    onChange={(e) =>
                      setDtcSeverity(e.target.value as DtcSeverity)
                    }
                    className="min-h-[48px] px-2.5 rounded-lg border-2 border-[var(--border-strong)] bg-[var(--bg-canvas)] text-base md:text-sm font-semibold text-[var(--text-primary)]"
                  >
                    <option value="CRITICAL">CRITICAL</option>
                    <option value="WARNING">WARNING</option>
                    <option value="INFO">INFO</option>
                  </select>
                </div>
              </div>
              <Input
                touchSize
                label="Description (optional — auto-fills standard SAE definition)"
                value={dtcDesc}
                onChange={(e) => setDtcDesc(e.target.value)}
                placeholder="Catalyst System Efficiency Below Threshold"
                data-testid="dtc-description-input"
              />
              <Input
                touchSize
                label="Freeze-Frame / Tech Note (optional)"
                value={dtcNote}
                onChange={(e) => setDtcNote(e.target.value)}
                placeholder="Occurred at 2,400 RPM warm cruise"
              />
              <Button
                type="submit"
                variant="secondary"
                size="touch"
                loading={dtcBusy}
                disabled={!dtcCode.trim()}
                leftIcon={<Plus className="h-4 w-4" aria-hidden="true" />}
                data-testid="add-dtc-btn"
              >
                Add DTC
              </Button>
            </form>

            {/* Paste Scan Report Bulk Extractor */}
            <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2.5">
              <div className="text-xs font-bold uppercase tracking-wide text-[var(--text-secondary)]">
                Paste OBD-II Scan Tool Report
              </div>
              <textarea
                rows={5}
                value={scanText}
                onChange={(e) => setScanText(e.target.value)}
                placeholder="Paste scan tool dump here (e.g. P0420 Catalyst efficiency, P0171 System Too Lean Bank 1, C0035 Left Front Wheel Speed)..."
                data-testid="dtc-scan-text-input"
                className="w-full rounded-lg border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] p-2.5 text-xs mono-code"
              />
              <Button
                type="button"
                variant="primary"
                size="touch"
                loading={dtcBusy}
                disabled={!scanText.trim()}
                onClick={() => void handleParseScanReport()}
                data-testid="parse-dtc-report-btn"
              >
                Parse Scan Report
              </Button>
            </div>
          </div>

          {dtcs.length > 0 && (
            <div className="flex flex-col gap-2">
              {dtcs.map((dtc) => (
                <div
                  key={dtc.id}
                  data-testid={`dtc-row-${dtc.code}`}
                  className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-3"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                    <div className="min-w-0 flex flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge
                          variant={
                            dtc.severity === 'CRITICAL'
                              ? 'urgent'
                              : dtc.severity === 'WARNING'
                                ? 'monitor'
                                : 'accent'
                          }
                          solid
                          mono
                        >
                          {dtc.code}
                        </Badge>
                        <Badge variant="outline">{dtc.system}</Badge>
                        <Badge
                          variant={DTC_STATUS_BADGE_MAP[dtc.status]?.variant ?? 'neutral'}
                        >
                          {DTC_STATUS_BADGE_MAP[dtc.status]?.label ?? dtc.status}
                        </Badge>
                        {dtc.linked_job_id && (
                          <Badge variant="pass">Diag Job Linked</Badge>
                        )}
                      </div>
                      <div className="text-sm font-bold text-[var(--text-primary)]">
                        {dtc.description}
                      </div>
                      {dtc.freeze_frame_note && (
                        <div className="text-xs text-[var(--text-secondary)]">
                          Freeze-frame: {dtc.freeze_frame_note}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <Link
                        href={`/counter/repair-info?${new URLSearchParams({
                          ro_id: roId,
                          dtc: dtc.code,
                          ...(roDetail?.vehicle.year
                            ? { year: String(roDetail.vehicle.year) }
                            : {}),
                          ...(roDetail?.vehicle.make
                            ? { make: roDetail.vehicle.make }
                            : {}),
                          ...(roDetail?.vehicle.model
                            ? { model: roDetail.vehicle.model }
                            : {}),
                          tab: 'fixes',
                        }).toString()}`}
                        data-testid={`dtc-repair-info-${dtc.code}`}
                        className="min-h-[44px] px-3 rounded-lg border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-alt)] text-sm font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5"
                      >
                        <BookOpen className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>Repair Info</span>
                      </Link>
                      <Button
                        type="button"
                        variant="secondary"
                        size="touch"
                        onClick={() =>
                          setExpandedIntelDtc((prev) =>
                            prev === dtc.code ? null : dtc.code,
                          )
                        }
                        data-testid={`dtc-intel-toggle-${dtc.code}`}
                      >
                        {expandedIntelDtc === dtc.code
                          ? 'Hide Intel'
                          : 'Tech Intel & Tip'}
                      </Button>
                      {!dtc.linked_job_id && (
                        <Button
                          type="button"
                          variant="secondary"
                          size="touch"
                          loading={dtcBusy}
                          onClick={() => void handleCreateJobFromDtc(dtc.id)}
                          leftIcon={<Wrench className="h-4 w-4" aria-hidden="true" />}
                          data-testid={`dtc-create-job-${dtc.code}`}
                        >
                          + Add Diag Job
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="ghost"
                        size="touch"
                        loading={dtcBusy}
                        onClick={() => void handleDeleteDtc(dtc.id)}
                        aria-label={`Delete DTC ${dtc.code}`}
                        data-testid={`dtc-delete-${dtc.code}`}
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </Button>
                    </div>
                  </div>

                  {expandedIntelDtc === dtc.code && (
                    <div className="pt-2 border-t border-[var(--border-subtle)]">
                      <JobIntelPanel
                        roId={roId}
                        year={roDetail?.vehicle?.year}
                        make={roDetail?.vehicle?.make}
                        model={roDetail?.vehicle?.model}
                        engine={roDetail?.vehicle?.engine}
                        initialDtc={dtc.code}
                        compact
                      />
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* Checklist Overview Jump List */}
      <Card density="touch" padding="md" className="flex flex-col gap-3">
        <div className="text-base font-bold text-[var(--text-primary)]">
          All Inspection Points ({filteredItems.length})
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-[14px]">
          {filteredItems.map((item) => {
            const selected = item.id === activeItem?.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveItemId(item.id)}
                className={[
                  'min-h-[56px] px-3.5 py-2.5 rounded-xl border-2 text-left flex items-center justify-between gap-2 cursor-pointer',
                  selected
                    ? 'border-[var(--accent-solid)] bg-[var(--bg-surface-alt)]'
                    : 'border-[var(--border-strong)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-alt)]',
                ].join(' ')}
              >
                <span className="text-sm sm:text-base font-semibold text-[var(--text-primary)] truncate">
                  {item.label}
                </span>
                <Badge
                  variant={
                    item.condition === 'PASS'
                      ? 'pass'
                      : item.condition === 'MONITOR'
                        ? 'monitor'
                        : item.condition === 'URGENT'
                          ? 'urgent'
                          : 'neutral'
                  }
                  solid={item.condition !== 'UNCHECKED'}
                >
                  {item.condition}
                </Badge>
              </button>
            );
          })}
        </div>
      </Card>

      {/* Sticky Footer Stepper (>=56px buttons, fits 344px without clipping) */}
      <div className="fixed bottom-0 left-0 right-0 z-30 border-t-2 border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 sm:px-5 py-2.5 sticky-safe-bottom">
        <div className="max-w-5xl mx-auto flex items-center justify-between gap-2.5 sm:gap-[14px] min-w-0">
          <Button
            variant="secondary"
            size="touch-lg"
            className="flex-1 min-w-0 !whitespace-normal text-center"
            disabled={activeIdx <= 0}
            onClick={() => {
              if (activeIdx > 0) setActiveItemId(filteredItems[activeIdx - 1]!.id);
            }}
            leftIcon={<ChevronLeft className="h-5 w-5" aria-hidden="true" />}
          >
            <span className="sm:hidden">Prev</span>
            <span className="hidden sm:inline">Prev Item</span>
          </Button>

          <Button
            variant="primary"
            size="touch-lg"
            className="flex-1 min-w-0 !whitespace-normal text-center"
            onClick={() => {
              const nextUnchecked = items.find(
                (i) => i.id !== activeItem?.id && i.condition === 'UNCHECKED',
              );
              if (nextUnchecked) {
                setSelectedCategory('ALL');
                setActiveItemId(nextUnchecked.id);
              } else if (activeIdx >= 0 && activeIdx < filteredItems.length - 1) {
                setActiveItemId(filteredItems[activeIdx + 1]!.id);
              } else {
                setSubmitModalOpen(true);
              }
            }}
            rightIcon={<ChevronRight className="h-5 w-5" aria-hidden="true" />}
          >
            <span className="sm:hidden tabular-nums">
              {uncheckedItems.length > 0
                ? `Next (${uncheckedItems.length})`
                : 'Submit'}
            </span>
            <span className="hidden sm:inline tabular-nums">
              {uncheckedItems.length > 0
                ? `Next Unchecked (${uncheckedItems.length})`
                : 'Review & Submit'}
            </span>
          </Button>
        </div>
      </div>

      {/* Glove-Friendly Photo Annotation Overlay */}
      <PhotoAnnotatorModal
        open={Boolean(pendingPhotoFile)}
        file={pendingPhotoFile}
        itemLabel={activeItem?.label ?? 'Inspection Photo'}
        onCancel={() => setPendingPhotoFile(null)}
        onSave={handleSaveAnnotatedPhoto}
      />

      {/* Submit Pre-Flight Modal */}
      <ModalSheet
        open={submitModalOpen}
        onClose={() => setSubmitModalOpen(false)}
        title="Submit DVI to Service Advisor"
        description={`${checkedCount} of ${items.length} points inspected`}
        size="md"
      >
        <div className="flex flex-col gap-4">
          {uncheckedItems.length > 0 ? (
            <div className="rounded-xl border-2 border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)] p-3.5 text-sm sm:text-base">
              <strong>
                {uncheckedItems.length} item(s) are still unchecked:
              </strong>{' '}
              {uncheckedItems
                .slice(0, 4)
                .map((i) => i.label)
                .join(', ')}
              {uncheckedItems.length > 4 ? '...' : ''}. Mark remaining as N/A and submit, or go back to inspect?
            </div>
          ) : (
            <div className="rounded-xl border-2 border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] p-3.5 text-sm sm:text-base font-semibold">
              All inspection points are completed! Submitting moves this RO to Estimate / Awaiting Auth.
            </div>
          )}

          {outboxMedia.length > 0 && (
            <div className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface-alt)] p-3 text-sm text-[var(--text-primary)]">
              <strong className="tabular-nums">{outboxMedia.length}</strong> offline media item(s) remain safely queued in IndexedDB and will sync automatically to the advisor when connected.
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-[14px] pt-2">
            <Button
              variant="secondary"
              size="touch-lg"
              onClick={() => setSubmitModalOpen(false)}
            >
              Go Back to Inspect
            </Button>
            <Button
              variant="pass"
              size="touch-lg"
              loading={submittingDvi}
              onClick={() => void handleConfirmSubmit(uncheckedItems.length > 0)}
              data-testid="confirm-submit-dvi-btn"
              leftIcon={<CheckCircle2 className="h-5 w-5" aria-hidden="true" />}
            >
              {uncheckedItems.length > 0
                ? 'Mark N/A & Submit'
                : 'Submit DVI'}
            </Button>
          </div>
        </div>
      </ModalSheet>

      {inspection && (
        <ObdLiveScannerModal
          open={obdModalOpen}
          onClose={() => setObdModalOpen(false)}
          roId={roId}
          inspectionId={inspection.id}
          vehicleVin={roDetail?.vehicle.vin}
          vehicleYear={roDetail?.vehicle.year}
          vehicleMake={roDetail?.vehicle.make}
          vehicleModel={roDetail?.vehicle.model}
          onScanUpdated={(res) => {
            setObdScansData(res);
            void loadInspection();
          }}
          onVinApplied={async () => {
            await loadInspection();
          }}
          onCreateDiagJob={async (code, desc) => {
            const match = dtcs.find((d) => d.code === code);
            if (match) {
              await handleCreateJobFromDtc(match.id);
              return;
            }
            const added = await dviApi.addDtcs(inspection.id, {
              code,
              system: 'POWERTRAIN',
              severity: 'WARNING',
              status: 'ACTIVE',
              description: desc,
            });
            setDtcs(added.dtcs);
            const created = added.dtcs.find((d) => d.code === code);
            if (created) {
              await handleCreateJobFromDtc(created.id);
            }
          }}
        />
      )}
    </div>
  );
}
