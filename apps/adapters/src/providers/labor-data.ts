import {
  ExternalDeepLinkLauncher,
  type CommercialLaborProvider,
  type DtcEntry,
  type ExternalRepairLink,
  type KnowledgeAndLaborProvider,
  type LaborGuideEntry,
  type ShopCreds,
  type ShopVendorCreds,
  type TenantCtx,
  type VehicleRef,
  type VehicleYmm,
} from '@openmechanic/contracts';
import { PartnerCredentialsRequiredError, PartsAdapterError } from './parts.js';

const FORBIDDEN_LABOR_SCRAPING_HOSTS = [
  'alldata.com',
  'prodemand.com',
  'identifix.com',
  'chiltonlibrary.com',
  'charm.li',
] as const;

/**
 * Enforces IP firewall against unauthorized scraping/proxying of repair manual portals.
 */
export function assertOfficialLaborApiOnly(targetUrl?: string): void {
  if (!targetUrl) return;
  const lower = targetUrl.toLowerCase();
  for (const host of FORBIDDEN_LABOR_SCRAPING_HOSTS) {
    if (lower.includes(host)) {
      throw new PartsAdapterError(
        'SCRAPING_FORBIDDEN',
        `Guardrail #5: Unauthorized scraping or proxying against "${host}" is strictly forbidden`,
        403,
      );
    }
  }
}

export type CommercialLaborTenantCtx = TenantCtx & {
  plaintextCredentials?: Record<string, string>;
  shopCreds?: ShopCreds | ShopVendorCreds;
};

function extractPlaintextCreds(
  ctx?: CommercialLaborTenantCtx,
  explicitCreds?: ShopCreds | ShopVendorCreds,
): Record<string, string> {
  const source = explicitCreds ?? ctx?.shopCreds;
  if (source && 'plaintextCredentials' in source && source.plaintextCredentials) {
    return source.plaintextCredentials;
  }
  if (source && 'plaintextSecrets' in source && source.plaintextSecrets) {
    return source.plaintextSecrets;
  }
  return ctx?.plaintextCredentials ?? {};
}

function pickCred(plain: Record<string, string>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const val = plain[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return undefined;
}

const DEEP_LINKER = new ExternalDeepLinkLauncher();

function normalizeLaborEntries(
  source: 'MOTOR_DAAS' | 'AUTODATA' | 'HAYNESPRO',
  rawItems: Array<{
    operationCode?: string | null;
    operation_code?: string | null;
    title?: string;
    description?: string;
    category?: string | null;
    laborHours?: number;
    labor_hours?: number;
    estimatedHours?: number;
    notes?: string | null;
  }>,
): LaborGuideEntry[] {
  return rawItems.map((item) => ({
    source,
    operationCode: item.operationCode ?? item.operation_code ?? null,
    title: item.title ?? item.description ?? 'Labor Operation',
    category: item.category ?? null,
    laborHours: Number(item.laborHours ?? item.labor_hours ?? item.estimatedHours ?? 0),
    notes: item.notes ?? null,
  }));
}

// ---------------------------------------------------------------------------
// 1. MOTOR DaaS Estimated Work Times & DTC Adapter (Official Commercial API)
// ---------------------------------------------------------------------------

export class MotorDaasAdapter implements KnowledgeAndLaborProvider {
  readonly id = 'motor_daas' as const;
  private readonly fetchFn: typeof fetch;
  private readonly baseUrl: string;

  constructor(options: { fetchFn?: typeof fetch; baseUrl?: string } = {}) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.baseUrl = options.baseUrl ?? 'https://api.motor.com';
    assertOfficialLaborApiOnly(this.baseUrl);
  }

  private resolveCreds(
    ctx?: CommercialLaborTenantCtx,
    shopCreds?: ShopCreds | ShopVendorCreds,
  ): { apiKey: string; partnerId: string } {
    const plain = extractPlaintextCreds(ctx, shopCreds);
    const apiKey = pickCred(plain, ['apiKey', 'api_key']);
    const partnerId = pickCred(plain, ['partnerId', 'partner_id', 'secret_key', 'secretKey']);
    const missing: string[] = [];
    if (!apiKey) missing.push('apiKey');
    if (!partnerId) missing.push('partnerId');
    if (missing.length > 0) {
      throw new PartnerCredentialsRequiredError('MOTOR DaaS', missing);
    }
    return { apiKey: apiKey!, partnerId: partnerId! };
  }

  async searchLaborTimes(
    q: { vin?: string; ymm: VehicleYmm; keyword: string },
    ctx: CommercialLaborTenantCtx,
    shopCreds?: ShopCreds | ShopVendorCreds,
  ): Promise<LaborGuideEntry[]> {
    const creds = this.resolveCreds(ctx, shopCreds);
    const params = new URLSearchParams({
      year: String(q.ymm.year),
      make: q.ymm.make,
      model: q.ymm.model,
      q: q.keyword,
    });
    if (q.vin) params.set('vin', q.vin);
    if (q.ymm.engine) params.set('engine', q.ymm.engine);

    const res = await this.fetchFn(
      `${this.baseUrl}/v1/work-times/search?${params.toString()}`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'X-Motor-Api-Key': creds.apiKey,
          'X-Motor-Partner-Id': creds.partnerId,
        },
      },
    );
    if (!res.ok) {
      throw new PartsAdapterError('MOTOR_DAAS_API_ERROR', `MOTOR DaaS returned HTTP ${res.status}`, 502);
    }
    const json = (await res.json()) as { operations?: Parameters<typeof normalizeLaborEntries>[1] };
    return normalizeLaborEntries('MOTOR_DAAS', json.operations ?? []);
  }

  async lookupDtc(
    code: string,
    ymm?: VehicleYmm,
    ctx?: CommercialLaborTenantCtx,
    shopCreds?: ShopCreds | ShopVendorCreds,
  ): Promise<DtcEntry[]> {
    const creds = this.resolveCreds(ctx, shopCreds);
    const params = new URLSearchParams({ code: code.trim().toUpperCase() });
    if (ymm) {
      params.set('year', String(ymm.year));
      params.set('make', ymm.make);
      params.set('model', ymm.model);
    }
    const res = await this.fetchFn(`${this.baseUrl}/v1/dtcs/lookup?${params.toString()}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'X-Motor-Api-Key': creds.apiKey,
        'X-Motor-Partner-Id': creds.partnerId,
      },
    });
    if (!res.ok) {
      throw new PartsAdapterError('MOTOR_DAAS_API_ERROR', `MOTOR DaaS DTC HTTP ${res.status}`, 502);
    }
    const json = (await res.json()) as {
      dtcs?: Array<{ code: string; description: string; category?: string | null }>;
    };
    return (json.dtcs ?? []).map((d) => ({
      code: d.code,
      description: d.description,
      category: d.category ?? null,
      source: 'MOTOR_DAAS',
    }));
  }

  buildExternalDeepLinks(vehicle: VehicleRef, dtc?: string): ExternalRepairLink[] {
    return DEEP_LINKER.buildAllLinks(
      {
        vin: vehicle.vin ?? undefined,
        year: vehicle.year,
        make: vehicle.make,
        model: vehicle.model,
        engine: vehicle.engine ?? undefined,
      },
      dtc,
    );
  }
}

// ---------------------------------------------------------------------------
// 2. Autodata Official Repair Times & DTC Adapter
// ---------------------------------------------------------------------------

export class AutodataAdapter implements KnowledgeAndLaborProvider {
  readonly id = 'autodata' as const;
  private readonly fetchFn: typeof fetch;
  private readonly baseUrl: string;

  constructor(options: { fetchFn?: typeof fetch; baseUrl?: string } = {}) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.baseUrl = options.baseUrl ?? 'https://api.autodata-group.com';
    assertOfficialLaborApiOnly(this.baseUrl);
  }

  private resolveCreds(
    ctx?: CommercialLaborTenantCtx,
    shopCreds?: ShopCreds | ShopVendorCreds,
  ): { headers: Record<string, string> } {
    const plain = extractPlaintextCreds(ctx, shopCreds);
    const apiKey = pickCred(plain, ['apiKey', 'api_key']);
    const clientId = pickCred(plain, ['clientId', 'client_id']);
    const clientSecret = pickCred(plain, ['clientSecret', 'client_secret']);

    if (apiKey) {
      return { headers: { 'X-Autodata-Api-Key': apiKey } };
    }
    if (clientId && clientSecret) {
      const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
      return { headers: { Authorization: `Basic ${basic}` } };
    }
    const missing: string[] = [];
    if (!apiKey) {
      if (!clientId) missing.push('clientId');
      if (!clientSecret) missing.push('clientSecret');
    }
    throw new PartnerCredentialsRequiredError('Autodata', missing.length > 0 ? missing : ['apiKey']);
  }

  async searchLaborTimes(
    q: { vin?: string; ymm: VehicleYmm; keyword: string },
    ctx: CommercialLaborTenantCtx,
    shopCreds?: ShopCreds | ShopVendorCreds,
  ): Promise<LaborGuideEntry[]> {
    const creds = this.resolveCreds(ctx, shopCreds);
    const params = new URLSearchParams({
      year: String(q.ymm.year),
      make: q.ymm.make,
      model: q.ymm.model,
      q: q.keyword,
    });
    if (q.vin) params.set('vin', q.vin);
    const res = await this.fetchFn(
      `${this.baseUrl}/v1/repair-times?${params.toString()}`,
      {
        method: 'GET',
        headers: { Accept: 'application/json', ...creds.headers },
      },
    );
    if (!res.ok) {
      throw new PartsAdapterError('AUTODATA_API_ERROR', `Autodata returned HTTP ${res.status}`, 502);
    }
    const json = (await res.json()) as { items?: Parameters<typeof normalizeLaborEntries>[1] };
    return normalizeLaborEntries('AUTODATA', json.items ?? []);
  }

  async lookupDtc(
    code: string,
    ymm?: VehicleYmm,
    ctx?: CommercialLaborTenantCtx,
    shopCreds?: ShopCreds | ShopVendorCreds,
  ): Promise<DtcEntry[]> {
    const creds = this.resolveCreds(ctx, shopCreds);
    const params = new URLSearchParams({ code: code.trim().toUpperCase() });
    if (ymm) {
      params.set('year', String(ymm.year));
      params.set('make', ymm.make);
      params.set('model', ymm.model);
    }
    const res = await this.fetchFn(`${this.baseUrl}/v1/dtcs?${params.toString()}`, {
      method: 'GET',
      headers: { Accept: 'application/json', ...creds.headers },
    });
    if (!res.ok) {
      throw new PartsAdapterError('AUTODATA_API_ERROR', `Autodata DTC HTTP ${res.status}`, 502);
    }
    const json = (await res.json()) as {
      dtcs?: Array<{ code: string; description: string; category?: string | null }>;
    };
    return (json.dtcs ?? []).map((d) => ({
      code: d.code,
      description: d.description,
      category: d.category ?? null,
      source: 'AUTODATA',
    }));
  }

  buildExternalDeepLinks(vehicle: VehicleRef, dtc?: string): ExternalRepairLink[] {
    return DEEP_LINKER.buildAllLinks(
      {
        vin: vehicle.vin ?? undefined,
        year: vehicle.year,
        make: vehicle.make,
        model: vehicle.model,
        engine: vehicle.engine ?? undefined,
      },
      dtc,
    );
  }
}

// ---------------------------------------------------------------------------
// 3. HaynesPro WebService Labor & DTC Adapter
// ---------------------------------------------------------------------------

export class HaynesProAdapter implements KnowledgeAndLaborProvider {
  readonly id = 'haynespro' as const;
  private readonly fetchFn: typeof fetch;
  private readonly baseUrl: string;

  constructor(options: { fetchFn?: typeof fetch; baseUrl?: string } = {}) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.baseUrl = options.baseUrl ?? 'https://api.haynespro.com';
    assertOfficialLaborApiOnly(this.baseUrl);
  }

  private resolveCreds(
    ctx?: CommercialLaborTenantCtx,
    shopCreds?: ShopCreds | ShopVendorCreds,
  ): { apiKey: string; distributorId: string } {
    const plain = extractPlaintextCreds(ctx, shopCreds);
    const apiKey = pickCred(plain, ['apiKey', 'api_key']);
    const distributorId = pickCred(plain, ['distributorId', 'distributor_id', 'username']);
    const missing: string[] = [];
    if (!apiKey) missing.push('apiKey');
    if (!distributorId) missing.push('distributorId');
    if (missing.length > 0) {
      throw new PartnerCredentialsRequiredError('HaynesPro', missing);
    }
    return { apiKey: apiKey!, distributorId: distributorId! };
  }

  async searchLaborTimes(
    q: { vin?: string; ymm: VehicleYmm; keyword: string },
    ctx: CommercialLaborTenantCtx,
    shopCreds?: ShopCreds | ShopVendorCreds,
  ): Promise<LaborGuideEntry[]> {
    const creds = this.resolveCreds(ctx, shopCreds);
    const params = new URLSearchParams({
      year: String(q.ymm.year),
      make: q.ymm.make,
      model: q.ymm.model,
      q: q.keyword,
    });
    if (q.vin) params.set('vin', q.vin);
    const res = await this.fetchFn(
      `${this.baseUrl}/rest/v1/repairtimes/search?${params.toString()}`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'X-HaynesPro-Key': creds.apiKey,
          'X-Distributor-Id': creds.distributorId,
        },
      },
    );
    if (!res.ok) {
      throw new PartsAdapterError('HAYNESPRO_API_ERROR', `HaynesPro returned HTTP ${res.status}`, 502);
    }
    const json = (await res.json()) as { operations?: Parameters<typeof normalizeLaborEntries>[1] };
    return normalizeLaborEntries('HAYNESPRO', json.operations ?? []);
  }

  async lookupDtc(
    code: string,
    ymm?: VehicleYmm,
    ctx?: CommercialLaborTenantCtx,
    shopCreds?: ShopCreds | ShopVendorCreds,
  ): Promise<DtcEntry[]> {
    const creds = this.resolveCreds(ctx, shopCreds);
    const params = new URLSearchParams({ code: code.trim().toUpperCase() });
    if (ymm) {
      params.set('year', String(ymm.year));
      params.set('make', ymm.make);
      params.set('model', ymm.model);
    }
    const res = await this.fetchFn(`${this.baseUrl}/rest/v1/dtcs?${params.toString()}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'X-HaynesPro-Key': creds.apiKey,
        'X-Distributor-Id': creds.distributorId,
      },
    });
    if (!res.ok) {
      throw new PartsAdapterError('HAYNESPRO_API_ERROR', `HaynesPro DTC HTTP ${res.status}`, 502);
    }
    const json = (await res.json()) as {
      dtcs?: Array<{ code: string; description: string; category?: string | null }>;
    };
    return (json.dtcs ?? []).map((d) => ({
      code: d.code,
      description: d.description,
      category: d.category ?? null,
      source: 'HAYNESPRO',
    }));
  }

  buildExternalDeepLinks(vehicle: VehicleRef, dtc?: string): ExternalRepairLink[] {
    return DEEP_LINKER.buildAllLinks(
      {
        vin: vehicle.vin ?? undefined,
        year: vehicle.year,
        make: vehicle.make,
        model: vehicle.model,
        engine: vehicle.engine ?? undefined,
      },
      dtc,
    );
  }
}

export function resolveLaborDataAdapter(
  provider: CommercialLaborProvider | string,
  options: { fetchFn?: typeof fetch } = {},
): MotorDaasAdapter | AutodataAdapter | HaynesProAdapter {
  const normalized = provider.toLowerCase();
  if (normalized === 'motor_daas') return new MotorDaasAdapter(options);
  if (normalized === 'autodata') return new AutodataAdapter(options);
  if (normalized === 'haynespro') return new HaynesProAdapter(options);
  throw new PartsAdapterError(
    'UNSUPPORTED_LABOR_PROVIDER',
    `Unsupported commercial labor provider "${provider}" (allowed: motor_daas, autodata, haynespro)`,
    404,
  );
}
