import { describe, expect, it } from 'vitest';
import {
  Elm327ReadOnlyViolationError,
  assertReadOnlyObdCommand,
  generateElm327SimulatorFrames,
  isAllowedReadOnlyCommand,
  isReadOnlyObdCommand,
  parseElm327BatteryMv,
  parseElm327Dtcs,
  parseElm327FreezeFrame,
  parseElm327Odometer01A6,
  parseElm327RawResponse,
  parseElm327Readiness0101,
  parseElm327Vin0902,
} from '../src/index.js';

describe('V1.19 SAE J1979 / ELM327 Pure Parser & Simulator', () => {
  it('enforces strict read-only command allowlist and blocks Mode 04 clear everywhere', () => {
    for (const cmd of ['ATZ', 'AT RV', 'ATDPN', '01 01', '01A6', '0202', '03', '07', '09 02', '0A']) {
      expect(isReadOnlyObdCommand(cmd)).toBe(true);
      expect(isAllowedReadOnlyCommand(cmd)).toBe(true);
    }

    for (const bad of ['04', '04 00', '08', '14', '2E F1 90', '31 01', 'AT BI', 'AT PP 00 FF', 'AT BRD']) {
      expect(isReadOnlyObdCommand(bad)).toBe(false);
      expect(() => assertReadOnlyObdCommand(bad)).toThrow(Elm327ReadOnlyViolationError);
    }

    expect(() =>
      parseElm327RawResponse('ATRV\r12.6V\r>04\rOK\r>'),
    ).toThrow(Elm327ReadOnlyViolationError);
  });

  it('parses ATRV battery voltage as integer millivolts and PID 01A6 unsigned 32-bit odometer km', () => {
    expect(parseElm327BatteryMv('12.6V\r\n>')).toBe(12600);
    expect(parseElm327BatteryMv('14.18 V')).toBe(14180);
    expect(parseElm327BatteryMv('72.0V')).toBe(60000);
    expect(parseElm327BatteryMv('NO DATA')).toBeNull();

    // 0x0012D687 = 1,234,567 * 0.1 km = 123,457 km
    expect(parseElm327Odometer01A6('7E8 06 41 A6 00 12 D6 87')).toBe(123457);
    // High bit set (0x80000000) must not overflow to negative via signed 32-bit shift
    const highBitKm = parseElm327Odometer01A6('7E8 06 41 A6 80 00 00 00');
    expect(highBitKm).not.toBeNull();
    expect(highBitKm!).toBeGreaterThan(0);
  });

  it('reassembles 0902 VIN across 11-bit CAN, 29-bit CAN, ATH0 colon-indexed, and legacy KWP2000', () => {
    // 1HGCV1F30JA000001 -> hex: 31 48 47 43 56 31 46 33 30 4A 41 30 30 30 30 30 31
    const can11 = [
      '7E8 10 14 49 02 01 31 48 47',
      '7E8 21 43 56 31 46 33 30 4A',
      '7E8 22 41 30 30 30 30 30 31',
    ].join('\n');
    expect(parseElm327Vin0902(can11)).toBe('1HGCV1F30JA000001');

    const can29 = [
      '18DAF110 10 14 49 02 01 31 46 54',
      '18DAF110 21 46 57 31 45 38 34 4D',
      '18DAF110 22 46 41 30 30 30 30 31',
    ].join('\n');
    expect(parseElm327Vin0902(can29)).toBe('1FTFW1E84MFA00001');

    const ath0 = [
      '014',
      '0: 49 02 01 31 48 47 43 56',
      '1: 31 46 33 30 4A 41 30 30',
      '2: 30 30 30 31 00 00 00 00',
    ].join('\n');
    expect(parseElm327Vin0902(ath0)).toBe('1HGCV1F30JA000001');

    const legacyKwp = [
      '48 6B 10 49 02 01 00 00 00 31',
      '48 6B 10 49 02 02 48 47 43 56',
      '48 6B 10 49 02 03 31 46 33 30',
      '48 6B 10 49 02 04 4A 41 30 30',
      '48 6B 10 49 02 05 30 30 30 31',
    ].join('\n');
    expect(parseElm327Vin0902(legacyKwp)).toBe('1HGCV1F30JA000001');
  });

  it('decodes Mode 0101 MIL + spark vs compression readiness and 03/07/0A DTCs + 02xx freeze frame', () => {
    const spark = parseElm327Readiness0101('7E8 06 41 01 82 07 65 04');
    expect(spark).not.toBeNull();
    expect(spark?.mil_on).toBe(true);
    expect(spark?.confirmed_dtc_count).toBe(2);
    expect(spark?.ignition_type).toBe('SPARK');
    expect(spark?.monitors.find((m) => m.id === 'evap')?.ready).toBe(false);

    const diesel = parseElm327Readiness0101('7E8 06 41 01 81 0F EB 40');
    expect(diesel?.ignition_type).toBe('COMPRESSION');
    expect(diesel?.monitors.find((m) => m.id === 'pm_filter')?.ready).toBe(false);

    // P0300 (0300), C0035 (4035), B1200 (9200), U0100 (C100) via multi-frame ISO-TP
    const multiDtc = [
      '7E8 10 0A 43 04 03 00 40 35',
      '7E8 21 92 00 C1 00 00 00 00',
    ].join('\n');
    expect(parseElm327Dtcs(multiDtc, '03')).toEqual([
      { code: 'P0300', system: 'POWERTRAIN', severity: 'CRITICAL', status: 'ACTIVE' },
      { code: 'C0035', system: 'CHASSIS', severity: 'CRITICAL', status: 'ACTIVE' },
      { code: 'B1200', system: 'BODY', severity: 'CRITICAL', status: 'ACTIVE' },
      { code: 'U0100', system: 'NETWORK', severity: 'CRITICAL', status: 'ACTIVE' },
    ]);

    expect(parseElm327Dtcs('47 01 71 00 00', '07')).toEqual([
      { code: 'P0171', system: 'POWERTRAIN', severity: 'WARNING', status: 'PENDING' },
    ]);
    expect(parseElm327Dtcs('7E8 05 4A 01 04 20 00', '0A')).toEqual([
      { code: 'P0420', system: 'POWERTRAIN', severity: 'CRITICAL', status: 'PERMANENT' },
    ]);

    const ff = parseElm327FreezeFrame({
      '0202': '7E8 05 42 02 00 03 00',
      '0205': '7E8 04 42 05 00 83',
      '020C': '7E8 05 42 0C 00 26 48',
      '020D': '7E8 04 42 0D 00 40',
      '0207': '7E8 04 42 07 00 95',
    });
    expect(ff.trigger_dtc).toBe('P0300');
    expect(ff.coolant_temp_c).toBe(91);
    expect(ff.engine_rpm).toBe(2450);
    expect(ff.vehicle_speed_kmh).toBe(64);
    expect(ff.ltft_b1_pct_tenths).toBeGreaterThan(150);
  });

  it('round-trips all deterministic simulator presets cleanly through parseElm327RawResponse', () => {
    const misfire = generateElm327SimulatorFrames('MISFIRE_P0300_P0420');
    const parsedMisfire = parseElm327RawResponse(misfire.raw_frames);
    expect(parsedMisfire.ecu_vin).toBe('1HGCV1F37JA000001');
    expect(parsedMisfire.vin_check_digit_valid).toBe(true);
    expect(parsedMisfire.battery_voltage_mv).toBe(12600);
    expect(parsedMisfire.odometer_km).toBe(123457);
    expect(parsedMisfire.dtcs.map((d) => `${d.code}:${d.status}`)).toEqual([
      'P0300:ACTIVE',
      'P0420:ACTIVE',
      'P0171:PENDING',
      'P0420:PERMANENT',
    ]);

    const clean = generateElm327SimulatorFrames('CLEAN_POST_SCAN');
    const parsedClean = parseElm327RawResponse(clean.raw_frames);
    expect(parsedClean.dtcs).toHaveLength(0);
    expect(parsedClean.readiness?.mil_on).toBe(false);

    const mismatch = generateElm327SimulatorFrames('VIN_MISMATCH_P0171');
    expect(parseElm327RawResponse(mismatch.raw_frames).ecu_vin).toBe('1FTFW1E80MFA00001');

    const diesel = generateElm327SimulatorFrames('DIESEL_COMPRESSION_P0401');
    expect(parseElm327RawResponse(diesel.raw_frames).readiness?.ignition_type).toBe('COMPRESSION');
  });

  it('merges parsed rawTranscript sections inside Elm327RawFramesInput while preserving explicit structured fields', () => {
    const pastedTranscript = [
      '>ATRV',
      '12.5V',
      '>0101',
      '7E8 06 41 01 82 07 65 04',
      '>03',
      '7E8 07 43 02 03 00 04 20 00',
      '>07',
      '7E8 05 47 01 01 71 00',
      '>0A',
      '7E8 05 4A 01 04 20 00',
      '>0902',
      '7E8 10 14 49 02 01 31 48 47',
      '7E8 21 43 56 31 46 33 37 4A',
      '7E8 22 41 30 30 30 30 30 31',
      '>020C',
      '7E8 05 42 0C 00 26 48',
    ].join('\n');

    const parsed = parseElm327RawResponse({
      rawTranscript: pastedTranscript,
      atrv: '13.9V', // explicit field wins over transcript ATRV
    });
    expect(parsed.battery_voltage_mv).toBe(13900);
    expect(parsed.ecu_vin).toBe('1HGCV1F37JA000001');
    expect(parsed.readiness?.mil_on).toBe(true);
    expect(parsed.freeze_frame.engine_rpm).toBe(2450);
    expect(parsed.dtcs.map((d) => `${d.code}:${d.status}`)).toEqual([
      'P0300:ACTIVE',
      'P0420:ACTIVE',
      'P0171:PENDING',
      'P0420:PERMANENT',
    ]);

    // Untagged raw hex paste without command prompts also decodes cleanly
    const untagged = parseElm327RawResponse({
      rawTranscript: ['12.7V', '7E8 06 41 01 81 07 65 00', '7E8 05 43 01 01 71 00'].join('\n'),
    });
    expect(untagged.battery_voltage_mv).toBe(12700);
    expect(untagged.readiness?.mil_on).toBe(true);
    expect(untagged.dtcs).toEqual([
      { code: 'P0171', system: 'POWERTRAIN', severity: 'CRITICAL', status: 'ACTIVE' },
    ]);
  });
});
