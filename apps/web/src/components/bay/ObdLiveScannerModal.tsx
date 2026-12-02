'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  Activity,
  AlertTriangle,
  BatteryCharging,
  Bluetooth,
  BookOpen,
  CheckCircle2,
  Cpu,
  ExternalLink,
  FileCode2,
  Gauge,
  History,
  Lock,
  Play,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  Wrench,
} from 'lucide-react';
import { Badge, Button, Input, ModalSheet } from '@/components/ui';
import {
  ApiError,
  obdApi,
  type Elm327SimulatorPreset,
  type ListObdScansResponse,
  type ObdScanMatchedDtc,
  type ObdScanPhase,
  type ObdScanSessionDto,
  type ObdTransportType,
} from '@/lib/api-client';
import {
  DTC_STATUS_BADGE_MAP,
  SIMULATOR_PRESET_OPTIONS,
  VIN_MATCH_LABELS,
  buildSimulatorScanFrames,
  formatBatteryMv,
  getAndroidObdBridge,
  hasForbiddenMode04InText,
  isWebBluetoothSupported,
  resolveEffectiveVinMatchStatus,
  runWebBleReadOnlyScan,
  type AndroidObdBridgeDevice,
  type OmObdBridgeEvent,
} from '@/lib/obd-client';

export interface ObdLiveScannerModalProps {
  open: boolean;
  onClose: () => void;
  roId: string;
  inspectionId: string;
  vehicleVin?: string | null;
  vehicleYear?: number | null;
  vehicleMake?: string | null;
  vehicleModel?: string | null;
  onScanUpdated?: (listRes: ListObdScansResponse) => void;
  onVinApplied?: () => Promise<void> | void;
  onCreateDiagJob?: (dtcCode: string, description: string) => Promise<void> | void;
}

const PHASE_OPTIONS: readonly { value: ObdScanPhase; label: string }[] = [
  { value: 'PRE_SCAN', label: 'Pre-Scan' },
  { value: 'DIAGNOSTIC', label: 'Diagnostic' },
  { value: 'POST_SCAN', label: 'Post-Scan' },
];

const TRANSPORT_OPTIONS: readonly {
  value: ObdTransportType;
  label: string;
  testId: string;
}[] = [
  { value: 'ANDROID_SPP', label: 'Android Bluetooth SPP', testId: 'obd-transport-android' },
  { value: 'WEB_BLE', label: 'Web Bluetooth BLE', testId: 'obd-transport-ble' },
  { value: 'SIMULATOR', label: 'Practice / Demo Vehicle Scan', testId: 'obd-transport-simulator' },
  { value: 'MANUAL_PASTE', label: 'Import Scan File / Hex', testId: 'obd-transport-manual' },
];

export function ObdLiveScannerModal({
  open,
  onClose,
  roId,
  inspectionId,
  vehicleVin,
  vehicleYear,
  vehicleMake,
  vehicleModel,
  onScanUpdated,
  onVinApplied,
  onCreateDiagJob,
}: ObdLiveScannerModalProps) {
  const [transport, setTransport] = useState<ObdTransportType>('SIMULATOR');
  const [scanPhase, setScanPhase] = useState<ObdScanPhase>('PRE_SCAN');
  const [markClearedOnPost, setMarkClearedOnPost] = useState(true);
  const [simulatorPreset, setSimulatorPreset] =
    useState<Elm327SimulatorPreset>('MISFIRE_P0300_P0420');
  const [manualRawText, setManualRawText] = useState('');
  const [manualAdapterName, setManualAdapterName] = useState('ELM327 Raw Transcript');

  const [androidAvailable, setAndroidAvailable] = useState(false);
  const [bleSupported, setBleSupported] = useState(false);
  const [pairedDevices, setPairedDevices] = useState<AndroidObdBridgeDevice[]>([]);
  const [selectedDeviceAddr, setSelectedDeviceAddr] = useState('');

  const [scanData, setScanData] = useState<ListObdScansResponse | null>(null);
  const [selectedScanId, setSelectedScanId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState<string | null>(null);
  const [applyingVin, setApplyingVin] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const onScanUpdatedRef = useRef(onScanUpdated);
  onScanUpdatedRef.current = onScanUpdated;

  const loadScans = useCallback(
    async (notifyParent = false) => {
      if (!inspectionId) return;
      setLoading(true);
      setErrorMsg(null);
      try {
        const res = await obdApi.listScans(inspectionId);
        setScanData(res);
        setSelectedScanId((prev) =>
          prev && res.scans.some((s) => s.id === prev) ? prev : (res.scans[0]?.id ?? null),
        );
        if (notifyParent) {
          onScanUpdatedRef.current?.(res);
        }
      } catch (err) {
        setErrorMsg(err instanceof ApiError ? err.message : 'Unable to load OBD-II scan history.');
      } finally {
        setLoading(false);
      }
    },
    [inspectionId],
  );

  useEffect(() => {
    if (!open) return;
    const bridge = getAndroidObdBridge();
    const hasAndroid = Boolean(bridge);
    const hasBle = isWebBluetoothSupported();
    setAndroidAvailable(hasAndroid);
    setBleSupported(hasBle);
    if (hasAndroid) {
      setTransport('ANDROID_SPP');
      try {
        const rawList =
          bridge?.listPairedDevices?.() ?? bridge?.listBondedAdapters?.() ?? '{}';
        const parsed = JSON.parse(rawList) as {
          ok?: boolean;
          devices?: AndroidObdBridgeDevice[];
        };
        if (parsed.ok && Array.isArray(parsed.devices)) {
          setPairedDevices(parsed.devices);
          if (parsed.devices[0]) setSelectedDeviceAddr(parsed.devices[0].address);
        }
      } catch {
        setPairedDevices([]);
      }
    } else {
      setTransport('SIMULATOR');
    }
    void loadScans(false);
  }, [open, loadScans]);

  const submitScanPayload = useCallback(
    async (input: {
      transport_type: ObdTransportType;
      adapter_name?: string | null;
      protocol_name?: string | null;
      commands_executed?: string[];
      raw_frames: Parameters<typeof obdApi.createScan>[1]['raw_frames'];
    }) => {
      setScanning(true);
      setErrorMsg(null);
      setNoticeMsg(null);
      try {
        const res = await obdApi.createScan(inspectionId, {
          scan_phase: scanPhase,
          transport_type: input.transport_type,
          adapter_name: input.adapter_name ?? null,
          protocol_name: input.protocol_name ?? null,
          commands_executed: input.commands_executed,
          raw_frames: input.raw_frames,
          mark_missing_active_cleared: scanPhase === 'POST_SCAN' ? markClearedOnPost : false,
        });
        const refreshed = await obdApi.listScans(inspectionId);
        setScanData(refreshed);
        setSelectedScanId(res.scan.id);
        onScanUpdatedRef.current?.(refreshed);
        setNoticeMsg(
          `Saved ${res.scan.scan_phase.replace('_', '-')} scan (${res.scan.dtcs.length} DTC${res.scan.dtcs.length === 1 ? '' : 's'}).`,
        );
      } catch (err) {
        setErrorMsg(err instanceof ApiError ? err.message : 'Failed to save OBD-II scan.');
      } finally {
        setScanning(false);
        setScanProgress(null);
      }
    },
    [inspectionId, markClearedOnPost, scanPhase],
  );

  // Listen to native Android Bluetooth SPP bridge streaming events while modal is open
  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const prevHandler = window.__onOmObdEvent;
    window.__onOmObdEvent = (rawPayload) => {
      let ev: OmObdBridgeEvent | null = null;
      if (typeof rawPayload === 'string') {
        try {
          ev = JSON.parse(rawPayload) as OmObdBridgeEvent;
        } catch {
          ev = null;
        }
      } else if (rawPayload && typeof rawPayload === 'object') {
        ev = rawPayload;
      }
      if (!ev) return;

      if (ev.type === 'progress') {
        setScanProgress(ev.message || ev.step || 'Scanning ECU...');
      } else if (ev.type === 'permission_required') {
        setScanning(false);
        setScanProgress(null);
        setErrorMsg(
          ev.message || 'Android Bluetooth permission is required. Accept the prompt and retry.',
        );
      } else if (ev.type === 'error') {
        setScanning(false);
        setScanProgress(null);
        setErrorMsg(ev.message || 'Bluetooth OBD-II adapter read failed.');
      } else if (ev.type === 'cancelled') {
        setScanning(false);
        setScanProgress(null);
        setNoticeMsg('Bluetooth scan cancelled.');
      } else if (ev.type === 'scan_complete' && ev.raw_frames) {
        void submitScanPayload({
          transport_type: 'ANDROID_SPP',
          adapter_name: ev.adapter_name ?? 'Android Bluetooth ELM327',
          protocol_name: ev.protocol_name ?? null,
          commands_executed: ev.commands_executed,
          raw_frames: ev.raw_frames,
        });
      }
    };
    return () => {
      window.__onOmObdEvent = prevHandler;
    };
  }, [open, submitScanPayload]);

  function handleRefreshAndroidDevices() {
    const bridge = getAndroidObdBridge();
    if (!bridge) {
      setErrorMsg('Android Bluetooth bridge is only active inside the OpenMechanic Android Bay app.');
      return;
    }
    try {
      const rawList =
        bridge.listPairedDevices?.() ?? bridge.listBondedAdapters?.() ?? '{}';
      const parsed = JSON.parse(rawList) as {
        ok?: boolean;
        devices?: AndroidObdBridgeDevice[];
        error?: string;
      };
      if (!parsed.ok) {
        setErrorMsg(parsed.error || 'Unable to list paired Bluetooth OBD-II adapters.');
        return;
      }
      const list = Array.isArray(parsed.devices) ? parsed.devices : [];
      setPairedDevices(list);
      if (list[0]) setSelectedDeviceAddr(list[0].address);
    } catch {
      setErrorMsg('Failed to read paired Bluetooth devices.');
    }
  }

  function handleStartAndroidScan() {
    const bridge = getAndroidObdBridge();
    if (!bridge || typeof bridge.startReadOnlyScan !== 'function') {
      setErrorMsg('Android Bluetooth bridge is unavailable on this browser.');
      return;
    }
    if (!selectedDeviceAddr) {
      setErrorMsg('Select a paired Bluetooth OBD-II adapter first.');
      return;
    }
    setErrorMsg(null);
    setNoticeMsg(null);
    setScanning(true);
    setScanProgress('Connecting via RFCOMM SPP...');
    try {
      const resRaw = bridge.startReadOnlyScan(selectedDeviceAddr);
      const parsed = JSON.parse(resRaw || '{}') as { ok?: boolean; error?: string };
      if (!parsed.ok) {
        setScanning(false);
        setScanProgress(null);
        setErrorMsg(parsed.error || 'Android bridge rejected scan start.');
      }
    } catch (err) {
      setScanning(false);
      setScanProgress(null);
      setErrorMsg(err instanceof Error ? err.message : 'Unable to start Android OBD scan.');
    }
  }

  async function handleRunWebBleScan() {
    setErrorMsg(null);
    setNoticeMsg(null);
    setScanning(true);
    setScanProgress('Starting Web Bluetooth BLE GATT scan...');
    try {
      const result = await runWebBleReadOnlyScan((msg) => setScanProgress(msg));
      await submitScanPayload({
        transport_type: 'WEB_BLE',
        adapter_name: result.adapter_name,
        protocol_name: result.protocol_name,
        commands_executed: result.commands_executed,
        raw_frames: result.raw_frames,
      });
    } catch (err) {
      setScanning(false);
      setScanProgress(null);
      setErrorMsg(err instanceof Error ? err.message : 'Web Bluetooth BLE scan failed.');
    }
  }

  async function handleRunSimulator() {
    const built = buildSimulatorScanFrames(simulatorPreset, vehicleVin);
    setScanProgress('Running read-only SAE J1979 simulator...');
    await submitScanPayload({
      transport_type: 'SIMULATOR',
      adapter_name: built.adapter_name,
      protocol_name: built.protocol_name,
      commands_executed: built.commands_executed,
      raw_frames: built.raw_frames,
    });
  }

  async function handleSaveManualHex(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    if (!manualRawText.trim()) {
      setErrorMsg('Paste raw ELM327 hex response lines (e.g. 7E8 07 43 02 03 00 04 20) first.');
      return;
    }
    if (hasForbiddenMode04InText(manualRawText)) {
      setErrorMsg(
        'Read-only guardrail blocked Mode 04 clear or write commands inside pasted transcript.',
      );
      return;
    }
    await submitScanPayload({
      transport_type: 'MANUAL_PASTE',
      adapter_name: manualAdapterName.trim() || 'ELM327 Raw Transcript',
      raw_frames: {
        rawTranscript: manualRawText.trim(),
      },
    });
  }

  async function handleApplyEcuVin(scan: ObdScanSessionDto) {
    setApplyingVin(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const effectiveStatus = resolveEffectiveVinMatchStatus(
        scan.ecu_vin,
        scan.vin_match_status,
        currentVehicleVin,
      );
      const forceOverwrite = effectiveStatus === 'MISMATCH';
      const res = await obdApi.applyEcuVin(inspectionId, scan.id, {
        force_overwrite: forceOverwrite,
      });
      await loadScans(true);
      await onVinApplied?.();
      setNoticeMsg(
        `Applied ECU VIN ${res.vin}${res.year || res.make || res.model ? ` (${[res.year, res.make, res.model].filter(Boolean).join(' ')})` : ''}.`,
      );
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to apply ECU VIN.');
    } finally {
      setApplyingVin(false);
    }
  }

  const scans = scanData?.scans ?? [];
  const activeScan = useMemo(
    () => scans.find((s) => s.id === selectedScanId) ?? scans[0] ?? null,
    [scans, selectedScanId],
  );
  const currentVehicleVin = scanData?.vehicle_vin ?? vehicleVin ?? null;
  const effectiveVinMatchStatus = activeScan
    ? resolveEffectiveVinMatchStatus(
        activeScan.ecu_vin,
        activeScan.vin_match_status,
        currentVehicleVin,
      )
    : 'NOT_AVAILABLE';
  const matchedDtcs = scanData?.matched_dtcs ?? [];
  const diff = scanData?.pre_vs_post_diff ?? null;

  const matchedDtcByCode = useMemo(() => {
    const map = new Map<string, ObdScanMatchedDtc>();
    for (const item of matchedDtcs) {
      if (!map.has(`${item.code}:${item.status}`)) {
        map.set(`${item.code}:${item.status}`, item);
      }
      if (!map.has(item.code)) {
        map.set(item.code, item);
      }
    }
    return map;
  }, [matchedDtcs]);

  function buildRepairInfoHref(code: string): string {
    const qs = new URLSearchParams({
      ro_id: roId,
      dtc: code,
      tab: 'fixes',
    });
    if (vehicleYear) qs.set('year', String(vehicleYear));
    if (vehicleMake) qs.set('make', vehicleMake);
    if (vehicleModel) qs.set('model', vehicleModel);
    return `/counter/repair-info?${qs.toString()}`;
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title="Live OBD-II Scanner (SAE J1979 Read-Only)"
      description="Pre-Scan, Diagnostic, and Post-Scan ECU reads via Bluetooth SPP, Web BLE, Simulator, or ELM327 Hex."
      size="full"
      testId="z64-obd-scanner-modal"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2 w-full">
          <Badge variant="pass" size="sm" data-testid="obd-readonly-badge">
            <Lock className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Read-Only SAE J1979 (Mode 04 Clear Blocked)</span>
          </Badge>
          <Button type="button" variant="secondary" size="touch" onClick={onClose}>
            Close Scanner
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4 min-w-0 pb-24">
        {errorMsg && (
          <div
            role="alert"
            data-testid="obd-error-alert"
            className="rounded-xl border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] p-3 text-sm font-semibold flex items-start gap-2"
          >
            <AlertTriangle className="h-5 w-5 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
        )}

        {noticeMsg && (
          <div
            role="status"
            data-testid="obd-notice-banner"
            className="rounded-xl border-2 border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] p-3 text-sm font-semibold flex items-center gap-2"
          >
            <CheckCircle2 className="h-5 w-5 shrink-0" aria-hidden="true" />
            <span>{noticeMsg}</span>
          </div>
        )}

        {/* Phase & Transport Controls */}
        <div className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] p-3.5 flex flex-col gap-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="text-xs font-bold uppercase tracking-wide text-[var(--text-secondary)]">
              1. Select Scan Phase
            </div>
            <div className="flex flex-wrap gap-2">
              {PHASE_OPTIONS.map((opt) => (
                <Button
                  key={opt.value}
                  type="button"
                  size="touch"
                  className="min-h-[48px]"
                  variant={scanPhase === opt.value ? 'primary' : 'secondary'}
                  onClick={() => setScanPhase(opt.value)}
                  data-testid={`obd-phase-${opt.value}`}
                >
                  {opt.label}
                </Button>
              ))}
            </div>
          </div>

          {scanPhase === 'POST_SCAN' && (
            <label className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 flex items-center gap-2.5 text-xs sm:text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={markClearedOnPost}
                onChange={(e) => setMarkClearedOnPost(e.target.checked)}
                className="h-5 w-5 accent-[var(--accent-primary)]"
              />
              <span>
                Mark previously active inspection DTCs not present in Mode 03 as{' '}
                <strong>CLEARED</strong>
              </span>
            </label>
          )}

          <div className="flex flex-col gap-2 pt-2 border-t border-[var(--border-subtle)]">
            <div className="text-[13px] font-bold uppercase tracking-wide text-[var(--text-secondary)]">
              2. Select OBD-II Transport
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
              {TRANSPORT_OPTIONS.map((opt) => (
                <Button
                  key={opt.value}
                  type="button"
                  size="touch"
                  className="w-full min-w-0 min-h-[48px] !whitespace-normal text-left justify-start text-[13px] sm:text-sm"
                  variant={transport === opt.value ? 'primary' : 'secondary'}
                  onClick={() => setTransport(opt.value)}
                  data-testid={opt.testId}
                >
                  {opt.label}
                </Button>
              ))}
            </div>
          </div>

          {/* Transport Panel Body */}
          {transport === 'ANDROID_SPP' && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-bold text-[var(--text-primary)]">
                  <Smartphone className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
                  <span>Android Bluetooth SPP Dongle (RFCOMM)</span>
                </div>
                <Badge variant={androidAvailable ? 'pass' : 'neutral'} size="sm">
                  {androidAvailable ? 'Android Bridge Ready' : 'Browser Mode (APK Only)'}
                </Badge>
              </div>
              {!androidAvailable ? (
                <p className="text-[13px] sm:text-sm text-[var(--text-secondary)]">
                  Native classic Bluetooth SPP RFCOMM dongles require the OpenMechanic Bay Android APK. Use{' '}
                  <strong>Web Bluetooth BLE</strong>, <strong>Practice / Demo Vehicle Scan</strong>, or{' '}
                  <strong>Import Scan File / Hex</strong> in desktop/tablet browsers.
                </p>
              ) : (
                <div className="flex flex-col sm:flex-row sm:items-end gap-2">
                  <div className="flex-1 min-w-0 flex flex-col gap-1">
                    <label
                      htmlFor="android-spp-device-select"
                      className="text-[13px] font-semibold text-[var(--text-secondary)]"
                    >
                      Paired OBD-II Adapter
                    </label>
                    <select
                      id="android-spp-device-select"
                      value={selectedDeviceAddr}
                      onChange={(e) => setSelectedDeviceAddr(e.target.value)}
                      className="w-full min-w-0 min-h-[48px] rounded-lg border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-base md:text-sm text-[var(--text-primary)]"
                    >
                      {pairedDevices.length === 0 && (
                        <option value="">No paired Bluetooth adapters found</option>
                      )}
                      {pairedDevices.map((dev) => (
                        <option key={dev.address} value={dev.address}>
                          {dev.name} ({dev.address})
                        </option>
                      ))}
                    </select>
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="touch"
                    className="min-h-[48px]"
                    onClick={handleRefreshAndroidDevices}
                    leftIcon={<RefreshCw className="h-4 w-4" aria-hidden="true" />}
                  >
                    Refresh Paired
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    size="touch"
                    className="min-h-[48px]"
                    loading={scanning}
                    disabled={!selectedDeviceAddr}
                    onClick={handleStartAndroidScan}
                    leftIcon={<Bluetooth className="h-4 w-4" aria-hidden="true" />}
                  >
                    Read Vehicle ECU
                  </Button>
                </div>
              )}
            </div>
          )}

          {transport === 'WEB_BLE' && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-bold text-[var(--text-primary)]">
                  <Bluetooth className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
                  <span>Web Bluetooth Low Energy (BLE ELM327 GATT)</span>
                </div>
                <Badge variant={bleSupported ? 'pass' : 'monitor'} size="sm">
                  {bleSupported ? 'Web BLE Supported' : 'Unsupported in This Browser'}
                </Badge>
              </div>
              {bleSupported ? (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-xs sm:text-sm text-[var(--text-secondary)]">
                    Connects directly via Chrome/Edge Web Bluetooth (`0xFFF0` / `0xFFE0` / Nordic UART) and runs read-only SAE J1979 telemetry commands.
                  </p>
                  <Button
                    type="button"
                    variant="primary"
                    size="touch"
                    className="min-h-[48px]"
                    loading={scanning}
                    onClick={() => void handleRunWebBleScan()}
                    leftIcon={<Bluetooth className="h-4 w-4" aria-hidden="true" />}
                    data-testid="obd-run-ble-btn"
                  >
                    Pair &amp; Scan BLE Adapter
                  </Button>
                </div>
              ) : (
                <p className="text-[13px] sm:text-sm text-[var(--text-secondary)]">
                  Web Bluetooth requires Chrome, Edge, or Android WebView over HTTPS (`localhost`). Use{' '}
                  <strong>Practice / Demo Vehicle Scan</strong> or <strong>Import Scan File / Hex</strong> here.
                </p>
              )}
            </div>
          )}

          {transport === 'SIMULATOR' && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-3 min-w-0">
              <div className="flex flex-col sm:flex-row sm:items-end gap-3 min-w-0">
                <div className="flex-1 min-w-0 flex flex-col gap-1">
                  <label
                    htmlFor="obd-simulator-preset-select"
                    className="text-[13px] font-semibold text-[var(--text-secondary)]"
                  >
                    Practice / Demo Vehicle Scan
                  </label>
                  <select
                    id="obd-simulator-preset-select"
                    value={simulatorPreset}
                    onChange={(e) => setSimulatorPreset(e.target.value as Elm327SimulatorPreset)}
                    data-testid="obd-simulator-preset-select"
                    className="w-full min-w-0 min-h-[48px] rounded-lg border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-base md:text-sm text-[var(--text-primary)]"
                  >
                    {SIMULATOR_PRESET_OPTIONS.map((opt) => (
                      <option key={opt.preset} value={opt.preset}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <Button
                  type="button"
                  variant="primary"
                  size="touch"
                  className="w-full sm:w-auto min-h-[48px] !whitespace-normal"
                  loading={scanning}
                  onClick={() => void handleRunSimulator()}
                  leftIcon={<Play className="h-4 w-4" aria-hidden="true" />}
                  data-testid="obd-run-simulator-btn"
                >
                  Run Demo Scan &amp; Save
                </Button>
              </div>
              <p className="text-[13px] text-[var(--text-secondary)]">
                {SIMULATOR_PRESET_OPTIONS.find((o) => o.preset === simulatorPreset)?.summary}
              </p>
            </div>
          )}

          {transport === 'MANUAL_PASTE' && (
            <form
              onSubmit={(e) => void handleSaveManualHex(e)}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2.5"
            >
              <Input
                touchSize
                label="Adapter / Scanner Label"
                value={manualAdapterName}
                onChange={(e) => setManualAdapterName(e.target.value)}
                placeholder="ELM327 Raw Transcript"
              />
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="obd-raw-hex-textarea"
                  className="text-xs font-semibold text-[var(--text-secondary)]"
                >
                  Raw ELM327 Hex Frames / Terminal Output (ATRV, 0902, 0101, 03, 07, 0A)
                </label>
                <textarea
                  id="obd-raw-hex-textarea"
                  rows={4}
                  value={manualRawText}
                  onChange={(e) => setManualRawText(e.target.value)}
                  data-testid="obd-manual-hex-input"
                  placeholder={'ATRV\n12.6V\n7E8 06 41 01 82 07 65 04\n7E8 07 43 02 03 00 04 20 00'}
                  className="w-full rounded-lg border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 text-xs mono-code text-[var(--text-primary)]"
                />
              </div>
              <div className="flex justify-end">
                <Button
                  type="submit"
                  variant="primary"
                  size="touch"
                  className="min-h-[48px]"
                  loading={scanning}
                  leftIcon={<FileCode2 className="h-4 w-4" aria-hidden="true" />}
                  data-testid="obd-save-manual-btn"
                >
                  Parse &amp; Save Scan
                </Button>
              </div>
            </form>
          )}

          {scanProgress && (
            <div className="text-xs font-semibold text-[var(--accent-primary)] flex items-center gap-2">
              <Activity className="h-4 w-4 animate-pulse" aria-hidden="true" />
              <span>{scanProgress}</span>
            </div>
          )}
        </div>

        {/* Pre vs Post Scan Comparison Strip */}
        {diff && (
          <div
            data-testid="obd-pre-post-diff"
            className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] p-3 flex flex-wrap items-center gap-2 text-xs sm:text-sm"
          >
            <span className="font-bold text-[var(--text-primary)]">Pre vs Post Scan Diff:</span>
            <Badge variant="pass" size="sm">
              Resolved ({diff.resolved_codes.length})
              {diff.resolved_codes.length > 0 ? `: ${diff.resolved_codes.join(', ')}` : ''}
            </Badge>
            <Badge variant={diff.remaining_codes.length > 0 ? 'monitor' : 'neutral'} size="sm">
              Remaining ({diff.remaining_codes.length})
              {diff.remaining_codes.length > 0 ? `: ${diff.remaining_codes.join(', ')}` : ''}
            </Badge>
            {diff.new_codes.length > 0 && (
              <Badge variant="urgent" size="sm">
                New ({diff.new_codes.length}): {diff.new_codes.join(', ')}
              </Badge>
            )}
          </div>
        )}

        {/* Active Scan Telemetry & DTCs */}
        {loading && !scanData ? (
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-sm text-[var(--text-muted)]">
            Loading vehicle OBD-II telemetry...
          </div>
        ) : !activeScan ? (
          <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-4 text-sm text-[var(--text-secondary)]">
            No OBD-II scan sessions recorded on this inspection yet. Select a phase and run a scan above.
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start min-w-0">
            {/* Scan Summary & Monitors */}
            <div className="lg:col-span-8 flex flex-col gap-3 min-w-0">
              {/* ECU VIN Status Banner */}
              {(effectiveVinMatchStatus === 'MISMATCH' ||
                effectiveVinMatchStatus === 'VEHICLE_VIN_MISSING') && (
                <div
                  data-testid={
                    effectiveVinMatchStatus === 'MISMATCH'
                      ? 'obd-vin-mismatch-banner'
                      : 'obd-vin-missing-banner'
                  }
                  className={[
                    'rounded-xl border-2 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs sm:text-sm',
                    effectiveVinMatchStatus === 'MISMATCH'
                      ? 'border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)]'
                      : 'border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)]',
                  ].join(' ')}
                >
                  <div className="flex items-start gap-2 min-w-0">
                    <ShieldAlert className="h-5 w-5 shrink-0 mt-0.5" aria-hidden="true" />
                    <div className="min-w-0">
                      <div className="font-bold">
                        {VIN_MATCH_LABELS[effectiveVinMatchStatus].label}
                      </div>
                      <div className="mono-code text-xs mt-0.5 break-all">
                        ECU VIN: {activeScan.ecu_vin ?? '—'} · RO Vehicle VIN:{' '}
                        {currentVehicleVin ?? 'Blank'}
                      </div>
                    </div>
                  </div>
                  {activeScan.ecu_vin && (
                    <Button
                      type="button"
                      size="touch"
                      className="min-h-[48px] shrink-0"
                      variant="secondary"
                      loading={applyingVin}
                      onClick={() => void handleApplyEcuVin(activeScan)}
                      data-testid="obd-apply-ecu-vin-btn"
                    >
                      Apply ECU VIN
                    </Button>
                  )}
                </div>
              )}
              {effectiveVinMatchStatus === 'MATCH' && activeScan.ecu_vin && (
                <div
                  data-testid="obd-vin-match-banner"
                  className="rounded-xl border border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] px-3 py-2 text-xs sm:text-sm font-semibold flex flex-wrap items-center justify-between gap-2"
                >
                  <span>{VIN_MATCH_LABELS.MATCH.label}</span>
                  <span className="mono-code text-xs">{activeScan.ecu_vin}</span>
                </div>
              )}

              {/* Key ECU Telemetry Cards */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 tabular-nums">
                <div className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] p-3">
                  <div className="text-[13px] font-semibold text-[var(--text-muted)] flex items-center gap-1">
                    <BatteryCharging className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Battery (ATRV)</span>
                  </div>
                  <div
                    data-testid="obd-battery-voltage"
                    className="text-lg font-extrabold text-[var(--text-primary)] mt-0.5"
                  >
                    {formatBatteryMv(activeScan.battery_voltage_mv)}
                  </div>
                </div>

                <div className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] p-3">
                  <div className="text-[13px] font-semibold text-[var(--text-muted)] flex items-center gap-1">
                    <Cpu className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>MIL Status</span>
                  </div>
                  <div className="mt-1">
                    <Badge
                      variant={activeScan.mil_on ? 'urgent' : 'pass'}
                      solid
                      size="sm"
                      data-testid="obd-mil-badge"
                    >
                      {activeScan.mil_on ? 'MIL ON' : 'MIL OFF'}
                    </Badge>
                  </div>
                </div>

                <div className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] p-3">
                  <div className="text-[13px] font-semibold text-[var(--text-muted)] flex items-center gap-1">
                    <Gauge className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>ECU Odometer</span>
                  </div>
                  <div className="text-lg font-extrabold text-[var(--text-primary)] mt-0.5">
                    {activeScan.odometer_km !== null
                      ? `${activeScan.odometer_km.toLocaleString()} km`
                      : '—'}
                  </div>
                </div>

                <div className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] p-3">
                  <div className="text-[13px] font-semibold text-[var(--text-muted)]">
                    ECU VIN
                  </div>
                  <div className="text-[13px] font-bold mono-code text-[var(--text-primary)] mt-1 break-all">
                    {activeScan.ecu_vin ?? 'Not Reported'}
                  </div>
                </div>
              </div>

              {/* Freeze-Frame Strip */}
              {(activeScan.freeze_frame.trigger_dtc ||
                activeScan.freeze_frame.engine_rpm != null ||
                activeScan.freeze_frame.coolant_temp_f != null ||
                activeScan.freeze_frame.summary_note) && (
                <div
                  data-testid="obd-freeze-frame-strip"
                  className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-3 flex flex-col gap-1.5"
                >
                  <div className="text-xs font-bold uppercase tracking-wide text-[var(--text-secondary)]">
                    Mode 02 Freeze-Frame Telemetry
                  </div>
                  <div className="flex flex-wrap gap-2 text-xs tabular-nums">
                    {activeScan.freeze_frame.trigger_dtc && (
                      <Badge variant="accent" mono size="sm">
                        Trigger: {activeScan.freeze_frame.trigger_dtc}
                      </Badge>
                    )}
                    {activeScan.freeze_frame.coolant_temp_f != null && (
                      <Badge variant="neutral" size="sm">
                        Coolant: {activeScan.freeze_frame.coolant_temp_f}°F (
                        {activeScan.freeze_frame.coolant_temp_c ?? '—'}°C)
                      </Badge>
                    )}
                    {activeScan.freeze_frame.engine_rpm != null && (
                      <Badge variant="neutral" size="sm">
                        RPM: {activeScan.freeze_frame.engine_rpm.toLocaleString()}
                      </Badge>
                    )}
                    {activeScan.freeze_frame.vehicle_speed_mph != null && (
                      <Badge variant="neutral" size="sm">
                        Speed: {activeScan.freeze_frame.vehicle_speed_mph} mph
                      </Badge>
                    )}
                    {activeScan.freeze_frame.stft_b1_pct_tenths != null && (
                      <Badge variant="neutral" size="sm">
                        STFT B1: {(activeScan.freeze_frame.stft_b1_pct_tenths / 10).toFixed(1)}%
                      </Badge>
                    )}
                    {activeScan.freeze_frame.ltft_b1_pct_tenths != null && (
                      <Badge variant="neutral" size="sm">
                        LTFT B1: {(activeScan.freeze_frame.ltft_b1_pct_tenths / 10).toFixed(1)}%
                      </Badge>
                    )}
                  </div>
                </div>
              )}

              {/* SAE Readiness Monitors Grid */}
              {activeScan.readiness && activeScan.readiness.monitors.length > 0 && (
                <div
                  data-testid="obd-readiness-grid"
                  className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-3 flex flex-col gap-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold uppercase tracking-wide text-[var(--text-secondary)]">
                      SAE I/M Readiness Monitors ({activeScan.readiness.ignition_type})
                    </span>
                    <span className="text-xs text-[var(--text-secondary)] tabular-nums">
                      Ready {activeScan.readiness.ready_count}/{activeScan.readiness.supported_count}{' '}
                      · Incomplete {activeScan.readiness.incomplete_count}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {activeScan.readiness.monitors
                      .filter((m) => m.supported)
                      .map((monitor) => (
                        <div
                          key={monitor.id}
                          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs"
                        >
                          <span className="truncate text-[var(--text-primary)] font-medium">
                            {monitor.label}
                          </span>
                          <Badge variant={monitor.ready ? 'pass' : 'monitor'} size="sm">
                            {monitor.ready ? 'Ready' : 'Inc'}
                          </Badge>
                        </div>
                      ))}
                  </div>
                </div>
              )}

              {/* Scanned DTCs + Repair Info Links */}
              <div className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] p-3 flex flex-col gap-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-bold text-[var(--text-primary)]">
                    Scanned Fault Codes ({activeScan.dtcs.length})
                  </span>
                  <span className="text-xs text-[var(--text-muted)]">
                    {activeScan.adapter_name || activeScan.transport_type}
                  </span>
                </div>

                {activeScan.dtcs.length === 0 ? (
                  <div className="rounded-lg border border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] p-3 text-xs sm:text-sm font-semibold">
                    0 Confirmed, Pending, or Permanent DTCs detected in this scan.
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    {activeScan.dtcs.map((dtc, idx) => {
                      const matched =
                        matchedDtcByCode.get(`${dtc.code}:${dtc.status}`) ??
                        matchedDtcByCode.get(dtc.code);
                      const statusMeta = DTC_STATUS_BADGE_MAP[dtc.status] ?? {
                        label: dtc.status,
                        variant: 'neutral' as const,
                      };
                      const desc = matched?.description || `${dtc.system} trouble code ${dtc.code}`;
                      return (
                        <div
                          key={`${dtc.code}-${dtc.status}-${idx}`}
                          data-testid={`obd-scanned-dtc-${dtc.code}-${dtc.status}`}
                          className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2.5 min-w-0"
                        >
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
                                size="sm"
                              >
                                {dtc.code}
                              </Badge>
                              <Badge variant={statusMeta.variant} size="sm">
                                {statusMeta.label}
                              </Badge>
                              <Badge variant="outline" size="sm">
                                {dtc.system}
                              </Badge>
                              {matched && matched.confirmed_fixes_count > 0 && (
                                <Badge variant="pass" size="sm">
                                  {matched.confirmed_fixes_count} Confirmed Fix
                                  {matched.confirmed_fixes_count === 1 ? '' : 'es'}
                                </Badge>
                              )}
                            </div>
                            <div className="text-xs sm:text-sm font-semibold text-[var(--text-primary)]">
                              {desc}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            <Link
                              href={buildRepairInfoHref(dtc.code)}
                              data-testid={`obd-open-repair-info-${dtc.code}`}
                              className="min-h-[48px] px-3 rounded-lg border-2 border-[var(--accent-primary)] bg-[var(--accent-solid)] text-[var(--accent-solid-fg)] text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 hover:opacity-95"
                            >
                              <BookOpen className="h-4 w-4 shrink-0" aria-hidden="true" />
                              <span>Open Diagnostic Tree / Fixes</span>
                            </Link>
                            {matched?.alldata_url && (
                              <a
                                href={matched.alldata_url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="min-h-[48px] px-3 rounded-lg border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1 hover:bg-[var(--bg-surface-alt)]"
                              >
                                <span>ALLDATA</span>
                                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                              </a>
                            )}
                            {onCreateDiagJob && (
                              <Button
                                type="button"
                                variant="secondary"
                                size="touch"
                                className="min-h-[48px]"
                                onClick={() => void onCreateDiagJob(dtc.code, desc)}
                                leftIcon={<Wrench className="h-4 w-4" aria-hidden="true" />}
                              >
                                + Diag Job
                              </Button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {/* Scan History Sidebar */}
            <div className="lg:col-span-4 rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] p-3 flex flex-col gap-2 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-sm font-bold text-[var(--text-primary)]">
                  <History className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
                  <span>Scan History ({scans.length})</span>
                </div>
              </div>
              <div className="flex flex-col gap-2">
                {scans.map((s) => {
                  const isSelected = s.id === activeScan.id;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setSelectedScanId(s.id)}
                      data-testid={`obd-history-item-${s.id}`}
                      className={[
                        'min-h-[48px] w-full text-left rounded-lg border-2 p-2.5 flex flex-col gap-1 cursor-pointer transition-colors',
                        isSelected
                          ? 'border-[var(--accent-primary)] bg-[var(--bg-canvas)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-alt)]',
                      ].join(' ')}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <Badge
                          variant={
                            s.scan_phase === 'POST_SCAN'
                              ? 'pass'
                              : s.scan_phase === 'PRE_SCAN'
                                ? 'monitor'
                                : 'accent'
                          }
                          size="sm"
                        >
                          {s.scan_phase.replace('_', ' ')}
                        </Badge>
                        <span className="text-[13px] text-[var(--text-muted)] tabular-nums">
                          {new Date(s.created_at).toLocaleTimeString()}
                        </span>
                      </div>
                      <div className="text-[13px] font-semibold text-[var(--text-primary)] tabular-nums">
                        {s.dtcs.length} DTCs · {formatBatteryMv(s.battery_voltage_mv)} ·{' '}
                        {s.mil_on ? 'MIL ON' : 'MIL OFF'}
                      </div>
                      <div className="text-[13px] text-[var(--text-secondary)] truncate">
                        {s.transport_type} · {s.adapter_name || 'ELM327'}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>
    </ModalSheet>
  );
}
