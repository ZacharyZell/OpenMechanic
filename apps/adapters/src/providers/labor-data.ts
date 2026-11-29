import {
  ExternalDeepLinkLauncher,
  validateAndSanitizeWiringSvg,
  type CommercialComponentLocationEntry,
  type CommercialLaborProvider,
  type CommercialProcedureEntry,
  type CommercialWiringDiagramEntry,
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

const SANDBOX_WARNING_BANNER = 'SANDBOX PREVIEW — NOT LIVE COMMERCIAL OEM DATA';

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

type CommercialSource = 'MOTOR_DAAS' | 'AUTODATA' | 'HAYNESPRO';

function buildCommercialQueryParams(
  ymm: VehicleYmm,
  extra: Record<string, string | undefined>,
): URLSearchParams {
  const params = new URLSearchParams({
    year: String(ymm.year),
    make: ymm.make,
    model: ymm.model,
  });
  if (ymm.engine) params.set('engine', ymm.engine);
  for (const [k, v] of Object.entries(extra)) {
    if (v && v.trim().length > 0) params.set(k, v.trim());
  }
  return params;
}

function buildSandboxProcedures(
  source: CommercialSource,
  q: { ymm: VehicleYmm; keyword: string },
): CommercialProcedureEntry[] {
  const label = `${q.ymm.year} ${q.ymm.make} ${q.ymm.model}`;
  const topic = q.keyword.trim() || 'Brake & Chassis Inspection';
  return [
    {
      source,
      title: `${label} — ${topic} Reference SOP`,
      system_category: 'GENERAL',
      estimated_hours: 1.2,
      cautions: [
        {
          severity: 'WARNING',
          text: `${SANDBOX_WARNING_BANNER}: Verify fastener torques against vehicle placard or live OEM license before assembly.`,
        },
      ],
      special_tools: ['Calibrated Torque Wrench', 'Digital Multimeter'],
      torque_specs: [
        { fastener: 'Primary Assembly Mounting Bolts', spec_ft_lb: 45, spec_nm: 61, sequence_note: 'Cross-torque evenly', step_number: 2 },
      ],
      steps: [
        { step_number: 1, title: 'Inspect & Disassemble Safely', instruction: `Isolate power/hydraulic load on ${label} and inspect mating components for wear or corrosion.` },
        { step_number: 2, title: 'Reassemble & Torque to Spec', instruction: 'Install new service hardware cleanly and torque fasteners using a calibrated wrench.', torque_key: 'Primary Assembly Mounting Bolts' },
        { step_number: 3, title: 'Functional & Leak Verification', instruction: 'Perform idle/road operational check and verify zero DTCs or fluid seepage.' },
      ],
      is_sandbox: true,
      sandbox_warning: SANDBOX_WARNING_BANNER,
    },
  ];
}

function buildSandboxWiringDiagrams(
  source: CommercialSource,
  q: { ymm: VehicleYmm; system?: string },
): CommercialWiringDiagramEntry[] {
  const label = `${q.ymm.year} ${q.ymm.make} ${q.ymm.model}`;
  const sys = q.system?.trim() || 'POWER_DISTRIBUTION';
  const rawSvg = `<svg viewBox="0 0 640 240" xmlns="http://www.w3.org/2000/svg"><rect x="20" y="30" width="160" height="80" rx="6" fill="none" stroke="currentColor" stroke-width="2"/><text x="100" y="74" text-anchor="middle" font-family="monospace" font-size="12" fill="currentColor">PDC / FUSE BOX</text><rect x="440" y="30" width="180" height="80" rx="6" fill="none" stroke="currentColor" stroke-width="2"/><text x="530" y="74" text-anchor="middle" font-family="monospace" font-size="12" fill="currentColor">ACTUATOR / MODULE</text><path d="M 180 56 L 440 56" stroke="#dc2626" stroke-width="4" fill="none" data-wire-id="W_SBX_PWR" data-color="RED"/><path d="M 180 86 L 440 86" stroke="#0f172a" stroke-width="4" fill="none" data-wire-id="W_SBX_GND" data-color="BLK"/><text x="310" y="48" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">12V Switched Feed (RED)</text><text x="310" y="106" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">Reference Ground (BLK)</text></svg>`;
  const validated = validateAndSanitizeWiringSvg(rawSvg);
  return [
    {
      source,
      title: `${label} — ${sys} Reference Schematic`,
      system_category: 'GENERAL',
      svg_content: validated.ok ? validated.sanitizedSvg : '',
      pinouts: [
        { connector_id: 'C_SBX_1', connector_name: 'Primary Module Plug', pin_number: '1', wire_id: 'W_SBX_PWR', wire_color: 'RED', circuit_name: 'Switched 12V Feed', signal_type: 'POWER_12V', expected_voltage: '12.4V KOEO', expected_ohms: null, notes: SANDBOX_WARNING_BANNER },
        { connector_id: 'C_SBX_1', connector_name: 'Primary Module Plug', pin_number: '2', wire_id: 'W_SBX_GND', wire_color: 'BLK', circuit_name: 'Chassis Ground', signal_type: 'GROUND', expected_voltage: '<0.1V drop', expected_ohms: '<0.5 ohms', notes: SANDBOX_WARNING_BANNER },
      ],
      wire_legend: [
        { wire_id: 'W_SBX_PWR', color_code: 'RED', color_hex: '#dc2626', gauge_awg: '18 AWG', circuit_label: 'Switched 12V Feed', fuse_rating: '15A' },
        { wire_id: 'W_SBX_GND', color_code: 'BLK', color_hex: '#0f172a', gauge_awg: '18 AWG', circuit_label: 'Reference Ground', fuse_rating: null },
      ],
      is_sandbox: true,
      sandbox_warning: SANDBOX_WARNING_BANNER,
    },
  ];
}

function buildSandboxComponentLocations(
  source: CommercialSource,
  q: { ymm: VehicleYmm; keyword: string },
): CommercialComponentLocationEntry[] {
  const label = `${q.ymm.year} ${q.ymm.make} ${q.ymm.model}`;
  return [
    {
      source,
      component_name: `${q.keyword.trim() || 'Primary Control'} Connector (${label})`,
      connector_id: 'C101',
      bay_zone: 'Engine Bay — Left Fender / Firewall Bulkhead',
      access_notes: 'Verify ignition OFF and unplug locking tab cleanly before probing terminal backprobes.',
      harness_route: 'Main engine harness trunk along left strut tower to ECM bulkhead.',
      is_sandbox: true,
      sandbox_warning: SANDBOX_WARNING_BANNER,
    },
  ];
}

function normalizeLiveProcedures(
  source: CommercialSource,
  items: Array<Partial<CommercialProcedureEntry>>,
): CommercialProcedureEntry[] {
  return items.map((item) => ({
    source,
    title: item.title ?? 'Commercial Repair Procedure',
    system_category: item.system_category ?? 'GENERAL',
    estimated_hours: Number(item.estimated_hours ?? 1),
    cautions: item.cautions ?? [],
    special_tools: item.special_tools ?? [],
    torque_specs: item.torque_specs ?? [],
    steps: item.steps ?? [],
    is_sandbox: false,
    sandbox_warning: null,
  }));
}

function normalizeLiveWiringDiagrams(
  source: CommercialSource,
  items: Array<Partial<CommercialWiringDiagramEntry>>,
): CommercialWiringDiagramEntry[] {
  return items.map((item) => {
    const rawSvg = item.svg_content ?? '';
    const check = validateAndSanitizeWiringSvg(rawSvg);
    if (!check.ok) {
      throw new PartsAdapterError('UNSAFE_SVG_CONTENT', check.reason, 422);
    }
    return {
      source,
      title: item.title ?? 'Commercial Wiring Diagram',
      system_category: item.system_category ?? 'GENERAL',
      svg_content: check.sanitizedSvg,
      pinouts: item.pinouts ?? [],
      wire_legend: item.wire_legend ?? [],
      is_sandbox: false,
      sandbox_warning: null,
    };
  });
}

function normalizeLiveComponentLocations(
  source: CommercialSource,
  items: Array<Partial<CommercialComponentLocationEntry>>,
): CommercialComponentLocationEntry[] {
  return items.map((item) => ({
    source,
    component_name: item.component_name ?? 'Component',
    connector_id: item.connector_id ?? null,
    bay_zone: item.bay_zone ?? 'Engine Bay',
    access_notes: item.access_notes ?? '',
    harness_route: item.harness_route ?? null,
    is_sandbox: false,
    sandbox_warning: null,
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

  async getRepairProcedure(
    q: { vin?: string; ymm: VehicleYmm; keyword: string; mode?: 'LIVE' | 'SANDBOX' },
    ctx: CommercialLaborTenantCtx,
    shopCreds?: ShopCreds | ShopVendorCreds,
  ): Promise<CommercialProcedureEntry[]> {
    if (q.mode === 'SANDBOX') {
      return buildSandboxProcedures('MOTOR_DAAS', q);
    }
    assertOfficialLaborApiOnly(this.baseUrl);
    const creds = this.resolveCreds(ctx, shopCreds);
    const params = buildCommercialQueryParams(q.ymm, { vin: q.vin, q: q.keyword });
    const res = await this.fetchFn(`${this.baseUrl}/v1/procedures?${params.toString()}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'X-Motor-Api-Key': creds.apiKey,
        'X-Motor-Partner-Id': creds.partnerId,
      },
    });
    if (!res.ok) {
      throw new PartsAdapterError('MOTOR_DAAS_API_ERROR', `MOTOR DaaS procedures HTTP ${res.status}`, 502);
    }
    const json = (await res.json()) as { procedures?: Array<Partial<CommercialProcedureEntry>> };
    return normalizeLiveProcedures('MOTOR_DAAS', json.procedures ?? []);
  }

  async listWiringDiagrams(
    q: { vin?: string; ymm: VehicleYmm; system?: string; mode?: 'LIVE' | 'SANDBOX' },
    ctx: CommercialLaborTenantCtx,
    shopCreds?: ShopCreds | ShopVendorCreds,
  ): Promise<CommercialWiringDiagramEntry[]> {
    if (q.mode === 'SANDBOX') {
      return buildSandboxWiringDiagrams('MOTOR_DAAS', q);
    }
    assertOfficialLaborApiOnly(this.baseUrl);
    const creds = this.resolveCreds(ctx, shopCreds);
    const params = buildCommercialQueryParams(q.ymm, { vin: q.vin, system: q.system });
    const res = await this.fetchFn(`${this.baseUrl}/v1/wiring-diagrams?${params.toString()}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'X-Motor-Api-Key': creds.apiKey,
        'X-Motor-Partner-Id': creds.partnerId,
      },
    });
    if (!res.ok) {
      throw new PartsAdapterError('MOTOR_DAAS_API_ERROR', `MOTOR DaaS wiring HTTP ${res.status}`, 502);
    }
    const json = (await res.json()) as { diagrams?: Array<Partial<CommercialWiringDiagramEntry>> };
    return normalizeLiveWiringDiagrams('MOTOR_DAAS', json.diagrams ?? []);
  }

  async getComponentLocations(
    q: { vin?: string; ymm: VehicleYmm; keyword: string; mode?: 'LIVE' | 'SANDBOX' },
    ctx: CommercialLaborTenantCtx,
    shopCreds?: ShopCreds | ShopVendorCreds,
  ): Promise<CommercialComponentLocationEntry[]> {
    if (q.mode === 'SANDBOX') {
      return buildSandboxComponentLocations('MOTOR_DAAS', q);
    }
    assertOfficialLaborApiOnly(this.baseUrl);
    const creds = this.resolveCreds(ctx, shopCreds);
    const params = buildCommercialQueryParams(q.ymm, { vin: q.vin, q: q.keyword });
    const res = await this.fetchFn(`${this.baseUrl}/v1/component-locations?${params.toString()}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'X-Motor-Api-Key': creds.apiKey,
        'X-Motor-Partner-Id': creds.partnerId,
      },
    });
    if (!res.ok) {
      throw new PartsAdapterError('MOTOR_DAAS_API_ERROR', `MOTOR DaaS locations HTTP ${res.status}`, 502);
    }
    const json = (await res.json()) as { locations?: Array<Partial<CommercialComponentLocationEntry>> };
    return normalizeLiveComponentLocations('MOTOR_DAAS', json.locations ?? []);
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

  async getRepairProcedure(
    q: { vin?: string; ymm: VehicleYmm; keyword: string; mode?: 'LIVE' | 'SANDBOX' },
    ctx: CommercialLaborTenantCtx,
    shopCreds?: ShopCreds | ShopVendorCreds,
  ): Promise<CommercialProcedureEntry[]> {
    if (q.mode === 'SANDBOX') {
      return buildSandboxProcedures('AUTODATA', q);
    }
    assertOfficialLaborApiOnly(this.baseUrl);
    const creds = this.resolveCreds(ctx, shopCreds);
    const params = buildCommercialQueryParams(q.ymm, { vin: q.vin, q: q.keyword });
    const res = await this.fetchFn(`${this.baseUrl}/v1/procedures?${params.toString()}`, {
      method: 'GET',
      headers: { Accept: 'application/json', ...creds.headers },
    });
    if (!res.ok) {
      throw new PartsAdapterError('AUTODATA_API_ERROR', `Autodata procedures HTTP ${res.status}`, 502);
    }
    const json = (await res.json()) as { procedures?: Array<Partial<CommercialProcedureEntry>> };
    return normalizeLiveProcedures('AUTODATA', json.procedures ?? []);
  }

  async listWiringDiagrams(
    q: { vin?: string; ymm: VehicleYmm; system?: string; mode?: 'LIVE' | 'SANDBOX' },
    ctx: CommercialLaborTenantCtx,
    shopCreds?: ShopCreds | ShopVendorCreds,
  ): Promise<CommercialWiringDiagramEntry[]> {
    if (q.mode === 'SANDBOX') {
      return buildSandboxWiringDiagrams('AUTODATA', q);
    }
    assertOfficialLaborApiOnly(this.baseUrl);
    const creds = this.resolveCreds(ctx, shopCreds);
    const params = buildCommercialQueryParams(q.ymm, { vin: q.vin, system: q.system });
    const res = await this.fetchFn(`${this.baseUrl}/v1/wiring-diagrams?${params.toString()}`, {
      method: 'GET',
      headers: { Accept: 'application/json', ...creds.headers },
    });
    if (!res.ok) {
      throw new PartsAdapterError('AUTODATA_API_ERROR', `Autodata wiring HTTP ${res.status}`, 502);
    }
    const json = (await res.json()) as { diagrams?: Array<Partial<CommercialWiringDiagramEntry>> };
    return normalizeLiveWiringDiagrams('AUTODATA', json.diagrams ?? []);
  }

  async getComponentLocations(
    q: { vin?: string; ymm: VehicleYmm; keyword: string; mode?: 'LIVE' | 'SANDBOX' },
    ctx: CommercialLaborTenantCtx,
    shopCreds?: ShopCreds | ShopVendorCreds,
  ): Promise<CommercialComponentLocationEntry[]> {
    if (q.mode === 'SANDBOX') {
      return buildSandboxComponentLocations('AUTODATA', q);
    }
    assertOfficialLaborApiOnly(this.baseUrl);
    const creds = this.resolveCreds(ctx, shopCreds);
    const params = buildCommercialQueryParams(q.ymm, { vin: q.vin, q: q.keyword });
    const res = await this.fetchFn(`${this.baseUrl}/v1/component-locations?${params.toString()}`, {
      method: 'GET',
      headers: { Accept: 'application/json', ...creds.headers },
    });
    if (!res.ok) {
      throw new PartsAdapterError('AUTODATA_API_ERROR', `Autodata locations HTTP ${res.status}`, 502);
    }
    const json = (await res.json()) as { locations?: Array<Partial<CommercialComponentLocationEntry>> };
    return normalizeLiveComponentLocations('AUTODATA', json.locations ?? []);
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

  async getRepairProcedure(
    q: { vin?: string; ymm: VehicleYmm; keyword: string; mode?: 'LIVE' | 'SANDBOX' },
    ctx: CommercialLaborTenantCtx,
    shopCreds?: ShopCreds | ShopVendorCreds,
  ): Promise<CommercialProcedureEntry[]> {
    if (q.mode === 'SANDBOX') {
      return buildSandboxProcedures('HAYNESPRO', q);
    }
    assertOfficialLaborApiOnly(this.baseUrl);
    const creds = this.resolveCreds(ctx, shopCreds);
    const params = buildCommercialQueryParams(q.ymm, { vin: q.vin, q: q.keyword });
    const res = await this.fetchFn(`${this.baseUrl}/rest/v1/procedures?${params.toString()}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'X-HaynesPro-Key': creds.apiKey,
        'X-Distributor-Id': creds.distributorId,
      },
    });
    if (!res.ok) {
      throw new PartsAdapterError('HAYNESPRO_API_ERROR', `HaynesPro procedures HTTP ${res.status}`, 502);
    }
    const json = (await res.json()) as { procedures?: Array<Partial<CommercialProcedureEntry>> };
    return normalizeLiveProcedures('HAYNESPRO', json.procedures ?? []);
  }

  async listWiringDiagrams(
    q: { vin?: string; ymm: VehicleYmm; system?: string; mode?: 'LIVE' | 'SANDBOX' },
    ctx: CommercialLaborTenantCtx,
    shopCreds?: ShopCreds | ShopVendorCreds,
  ): Promise<CommercialWiringDiagramEntry[]> {
    if (q.mode === 'SANDBOX') {
      return buildSandboxWiringDiagrams('HAYNESPRO', q);
    }
    assertOfficialLaborApiOnly(this.baseUrl);
    const creds = this.resolveCreds(ctx, shopCreds);
    const params = buildCommercialQueryParams(q.ymm, { vin: q.vin, system: q.system });
    const res = await this.fetchFn(`${this.baseUrl}/rest/v1/wiring-diagrams?${params.toString()}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'X-HaynesPro-Key': creds.apiKey,
        'X-Distributor-Id': creds.distributorId,
      },
    });
    if (!res.ok) {
      throw new PartsAdapterError('HAYNESPRO_API_ERROR', `HaynesPro wiring HTTP ${res.status}`, 502);
    }
    const json = (await res.json()) as { diagrams?: Array<Partial<CommercialWiringDiagramEntry>> };
    return normalizeLiveWiringDiagrams('HAYNESPRO', json.diagrams ?? []);
  }

  async getComponentLocations(
    q: { vin?: string; ymm: VehicleYmm; keyword: string; mode?: 'LIVE' | 'SANDBOX' },
    ctx: CommercialLaborTenantCtx,
    shopCreds?: ShopCreds | ShopVendorCreds,
  ): Promise<CommercialComponentLocationEntry[]> {
    if (q.mode === 'SANDBOX') {
      return buildSandboxComponentLocations('HAYNESPRO', q);
    }
    assertOfficialLaborApiOnly(this.baseUrl);
    const creds = this.resolveCreds(ctx, shopCreds);
    const params = buildCommercialQueryParams(q.ymm, { vin: q.vin, q: q.keyword });
    const res = await this.fetchFn(`${this.baseUrl}/rest/v1/component-locations?${params.toString()}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'X-HaynesPro-Key': creds.apiKey,
        'X-Distributor-Id': creds.distributorId,
      },
    });
    if (!res.ok) {
      throw new PartsAdapterError('HAYNESPRO_API_ERROR', `HaynesPro locations HTTP ${res.status}`, 502);
    }
    const json = (await res.json()) as { locations?: Array<Partial<CommercialComponentLocationEntry>> };
    return normalizeLiveComponentLocations('HAYNESPRO', json.locations ?? []);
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
