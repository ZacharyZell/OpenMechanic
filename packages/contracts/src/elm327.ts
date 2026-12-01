import { normalizeVin, validateVinCheckDigit } from './nhtsa.js';
import type { DtcStatus } from './enums.js';
import type { DtcSeverity, DtcSystem } from './portal.js';

// ============================================================================
// Pure SAE J1979 / ISO-TP ELM327 Parser, Simulator & Read-Only Guardrails
// Zero Node-only or DOM-only dependencies; shared by API & Web BLE/SPP UI.
// ============================================================================

export const MAX_ELM327_RAW_SUMMARY_CHARS = 16_384;

export const ELM327_ALLOWED_AT_COMMANDS = [
  'ATZ',
  'ATE0',
  'ATL0',
  'ATS0',
  'ATSP0',
  'ATH0',
  'ATH1',
  'ATRV',
  'ATDPN',
] as const;

export const ELM327_ALLOWED_OBD_PREFIXES = [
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
] as const;

const ALLOWED_COMMAND_SET = new Set<string>([
  ...ELM327_ALLOWED_AT_COMMANDS,
  ...ELM327_ALLOWED_OBD_PREFIXES,
]);

export class Elm327ReadOnlyViolationError extends Error {
  readonly code = 'COMMAND_FORBIDDEN_READ_ONLY';
  readonly command: string;

  constructor(command: string) {
    super(
      `Read-only OBD-II safety guard blocked forbidden or unrecognized command "${command}". Mode 04 clear and write commands are prohibited.`,
    );
    this.name = 'Elm327ReadOnlyViolationError';
    this.command = command;
  }
}

export function normalizeElmCommand(rawCommand: string): string {
  return rawCommand.trim().toUpperCase().replace(/\s+/g, '');
}

/**
 * Strictly allows only verified read-only AT initialization & SAE J1979 diagnostic commands.
 * Explicitly blocks Mode 04 (Clear DTCs), 08, 14, 2E, 31, ATBI, ATPP, ATBRD, ATBRT.
 */
export function isReadOnlyObdCommand(rawCommand: string): boolean {
  const normalized = normalizeElmCommand(rawCommand);
  return normalized.length > 0 && ALLOWED_COMMAND_SET.has(normalized);
}

export const isAllowedReadOnlyCommand = isReadOnlyObdCommand;

export function assertReadOnlyObdCommand(rawCommand: string): string {
  const normalized = normalizeElmCommand(rawCommand);
  if (!isReadOnlyObdCommand(normalized)) {
    throw new Elm327ReadOnlyViolationError(rawCommand.trim());
  }
  return normalized;
}

export interface ObdReadinessMonitor {
  id: string;
  label: string;
  category: 'CONTINUOUS' | 'NON_CONTINUOUS';
  supported: boolean;
  ready: boolean;
}

export interface ObdReadinessSummary {
  mil_on: boolean;
  confirmed_dtc_count: number;
  ignition_type: 'SPARK' | 'COMPRESSION';
  monitors: ObdReadinessMonitor[];
  supported_count: number;
  ready_count: number;
  incomplete_count: number;
}

export interface ParsedObdDtc {
  code: string;
  system: DtcSystem;
  severity: DtcSeverity;
  status: Extract<DtcStatus, 'ACTIVE' | 'PENDING' | 'PERMANENT'>;
}

export interface ObdFreezeFrameSnapshot {
  trigger_dtc?: string | null;
  coolant_temp_c?: number | null;
  coolant_temp_f?: number | null;
  engine_rpm?: number | null;
  vehicle_speed_kmh?: number | null;
  vehicle_speed_mph?: number | null;
  stft_b1_pct_tenths?: number | null;
  ltft_b1_pct_tenths?: number | null;
  summary_note?: string | null;
}

export interface Elm327RawFramesInput {
  atrv?: string;
  atdpn?: string;
  pid0101?: string;
  mode03?: string;
  mode07?: string;
  mode0A?: string;
  mode0902?: string;
  pid01A6?: string;
  freezeFrame?: Record<string, string | undefined>;
  rawTranscript?: string;
}

export interface ParsedElm327ScanResult {
  protocol_name: string | null;
  ecu_vin: string | null;
  vin_check_digit_valid: boolean;
  battery_voltage_mv: number | null;
  odometer_km: number | null;
  readiness: ObdReadinessSummary | null;
  freeze_frame: ObdFreezeFrameSnapshot;
  dtcs: ParsedObdDtc[];
  raw_summary_text: string;
}

export type Elm327SimulatorPreset =
  | 'MISFIRE_P0300_P0420'
  | 'CLEAN_POST_SCAN'
  | 'VIN_MISMATCH_P0171'
  | 'DIESEL_COMPRESSION_P0401';

export interface Elm327SimulatorOutput {
  preset: Elm327SimulatorPreset;
  adapter_name: string;
  protocol_name: string;
  raw_frames: Elm327RawFramesInput;
}

function cleanElmLines(raw: string): string[] {
  return raw
    .replace(/\0/g, '')
    .replace(/>/g, '\n')
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 &&
        !/^SEARCHING/i.test(line) &&
        !/^NO DATA$/i.test(line) &&
        !/^STOPPED$/i.test(line) &&
        !/^UNABLE TO CONNECT$/i.test(line) &&
        !/^BUS INIT/i.test(line) &&
        !/^OK$/i.test(line) &&
        line !== '?',
    );
}

function parseHexTokenBytes(tokens: readonly string[]): number[] {
  const bytes: number[] = [];
  for (const tok of tokens) {
    const clean = tok.trim();
    if (/^[0-9A-Fa-f]{2}$/.test(clean)) {
      bytes.push(Number.parseInt(clean, 16));
    } else if (/^[0-9A-Fa-f]{4,}$/.test(clean) && clean.length % 2 === 0) {
      for (let i = 0; i < clean.length; i += 2) {
        bytes.push(Number.parseInt(clean.slice(i, i + 2), 16));
      }
    }
  }
  return bytes;
}

interface EcuFrameGroup {
  header: string | null;
  lines: string[];
  isCanHeader: boolean;
  isColonIndexed: boolean;
}

function splitIntoEcuGroups(raw: string): EcuFrameGroup[] {
  const lines = cleanElmLines(raw);
  const groups = new Map<string, EcuFrameGroup>();

  for (const line of lines) {
    // Strip ATH0 line-count prefix like "014" on its own line
    if (/^[0-9A-Fa-f]{3}$/.test(line) && !line.includes(' ')) {
      continue;
    }

    // ATH0 colon-indexed: "0: 49 02 01 ..."
    const colonMatch = /^([0-9A-Fa-f]+)\s*:\s*(.+)$/.exec(line);
    if (colonMatch) {
      const payload = colonMatch[2] ?? '';
      const key = '__ATH0__';
      const existing = groups.get(key) ?? {
        header: null,
        lines: [],
        isCanHeader: true,
        isColonIndexed: true,
      };
      existing.lines.push(payload);
      groups.set(key, existing);
      continue;
    }

    const parts = line.split(/\s+/);
    const first = (parts[0] ?? '').toUpperCase();
    // 11-bit CAN header (e.g. 7E8) or 29-bit CAN header (e.g. 18DAF110)
    if (
      (/^[0-9A-F]{3}$/.test(first) || /^[0-9A-F]{8}$/.test(first)) &&
      parts.length >= 2
    ) {
      const payload = parts.slice(1).join(' ');
      const existing = groups.get(first) ?? {
        header: first,
        lines: [],
        isCanHeader: true,
        isColonIndexed: false,
      };
      existing.lines.push(payload);
      groups.set(first, existing);
      continue;
    }

    const key = '__DEFAULT__';
    const existing = groups.get(key) ?? {
      header: null,
      lines: [],
      isCanHeader: false,
      isColonIndexed: false,
    };
    existing.lines.push(line);
    groups.set(key, existing);
  }

  return [...groups.values()];
}

function reassembleCanGroupBytes(group: EcuFrameGroup): { bytes: number[]; isCan: boolean } {
  if (group.isColonIndexed) {
    const all: number[] = [];
    for (const line of group.lines) {
      all.push(...parseHexTokenBytes(line.split(/\s+/)));
    }
    return { bytes: all, isCan: true };
  }

  if (group.isCanHeader) {
    const lineBytesList = group.lines.map((l) => parseHexTokenBytes(l.split(/\s+/)));
    const firstLine = lineBytesList[0] ?? [];
    const firstByte = firstLine[0];

    // ISO-TP First Frame: 0x10..0x1F + length byte
    if (firstByte !== undefined && (firstByte & 0xf0) === 0x10 && firstLine.length >= 3) {
      const totalLen = ((firstByte & 0x0f) << 8) | (firstLine[1] ?? 0);
      const assembled: number[] = [...firstLine.slice(2)];
      for (let i = 1; i < lineBytesList.length; i += 1) {
        const frame = lineBytesList[i] ?? [];
        const pci = frame[0];
        if (pci !== undefined && (pci & 0xf0) === 0x20) {
          assembled.push(...frame.slice(1));
        } else {
          assembled.push(...frame);
        }
      }
      return { bytes: assembled.slice(0, totalLen), isCan: true };
    }

    // Single-frame CAN: PCI 0x01..0x07 length byte followed by payload
    if (
      lineBytesList.length === 1 &&
      firstByte !== undefined &&
      firstByte >= 0x01 &&
      firstByte <= 0x07 &&
      firstLine.length > firstByte
    ) {
      return { bytes: firstLine.slice(1, 1 + firstByte), isCan: true };
    }

    return { bytes: lineBytesList.flat(), isCan: true };
  }

  // Unframed or single-frame CAN without ATH1 header
  const lineBytesList = group.lines.map((l) => parseHexTokenBytes(l.split(/\s+/)));
  if (lineBytesList.length === 1) {
    const row = lineBytesList[0] ?? [];
    const pci = row[0];
    if (
      pci !== undefined &&
      pci >= 0x01 &&
      pci <= 0x07 &&
      row.length > pci &&
      (row[1] === 0x41 || row[1] === 0x42 || row[1] === 0x43 || row[1] === 0x47 || row[1] === 0x4a || row[1] === 0x49)
    ) {
      return { bytes: row.slice(1, 1 + pci), isCan: true };
    }
  }

  return { bytes: lineBytesList.flat(), isCan: false };
}

function preferPrimaryEcuGroups(groups: readonly EcuFrameGroup[]): EcuFrameGroup[] {
  return [...groups].sort((a, b) => {
    const score = (h: string | null): number => {
      if (h === '7E8' || h === '18DAF110') return 0;
      if (h !== null) return 1;
      return 2;
    };
    return score(a.header) - score(b.header);
  });
}

/**
 * Parses ELM327 ATRV battery voltage strictly using integer decimal splitting (mV), clamped 0..60000.
 */
export function parseElm327BatteryMv(raw: string): number | null {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw.replace(/\0/g, '').trim();
  const match = /(\d+(?:\.\d+)?)\s*V?/i.exec(cleaned);
  if (!match?.[1]) return null;

  const [wholePart = '0', fracPart = ''] = match[1].split('.');
  const whole = Number.parseInt(wholePart, 10);
  if (!Number.isFinite(whole)) return null;
  const fracMv = Number.parseInt(fracPart.padEnd(3, '0').slice(0, 3), 10);
  const mv = whole * 1000 + (Number.isFinite(fracMv) ? fracMv : 0);
  return Math.max(0, Math.min(60_000, mv));
}

/**
 * Parses SAE J1979 PID 01A6 odometer using unsigned 32-bit math (0.1 km units -> integer km).
 */
export function parseElm327Odometer01A6(raw: string): number | null {
  if (!raw || typeof raw !== 'string') return null;
  const groups = preferPrimaryEcuGroups(splitIntoEcuGroups(raw));
  for (const group of groups) {
    const { bytes } = reassembleCanGroupBytes(group);
    for (let i = 0; i <= bytes.length - 6; i += 1) {
      if (bytes[i] === 0x41 && bytes[i + 1] === 0xa6) {
        const a = bytes[i + 2] ?? 0;
        const b = bytes[i + 3] ?? 0;
        const c = bytes[i + 4] ?? 0;
        const d = bytes[i + 5] ?? 0;
        const deciKm = (((a << 24) | (b << 16) | (c << 8) | d) >>> 0);
        return Math.min(5_000_000, Math.round(deciKm / 10));
      }
    }
  }
  return null;
}

function isValidVinAsciiByte(byte: number): boolean {
  // Digits 0-9 (0x30-0x39) or uppercase A-Z excluding I(0x49), O(0x4F), Q(0x51)
  if (byte >= 0x30 && byte <= 0x39) return true;
  if (byte >= 0x41 && byte <= 0x5a && byte !== 0x49 && byte !== 0x4f && byte !== 0x51) {
    return true;
  }
  return false;
}

/**
 * Parses Mode 09 PID 02 VIN across 11-bit CAN (7E8), 29-bit CAN (18DAF110),
 * ATH0 colon-indexed ISO-TP, and legacy KWP2000/ISO-9141/J1850 framing.
 */
export function parseElm327Vin0902(raw: string): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const groups = preferPrimaryEcuGroups(splitIntoEcuGroups(raw));

  for (const group of groups) {
    // Attempt ISO-TP / CAN reassembly first
    const { bytes, isCan } = reassembleCanGroupBytes(group);
    if (isCan && bytes.length >= 19) {
      for (let i = 0; i <= bytes.length - 3; i += 1) {
        if (bytes[i] === 0x49 && bytes[i + 1] === 0x02) {
          const offset = bytes[i + 2] === 0x01 ? i + 3 : i + 2;
          const chars: string[] = [];
          for (let j = offset; j < bytes.length; j += 1) {
            const b = bytes[j] ?? 0;
            if (b === 0x00 || b === 0x55 || b === 0xaa) continue;
            if (isValidVinAsciiByte(b)) {
              chars.push(String.fromCharCode(b));
            }
          }
          const candidate = normalizeVin(chars.join(''));
          if (/^[A-HJ-NPR-Z0-9]{17}$/.test(candidate)) {
            return candidate;
          }
        }
      }
    }

    // Legacy KWP2000 / ISO 9141-2 / J1850 per-message 49 02 <msg_idx>
    const legacyChars: string[] = [];
    for (const line of group.lines) {
      const lineBytes = parseHexTokenBytes(line.split(/\s+/));
      for (let i = 0; i <= lineBytes.length - 3; i += 1) {
        if (lineBytes[i] === 0x49 && lineBytes[i + 1] === 0x02) {
          const slice = lineBytes.slice(i + 3);
          for (const b of slice) {
            if (b === 0x00 || b === 0x55 || b === 0xaa) continue;
            if (isValidVinAsciiByte(b)) {
              legacyChars.push(String.fromCharCode(b));
            }
          }
          break;
        }
      }
    }
    if (legacyChars.length >= 17) {
      const candidate = normalizeVin(legacyChars.slice(0, 17).join(''));
      if (/^[A-HJ-NPR-Z0-9]{17}$/.test(candidate)) {
        return candidate;
      }
    }
  }

  return null;
}

const SPARK_NON_CONTINUOUS_BITS: ReadonlyArray<{ bit: number; id: string; label: string }> = [
  { bit: 0, id: 'catalyst', label: 'Catalyst' },
  { bit: 1, id: 'heated_catalyst', label: 'Heated Catalyst' },
  { bit: 2, id: 'evap', label: 'Evaporative System (EVAP)' },
  { bit: 3, id: 'secondary_air', label: 'Secondary Air System' },
  { bit: 5, id: 'o2_sensor', label: 'O2 Sensor' },
  { bit: 6, id: 'o2_sensor_heater', label: 'O2 Sensor Heater' },
  { bit: 7, id: 'egr_vvt', label: 'EGR / VVT System' },
];

const COMPRESSION_NON_CONTINUOUS_BITS: ReadonlyArray<{ bit: number; id: string; label: string }> = [
  { bit: 0, id: 'nmhc_catalyst', label: 'NMHC Catalyst' },
  { bit: 1, id: 'nox_scr', label: 'NOx / SCR Monitor' },
  { bit: 3, id: 'boost_pressure', label: 'Boost Pressure System' },
  { bit: 5, id: 'exhaust_gas_sensor', label: 'Exhaust Gas Sensor' },
  { bit: 6, id: 'pm_filter', label: 'PM Filter Monitor' },
  { bit: 7, id: 'egr_vvt', label: 'EGR / VVT System' },
];

/**
 * Parses SAE J1979 Mode 01 PID 01 MIL state, confirmed DTC count, ignition type, and readiness monitors.
 */
export function parseElm327Readiness0101(raw: string): ObdReadinessSummary | null {
  if (!raw || typeof raw !== 'string') return null;
  const groups = preferPrimaryEcuGroups(splitIntoEcuGroups(raw));

  for (const group of groups) {
    const { bytes } = reassembleCanGroupBytes(group);
    for (let i = 0; i <= bytes.length - 6; i += 1) {
      if (bytes[i] === 0x41 && bytes[i + 1] === 0x01) {
        const a = bytes[i + 2] ?? 0;
        const b = bytes[i + 3] ?? 0;
        const c = bytes[i + 4] ?? 0;
        const d = bytes[i + 5] ?? 0;

        const milOn = (a & 0x80) !== 0;
        const confirmedDtcCount = a & 0x7f;
        const ignitionType: 'SPARK' | 'COMPRESSION' =
          (b & 0x08) !== 0 ? 'COMPRESSION' : 'SPARK';

        const monitors: ObdReadinessMonitor[] = [
          {
            id: 'misfire',
            label: 'Misfire',
            category: 'CONTINUOUS',
            supported: (b & 0x01) !== 0,
            ready: (b & 0x01) !== 0 && (b & 0x10) === 0,
          },
          {
            id: 'fuel_system',
            label: 'Fuel System',
            category: 'CONTINUOUS',
            supported: (b & 0x02) !== 0,
            ready: (b & 0x02) !== 0 && (b & 0x20) === 0,
          },
          {
            id: 'components',
            label: 'Comprehensive Components',
            category: 'CONTINUOUS',
            supported: (b & 0x04) !== 0,
            ready: (b & 0x04) !== 0 && (b & 0x40) === 0,
          },
        ];

        const table =
          ignitionType === 'COMPRESSION'
            ? COMPRESSION_NON_CONTINUOUS_BITS
            : SPARK_NON_CONTINUOUS_BITS;
        for (const item of table) {
          const mask = 1 << item.bit;
          const supported = (c & mask) !== 0;
          const notReady = (d & mask) !== 0;
          monitors.push({
            id: item.id,
            label: item.label,
            category: 'NON_CONTINUOUS',
            supported,
            ready: supported && !notReady,
          });
        }

        const supportedMonitors = monitors.filter((m) => m.supported);
        const readyCount = supportedMonitors.filter((m) => m.ready).length;
        return {
          mil_on: milOn,
          confirmed_dtc_count: confirmedDtcCount,
          ignition_type: ignitionType,
          monitors,
          supported_count: supportedMonitors.length,
          ready_count: readyCount,
          incomplete_count: supportedMonitors.length - readyCount,
        };
      }
    }
  }

  return null;
}

const DTC_SYSTEM_CHARS = ['P', 'C', 'B', 'U'] as const;

function decodeDtcWord(b1: number, b2: number): { code: string; system: DtcSystem } | null {
  if (b1 === 0 && b2 === 0) return null;
  const sysIdx = (b1 >> 6) & 0x03;
  const sysChar = DTC_SYSTEM_CHARS[sysIdx] ?? 'P';
  const secondDigit = String((b1 >> 4) & 0x03);
  const thirdDigit = (b1 & 0x0f).toString(16).toUpperCase();
  const tail = b2.toString(16).toUpperCase().padStart(2, '0');
  const code = `${sysChar}${secondDigit}${thirdDigit}${tail}`;
  const system: DtcSystem =
    sysChar === 'P'
      ? 'POWERTRAIN'
      : sysChar === 'C'
        ? 'CHASSIS'
        : sysChar === 'B'
          ? 'BODY'
          : 'NETWORK';
  return { code, system };
}

/**
 * Decodes Mode 03 (ACTIVE), Mode 07 (PENDING), or Mode 0A (PERMANENT) DTC bytes
 * across CAN ISO-TP single/multi-frame and legacy unframed ELM327 responses.
 */
export function parseElm327Dtcs(raw: string, mode: '03' | '07' | '0A'): ParsedObdDtc[] {
  if (!raw || typeof raw !== 'string') return [];
  const expectedSid = mode === '03' ? 0x43 : mode === '07' ? 0x47 : 0x4a;
  const status: ParsedObdDtc['status'] =
    mode === '03' ? 'ACTIVE' : mode === '07' ? 'PENDING' : 'PERMANENT';
  const severity: DtcSeverity = status === 'PENDING' ? 'WARNING' : 'CRITICAL';

  const groups = splitIntoEcuGroups(raw);
  const seen = new Set<string>();
  const results: ParsedObdDtc[] = [];

  for (const group of groups) {
    const { bytes, isCan } = reassembleCanGroupBytes(group);
    if (isCan) {
      const sidIdx = bytes.indexOf(expectedSid);
      if (sidIdx === -1 || sidIdx + 1 >= bytes.length) continue;
      const dtcCount = bytes[sidIdx + 1] ?? 0;
      const startIdx = sidIdx + 2;
      const endIdx =
        dtcCount > 0 ? Math.min(bytes.length, startIdx + dtcCount * 2) : startIdx;
      for (let i = startIdx; i + 1 < endIdx; i += 2) {
        const decoded = decodeDtcWord(bytes[i] ?? 0, bytes[i + 1] ?? 0);
        if (!decoded) continue;
        const key = `${decoded.code}:${status}`;
        if (!seen.has(key)) {
          seen.add(key);
          results.push({ ...decoded, severity, status });
        }
      }
    } else {
      // Legacy ISO-9141 / KWP2000 responses: one or more lines with [header] <SID> d1_hi d1_lo ...
      for (const line of group.lines) {
        const lineBytes = parseHexTokenBytes(line.split(/\s+/));
        const sidIdx = lineBytes.indexOf(expectedSid);
        if (sidIdx === -1) continue;
        const afterSid = lineBytes.slice(sidIdx + 1);
        const startIdx = afterSid.length % 2 === 1 ? 1 : 0;
        for (let i = startIdx; i + 1 < afterSid.length; i += 2) {
          const decoded = decodeDtcWord(afterSid[i] ?? 0, afterSid[i + 1] ?? 0);
          if (!decoded) continue;
          const key = `${decoded.code}:${status}`;
          if (!seen.has(key)) {
            seen.add(key);
            results.push({ ...decoded, severity, status });
          }
        }
      }
    }
  }

  return results;
}

function extractMode02Bytes(raw: string, pid: number): number[] | null {
  const groups = preferPrimaryEcuGroups(splitIntoEcuGroups(raw));
  for (const group of groups) {
    const { bytes } = reassembleCanGroupBytes(group);
    for (let i = 0; i <= bytes.length - 4; i += 1) {
      if (bytes[i] === 0x42 && bytes[i + 1] === pid) {
        // CAN includes frame # byte 0x00 after PID; skip 0x00 frame byte if followed by data
        const next = bytes[i + 2];
        if (next === 0x00 && i + 3 < bytes.length) {
          return bytes.slice(i + 3);
        }
        return bytes.slice(i + 2);
      }
    }
  }
  return null;
}

/**
 * Decodes Mode 02 freeze-frame PIDs (0202 trigger DTC, 0205 coolant, 020C RPM, 020D speed, 0206/0207 fuel trims).
 */
export function parseElm327FreezeFrame(
  frames: Record<string, string | undefined>,
): ObdFreezeFrameSnapshot {
  const byNormKey = new Map<string, string>();
  for (const [k, v] of Object.entries(frames)) {
    if (typeof v === 'string' && v.trim().length > 0) {
      byNormKey.set(normalizeElmCommand(k), v);
    }
  }

  const pick = (shortPid: string, longPid: string): string | undefined =>
    byNormKey.get(longPid) ?? byNormKey.get(shortPid);

  const snapshot: ObdFreezeFrameSnapshot = {};
  const notes: string[] = [];

  const f0202 = pick('0202', '020200');
  if (f0202) {
    const data = extractMode02Bytes(f0202, 0x02);
    if (data && data.length >= 2) {
      const dtc = decodeDtcWord(data[0] ?? 0, data[1] ?? 0);
      if (dtc) {
        snapshot.trigger_dtc = dtc.code;
        notes.push(`DTC ${dtc.code}`);
      }
    }
  }

  const f0205 = pick('0205', '020500');
  if (f0205) {
    const data = extractMode02Bytes(f0205, 0x05);
    if (data && data[0] !== undefined) {
      const c = data[0] - 40;
      const f = Math.round((c * 9) / 5 + 32);
      snapshot.coolant_temp_c = c;
      snapshot.coolant_temp_f = f;
      notes.push(`Coolant ${c}°C (${f}°F)`);
    }
  }

  const f020C = pick('020C', '020C00');
  if (f020C) {
    const data = extractMode02Bytes(f020C, 0x0c);
    if (data && data.length >= 2) {
      const rpm = Math.round((((data[0] ?? 0) << 8) | (data[1] ?? 0)) / 4);
      snapshot.engine_rpm = rpm;
      notes.push(`${rpm} RPM`);
    }
  }

  const f020D = pick('020D', '020D00');
  if (f020D) {
    const data = extractMode02Bytes(f020D, 0x0d);
    if (data && data[0] !== undefined) {
      const kmh = data[0];
      const mph = Math.round(kmh * 0.621371);
      snapshot.vehicle_speed_kmh = kmh;
      snapshot.vehicle_speed_mph = mph;
      notes.push(`${mph} MPH (${kmh} km/h)`);
    }
  }

  const f0206 = pick('0206', '020600');
  if (f0206) {
    const data = extractMode02Bytes(f0206, 0x06);
    if (data && data[0] !== undefined) {
      const tenths = Math.round(((data[0] - 128) * 1000) / 128);
      snapshot.stft_b1_pct_tenths = tenths;
      notes.push(`STFT ${(tenths / 10).toFixed(1)}%`);
    }
  }

  const f0207 = pick('0207', '020700');
  if (f0207) {
    const data = extractMode02Bytes(f0207, 0x07);
    if (data && data[0] !== undefined) {
      const tenths = Math.round(((data[0] - 128) * 1000) / 128);
      snapshot.ltft_b1_pct_tenths = tenths;
      notes.push(`LTFT ${(tenths / 10).toFixed(1)}%`);
    }
  }

  if (notes.length > 0) {
    snapshot.summary_note = notes.join(' | ');
  }

  return snapshot;
}

function parseRawTranscriptBlocks(rawTranscript: string): Elm327RawFramesInput {
  const sections: Elm327RawFramesInput = { freezeFrame: {}, rawTranscript };
  const lines = rawTranscript.replace(/\0/g, '').split(/\r\n|\r|\n/);

  let currentCmd: string | null = null;
  let buffer: string[] = [];
  const untaggedLines: string[] = [];

  const flush = () => {
    if (buffer.length === 0) {
      return;
    }
    const text = buffer.join('\n').trim();
    buffer = [];
    if (!text) return;

    if (!currentCmd) {
      untaggedLines.push(...text.split('\n'));
      return;
    }

    switch (currentCmd) {
      case 'ATRV':
        sections.atrv = text;
        break;
      case 'ATDPN':
        sections.atdpn = text;
        break;
      case '0101':
        sections.pid0101 = text;
        break;
      case '01A6':
        sections.pid01A6 = text;
        break;
      case '03':
        sections.mode03 = text;
        break;
      case '07':
        sections.mode07 = text;
        break;
      case '0A':
        sections.mode0A = text;
        break;
      case '0902':
        sections.mode0902 = text;
        break;
      default:
        if (currentCmd.startsWith('02') && sections.freezeFrame) {
          sections.freezeFrame[currentCmd] = text;
        }
        break;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.replace(/^>\s*/, '').trim();
    if (!line) continue;

    // Detect explicit command line (never misclassify CAN length-04 response frames)
    const norm = normalizeElmCommand(line);
    if (
      norm === '04' ||
      (/^04[0-9A-F]{0,4}$/.test(norm) && !/^04(41|42|43|47|49|4A)/.test(norm)) ||
      norm === '08' ||
      norm === '14' ||
      norm.startsWith('ATBI') ||
      norm.startsWith('ATPP') ||
      norm.startsWith('ATBRD') ||
      norm.startsWith('ATBRT')
    ) {
      throw new Elm327ReadOnlyViolationError(line);
    }

    if (isReadOnlyObdCommand(norm)) {
      flush();
      currentCmd = norm;
      continue;
    }

    buffer.push(line);
  }
  flush();

  // Support untagged raw hex pastes without command echoes (classify by SAE J1979 SID)
  if (untaggedLines.length > 0) {
    const mode0902Lines: string[] = [];
    let lastMultiTarget: 'mode0902' | 'mode03' | 'mode07' | 'mode0A' | null = null;
    for (const line of untaggedLines) {
      if (!sections.atrv && /^\d+(?:\.\d+)?\s*V$/i.test(line)) {
        sections.atrv = line;
        lastMultiTarget = null;
        continue;
      }
      const hexLine = line.toUpperCase();
      if (/\b49\s+02\b/.test(hexLine)) {
        lastMultiTarget = 'mode0902';
        mode0902Lines.push(line);
        continue;
      }
      if (/^(?:[0-9A-F]{3,8}\s+)?(?:[12][0-9A-F]\s+|[12]:)/.test(hexLine) && lastMultiTarget) {
        if (lastMultiTarget === 'mode0902') {
          mode0902Lines.push(line);
        } else {
          sections[lastMultiTarget] = sections[lastMultiTarget]
            ? `${sections[lastMultiTarget]}\n${line}`
            : line;
        }
        continue;
      }
      if (!sections.pid0101 && /\b41\s+01\b/.test(hexLine)) {
        sections.pid0101 = line;
        lastMultiTarget = null;
        continue;
      }
      if (!sections.pid01A6 && /\b41\s+A6\b/.test(hexLine)) {
        sections.pid01A6 = line;
        lastMultiTarget = null;
        continue;
      }
      if (/\b43\b/.test(hexLine)) {
        lastMultiTarget = 'mode03';
        sections.mode03 = sections.mode03 ? `${sections.mode03}\n${line}` : line;
        continue;
      }
      if (/\b47\b/.test(hexLine)) {
        lastMultiTarget = 'mode07';
        sections.mode07 = sections.mode07 ? `${sections.mode07}\n${line}` : line;
        continue;
      }
      if (/\b4A\b/.test(hexLine)) {
        lastMultiTarget = 'mode0A';
        sections.mode0A = sections.mode0A ? `${sections.mode0A}\n${line}` : line;
        continue;
      }
      const ffMatch = /\b42\s+(02|05|06|07|0C|0D)\b/.exec(hexLine);
      if (ffMatch?.[1] && sections.freezeFrame) {
        const pidKey = `02${ffMatch[1]}`;
        sections.freezeFrame[pidKey] = line;
        lastMultiTarget = null;
      }
    }
    if (!sections.mode0902 && mode0902Lines.length > 0) {
      sections.mode0902 = mode0902Lines.join('\n');
    }
  }

  return sections;
}

/**
 * Unified deterministic parser accepting structured ELM327 frames or a raw transcript.
 * Enforces read-only safety (never Mode 04) and truncates raw_summary_text <= 16,384 chars.
 */
export function parseElm327RawResponse(
  input: Elm327RawFramesInput | string,
): ParsedElm327ScanResult {
  let frames: Elm327RawFramesInput;
  if (typeof input === 'string') {
    frames = parseRawTranscriptBlocks(input);
  } else if (input.rawTranscript) {
    const fromTranscript = parseRawTranscriptBlocks(input.rawTranscript);
    const mergedFreezeFrame = {
      ...(fromTranscript.freezeFrame ?? {}),
      ...(input.freezeFrame ?? {}),
    };
    frames = {
      atrv: input.atrv ?? fromTranscript.atrv,
      atdpn: input.atdpn ?? fromTranscript.atdpn,
      pid0101: input.pid0101 ?? fromTranscript.pid0101,
      mode03: input.mode03 ?? fromTranscript.mode03,
      mode07: input.mode07 ?? fromTranscript.mode07,
      mode0A: input.mode0A ?? fromTranscript.mode0A,
      mode0902: input.mode0902 ?? fromTranscript.mode0902,
      pid01A6: input.pid01A6 ?? fromTranscript.pid01A6,
      freezeFrame: Object.keys(mergedFreezeFrame).length > 0 ? mergedFreezeFrame : undefined,
      rawTranscript: input.rawTranscript,
    };
  } else {
    frames = input;
  }

  if (frames.freezeFrame) {
    for (const cmdKey of Object.keys(frames.freezeFrame)) {
      assertReadOnlyObdCommand(cmdKey);
    }
  }

  const ecuVin = frames.mode0902 ? parseElm327Vin0902(frames.mode0902) : null;
  const batteryMv = frames.atrv ? parseElm327BatteryMv(frames.atrv) : null;
  const odometerKm = frames.pid01A6 ? parseElm327Odometer01A6(frames.pid01A6) : null;
  const readiness = frames.pid0101 ? parseElm327Readiness0101(frames.pid0101) : null;
  const freezeFrame = frames.freezeFrame ? parseElm327FreezeFrame(frames.freezeFrame) : {};

  const dtcs: ParsedObdDtc[] = [
    ...(frames.mode03 ? parseElm327Dtcs(frames.mode03, '03') : []),
    ...(frames.mode07 ? parseElm327Dtcs(frames.mode07, '07') : []),
    ...(frames.mode0A ? parseElm327Dtcs(frames.mode0A, '0A') : []),
  ];

  const protocolRaw = frames.atdpn ? cleanElmLines(frames.atdpn)[0] ?? null : null;
  const summaryParts = [
    protocolRaw ? `PROTO:${protocolRaw}` : null,
    frames.atrv ? `ATRV:${frames.atrv.trim()}` : null,
    frames.mode0902 ? `0902:${frames.mode0902.trim()}` : null,
    frames.pid0101 ? `0101:${frames.pid0101.trim()}` : null,
    frames.mode03 ? `03:${frames.mode03.trim()}` : null,
    frames.mode07 ? `07:${frames.mode07.trim()}` : null,
    frames.mode0A ? `0A:${frames.mode0A.trim()}` : null,
  ].filter((part): part is string => Boolean(part));

  const rawSummary = (frames.rawTranscript ?? summaryParts.join('\n')).slice(
    0,
    MAX_ELM327_RAW_SUMMARY_CHARS,
  );

  return {
    protocol_name: protocolRaw,
    ecu_vin: ecuVin,
    vin_check_digit_valid: ecuVin !== null ? validateVinCheckDigit(ecuVin) : false,
    battery_voltage_mv: batteryMv,
    odometer_km: odometerKm,
    readiness,
    freeze_frame: freezeFrame,
    dtcs,
    raw_summary_text: rawSummary,
  };
}

function encodeVin0902Frames(vin: string, ecuHeader: string): string {
  const clean = normalizeVin(vin).padEnd(17, '0').slice(0, 17);
  const asciiBytes = [...clean].map((c) => c.charCodeAt(0));
  const payload = [0x49, 0x02, 0x01, ...asciiBytes]; // 20 bytes -> 0x014
  const hex = payload.map((b) => b.toString(16).toUpperCase().padStart(2, '0'));
  const ff = `${ecuHeader} 10 14 ${hex.slice(0, 6).join(' ')}`;
  const cf1 = `${ecuHeader} 21 ${hex.slice(6, 13).join(' ')}`;
  const cf2 = `${ecuHeader} 22 ${hex.slice(13, 20).join(' ')}`;
  return `${ff}\n${cf1}\n${cf2}`;
}

/**
 * Deterministic SAE J1979 simulator generating realistic CAN frames that round-trip
 * cleanly through parseElm327RawResponse().
 */
export function generateElm327SimulatorFrames(
  preset: Elm327SimulatorPreset,
  overrideVin?: string,
): Elm327SimulatorOutput {
  switch (preset) {
    case 'MISFIRE_P0300_P0420': {
      const vin = overrideVin ? normalizeVin(overrideVin) : '1HGCV1F37JA000001';
      return {
        preset,
        adapter_name: 'OpenMechanic OBD-II Simulator (ISO 15765-4 CAN)',
        protocol_name: 'ISO 15765-4 CAN (11 bit ID, 500 kbaud)',
        raw_frames: {
          atrv: '12.6V',
          atdpn: 'A6',
          mode0902: encodeVin0902Frames(vin, '7E8'),
          pid0101: '7E8 06 41 01 82 07 65 04', // MIL ON + 2 confirmed, spark, Evap not ready
          pid01A6: '7E8 06 41 A6 00 12 D6 87', // 1,234,567 * 0.1 km = 123,457 km
          mode03: '7E8 07 43 02 03 00 04 20 00', // P0300, P0420
          mode07: '7E8 05 47 01 01 71 00', // P0171 pending
          mode0A: '7E8 05 4A 01 04 20 00', // P0420 permanent
          freezeFrame: {
            '0202': '7E8 05 42 02 00 03 00', // P0300 trigger
            '0205': '7E8 04 42 05 00 83', // 131 - 40 = 91°C
            '020C': '7E8 05 42 0C 00 26 48', // 0x2648 = 9800 / 4 = 2450 RPM
            '020D': '7E8 04 42 0D 00 40', // 64 km/h
            '0206': '7E8 04 42 06 00 86', // +4.7% STFT
            '0207': '7E8 04 42 07 00 95', // +16.4% LTFT
          },
        },
      };
    }

    case 'CLEAN_POST_SCAN': {
      const vin = overrideVin ? normalizeVin(overrideVin) : '1HGCV1F37JA000001';
      return {
        preset,
        adapter_name: 'OpenMechanic OBD-II Simulator (ISO 15765-4 CAN)',
        protocol_name: 'ISO 15765-4 CAN (11 bit ID, 500 kbaud)',
        raw_frames: {
          atrv: '14.1V',
          atdpn: 'A6',
          mode0902: encodeVin0902Frames(vin, '7E8'),
          pid0101: '7E8 06 41 01 00 07 65 00', // MIL OFF, 0 DTCs, all supported monitors ready
          pid01A6: '7E8 06 41 A6 00 12 D6 90',
          mode03: '7E8 02 43 00',
          mode07: '7E8 02 47 00',
          mode0A: '7E8 02 4A 00',
          freezeFrame: {},
        },
      };
    }

    case 'VIN_MISMATCH_P0171': {
      const vin = overrideVin ? normalizeVin(overrideVin) : '1FTFW1E80MFA00001';
      return {
        preset,
        adapter_name: 'OpenMechanic OBD-II Simulator (29-bit CAN)',
        protocol_name: 'ISO 15765-4 CAN (29 bit ID, 500 kbaud)',
        raw_frames: {
          atrv: '12.4V',
          atdpn: 'A7',
          mode0902: encodeVin0902Frames(vin, '18DAF110'),
          pid0101: '18DAF110 06 41 01 81 07 65 00',
          pid01A6: '18DAF110 06 41 A6 00 0B 50 00',
          mode03: '18DAF110 05 43 01 01 71 00', // P0171
          mode07: '18DAF110 02 47 00',
          mode0A: '18DAF110 02 4A 00',
          freezeFrame: {
            '0202': '18DAF110 05 42 02 00 01 71',
            '0205': '18DAF110 04 42 05 00 7D', // 85°C
          },
        },
      };
    }

    case 'DIESEL_COMPRESSION_P0401': {
      const vin = overrideVin ? normalizeVin(overrideVin) : '3C63R3JL3NG000002';
      return {
        preset,
        adapter_name: 'OpenMechanic OBD-II Simulator (Diesel CAN)',
        protocol_name: 'ISO 15765-4 CAN (11 bit ID, 500 kbaud)',
        raw_frames: {
          atrv: '13.8V',
          atdpn: 'A6',
          mode0902: encodeVin0902Frames(vin, '7E8'),
          pid0101: '7E8 06 41 01 81 0F EB 40', // Bit 3 of B set -> COMPRESSION ignition, PM filter incomplete
          pid01A6: '7E8 06 41 A6 00 1E 84 80', // 200,000 km
          mode03: '7E8 05 43 01 04 01 00', // P0401
          mode07: '7E8 02 47 00',
          mode0A: '7E8 02 4A 00',
          freezeFrame: {
            '0202': '7E8 05 42 02 00 04 01',
            '020C': '7E8 05 42 0C 00 1F 40', // 2000 RPM
          },
        },
      };
    }
  }
}
