import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import {
  normalizeVin,
  PlateVendorDriverSchema,
  type NhtsaVehicleProvider,
  type PlateVendorDriver,
  validateVinCheckDigit,
} from '@openmechanic/contracts';
import { ApiError } from './auth.js';

export type PlateDnsLookupFn = (hostname: string) => Promise<string[]>;

export const PLATE_VENDOR_ALLOWLIST: Record<
  Exclude<PlateVendorDriver, 'custom_https'>,
  { hosts: readonly string[]; defaultUrl: string }
> = {
  carfax: {
    hosts: ['api.carfax.com', 'partner-api.carfax.com', 'quickvin.carfax.com'],
    defaultUrl: 'https://api.carfax.com/v1/quickvin/plate',
  },
  vinaudit: {
    hosts: ['api.vinaudit.com', 'marketvalue.vinaudit.com'],
    defaultUrl: 'https://api.vinaudit.com/v2/plate',
  },
  vehicledatabases: {
    hosts: ['api.vehicledatabases.com'],
    defaultUrl: 'https://api.vehicledatabases.com/license-plate',
  },
  autocheck: {
    hosts: ['api.autocheck.com', 'partner.autocheck.com'],
    defaultUrl: 'https://api.autocheck.com/v1/plate',
  },
};

export interface SandboxPlateFixture {
  vin: string;
  year: number;
  make: string;
  model: string;
  trim: string;
  engine: string;
  transmission: string;
  drivetrain: string;
  gvwr: string;
}

const SANDBOX_PLATE_FIXTURES: Record<string, SandboxPlateFixture> = {
  'CA:7ABC123': {
    vin: '1HGCV1F37JA000001',
    year: 2018,
    make: 'Honda',
    model: 'Accord',
    trim: 'Sport',
    engine: '1.5L I4 Turbocharged',
    transmission: 'CVT',
    drivetrain: 'FWD',
    gvwr: '4,299 lbs',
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
    gvwr: '7,050 lbs',
  },
};

export function normalizeLicensePlate(plate: string): string {
  return plate.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function normalizeStateCode(stateCode: string): string {
  return stateCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

function isBlockedIpv4(ip: string): boolean {
  const octets = parseIpv4Octets(ip);
  if (!octets) return true;
  const [a, b, c] = octets;

  // 0.0.0.0/8 (unspecified/current network)
  if (a === 0) return true;
  // 10.0.0.0/8 (RFC 1918)
  if (a === 10) return true;
  // 100.64.0.0/10 (CGNAT RFC 6598)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 127.0.0.0/8 (loopback)
  if (a === 127) return true;
  // 169.254.0.0/16 (link-local & cloud metadata)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 (RFC 1918)
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.0.0.0/24 & 192.0.2.0/24
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  // 192.168.0.0/16 (RFC 1918)
  if (a === 192 && b === 168) return true;
  // 198.18.0.0/15 (benchmarking) & 198.51.100.0/24
  if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return true;
  // 203.0.113.0/24 (TEST-NET-3)
  if (a === 203 && b === 0 && c === 113) return true;
  // 224.0.0.0/4 (multicast) & 240.0.0.0/4 (reserved/broadcast)
  if (a >= 224) return true;

  return false;
}

export function isBlockedIpAddress(rawIp: string): boolean {
  const cleaned = rawIp.trim().replace(/^\[|\]$/g, '').split('%')[0]?.toLowerCase() ?? '';
  if (!cleaned) return true;
  const ipVersion = isIP(cleaned);
  if (ipVersion === 4) {
    return isBlockedIpv4(cleaned);
  }
  if (ipVersion === 6) {
    if (cleaned === '::' || cleaned === '::1') return true;
    // IPv4-mapped IPv6 ::ffff:a.b.c.d or hex ::ffff:xxxx:yyyy
    if (cleaned.startsWith('::ffff:')) {
      const mapped = cleaned.slice('::ffff:'.length);
      if (isIP(mapped) === 4) {
        return isBlockedIpv4(mapped);
      }
      const hexParts = mapped.split(':');
      if (hexParts.length === 2) {
        const hi = Number.parseInt(hexParts[0] ?? '', 16);
        const lo = Number.parseInt(hexParts[1] ?? '', 16);
        if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
          const reconstructed = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
          return isBlockedIpv4(reconstructed);
        }
      }
      return true;
    }
    // Unique local fc00::/7 (fc.. or fd..)
    if (cleaned.startsWith('fc') || cleaned.startsWith('fd')) return true;
    // Link-local fe80::/10 (fe80..febf)
    if (/^fe[89ab]/.test(cleaned)) return true;
    // Multicast ff00::/8
    if (cleaned.startsWith('ff')) return true;
    return false;
  }
  return true;
}

export async function defaultPlateDnsLookup(hostname: string): Promise<string[]> {
  const records = await dnsLookup(hostname, { all: true, verbatim: true });
  return records.map((r) => r.address);
}

export function assertSafePlateApiUrl(
  rawUrl: string,
  driver: PlateVendorDriver = 'custom_https',
): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new ApiError(403, 'PLATE_SSRF_BLOCKED', 'Plate lookup URL must be a valid HTTPS URL');
  }

  if (parsed.protocol !== 'https:') {
    throw new ApiError(403, 'PLATE_SSRF_BLOCKED', 'Plate lookup URL must use HTTPS');
  }
  if (parsed.username || parsed.password) {
    throw new ApiError(403, 'PLATE_SSRF_BLOCKED', 'Embedded credentials in plate lookup URL are blocked');
  }
  if (parsed.port && parsed.port !== '443') {
    throw new ApiError(403, 'PLATE_SSRF_BLOCKED', 'Non-443 ports are blocked for plate lookup URLs');
  }

  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new ApiError(403, 'PLATE_SSRF_BLOCKED', `Blocked internal hostname: ${host || 'empty'}`);
  }

  const bareHost = host.replace(/^\[|\]$/g, '');
  if (isIP(bareHost) !== 0) {
    throw new ApiError(403, 'PLATE_SSRF_BLOCKED', 'IP literal URLs are blocked for plate lookup integrations');
  }

  if (driver !== 'custom_https') {
    const allowed = PLATE_VENDOR_ALLOWLIST[driver].hosts;
    if (!allowed.includes(host)) {
      throw new ApiError(
        403,
        'PLATE_SSRF_BLOCKED',
        `Hostname "${host}" is not on the allowlist for driver "${driver}"`,
      );
    }
  }

  return parsed;
}

export async function resolveValidatedPlateEndpoint(
  rawDriver: string | undefined | null,
  rawBaseUrl: string | undefined | null,
  options: {
    dnsLookupFn?: PlateDnsLookupFn;
    requireDnsResolution?: boolean;
  } = {},
): Promise<{ driver: PlateVendorDriver; url: URL }> {
  const driverResult = PlateVendorDriverSchema.safeParse((rawDriver ?? 'carfax').trim().toLowerCase());
  if (!driverResult.success) {
    throw new ApiError(400, 'INVALID_PLATE_DRIVER', `Unsupported plate vendor driver: ${rawDriver ?? ''}`);
  }
  const driver = driverResult.data;

  const trimmedBaseUrl = rawBaseUrl?.trim() ?? '';
  if (driver === 'custom_https' && !trimmedBaseUrl) {
    throw new ApiError(
      400,
      'PLATE_CUSTOM_BASE_URL_REQUIRED',
      'custom_https plate driver requires an explicit HTTPS base_url',
    );
  }

  const targetRaw =
    trimmedBaseUrl ||
    (driver !== 'custom_https' ? PLATE_VENDOR_ALLOWLIST[driver].defaultUrl : '');

  const parsed = assertSafePlateApiUrl(targetRaw, driver);
  const lookupFn = options.dnsLookupFn ?? defaultPlateDnsLookup;

  let resolvedIps: string[];
  try {
    resolvedIps = await lookupFn(parsed.hostname);
  } catch (err) {
    if (options.requireDnsResolution || Boolean(trimmedBaseUrl) || Boolean(options.dnsLookupFn)) {
      throw new ApiError(
        403,
        'PLATE_SSRF_BLOCKED',
        `DNS resolution failed for plate lookup host "${parsed.hostname}": ${(err as Error).message}`,
      );
    }
    return { driver, url: parsed };
  }

  if (!resolvedIps || resolvedIps.length === 0) {
    if (options.requireDnsResolution || Boolean(trimmedBaseUrl) || Boolean(options.dnsLookupFn)) {
      throw new ApiError(
        403,
        'PLATE_SSRF_BLOCKED',
        `Plate lookup host "${parsed.hostname}" did not resolve to any IP address`,
      );
    }
    return { driver, url: parsed };
  }

  for (const ip of resolvedIps) {
    if (isBlockedIpAddress(ip)) {
      throw new ApiError(
        403,
        'PLATE_SSRF_BLOCKED',
        `Plate lookup host "${parsed.hostname}" resolved to a blocked IP address`,
      );
    }
  }

  return { driver, url: parsed };
}

export interface PlateProviderLookupResult {
  vin: string | null;
  vinCheckDigitValid: boolean;
  year: number | null;
  make: string | null;
  model: string | null;
  trim: string | null;
  engine: string | null;
  transmission: string | null;
  drivetrain: string | null;
  gvwr: string | null;
  nhtsaDecode: Record<string, unknown> | null;
  providerName: string;
}

export async function lookupPlateWithSandbox(
  stateCode: string,
  plateNormalized: string,
  nhtsaProvider: NhtsaVehicleProvider,
): Promise<PlateProviderLookupResult> {
  const key = `${stateCode}:${plateNormalized}`;
  const fixture = SANDBOX_PLATE_FIXTURES[key];
  if (!fixture) {
    return {
      vin: null,
      vinCheckDigitValid: false,
      year: null,
      make: null,
      model: null,
      trim: null,
      engine: null,
      transmission: null,
      drivetrain: null,
      gvwr: null,
      nhtsaDecode: null,
      providerName: 'sandbox_plate',
    };
  }

  let nhtsaDecode: Record<string, unknown> | null = null;
  let trim = fixture.trim;
  let engine = fixture.engine;
  let transmission = fixture.transmission;
  let drivetrain = fixture.drivetrain;
  let gvwr = fixture.gvwr;
  let year: number | null = fixture.year;
  let make: string | null = fixture.make;
  let model: string | null = fixture.model;

  try {
    const decoded = await nhtsaProvider.decodeVin(fixture.vin);
    nhtsaDecode = decoded as unknown as Record<string, unknown>;
    if (decoded.decoded) {
      year = decoded.year ?? year;
      make = decoded.make ?? make;
      model = decoded.model ?? model;
      trim = decoded.trim ?? trim;
      engine = decoded.engine ?? engine;
      transmission = decoded.transmission ?? transmission;
      drivetrain = decoded.drivetrain ?? drivetrain;
      gvwr = decoded.gvwr ?? gvwr;
    }
  } catch {
    // Graceful fallback to sandbox fixture metadata if offline
  }

  return {
    vin: fixture.vin,
    vinCheckDigitValid: validateVinCheckDigit(fixture.vin),
    year,
    make,
    model,
    trim,
    engine,
    transmission,
    drivetrain,
    gvwr,
    nhtsaDecode,
    providerName: 'sandbox_plate',
  };
}

export async function lookupPlateWithCommercialProvider(params: {
  stateCode: string;
  plateNormalized: string;
  creds: Record<string, string>;
  nhtsaProvider: NhtsaVehicleProvider;
  fetchFn?: typeof fetch;
  dnsLookupFn?: PlateDnsLookupFn;
}): Promise<PlateProviderLookupResult> {
  const { driver, url } = await resolveValidatedPlateEndpoint(
    params.creds['vendor_driver'],
    params.creds['base_url'],
    { dnsLookupFn: params.dnsLookupFn, requireDnsResolution: true },
  );

  const apiKey = params.creds['api_key'] || params.creds['api_token'] || params.creds['partner_key'] || '';
  if (!apiKey) {
    throw new ApiError(
      428,
      'PARTNER_CREDENTIALS_REQUIRED',
      'Configured plate_to_vin integration is missing an API key',
    );
  }

  const requestUrl = new URL(url.toString());
  requestUrl.searchParams.set('state', params.stateCode);
  requestUrl.searchParams.set('plate', params.plateNormalized);

  const fetchImpl = params.fetchFn ?? fetch;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4000);

  let response: Response;
  try {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: `Bearer ${apiKey}`,
      'X-API-Key': apiKey,
    };
    if (params.creds['api_secret']) {
      headers['X-API-Secret'] = params.creds['api_secret'];
    }
    response = await fetchImpl(requestUrl.toString(), {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: controller.signal,
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') {
      throw new ApiError(504, 'PLATE_PROVIDER_TIMEOUT', 'Commercial plate lookup timed out after 4000ms');
    }
    throw new ApiError(502, 'PLATE_PROVIDER_ERROR', `Plate provider request failed: ${(err as Error).message}`);
  } finally {
    clearTimeout(timeout);
  }

  if (response.status >= 300 && response.status < 400) {
    throw new ApiError(
      502,
      'PLATE_REDIRECT_BLOCKED',
      `Commercial plate provider attempted HTTP ${response.status} redirect, which is blocked`,
    );
  }

  if (response.status === 404) {
    return {
      vin: null,
      vinCheckDigitValid: false,
      year: null,
      make: null,
      model: null,
      trim: null,
      engine: null,
      transmission: null,
      drivetrain: null,
      gvwr: null,
      nhtsaDecode: null,
      providerName: driver,
    };
  }

  if (!response.ok) {
    throw new ApiError(
      502,
      'PLATE_PROVIDER_ERROR',
      `Commercial plate provider returned HTTP ${response.status}`,
    );
  }

  const payload = (await response.json()) as Record<string, unknown>;
  const rawVinCandidate =
    (typeof payload['vin'] === 'string' && payload['vin']) ||
    (typeof payload['VIN'] === 'string' && payload['VIN']) ||
    (typeof (payload['vehicle'] as Record<string, unknown> | undefined)?.['vin'] === 'string' &&
      String((payload['vehicle'] as Record<string, unknown>)['vin'])) ||
    '';

  const normalizedVin = rawVinCandidate.trim() ? normalizeVin(rawVinCandidate) : '';
  if (!normalizedVin || normalizedVin.length !== 17) {
    return {
      vin: null,
      vinCheckDigitValid: false,
      year: null,
      make: null,
      model: null,
      trim: null,
      engine: null,
      transmission: null,
      drivetrain: null,
      gvwr: null,
      nhtsaDecode: null,
      providerName: driver,
    };
  }

  let nhtsaDecode: Record<string, unknown> | null = null;
  let year: number | null = typeof payload['year'] === 'number' ? payload['year'] : null;
  let make: string | null = typeof payload['make'] === 'string' ? payload['make'] : null;
  let model: string | null = typeof payload['model'] === 'string' ? payload['model'] : null;
  let trim: string | null = typeof payload['trim'] === 'string' ? payload['trim'] : null;
  let engine: string | null = typeof payload['engine'] === 'string' ? payload['engine'] : null;
  let transmission: string | null =
    typeof payload['transmission'] === 'string' ? payload['transmission'] : null;
  let drivetrain: string | null = typeof payload['drivetrain'] === 'string' ? payload['drivetrain'] : null;
  let gvwr: string | null = typeof payload['gvwr'] === 'string' ? payload['gvwr'] : null;

  try {
    const decoded = await params.nhtsaProvider.decodeVin(normalizedVin);
    nhtsaDecode = decoded as unknown as Record<string, unknown>;
    if (decoded.decoded) {
      year = decoded.year ?? year;
      make = decoded.make ?? make;
      model = decoded.model ?? model;
      trim = decoded.trim ?? trim;
      engine = decoded.engine ?? engine;
      transmission = decoded.transmission ?? transmission;
      drivetrain = decoded.drivetrain ?? drivetrain;
      gvwr = decoded.gvwr ?? gvwr;
    }
  } catch {
    // Graceful fallback if NHTSA is offline
  }

  return {
    vin: normalizedVin,
    vinCheckDigitValid: validateVinCheckDigit(normalizedVin),
    year,
    make,
    model,
    trim,
    engine,
    transmission,
    drivetrain,
    gvwr,
    nhtsaDecode,
    providerName: driver,
  };
}
