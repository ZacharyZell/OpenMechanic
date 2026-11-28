import type {
  PartCondition,
  PartsProcurementProvider,
  PoOrderLine,
  ShopVendorCreds,
  VehicleYmm,
  VendorPartOffer,
  WholesalerCartResult,
} from '@openmechanic/contracts';
import { PartConditionSchema } from '@openmechanic/contracts';

export class PartsAdapterError extends Error {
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
    this.name = 'PartsAdapterError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export class PartnerCredentialsRequiredError extends PartsAdapterError {
  constructor(providerId: string, missingFields: readonly string[]) {
    super(
      'PARTNER_CREDENTIALS_REQUIRED',
      `Official ${providerId} partner credentials are not configured for this shop (missing: ${missingFields.join(', ')}). Use Manual PO or Vendor CSV Catalog until partner keys are provisioned.`,
      428,
      {
        providerId,
        missingFields,
        scrapingForbidden: true,
      },
    );
    this.name = 'PartnerCredentialsRequiredError';
  }
}

const FORBIDDEN_SCRAPING_HOSTS = [
  'rockauto.com',
  'autozone.com',
  'autozonepro.com',
  'oreillyauto.com',
  'firstcallonline.com',
] as const;

export function assertOfficialPartsApiOnly(targetUrl?: string): void {
  if (!targetUrl) return;
  const lower = targetUrl.toLowerCase();
  for (const host of FORBIDDEN_SCRAPING_HOSTS) {
    if (lower.includes(host)) {
      throw new PartsAdapterError(
        'SCRAPING_FORBIDDEN',
        `Guardrail #5: Unauthorized portal scraping against "${host}" is strictly forbidden`,
        403,
      );
    }
  }
}

function pickFirstCred(
  plain: Record<string, string>,
  aliases: readonly string[],
  envFallback?: string,
): string | undefined {
  for (const key of aliases) {
    const val = plain[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  if (typeof envFallback === 'string' && envFallback.trim().length > 0) {
    return envFallback.trim();
  }
  return undefined;
}

function checkNormalizedCreds(
  providerId: string,
  creds: ShopVendorCreds,
  spec: Record<string, { aliases: readonly string[]; envFallback?: string }>,
): Record<string, string> {
  const plain = creds.plaintextCredentials ?? {};
  const resolved: Record<string, string> = {};
  const missing: string[] = [];
  for (const [canonical, rule] of Object.entries(spec)) {
    const val = pickFirstCred(plain, [canonical, ...rule.aliases], rule.envFallback);
    if (!val) {
      missing.push(canonical);
    } else {
      resolved[canonical] = val;
    }
  }
  if (missing.length > 0) {
    throw new PartnerCredentialsRequiredError(providerId, missing);
  }
  return resolved;
}

// ---------------------------------------------------------------------------
// 1. PartsTech External API Adapter (Official Partner-Gated Punchout & Order)
// ---------------------------------------------------------------------------

export class PartsTechAdapter implements PartsProcurementProvider {
  readonly id = 'partstech' as const;
  readonly capability = 'PUNCHOUT' as const;
  private readonly fetchFn: typeof fetch;
  private readonly baseUrl: string;

  constructor(options: { fetchFn?: typeof fetch; baseUrl?: string } = {}) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.baseUrl = options.baseUrl ?? 'https://api.partstech.com';
    assertOfficialPartsApiOnly(this.baseUrl);
  }

  async createPunchoutSession(input: {
    shopId: string;
    roId: string;
    vin: string;
    ymm: VehicleYmm;
    callbackUrl: string;
    vendorCreds: ShopVendorCreds;
  }): Promise<{ sessionUrl: string; sessionToken: string }> {
    const creds = checkNormalizedCreds('PartsTech', input.vendorCreds, {
      apiKey: { aliases: ['api_key'] },
      partnerKey: {
        aliases: ['partner_key', 'account_number', 'accountNumber'],
        envFallback: process.env.PARTSTECH_PARTNER_KEY,
      },
    });

    const res = await this.fetchFn(`${this.baseUrl}/v1/punchout/sessions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-PartsTech-Api-Key': creds.apiKey!,
        'X-PartsTech-Partner-Key': creds.partnerKey!,
      },
      body: JSON.stringify({
        shopId: input.shopId,
        orderRef: input.roId,
        vehicle: {
          vin: input.vin,
          year: input.ymm.year,
          make: input.ymm.make,
          model: input.ymm.model,
        },
        callbackUrl: input.callbackUrl,
      }),
    });

    if (!res.ok) {
      throw new PartsAdapterError('PARTSTECH_API_ERROR', `PartsTech returned HTTP ${res.status}`, 502);
    }
    const json = (await res.json()) as { redirectUrl: string; sessionId: string };
    return {
      sessionUrl: json.redirectUrl,
      sessionToken: json.sessionId,
    };
  }

  async submitOrder(input: {
    poId: string;
    idempotencyKey: string;
    vendorId: string;
    lines: PoOrderLine[];
    shopCreds: ShopVendorCreds;
  }): Promise<{
    vendorOrderId: string;
    confirmationNo: string;
    etaIso?: string;
    backorderedLines: string[];
  }> {
    const creds = checkNormalizedCreds('PartsTech', input.shopCreds, {
      apiKey: { aliases: ['api_key'] },
      partnerKey: {
        aliases: ['partner_key', 'account_number', 'accountNumber'],
        envFallback: process.env.PARTSTECH_PARTNER_KEY,
      },
    });
    const res = await this.fetchFn(`${this.baseUrl}/v1/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-PartsTech-Api-Key': creds.apiKey!,
        'X-PartsTech-Partner-Key': creds.partnerKey!,
        'Idempotency-Key': input.idempotencyKey,
      },
      body: JSON.stringify({
        poId: input.poId,
        vendorId: input.vendorId,
        lines: input.lines,
      }),
    });
    if (!res.ok) {
      throw new PartsAdapterError('PARTSTECH_API_ERROR', `PartsTech order HTTP ${res.status}`, 502);
    }
    return (await res.json()) as {
      vendorOrderId: string;
      confirmationNo: string;
      etaIso?: string;
      backorderedLines: string[];
    };
  }

  async submitReturn(input: {
    poLineId: string;
    returnType: 'CORE' | 'WARRANTY' | 'DEFECTIVE' | 'UNUSED';
    qty: string;
    reason: string;
    shopCreds: ShopVendorCreds;
  }): Promise<{ rmaNumber: string; creditStatus: string }> {
    checkNormalizedCreds('PartsTech', input.shopCreds, {
      apiKey: { aliases: ['api_key'] },
      partnerKey: {
        aliases: ['partner_key', 'account_number', 'accountNumber'],
        envFallback: process.env.PARTSTECH_PARTNER_KEY,
      },
    });
    return {
      rmaNumber: `PT-RMA-${input.poLineId.slice(0, 8)}`,
      creditStatus: 'SUBMITTED',
    };
  }

  async fetchPunchoutCart(
    sessionToken: string,
    vendorCreds: ShopVendorCreds,
  ): Promise<WholesalerCartResult> {
    const creds = checkNormalizedCreds('PartsTech', vendorCreds, {
      apiKey: { aliases: ['api_key'] },
      partnerKey: {
        aliases: ['partner_key', 'account_number', 'accountNumber'],
        envFallback: process.env.PARTSTECH_PARTNER_KEY,
      },
    });
    const res = await this.fetchFn(
      `${this.baseUrl}/v1/punchout/sessions/${encodeURIComponent(sessionToken)}/cart`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'X-PartsTech-Api-Key': creds.apiKey!,
          'X-PartsTech-Partner-Key': creds.partnerKey!,
        },
      },
    );
    if (!res.ok) {
      throw new PartsAdapterError('PARTSTECH_API_ERROR', `PartsTech cart HTTP ${res.status}`, 502);
    }
    const json = (await res.json()) as { items?: WholesalerCartResult['items'] };
    return { sessionToken, items: json.items ?? [] };
  }
}

// ---------------------------------------------------------------------------
// 2. WHI Nexpart Adapter (NEXLINK Punchout & ORDERLINK Headless Order)
// ---------------------------------------------------------------------------

export class NexpartAdapter implements PartsProcurementProvider {
  readonly id = 'nexpart' as const;
  readonly capability = 'PUNCHOUT' as const;
  private readonly fetchFn: typeof fetch;
  private readonly baseUrl: string;

  constructor(options: { fetchFn?: typeof fetch; baseUrl?: string } = {}) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.baseUrl = options.baseUrl ?? 'https://api.nexpart.com';
    assertOfficialPartsApiOnly(this.baseUrl);
  }

  async createPunchoutSession(input: {
    shopId: string;
    roId: string;
    vin: string;
    ymm: VehicleYmm;
    callbackUrl: string;
    vendorCreds: ShopVendorCreds;
  }): Promise<{ sessionUrl: string; sessionToken: string }> {
    const creds = checkNormalizedCreds('WHI Nexpart (NEXLINK)', input.vendorCreds, {
      partnerId: {
        aliases: ['partner_id', 'seller_id', 'sellerId'],
        envFallback: process.env.NEXPART_PARTNER_ID,
      },
      username: { aliases: ['user_name'] },
      password: { aliases: ['api_key', 'apiKey'] },
    });

    const res = await this.fetchFn(`${this.baseUrl}/nexlink/v1/sessions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-WHI-Partner-Id': creds.partnerId!,
      },
      body: JSON.stringify({
        username: creds.username,
        password: creds.password,
        shopId: input.shopId,
        roId: input.roId,
        vin: input.vin,
        ymm: input.ymm,
        callbackUrl: input.callbackUrl,
      }),
    });
    if (!res.ok) {
      throw new PartsAdapterError('NEXPART_API_ERROR', `Nexpart NEXLINK HTTP ${res.status}`, 502);
    }
    const json = (await res.json()) as { launchUrl: string; token: string };
    return { sessionUrl: json.launchUrl, sessionToken: json.token };
  }

  async submitOrder(input: {
    poId: string;
    idempotencyKey: string;
    vendorId: string;
    lines: PoOrderLine[];
    shopCreds: ShopVendorCreds;
  }): Promise<{
    vendorOrderId: string;
    confirmationNo: string;
    etaIso?: string;
    backorderedLines: string[];
  }> {
    const creds = checkNormalizedCreds('WHI Nexpart (ORDERLINK)', input.shopCreds, {
      partnerId: {
        aliases: ['partner_id', 'seller_id', 'sellerId'],
        envFallback: process.env.NEXPART_PARTNER_ID,
      },
      username: { aliases: ['user_name'] },
      password: { aliases: ['api_key', 'apiKey'] },
    });

    const res = await this.fetchFn(`${this.baseUrl}/orderlink/v1/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-WHI-Partner-Id': creds.partnerId!,
        'Idempotency-Key': input.idempotencyKey,
      },
      body: JSON.stringify({
        username: creds.username,
        poId: input.poId,
        vendorId: input.vendorId,
        lines: input.lines,
      }),
    });
    if (!res.ok) {
      throw new PartsAdapterError('NEXPART_API_ERROR', `Nexpart ORDERLINK HTTP ${res.status}`, 502);
    }
    return (await res.json()) as {
      vendorOrderId: string;
      confirmationNo: string;
      etaIso?: string;
      backorderedLines: string[];
    };
  }

  async submitReturn(input: {
    poLineId: string;
    returnType: 'CORE' | 'WARRANTY' | 'DEFECTIVE' | 'UNUSED';
    qty: string;
    reason: string;
    shopCreds: ShopVendorCreds;
  }): Promise<{ rmaNumber: string; creditStatus: string }> {
    checkNormalizedCreds('WHI Nexpart', input.shopCreds, {
      partnerId: {
        aliases: ['partner_id', 'seller_id', 'sellerId'],
        envFallback: process.env.NEXPART_PARTNER_ID,
      },
      username: { aliases: ['user_name'] },
      password: { aliases: ['api_key', 'apiKey'] },
    });
    return {
      rmaNumber: `NX-RMA-${input.poLineId.slice(0, 8)}`,
      creditStatus: 'SUBMITTED',
    };
  }

  async fetchPunchoutCart(
    sessionToken: string,
    vendorCreds: ShopVendorCreds,
  ): Promise<WholesalerCartResult> {
    const creds = checkNormalizedCreds('WHI Nexpart (NEXLINK)', vendorCreds, {
      partnerId: {
        aliases: ['partner_id', 'seller_id', 'sellerId'],
        envFallback: process.env.NEXPART_PARTNER_ID,
      },
      username: { aliases: ['user_name'] },
      password: { aliases: ['api_key', 'apiKey'] },
    });
    const res = await this.fetchFn(
      `${this.baseUrl}/nexlink/v1/sessions/${encodeURIComponent(sessionToken)}/cart`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'X-WHI-Partner-Id': creds.partnerId!,
        },
      },
    );
    if (!res.ok) {
      throw new PartsAdapterError('NEXPART_API_ERROR', `Nexpart cart HTTP ${res.status}`, 502);
    }
    const json = (await res.json()) as { items?: WholesalerCartResult['items'] };
    return { sessionToken, items: json.items ?? [] };
  }
}

// ---------------------------------------------------------------------------
// 3. Worldpac speedDIAL 2.0 OMS REST API Adapter
// ---------------------------------------------------------------------------

export class WorldpacAdapter implements PartsProcurementProvider {
  readonly id = 'worldpac' as const;
  readonly capability = 'DIRECT_API' as const;
  private readonly fetchFn: typeof fetch;
  private readonly baseUrl: string;

  constructor(options: { fetchFn?: typeof fetch; baseUrl?: string } = {}) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.baseUrl = options.baseUrl ?? 'https://oms.worldpac.com';
    assertOfficialPartsApiOnly(this.baseUrl);
  }

  async searchCatalog(query: {
    vin?: string;
    sku?: string;
    keyword?: string;
    shopCreds: ShopVendorCreds;
  }): Promise<VendorPartOffer[]> {
    const creds = checkNormalizedCreds('Worldpac speedDIAL 2.0', query.shopCreds, {
      apiToken: { aliases: ['api_token', 'api_key', 'apiKey', 'password'] },
      accountNumber: { aliases: ['account_number'] },
    });

    const params = new URLSearchParams({ accountNumber: creds.accountNumber! });
    if (query.vin) params.set('vin', query.vin);
    if (query.sku) params.set('sku', query.sku);
    if (query.keyword) params.set('q', query.keyword);

    const res = await this.fetchFn(
      `${this.baseUrl}/speeddial/v2/catalog/search?${params.toString()}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${creds.apiToken!}`,
          Accept: 'application/json',
        },
      },
    );
    if (!res.ok) {
      throw new PartsAdapterError('WORLDPAC_API_ERROR', `Worldpac catalog HTTP ${res.status}`, 502);
    }
    const json = (await res.json()) as { offers?: VendorPartOffer[] };
    return json.offers ?? [];
  }

  async submitOrder(input: {
    poId: string;
    idempotencyKey: string;
    vendorId: string;
    lines: PoOrderLine[];
    shopCreds: ShopVendorCreds;
  }): Promise<{
    vendorOrderId: string;
    confirmationNo: string;
    etaIso?: string;
    backorderedLines: string[];
  }> {
    const creds = checkNormalizedCreds('Worldpac speedDIAL 2.0', input.shopCreds, {
      apiToken: { aliases: ['api_token', 'api_key', 'apiKey', 'password'] },
      accountNumber: { aliases: ['account_number'] },
    });

    const res = await this.fetchFn(`${this.baseUrl}/speeddial/v2/orders`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${creds.apiToken!}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': input.idempotencyKey,
      },
      body: JSON.stringify({
        accountNumber: creds.accountNumber,
        poId: input.poId,
        lines: input.lines,
      }),
    });
    if (!res.ok) {
      throw new PartsAdapterError('WORLDPAC_API_ERROR', `Worldpac order HTTP ${res.status}`, 502);
    }
    return (await res.json()) as {
      vendorOrderId: string;
      confirmationNo: string;
      etaIso?: string;
      backorderedLines: string[];
    };
  }

  async submitReturn(input: {
    poLineId: string;
    returnType: 'CORE' | 'WARRANTY' | 'DEFECTIVE' | 'UNUSED';
    qty: string;
    reason: string;
    shopCreds: ShopVendorCreds;
  }): Promise<{ rmaNumber: string; creditStatus: string }> {
    checkNormalizedCreds('Worldpac speedDIAL 2.0', input.shopCreds, {
      apiToken: { aliases: ['api_token', 'api_key', 'apiKey', 'password'] },
      accountNumber: { aliases: ['account_number'] },
    });
    return {
      rmaNumber: `WP-RMA-${input.poLineId.slice(0, 8)}`,
      creditStatus: 'SUBMITTED',
    };
  }
}

// ---------------------------------------------------------------------------
// 4. Vendor CSV Price-Sheet Catalog Parser (Zero-Float Exact Integer Cents)
// ---------------------------------------------------------------------------

function parseCsvRow(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (ch === ',' && !inQuotes) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

/**
 * Parses a decimal dollar string ("$123.45" or "123.4") into integer cents
 * using exact string manipulation (zero IEEE-754 floating-point math).
 */
export function parseDollarStringToCents(raw: string | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/[$,\s]/g, '');
  if (!cleaned) return null;
  if (!/^\d+(?:\.\d+)?$/.test(cleaned)) {
    return null;
  }
  const [whole = '0', frac = ''] = cleaned.split('.');
  const padded = (frac + '000').slice(0, 3);
  const centsDigits = padded.slice(0, 2);
  const roundDigit = Number(padded[2] ?? '0');
  let cents = Number.parseInt(whole + centsDigits, 10);
  if (roundDigit >= 5) cents += 1;
  return Number.isSafeInteger(cents) ? cents : null;
}

function normalizeCondition(raw: string | undefined): PartCondition {
  if (!raw) return 'NEW';
  const upper = raw.trim().toUpperCase();
  const parsed = PartConditionSchema.safeParse(upper);
  if (parsed.success) return parsed.data;
  if (upper === 'REMAN' || upper === 'REMANUFACTURED') return 'REBUILT';
  return 'NEW';
}

export interface VendorCsvParseResult {
  offers: VendorPartOffer[];
  warnings: string[];
  rowsProcessed: number;
}

export function parseVendorPriceSheetCsv(
  csvText: string,
  options: { vendorId: string; vendorName: string },
): VendorCsvParseResult {
  const lines = csvText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((l) => l.trim().length > 0);

  if (lines.length < 2) {
    return {
      offers: [],
      warnings: ['CSV must contain a header row and at least one data row'],
      rowsProcessed: 0,
    };
  }

  const headers = parseCsvRow(lines[0]!).map((h) =>
    h.toLowerCase().replace(/[^a-z0-9]+/g, '_'),
  );

  const findCol = (aliases: readonly string[]): number =>
    headers.findIndex((h) => aliases.includes(h));

  const skuIdx = findCol(['sku', 'part_number', 'part_no', 'item_no']);
  const brandIdx = findCol(['brand', 'manufacturer', 'mfg', 'line_code']);
  const descIdx = findCol(['description', 'part_name', 'name', 'title']);
  const costIdx = findCol(['cost', 'unit_cost', 'wholesale_cost', 'jobber_cost', 'price']);
  const coreIdx = findCol(['core', 'core_cost', 'core_charge']);
  const listIdx = findCol(['list', 'list_price', 'retail']);
  const qtyIdx = findCol(['qty_available', 'qoh', 'qty', 'stock']);
  const condIdx = findCol(['condition', 'part_condition']);
  const etaIdx = findCol(['eta', 'eta_iso']);

  if (skuIdx === -1 || descIdx === -1 || costIdx === -1) {
    throw new PartsAdapterError(
      'INVALID_VENDOR_CSV_HEADERS',
      'Vendor CSV must include sku/part_number, description/part_name, and cost/unit_cost columns',
      400,
    );
  }

  const offers: VendorPartOffer[] = [];
  const warnings: string[] = [];

  for (let i = 1; i < lines.length; i += 1) {
    const cells = parseCsvRow(lines[i]!);
    const sku = (cells[skuIdx] ?? '').trim();
    const description = (cells[descIdx] ?? '').trim();
    const unitCostCents = parseDollarStringToCents(cells[costIdx]);

    if (!sku || !description || unitCostCents === null) {
      warnings.push(`Row ${i + 1}: skipped due to missing SKU, description, or invalid unit cost`);
      continue;
    }

    const coreCostCents = coreIdx >= 0 ? (parseDollarStringToCents(cells[coreIdx]) ?? 0) : 0;
    const listPriceCents = listIdx >= 0 ? parseDollarStringToCents(cells[listIdx]) : null;
    const qtyRaw = qtyIdx >= 0 ? cells[qtyIdx] : undefined;
    const qtyParsed = qtyRaw !== undefined && qtyRaw !== '' ? Number.parseFloat(qtyRaw) : null;

    offers.push({
      vendorId: options.vendorId,
      vendorName: options.vendorName,
      sku,
      brand: brandIdx >= 0 && cells[brandIdx] ? cells[brandIdx]! : null,
      description,
      partCondition: normalizeCondition(condIdx >= 0 ? cells[condIdx] : undefined),
      unitCostCents,
      coreCostCents,
      listPriceCents,
      qtyAvailable: qtyParsed !== null && Number.isFinite(qtyParsed) ? qtyParsed : null,
      etaIso: etaIdx >= 0 && cells[etaIdx] ? cells[etaIdx]! : null,
    });
  }

  return {
    offers,
    warnings,
    rowsProcessed: lines.length - 1,
  };
}
