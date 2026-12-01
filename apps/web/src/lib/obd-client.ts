import type {
  DtcStatus,
  Elm327RawFramesBody,
  Elm327SimulatorPreset,
  PlateLookupSource,
  VinMatchStatus,
} from '@openmechanic/contracts';

export const US_STATE_CODES = [
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'DC', 'FL',
  'GA', 'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME',
  'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH',
  'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI',
  'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI',
  'WY',
] as const;

export const DTC_STATUS_BADGE_MAP: Record<
  DtcStatus,
  { label: string; variant: 'urgent' | 'monitor' | 'neutral' | 'pass' | 'accent' }
> = {
  ACTIVE: { label: 'Confirmed', variant: 'urgent' },
  PENDING: { label: 'Pending', variant: 'monitor' },
  PERMANENT: { label: 'Permanent (Mode 0A)', variant: 'accent' },
  HISTORY: { label: 'History', variant: 'neutral' },
  CLEARED: { label: 'Cleared', variant: 'pass' },
};

export const PLATE_SOURCE_LABELS: Record<
  PlateLookupSource,
  { label: string; variant: 'pass' | 'accent' | 'monitor' | 'neutral' }
> = {
  LOCAL_VEHICLE: { label: 'Local Match', variant: 'pass' },
  CACHE: { label: 'Cached', variant: 'accent' },
  COMMERCIAL_LIVE: { label: 'Live Provider', variant: 'pass' },
  SANDBOX: { label: 'Sandbox', variant: 'monitor' },
};

export const VIN_MATCH_LABELS: Record<
  VinMatchStatus,
  { label: string; variant: 'pass' | 'urgent' | 'monitor' | 'neutral' }
> = {
  MATCH: { label: 'ECU VIN Matches RO', variant: 'pass' },
  MISMATCH: { label: 'ECU VIN MISMATCH', variant: 'urgent' },
  VEHICLE_VIN_MISSING: { label: 'Vehicle VIN Blank (ECU VIN Ready)', variant: 'monitor' },
  NOT_AVAILABLE: { label: 'ECU VIN Not Reported', variant: 'neutral' },
};

/**
 * Reconciles historical append-only obd_scan_sessions.vin_match_status against
 * the vehicle's current VIN (e.g. after apply-ecu-vin updates vehicles.vin).
 */
export function resolveEffectiveVinMatchStatus(
  ecuVin: string | null | undefined,
  recordedStatus: VinMatchStatus,
  currentVehicleVin: string | null | undefined,
): VinMatchStatus {
  const ecu = ecuVin?.trim().toUpperCase();
  const veh = currentVehicleVin?.trim().toUpperCase();
  if (!ecu) return recordedStatus;
  if (veh) {
    return ecu === veh ? 'MATCH' : 'MISMATCH';
  }
  return 'VEHICLE_VIN_MISSING';
}

const READ_ONLY_OBD_COMMANDS = new Set<string>([
  'ATZ',
  'ATE0',
  'ATL0',
  'ATS0',
  'ATSP0',
  'ATH0',
  'ATH1',
  'ATRV',
  'ATDPN',
  '0100',
  '0101',
  '01A6',
  '0202',
  '020200',
  '0205',
  '020500',
  '0206',
  '020600',
  '0207',
  '020700',
  '020C',
  '020C00',
  '020D',
  '020D00',
  '03',
  '07',
  '0902',
  '0A',
]);

export function normalizeElmCommandClient(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, '');
}

export function isReadOnlyObdCommandClient(raw: string): boolean {
  const norm = normalizeElmCommandClient(raw);
  return norm.length > 0 && READ_ONLY_OBD_COMMANDS.has(norm);
}

export function hasForbiddenMode04InText(rawText: string): boolean {
  const lines = rawText.split(/[\r\n>]+/);
  for (const rawLine of lines) {
    const norm = normalizeElmCommandClient(rawLine);
    if (!norm) continue;
    if (
      norm === '04' ||
      norm === '08' ||
      norm === '14' ||
      norm.startsWith('ATBI') ||
      norm.startsWith('ATPP') ||
      norm.startsWith('ATBRD') ||
      norm.startsWith('ATBRT')
    ) {
      return true;
    }
  }
  return false;
}

export function formatBatteryMv(mv: number | null | undefined): string {
  if (typeof mv !== 'number' || !Number.isFinite(mv) || mv <= 0) return '—';
  const tenths = Math.round(mv / 100);
  const whole = Math.floor(tenths / 10);
  const frac = tenths % 10;
  return `${whole}.${frac} V`;
}

function encodeVin0902FramesClient(vin: string, ecuHeader: '7E8' | '18DAF110'): string {
  const padded = vin.toUpperCase().padEnd(17, '0').slice(0, 17);
  const vinHex: string[] = [];
  for (let i = 0; i < padded.length; i += 1) {
    vinHex.push(padded.charCodeAt(i).toString(16).toUpperCase().padStart(2, '0'));
  }
  const bytes = ['49', '02', '01', ...vinHex];
  const ff = `${ecuHeader} 10 14 ${bytes.slice(0, 6).join(' ')}`;
  const cf1 = `${ecuHeader} 21 ${bytes.slice(6, 13).join(' ')}`;
  const cf2 = `${ecuHeader} 22 ${bytes.slice(13, 20).join(' ')}`;
  return `${ff}\n${cf1}\n${cf2}`;
}

export const SIMULATOR_PRESET_OPTIONS: readonly {
  preset: Elm327SimulatorPreset;
  label: string;
  summary: string;
}[] = [
  {
    preset: 'MISFIRE_P0300_P0420',
    label: 'Pre-Scan: Misfire & Catalyst (P0300, P0420, P0171)',
    summary: '12.6 V · MIL ON · Evap Incomplete · Freeze-Frame + Confirmed/Pending/Permanent DTCs',
  },
  {
    preset: 'CLEAN_POST_SCAN',
    label: 'Post-Scan: Clean Repair Verification (0 DTCs)',
    summary: '14.1 V · MIL OFF · All Readiness Monitors Ready · 0 Fault Codes',
  },
  {
    preset: 'VIN_MISMATCH_P0171',
    label: 'VIN Mismatch Alert + Lean Bank 1 (P0171)',
    summary: '12.4 V · 29-bit CAN ECU VIN Mismatch · P0171 Confirmed',
  },
  {
    preset: 'DIESEL_COMPRESSION_P0401',
    label: 'Diesel Compression EGR Flow (P0401)',
    summary: '13.8 V · Compression Ignition Monitors · P0401 Confirmed',
  },
];

export function buildSimulatorScanFrames(
  preset: Elm327SimulatorPreset,
  vehicleVin?: string | null,
): {
  adapter_name: string;
  protocol_name: string;
  raw_frames: Elm327RawFramesBody;
  commands_executed: string[];
} {
  const cleanVehicleVin =
    vehicleVin && /^[A-HJ-NPR-Z0-9]{17}$/i.test(vehicleVin.trim())
      ? vehicleVin.trim().toUpperCase()
      : '1HGCV1F37JA000001';

  const baseCmds = [
    'ATZ', 'ATE0', 'ATL0', 'ATS0', 'ATSP0', 'ATH1',
    'ATRV', 'ATDPN', '0902', '0101', '01A6', '03', '07', '0A',
    '0202', '0205', '020C', '020D', '0206', '0207',
  ];

  switch (preset) {
    case 'CLEAN_POST_SCAN':
      return {
        adapter_name: 'OpenMechanic OBD-II Simulator (ISO 15765-4 CAN)',
        protocol_name: 'ISO 15765-4 CAN (11 bit ID, 500 kbaud)',
        commands_executed: baseCmds,
        raw_frames: {
          atrv: '14.1V',
          atdpn: 'A6',
          mode0902: encodeVin0902FramesClient(cleanVehicleVin, '7E8'),
          pid0101: '7E8 06 41 01 00 07 65 00',
          pid01A6: '7E8 06 41 A6 00 12 D6 90',
          mode03: '7E8 02 43 00',
          mode07: '7E8 02 47 00',
          mode0A: '7E8 02 4A 00',
          freezeFrame: {},
        },
      };

    case 'VIN_MISMATCH_P0171': {
      const mismatchVin =
        cleanVehicleVin === '1FTFW1E80MFA00001'
          ? '1HGCV1F37JA000001'
          : '1FTFW1E80MFA00001';
      return {
        adapter_name: 'OpenMechanic OBD-II Simulator (29-bit CAN)',
        protocol_name: 'ISO 15765-4 CAN (29 bit ID, 500 kbaud)',
        commands_executed: baseCmds,
        raw_frames: {
          atrv: '12.4V',
          atdpn: 'A7',
          mode0902: encodeVin0902FramesClient(mismatchVin, '18DAF110'),
          pid0101: '18DAF110 06 41 01 81 07 65 00',
          pid01A6: '18DAF110 06 41 A6 00 0B 50 00',
          mode03: '18DAF110 05 43 01 01 71 00',
          mode07: '18DAF110 02 47 00',
          mode0A: '18DAF110 02 4A 00',
          freezeFrame: {
            '0202': '18DAF110 05 42 02 00 01 71',
            '0205': '18DAF110 04 42 05 00 7D',
          },
        },
      };
    }

    case 'DIESEL_COMPRESSION_P0401':
      return {
        adapter_name: 'OpenMechanic OBD-II Simulator (Diesel CAN)',
        protocol_name: 'ISO 15765-4 CAN (11 bit ID, 500 kbaud)',
        commands_executed: baseCmds,
        raw_frames: {
          atrv: '13.8V',
          atdpn: 'A6',
          mode0902: encodeVin0902FramesClient(cleanVehicleVin, '7E8'),
          pid0101: '7E8 06 41 01 81 0F EB 40',
          pid01A6: '7E8 06 41 A6 00 1E 84 80',
          mode03: '7E8 05 43 01 04 01 00',
          mode07: '7E8 02 47 00',
          mode0A: '7E8 02 4A 00',
          freezeFrame: {
            '0202': '7E8 05 42 02 00 04 01',
            '020C': '7E8 05 42 0C 00 1F 40',
          },
        },
      };

    case 'MISFIRE_P0300_P0420':
    default:
      return {
        adapter_name: 'OpenMechanic OBD-II Simulator (ISO 15765-4 CAN)',
        protocol_name: 'ISO 15765-4 CAN (11 bit ID, 500 kbaud)',
        commands_executed: baseCmds,
        raw_frames: {
          atrv: '12.6V',
          atdpn: 'A6',
          mode0902: encodeVin0902FramesClient(cleanVehicleVin, '7E8'),
          pid0101: '7E8 06 41 01 82 07 65 04',
          pid01A6: '7E8 06 41 A6 00 12 D6 87',
          mode03: '7E8 07 43 02 03 00 04 20 00',
          mode07: '7E8 05 47 01 01 71 00',
          mode0A: '7E8 05 4A 01 04 20 00',
          freezeFrame: {
            '0202': '7E8 05 42 02 00 03 00',
            '0205': '7E8 04 42 05 00 83',
            '020C': '7E8 05 42 0C 00 26 48',
            '020D': '7E8 04 42 0D 00 40',
            '0206': '7E8 04 42 06 00 86',
            '0207': '7E8 04 42 07 00 95',
          },
        },
      };
  }
}

// ----------------------------------------------------------------------------
// Android Bluetooth SPP Bridge Types & Detection
// ----------------------------------------------------------------------------

export interface AndroidObdBridgeDevice {
  name: string;
  address: string;
}

export interface AndroidObdBridgeApi {
  isBridgeAvailable?: () => boolean;
  listPairedDevices?: () => string;
  listBondedAdapters?: () => string;
  startReadOnlyScan?: (deviceAddress: string) => string;
  cancelScan?: () => string;
}

export interface OmObdBridgeEvent {
  type: 'progress' | 'permission_required' | 'scan_complete' | 'error' | 'cancelled';
  scanId?: string;
  step?: string;
  command?: string;
  message?: string;
  pct?: number;
  adapter_name?: string;
  protocol_name?: string;
  commands_executed?: string[];
  raw_frames?: Elm327RawFramesBody;
  code?: string;
}

declare global {
  interface Window {
    AndroidObdBridge?: AndroidObdBridgeApi;
    OpenMechanicObdBridge?: AndroidObdBridgeApi;
    __onOmObdEvent?: (payload: string | OmObdBridgeEvent) => void;
  }
}

export function getAndroidObdBridge(): AndroidObdBridgeApi | null {
  if (typeof window === 'undefined') return null;
  const bridge = window.OpenMechanicObdBridge ?? window.AndroidObdBridge;
  if (!bridge) return null;
  if (typeof bridge.isBridgeAvailable === 'function') {
    try {
      if (!bridge.isBridgeAvailable()) return null;
    } catch {
      return null;
    }
  }
  return bridge;
}

// ----------------------------------------------------------------------------
// Web Bluetooth BLE ELM327 GATT Scanner
// ----------------------------------------------------------------------------

const ELM327_BLE_PROFILES: readonly {
  serviceUuid: string;
  txCharUuid: string;
  rxCharUuid: string;
}[] = [
  {
    serviceUuid: '0000fff0-0000-1000-8000-00805f9b34fb',
    txCharUuid: '0000fff2-0000-1000-8000-00805f9b34fb',
    rxCharUuid: '0000fff1-0000-1000-8000-00805f9b34fb',
  },
  {
    serviceUuid: '0000ffe0-0000-1000-8000-00805f9b34fb',
    txCharUuid: '0000ffe1-0000-1000-8000-00805f9b34fb',
    rxCharUuid: '0000ffe1-0000-1000-8000-00805f9b34fb',
  },
  {
    serviceUuid: '000018f0-0000-1000-8000-00805f9b34fb',
    txCharUuid: '00002af1-0000-1000-8000-00805f9b34fb',
    rxCharUuid: '00002af0-0000-1000-8000-00805f9b34fb',
  },
  {
    serviceUuid: '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
    txCharUuid: '6e400002-b5a3-f393-e0a9-e50e24dcca9e',
    rxCharUuid: '6e400003-b5a3-f393-e0a9-e50e24dcca9e',
  },
];

interface WebBleCharacteristicLike {
  startNotifications: () => Promise<unknown>;
  addEventListener: (
    ev: string,
    cb: (e: { target?: { value?: DataView } }) => void,
  ) => void;
  removeEventListener: (
    ev: string,
    cb: (e: { target?: { value?: DataView } }) => void,
  ) => void;
  writeValue?: (data: BufferSource) => Promise<void>;
  writeValueWithoutResponse?: (data: BufferSource) => Promise<void>;
}

interface WebBleDeviceLike {
  name?: string;
  gatt?: {
    connected: boolean;
    connect: () => Promise<{
      getPrimaryService: (uuid: string) => Promise<{
        getCharacteristic: (uuid: string) => Promise<WebBleCharacteristicLike>;
      }>;
    }>;
    disconnect: () => void;
  };
}

export function isWebBluetoothSupported(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const nav = navigator as unknown as { bluetooth?: { requestDevice?: unknown } };
  return Boolean(window.isSecureContext && nav.bluetooth && typeof nav.bluetooth.requestDevice === 'function');
}

export async function runWebBleReadOnlyScan(
  onProgress: (msg: string) => void,
): Promise<{
  adapter_name: string;
  protocol_name: string;
  commands_executed: string[];
  raw_frames: Elm327RawFramesBody;
}> {
  if (!isWebBluetoothSupported()) {
    throw new Error('Web Bluetooth BLE is not available in this browser or context.');
  }

  const nav = navigator as unknown as {
    bluetooth: {
      requestDevice: (opts: {
        acceptAllDevices?: boolean;
        optionalServices: string[];
      }) => Promise<WebBleDeviceLike>;
    };
  };

  onProgress('Select BLE OBD-II dongle in browser prompt...');
  const device = await nav.bluetooth.requestDevice({
    acceptAllDevices: true,
    optionalServices: ELM327_BLE_PROFILES.map((p) => p.serviceUuid),
  });
  if (!device.gatt) {
    throw new Error('Selected BLE device does not expose GATT.');
  }

  onProgress(`Connecting to ${device.name || 'BLE OBD-II Adapter'}...`);
  const server = await device.gatt.connect();

  try {
    let txChar: WebBleCharacteristicLike | null = null;
    let rxChar: WebBleCharacteristicLike | null = null;

    for (const profile of ELM327_BLE_PROFILES) {
      try {
        const service = await server.getPrimaryService(profile.serviceUuid);
        txChar = await service.getCharacteristic(profile.txCharUuid);
        rxChar =
          profile.rxCharUuid === profile.txCharUuid
            ? txChar
            : await service.getCharacteristic(profile.rxCharUuid);
        break;
      } catch {
        // Try next known ELM327 GATT profile
      }
    }

    if (!txChar || !rxChar) {
      throw new Error(
        'Compatible ELM327 BLE UART GATT service not found on this adapter.',
      );
    }

    let buffer = '';
    const decoder = new TextDecoder('utf-8');
    const encoder = new TextEncoder();
    let resolvePrompt: ((text: string) => void) | null = null;

    const onNotify = (ev: { target?: { value?: DataView } }) => {
      const view = ev.target?.value;
      if (!view) return;
      buffer += decoder.decode(view, { stream: true });
      const promptIdx = buffer.indexOf('>');
      if (promptIdx !== -1 && resolvePrompt) {
        const chunk = buffer.slice(0, promptIdx);
        buffer = buffer.slice(promptIdx + 1);
        const cb = resolvePrompt;
        resolvePrompt = null;
        cb(chunk);
      }
    };

    await rxChar.startNotifications();
    rxChar.addEventListener('characteristicvaluechanged', onNotify);

    async function sendCmd(cmd: string): Promise<string> {
      if (!isReadOnlyObdCommandClient(cmd)) {
        throw new Error(`Blocked non-read-only OBD command: ${cmd}`);
      }
      buffer = '';
      const bytes = encoder.encode(`${cmd}\r`);
      const waitPrompt = new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          resolvePrompt = null;
          reject(new Error(`BLE adapter timed out waiting for ${cmd}`));
        }, 4000);
        resolvePrompt = (text) => {
          clearTimeout(timer);
          resolve(text);
        };
      });

      // Chunk writes to 20 bytes max for broad BLE ATT MTU compatibility
      for (let i = 0; i < bytes.length; i += 20) {
        const slice = bytes.slice(i, i + 20);
        if (txChar!.writeValueWithoutResponse) {
          await txChar!.writeValueWithoutResponse(slice);
        } else if (txChar!.writeValue) {
          await txChar!.writeValue(slice);
        } else {
          throw new Error('BLE TX characteristic does not support write.');
        }
      }

      return waitPrompt;
    }

    const sequence = [
      'ATZ',
      'ATE0',
      'ATL0',
      'ATS0',
      'ATSP0',
      'ATH1',
      'ATRV',
      'ATDPN',
      '0902',
      '0101',
      '01A6',
      '03',
      '07',
      '0A',
      '0202',
      '0205',
      '020C',
      '020D',
      '0206',
      '0207',
    ] as const;

    const outputs: Record<string, string> = {};
    const executed: string[] = [];

    try {
      for (const cmd of sequence) {
        onProgress(`Reading ${cmd}...`);
        const resp = await sendCmd(cmd).catch(() => '');
        outputs[cmd] = resp.trim();
        executed.push(cmd);
      }
    } finally {
      rxChar.removeEventListener('characteristicvaluechanged', onNotify);
    }

    const rawTranscript = executed
      .map((cmd) => `${cmd}\n${outputs[cmd] ?? ''}`)
      .join('\n')
      .slice(0, 16000);

    return {
      adapter_name: device.name || 'Web BLE ELM327 Adapter',
      protocol_name: outputs.ATDPN || 'AUTO',
      commands_executed: executed,
      raw_frames: {
        atrv: outputs.ATRV,
        atdpn: outputs.ATDPN,
        mode0902: outputs['0902'],
        pid0101: outputs['0101'],
        pid01A6: outputs['01A6'],
        mode03: outputs['03'],
        mode07: outputs['07'],
        mode0A: outputs['0A'],
        freezeFrame: {
          '0202': outputs['0202'],
          '0205': outputs['0205'],
          '020C': outputs['020C'],
          '020D': outputs['020D'],
          '0206': outputs['0206'],
          '0207': outputs['0207'],
        },
        rawTranscript,
      },
    };
  } finally {
    if (device.gatt.connected) {
      device.gatt.disconnect();
    }
  }
}
