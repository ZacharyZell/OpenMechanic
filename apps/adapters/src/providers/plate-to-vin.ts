import { lookup as dnsLookup } from 'node:dns/promises';
import net from 'node:net';
import {
  NhtsaVehicleProvider,
  PlateVendorDriverSchema,
  normalizeVin,
  validateVinCheckDigit,
  type PlateVendorDriver,
  type ShopCreds,
  type VehicleDecodeResult,
  type VehicleSafetyAlertsResult,
} from '@openmechanic/contracts';
import { PartnerCredentialsRequiredError } from './parts.js';

// ============================================================================
// V1.19 SSRF-Hardened Commercial Plate-to-VIN Provider & Sandbox Fallback
// ============================================================================

export class PlateAdapterError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: string,
    message: string,
    statusCode = 400,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'PlateAdapterError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export type PlateDnsLookupFn = (
  hostname: string,
  options: { all: true; verbatim: true },
) => Promise<Array<{ address: string; family: number }>>;

const defaultDnsLookup: PlateDnsLookupFn = async (hostname, options) => {
  return dnsLookup(hostname, options);
};

export const PLATE_VENDOR_ALLOWLIST: Record<
  PlateVendorDriver,
  {
    defaultBaseUrl: string;
    allowedHosts: readonly string[];
  }
> = {
  carfax: {
    defaultBaseUrl: 'https://api.carfax.com',
    allowedHosts: ['api.carfax.com'],
  },
  vinaudit: {
    defaultBaseUrl: 'https://api.vinaudit.com',
    allowedHosts: ['api.vinaudit.com'],
  },
  vehicledatabases: {
    defaultBaseUrl: 'https://api.vehicledatabases.com',
    allowedHosts: ['api.vehicledatabases.com'],
  },
  autocheck: {
    defaultBaseUrl: 'https://api.autocheck.com',
    allowedHosts: ['api.autocheck.com'],
  },
  custom_https: {
    defaultBaseUrl: '',
    allowedHosts: [],
  },
};

export function normalizeLicensePlate(raw: string): string {
  const normalized = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (normalized.length < 2 || normalized.length > 10) {
    throw new PlateAdapterError(
      'INVALID_PLATE',
      'License plate must contain 2–10 alphanumeric characters after normalization',
      400,
    );
  }
  return normalized;
}

export function normalizeStateCode(raw: string): string {
  const normalized = raw.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(normalized)) {
    throw new PlateAdapterError(
      'INVALID_STATE_CODE',
      'State code must be a 2-letter US state code (e.g. CA, TX, NY)',
      400,
    );
  }
  return normalized;
}

function isBlockedIpv4Tuple(a: number, b: number, c: number, _d: number): boolean {
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud IMDS
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
  return false;
}

function expandIpv6Hextets(rawIpv6: string): number[] | null {
  const clean = rawIpv6.split('%')[0]?.toLowerCase() ?? '';
  let addr = clean;

  // Handle embedded IPv4 tail such as ::ffff:127.0.0.1
  const lastColon = addr.lastIndexOf(':');
  if (lastColon !== -1 && addr.slice(lastColon + 1).includes('.')) {
    const v4Part = addr.slice(lastColon + 1);
    const octets = v4Part.split('.').map((o) => Number.parseInt(o, 10));
    if (octets.length !== 4 || octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) {
      return null;
    }
    const hi = (((octets[0] ?? 0) << 8) | (octets[1] ?? 0)).toString(16);
    const lo = (((octets[2] ?? 0) << 8) | (octets[3] ?? 0)).toString(16);
    addr = `${addr.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = addr.split('::');
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(':').filter((s) => s.length > 0) : [];
  const right = halves[1] ? halves[1].split(':').filter((s) => s.length > 0) : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && left.length !== 8) return null;
  if (halves.length === 2 && missing < 0) return null;

  const fullStrings =
    halves.length === 2
      ? [...left, ...Array<string>(missing).fill('0'), ...right]
      : left;
  if (fullStrings.length !== 8) return null;

  const hextets: number[] = [];
  for (const hex of fullStrings) {
    if (!/^[0-9a-f]{1,4}$/.test(hex)) return null;
    hextets.push(Number.parseInt(hex, 16));
  }
  return hextets;
}

/**
 * Returns true if the given IPv4 or IPv6 address belongs to any private, loopback,
 * link-local, CGNAT, multicast, ULA, or IPv4-mapped reserved range.
 */
export function isBlockedIpAddress(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0] ?? '';
  const family = net.isIP(ip);
  if (family === 0) return true;

  if (family === 4) {
    const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true;
    }
    return isBlockedIpv4Tuple(parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 0);
  }

  const h = expandIpv6Hextets(ip);
  if (!h) return true;

  const isAllZeroPrefix5 = h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0;
  // ::/128 or ::1/128
  if (isAllZeroPrefix5 && h[5] === 0 && h[6] === 0 && (h[7] === 0 || h[7] === 1)) {
    return true;
  }
  // ::ffff:0:0/96 IPv4-mapped IPv6
  if (isAllZeroPrefix5 && h[5] === 0xffff) {
    const a = ((h[6] ?? 0) >> 8) & 0xff;
    const b = (h[6] ?? 0) & 0xff;
    const c = ((h[7] ?? 0) >> 8) & 0xff;
    const d = (h[7] ?? 0) & 0xff;
    return isBlockedIpv4Tuple(a, b, c, d);
  }
  // ::/96 deprecated IPv4-compatible IPv6
  if (isAllZeroPrefix5 && h[5] === 0) {
    return true;
  }
  // fc00::/7 ULA
  if (((h[0] ?? 0) & 0xfe00) === 0xfc00) return true;
  // fe80::/10 Link-local
  if (((h[0] ?? 0) & 0xffc0) === 0xfe80) return true;
  // ff00::/8 Multicast
  if (((h[0] ?? 0) & 0xff00) === 0xff00) return true;
  // 2001:db8::/32 Documentation
  if (h[0] === 0x2001 && h[1] === 0x0db8) return true;

  return false;
}

/**
 * Validates that an outbound Plate-to-VIN URL uses HTTPS on port 443, contains no
 * embedded credentials or IP literals, matches the explicit allowlist, and resolves
 * solely to non-private public IP addresses.
 */
export async function assertSafePlateApiUrl(
  rawUrl: string,
  allowedHosts: readonly string[],
  dnsLookupFn: PlateDnsLookupFn = defaultDnsLookup,
): Promise<{ url: URL; hostname: string }> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new PlateAdapterError('PLATE_INVALID_URL', 'Invalid Plate-to-VIN endpoint URL', 400);
  }

  if (url.protocol !== 'https:') {
    throw new PlateAdapterError(
      'PLATE_SSRF_BLOCKED',
      `Blocked non-HTTPS protocol "${url.protocol}" on Plate-to-VIN endpoint`,
      403,
    );
  }
  if (url.username !== '' || url.password !== '') {
    throw new PlateAdapterError(
      'PLATE_SSRF_BLOCKED',
      'Blocked embedded credentials in Plate-to-VIN endpoint URL',
      403,
    );
  }
  if (url.port !== '' && url.port !== '443') {
    throw new PlateAdapterError(
      'PLATE_SSRF_BLOCKED',
      `Blocked non-443 port "${url.port}" on Plate-to-VIN endpoint`,
      403,
    );
  }

  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname) {
    throw new PlateAdapterError('PLATE_SSRF_BLOCKED', 'Missing hostname in endpoint URL', 403);
  }

  if (
    net.isIP(hostname) !== 0 ||
    /^\d+$/.test(hostname) ||
    /^0x[0-9a-f]+$/i.test(hostname) ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new PlateAdapterError(
      'PLATE_SSRF_BLOCKED',
      `Blocked literal IP or internal hostname "${hostname}"`,
      403,
    );
  }

  const normalizedAllowlist = allowedHosts.map((h) => h.trim().toLowerCase()).filter(Boolean);
  if (!normalizedAllowlist.includes(hostname)) {
    throw new PlateAdapterError(
      'PLATE_SSRF_BLOCKED',
      `Hostname "${hostname}" is not in the allowlisted Plate-to-VIN vendor hosts`,
      403,
    );
  }

  const records = await dnsLookupFn(hostname, { all: true, verbatim: true });
  if (!records || records.length === 0) {
    throw new PlateAdapterError(
      'PLATE_DNS_FAILED',
      `DNS resolution returned no records for "${hostname}"`,
      502,
    );
  }

  for (const record of records) {
    if (isBlockedIpAddress(record.address)) {
      throw new PlateAdapterError(
        'PLATE_SSRF_BLOCKED',
        `Resolved IP "${record.address}" for "${hostname}" falls inside a blocked internal range`,
        403,
      );
    }
  }

  return { url, hostname };
}

/**
 * Validates and resolves the target endpoint URL for a configured vendor_driver.
 * Enforces built-in allowlists on named drivers and strict SSRF + hostname pinning on custom_https.
 */
export async function resolveValidatedPlateEndpoint(
  driver: PlateVendorDriver,
  rawBaseUrl?: string | null,
  dnsLookupFn: PlateDnsLookupFn = defaultDnsLookup,
): Promise<{ url: URL; hostname: string }> {
  const trimmedBase = rawBaseUrl?.trim() ?? '';
  if (driver === 'custom_https') {
    if (!trimmedBase) {
      throw new PlateAdapterError(
        'PLATE_BASE_URL_REQUIRED',
        'custom_https driver requires an HTTPS base_url',
        400,
      );
    }
    let parsed: URL;
    try {
      parsed = new URL(trimmedBase);
    } catch {
      throw new PlateAdapterError('PLATE_INVALID_URL', 'Invalid custom_https base_url', 400);
    }
    const pinnedHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return assertSafePlateApiUrl(trimmedBase, [pinnedHost], dnsLookupFn);
  }

  const spec = PLATE_VENDOR_ALLOWLIST[driver];
  const targetUrl = trimmedBase || spec.defaultBaseUrl;
  return assertSafePlateApiUrl(targetUrl, spec.allowedHosts, dnsLookupFn);
}

interface SandboxFixtureVehicle {
  vin: string;
  year: number;
  make: string;
  model: string;
  trim: string;
  engine: string;
  transmission: string;
  drivetrain: string;
}

const SANDBOX_FIXTURES: Readonly<Record<string, SandboxFixtureVehicle>> = {
  'CA:7ABC123': {
    vin: '1HGCV1F37JA000001',
    year: 2018,
    make: 'Honda',
    model: 'Accord',
    trim: 'EX-L',
    engine: '1.5L I4 Turbo',
    transmission: 'CVT',
    drivetrain: 'FWD',
  },
  'CA:8XYZ999': {
    vin: '1FTFW1E80MFA00001',
    year: 2021,
    make: 'Ford',
    model: 'F-150',
    trim: 'XLT',
    engine: '3.5L V6 EcoBoost',
    transmission: '10-Speed Automatic',
    drivetrain: '4WD',
  },
};

const SANDBOX_FALLBACK_POOL: readonly SandboxFixtureVehicle[] = [
  SANDBOX_FIXTURES['CA:7ABC123']!,
  SANDBOX_FIXTURES['CA:8XYZ999']!,
  {
    vin: '5YJ3E1EA6NF000003',
    year: 2022,
    make: 'Tesla',
    model: 'Model 3',
    trim: 'Standard Range',
    engine: 'Electric Motor',
    transmission: 'Single-Speed Direct Drive',
    drivetrain: 'RWD',
  },
  {
    vin: '2T1BURHE5JC000004',
    year: 2018,
    make: 'Toyota',
    model: 'Corolla',
    trim: 'LE',
    engine: '1.8L I4',
    transmission: 'CVT',
    drivetrain: 'FWD',
  },
];

export interface PlateToVinLookupInput {
  plate: string;
  stateCode: string;
  mode: 'LIVE' | 'SANDBOX';
  includeSafetyAlerts?: boolean;
  shopCreds?: ShopCreds;
}

export interface PlateToVinLookupResult {
  source: 'SANDBOX' | 'COMMERCIAL_LIVE';
  isSandbox: boolean;
  provider: string;
  plateNormalized: string;
  stateCode: string;
  vin: string | null;
  vinCheckDigitValid: boolean;
  year: number | null;
  make: string | null;
  model: string | null;
  trim: string | null;
  engine: string | null;
  transmission: string | null;
  drivetrain: string | null;
  commercialPayload: Record<string, unknown>;
  nhtsaDecode: VehicleDecodeResult | null;
  safetyAlerts: VehicleSafetyAlertsResult | null;
}

export interface PlateToVinProviderOptions {
  fetchFn?: typeof fetch;
  dnsLookupFn?: PlateDnsLookupFn;
  nhtsaProvider?: NhtsaVehicleProvider;
  timeoutMs?: number;
}

export class PlateToVinProvider {
  private readonly fetchFn: typeof fetch;
  private readonly dnsLookupFn: PlateDnsLookupFn;
  private readonly nhtsaProvider: NhtsaVehicleProvider;
  private readonly timeoutMs: number;

  constructor(options: PlateToVinProviderOptions = {}) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.dnsLookupFn = options.dnsLookupFn ?? defaultDnsLookup;
    this.nhtsaProvider =
      options.nhtsaProvider ?? new NhtsaVehicleProvider({ fetchFn: this.fetchFn });
    this.timeoutMs = options.timeoutMs ?? 4000;
  }

  private async chainNhtsa(
    vin: string | null,
    fallbackYmm: {
      year: number | null;
      make: string | null;
      model: string | null;
      trim: string | null;
      engine: string | null;
      transmission: string | null;
      drivetrain: string | null;
    },
    includeSafetyAlerts: boolean,
  ): Promise<{
    nhtsaDecode: VehicleDecodeResult | null;
    safetyAlerts: VehicleSafetyAlertsResult | null;
  }> {
    if (!vin) {
      return { nhtsaDecode: null, safetyAlerts: null };
    }

    let nhtsaDecode: VehicleDecodeResult | null = null;
    try {
      nhtsaDecode = await this.nhtsaProvider.decodeVin(vin);
    } catch (err) {
      nhtsaDecode = {
        providerId: 'nhtsa_vpic',
        vin,
        vinCheckDigitValid: validateVinCheckDigit(vin),
        decoded: false,
        year: fallbackYmm.year,
        make: fallbackYmm.make,
        model: fallbackYmm.model,
        trim: fallbackYmm.trim,
        engine: fallbackYmm.engine,
        transmission: fallbackYmm.transmission,
        drivetrain: fallbackYmm.drivetrain,
        gvwr: null,
        rawPayload: null,
        fallbackReason: err instanceof Error ? err.message : 'NHTSA decode failed',
      };
    }

    let safetyAlerts: VehicleSafetyAlertsResult | null = null;
    const year = nhtsaDecode.year ?? fallbackYmm.year;
    const make = nhtsaDecode.make ?? fallbackYmm.make;
    const model = nhtsaDecode.model ?? fallbackYmm.model;
    if (includeSafetyAlerts && year && make && model) {
      try {
        safetyAlerts = await this.nhtsaProvider.getSafetyAlerts({ year, make, model });
      } catch {
        safetyAlerts = null;
      }
    }

    return { nhtsaDecode, safetyAlerts };
  }

  async lookupPlate(input: PlateToVinLookupInput): Promise<PlateToVinLookupResult> {
    const plateNormalized = normalizeLicensePlate(input.plate);
    const stateCode = normalizeStateCode(input.stateCode);
    const includeSafetyAlerts = input.includeSafetyAlerts ?? true;

    if (input.mode === 'SANDBOX') {
      const key = `${stateCode}:${plateNormalized}`;
      let fixture = SANDBOX_FIXTURES[key];
      if (!fixture) {
        let hash = 0;
        for (let i = 0; i < key.length; i += 1) {
          hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
        }
        fixture = SANDBOX_FALLBACK_POOL[hash % SANDBOX_FALLBACK_POOL.length]!;
      }

      const { nhtsaDecode, safetyAlerts } = await this.chainNhtsa(
        fixture.vin,
        fixture,
        includeSafetyAlerts,
      );

      return {
        source: 'SANDBOX',
        isSandbox: true,
        provider: 'SANDBOX',
        plateNormalized,
        stateCode,
        vin: fixture.vin,
        vinCheckDigitValid: validateVinCheckDigit(fixture.vin),
        year: nhtsaDecode?.year ?? fixture.year,
        make: nhtsaDecode?.make ?? fixture.make,
        model: nhtsaDecode?.model ?? fixture.model,
        trim: nhtsaDecode?.trim ?? fixture.trim,
        engine: nhtsaDecode?.engine ?? fixture.engine,
        transmission: nhtsaDecode?.transmission ?? fixture.transmission,
        drivetrain: nhtsaDecode?.drivetrain ?? fixture.drivetrain,
        commercialPayload: { sandbox: true, preset_key: key },
        nhtsaDecode,
        safetyAlerts,
      };
    }

    // LIVE mode requires decrypted partner credentials
    const secrets = input.shopCreds?.plaintextSecrets ?? {};
    const apiKey = secrets.api_key?.trim() ?? '';
    const rawDriver = secrets.vendor_driver?.trim().toLowerCase() ?? '';
    const missing: string[] = [];
    if (!apiKey) missing.push('api_key');
    if (!rawDriver) missing.push('vendor_driver');
    if (missing.length > 0) {
      throw new PartnerCredentialsRequiredError('plate_to_vin', missing);
    }

    const parsedDriver = PlateVendorDriverSchema.safeParse(rawDriver);
    if (!parsedDriver.success) {
      throw new PlateAdapterError(
        'INVALID_PLATE_DRIVER',
        `Unsupported plate_to_vin vendor_driver "${rawDriver}"`,
        400,
      );
    }
    const driver = parsedDriver.data;
    const { url } = await resolveValidatedPlateEndpoint(
      driver,
      secrets.base_url,
      this.dnsLookupFn,
    );

    const requestUrl = new URL(url.toString());
    if (!requestUrl.pathname || requestUrl.pathname === '/') {
      requestUrl.pathname = '/v1/plate-to-vin';
    }
    requestUrl.searchParams.set('plate', plateNormalized);
    requestUrl.searchParams.set('state', stateCode);

    const headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: `Bearer ${apiKey}`,
      'X-Api-Key': apiKey,
    };
    if (secrets.api_secret?.trim()) {
      headers['X-Api-Secret'] = secrets.api_secret.trim();
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response: Response;
    try {
      response = await this.fetchFn(requestUrl.toString(), {
        method: 'GET',
        headers,
        redirect: 'manual',
        signal: controller.signal,
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new PlateAdapterError(
          'PLATE_UPSTREAM_TIMEOUT',
          `Plate-to-VIN vendor request timed out after ${this.timeoutMs}ms`,
          504,
        );
      }
      throw new PlateAdapterError(
        'PLATE_UPSTREAM_ERROR',
        err instanceof Error ? err.message : 'Outbound Plate-to-VIN request failed',
        502,
      );
    } finally {
      clearTimeout(timer);
    }

    if (response.status >= 300 && response.status < 400) {
      throw new PlateAdapterError(
        'UPSTREAM_REDIRECT_BLOCKED',
        `Blocked HTTP ${response.status} redirect from Plate-to-VIN upstream`,
        502,
      );
    }
    if (!response.ok) {
      throw new PlateAdapterError(
        'PLATE_UPSTREAM_ERROR',
        `Plate-to-VIN vendor returned HTTP ${response.status}`,
        502,
      );
    }

    const payload = (await response.json()) as Record<string, unknown>;
    const rawVin = typeof payload.vin === 'string' ? normalizeVin(payload.vin) : '';
    const vin = /^[A-HJ-NPR-Z0-9]{17}$/.test(rawVin) ? rawVin : null;

    const fallbackYmm = {
      year: typeof payload.year === 'number' ? payload.year : null,
      make: typeof payload.make === 'string' ? payload.make : null,
      model: typeof payload.model === 'string' ? payload.model : null,
      trim: typeof payload.trim === 'string' ? payload.trim : null,
      engine: typeof payload.engine === 'string' ? payload.engine : null,
      transmission: typeof payload.transmission === 'string' ? payload.transmission : null,
      drivetrain: typeof payload.drivetrain === 'string' ? payload.drivetrain : null,
    };

    const { nhtsaDecode, safetyAlerts } = await this.chainNhtsa(
      vin,
      fallbackYmm,
      includeSafetyAlerts,
    );

    return {
      source: 'COMMERCIAL_LIVE',
      isSandbox: false,
      provider: driver,
      plateNormalized,
      stateCode,
      vin,
      vinCheckDigitValid: vin ? validateVinCheckDigit(vin) : false,
      year: nhtsaDecode?.year ?? fallbackYmm.year,
      make: nhtsaDecode?.make ?? fallbackYmm.make,
      model: nhtsaDecode?.model ?? fallbackYmm.model,
      trim: nhtsaDecode?.trim ?? fallbackYmm.trim,
      engine: nhtsaDecode?.engine ?? fallbackYmm.engine,
      transmission: nhtsaDecode?.transmission ?? fallbackYmm.transmission,
      drivetrain: nhtsaDecode?.drivetrain ?? fallbackYmm.drivetrain,
      commercialPayload: payload,
      nhtsaDecode,
      safetyAlerts,
    };
  }
}
