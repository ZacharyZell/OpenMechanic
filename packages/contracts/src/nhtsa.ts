import type {
  RecallAlert,
  TsbSummary,
  VehicleDataProvider,
  VehicleDecodeResult,
  VehicleSafetyAlertsResult,
  VehicleYmm,
} from './adapters.js';

const VIN_WEIGHTS = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2] as const;

const VIN_TRANSLITERATION: Record<string, number> = {
  A: 1,
  B: 2,
  C: 3,
  D: 4,
  E: 5,
  F: 6,
  G: 7,
  H: 8,
  J: 1,
  K: 2,
  L: 3,
  M: 4,
  N: 5,
  P: 7,
  R: 9,
  S: 2,
  T: 3,
  U: 4,
  V: 5,
  W: 6,
  X: 7,
  Y: 8,
  Z: 9,
  '0': 0,
  '1': 1,
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
  '8': 8,
  '9': 9,
};

export function normalizeVin(rawVin: string): string {
  return rawVin.trim().toUpperCase().replace(/\s+/g, '');
}

/**
 * Validates North American 17-char VIN check digit (position 9, ISO 3779 / 49 CFR § 565).
 */
export function validateVinCheckDigit(rawVin: string): boolean {
  const vin = normalizeVin(rawVin);
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) {
    return false;
  }

  let sum = 0;
  for (let i = 0; i < 17; i += 1) {
    const ch = vin[i];
    if (!ch) return false;
    const value = VIN_TRANSLITERATION[ch];
    const weight = VIN_WEIGHTS[i];
    if (value === undefined || weight === undefined) {
      return false;
    }
    sum += value * weight;
  }

  const remainder = sum % 11;
  const expectedCheckDigit = remainder === 10 ? 'X' : String(remainder);
  return vin[8] === expectedCheckDigit;
}

export interface NhtsaVehicleProviderOptions {
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  tsbLookup?: (ymm: VehicleYmm) => Promise<TsbSummary[]>;
  vpicBaseUrl?: string;
  recallsBaseUrl?: string;
}

interface VpicDecodeResponse {
  Results?: Array<Record<string, string | null | undefined>>;
}

interface NhtsaRecallItem {
  NHTSACampaignNumber?: string;
  Component?: string;
  Summary?: string;
  Consequence?: string;
  Remedy?: string;
  ReportReceivedDate?: string;
  ParkIt?: boolean;
  ParkOutSide?: boolean;
}

interface NhtsaRecallsResponse {
  results?: NhtsaRecallItem[];
}

function cleanVpicString(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.toLowerCase() === 'not applicable') {
    return null;
  }
  return trimmed;
}

function parseOptionalInt(value: string | null | undefined): number | null {
  const cleaned = cleanVpicString(value);
  if (!cleaned) return null;
  const parsed = Number.parseInt(cleaned, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Built-in public-domain NHTSA vPIC + Recalls provider.
 * Uses a 2.5s AbortController timeout and gracefully degrades to manual-entry fallback
 * when offline or timed out.
 */
export class NhtsaVehicleProvider implements VehicleDataProvider {
  readonly id = 'nhtsa-public' as const;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly tsbLookup?: (ymm: VehicleYmm) => Promise<TsbSummary[]>;
  private readonly vpicBaseUrl: string;
  private readonly recallsBaseUrl: string;

  constructor(options: NhtsaVehicleProviderOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 2500;
    this.fetchFn = options.fetchFn ?? fetch;
    this.tsbLookup = options.tsbLookup;
    this.vpicBaseUrl =
      options.vpicBaseUrl ?? 'https://vpic.nhtsa.dot.gov/api/vehicles';
    this.recallsBaseUrl =
      options.recallsBaseUrl ?? 'https://api.nhtsa.gov/recalls';
  }

  private async fetchJsonWithTimeout<T>(url: string): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchFn(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} from NHTSA endpoint`);
      }
      return (await res.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  async decodeVin(rawVin: string): Promise<VehicleDecodeResult> {
    const vin = normalizeVin(rawVin);
    const vinCheckDigitValid = validateVinCheckDigit(vin);

    if (vin.length !== 17) {
      return {
        providerId: this.id,
        vin,
        vinCheckDigitValid: false,
        decoded: false,
        year: null,
        make: null,
        model: null,
        trim: null,
        engine: null,
        transmission: null,
        drivetrain: null,
        gvwr: null,
        rawPayload: null,
        fallbackReason: 'VIN must be 17 characters for NHTSA vPIC lookup',
      };
    }

    const url = `${this.vpicBaseUrl}/DecodeVinValues/${encodeURIComponent(vin)}?format=json`;
    try {
      const payload = await this.fetchJsonWithTimeout<VpicDecodeResponse>(url);
      const row = payload.Results?.[0];
      if (!row) {
        return {
          providerId: this.id,
          vin,
          vinCheckDigitValid,
          decoded: false,
          year: null,
          make: null,
          model: null,
          trim: null,
          engine: null,
          transmission: null,
          drivetrain: null,
          gvwr: null,
          rawPayload: payload as Record<string, unknown>,
          fallbackReason: 'NHTSA vPIC returned empty Results array',
        };
      }

      const year = parseOptionalInt(row.ModelYear);
      const make = cleanVpicString(row.Make);
      const model = cleanVpicString(row.Model);
      const trim = cleanVpicString(row.Trim) ?? cleanVpicString(row.Series);

      const displacementL = cleanVpicString(row.DisplacementL);
      const cylinders = cleanVpicString(row.EngineCylinders);
      const fuelType = cleanVpicString(row.FuelTypePrimary);
      const engineParts = [
        displacementL ? `${displacementL}L` : null,
        cylinders ? `${cylinders}-cyl` : null,
        cleanVpicString(row.EngineModel),
        fuelType,
      ].filter((part): part is string => part !== null);
      const engine = engineParts.length > 0 ? engineParts.join(' ') : null;

      const transmission =
        [cleanVpicString(row.TransmissionSpeeds) ? `${cleanVpicString(row.TransmissionSpeeds)}-spd` : null, cleanVpicString(row.TransmissionStyle)]
          .filter((part): part is string => part !== null)
          .join(' ') || null;

      const drivetrain = cleanVpicString(row.DriveType);
      const gvwr = cleanVpicString(row.GVWR);

      const errorCode = cleanVpicString(row.ErrorCode);
      const hasCoreYmm = year !== null && make !== null && model !== null;

      return {
        providerId: this.id,
        vin,
        vinCheckDigitValid,
        decoded: hasCoreYmm,
        year,
        make,
        model,
        trim,
        engine,
        transmission,
        drivetrain,
        gvwr,
        rawPayload: row as Record<string, unknown>,
        fallbackReason: hasCoreYmm
          ? undefined
          : `NHTSA vPIC partial/unmatched decode (ErrorCode=${errorCode ?? 'unknown'})`,
      };
    } catch (err) {
      const isAbort =
        err instanceof Error &&
        (err.name === 'AbortError' || err.message.toLowerCase().includes('abort'));
      return {
        providerId: this.id,
        vin,
        vinCheckDigitValid,
        decoded: false,
        year: null,
        make: null,
        model: null,
        trim: null,
        engine: null,
        transmission: null,
        drivetrain: null,
        gvwr: null,
        rawPayload: null,
        fallbackReason: isAbort
          ? `NHTSA vPIC request timed out after ${this.timeoutMs}ms`
          : `NHTSA vPIC unavailable: ${err instanceof Error ? err.message : 'unknown error'}`,
      };
    }
  }

  async getSafetyAlerts(ymm: VehicleYmm): Promise<VehicleSafetyAlertsResult> {
    const params = new URLSearchParams({
      make: ymm.make,
      model: ymm.model,
      modelYear: String(ymm.year),
    });
    const url = `${this.recallsBaseUrl}/recallsByVehicle?${params.toString()}`;

    let recalls: RecallAlert[] = [];
    let degraded = false;
    let fallbackReason: string | undefined;

    try {
      const payload = await this.fetchJsonWithTimeout<NhtsaRecallsResponse>(url);
      recalls = (payload.results ?? []).map((item) => ({
        campaignNumber: item.NHTSACampaignNumber ?? 'UNKNOWN',
        component: item.Component ?? 'UNSPECIFIED',
        summary: item.Summary ?? '',
        consequence: item.Consequence ?? null,
        remedy: item.Remedy ?? null,
        reportReceivedDate: item.ReportReceivedDate ?? null,
        parkIt: Boolean(item.ParkIt),
        parkOutside: Boolean(item.ParkOutSide),
      }));
    } catch (err) {
      degraded = true;
      const isAbort =
        err instanceof Error &&
        (err.name === 'AbortError' || err.message.toLowerCase().includes('abort'));
      fallbackReason = isAbort
        ? `NHTSA Recalls API timed out after ${this.timeoutMs}ms`
        : `NHTSA Recalls API unavailable: ${err instanceof Error ? err.message : 'unknown error'}`;
    }

    let tsbSummaries: TsbSummary[] = [];
    if (this.tsbLookup) {
      try {
        tsbSummaries = await this.tsbLookup(ymm);
      } catch {
        // Local TSB mirror failure should not break recall retrieval
        tsbSummaries = [];
      }
    }

    return {
      recalls,
      tsbSummaries,
      // NHTSA recallsByVehicle is YMM-level, never VIN-specific recall completion
      vinSpecificRecallVerified: false,
      degraded,
      fallbackReason,
    };
  }
}
