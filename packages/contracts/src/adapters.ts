import { z } from 'zod';
import type { EncryptedSecretEnvelope } from './crypto.js';
import type { ExternalRepairLink } from './deep-links.js';
import {
  LegacySourceSystemSchema,
  PartConditionSchema,
  PaymentProviderTypeSchema,
  PaymentStatusSchema,
  TenderTypeSchema,
} from './enums.js';
import type {
  CommercialComponentLocationEntry,
  CommercialProcedureEntry,
  CommercialWiringDiagramEntry,
} from './v114.js';
import type { QboAccountOption, QboCoaMapping } from './v115.js';

// ---------------------------------------------------------------------------
// Shared Adapter Types
// ---------------------------------------------------------------------------

export interface TenantCtx {
  shopId: string;
  userId: string;
}

export interface VehicleYmm {
  year: number;
  make: string;
  model: string;
  trim?: string | null;
  engine?: string | null;
}

export interface VehicleRef extends VehicleYmm {
  vin?: string | null;
}

export interface ShopCreds {
  shopId: string;
  encryptedSecrets: EncryptedSecretEnvelope | null;
  plaintextSecrets?: Record<string, string>;
}

export interface ShopVendorCreds {
  shopId: string;
  vendorId: string;
  encryptedCredentials: EncryptedSecretEnvelope | null;
  plaintextCredentials?: Record<string, string>;
}

// ---------------------------------------------------------------------------
// 1. VehicleDataProvider
// ---------------------------------------------------------------------------

export interface VehicleDecodeResult {
  providerId: string;
  vin: string;
  vinCheckDigitValid: boolean;
  decoded: boolean;
  year: number | null;
  make: string | null;
  model: string | null;
  trim: string | null;
  engine: string | null;
  transmission: string | null;
  drivetrain: string | null;
  gvwr: string | null;
  rawPayload: Record<string, unknown> | null;
  fallbackReason?: string;
}

export interface RecallAlert {
  campaignNumber: string;
  component: string;
  summary: string;
  consequence: string | null;
  remedy: string | null;
  reportReceivedDate: string | null;
  parkIt: boolean;
  parkOutside: boolean;
}

export interface TsbSummary {
  tsbId: string;
  nhtsaId: string | null;
  documentId: string | null;
  component: string | null;
  summary: string;
  issueDate: string | null;
}

export interface VehicleSafetyAlertsResult {
  recalls: RecallAlert[];
  tsbSummaries: TsbSummary[];
  vinSpecificRecallVerified: boolean;
  degraded?: boolean;
  fallbackReason?: string;
}

export interface VehicleDataProvider {
  readonly id: string;
  decodeVin(vin: string): Promise<VehicleDecodeResult>;
  decodePlate?(
    plate: string,
    state: string,
    shopCreds: ShopCreds,
  ): Promise<VehicleDecodeResult>;
  getSafetyAlerts(ymm: VehicleYmm): Promise<VehicleSafetyAlertsResult>;
}

// ---------------------------------------------------------------------------
// 2. KnowledgeAndLaborProvider
// ---------------------------------------------------------------------------

export interface LaborGuideEntry {
  source: string;
  operationCode: string | null;
  title: string;
  category: string | null;
  laborHours: number;
  notes: string | null;
}

export interface DtcEntry {
  code: string;
  description: string;
  category: string | null;
  source: string;
}

export interface FsmSnippet {
  documentId: string;
  title: string;
  pageNumber: number | null;
  excerpt: string;
}

export interface KnowledgeAndLaborProvider {
  readonly id: string;
  searchLaborTimes(
    q: { vin?: string; ymm: VehicleYmm; keyword: string },
    ctx: TenantCtx,
  ): Promise<LaborGuideEntry[]>;
  lookupDtc(code: string, ymm?: VehicleYmm): Promise<DtcEntry[]>;
  searchLocalManuals?(
    shopId: string,
    query: string,
    ymm?: VehicleYmm,
  ): Promise<FsmSnippet[]>;
  getRepairProcedure?(
    q: { vin?: string; ymm: VehicleYmm; keyword: string; mode?: 'LIVE' | 'SANDBOX' },
    ctx: TenantCtx,
    shopCreds?: ShopCreds | ShopVendorCreds,
  ): Promise<CommercialProcedureEntry[]>;
  listWiringDiagrams?(
    q: { vin?: string; ymm: VehicleYmm; system?: string; mode?: 'LIVE' | 'SANDBOX' },
    ctx: TenantCtx,
    shopCreds?: ShopCreds | ShopVendorCreds,
  ): Promise<CommercialWiringDiagramEntry[]>;
  getComponentLocations?(
    q: { vin?: string; ymm: VehicleYmm; keyword: string; mode?: 'LIVE' | 'SANDBOX' },
    ctx: TenantCtx,
    shopCreds?: ShopCreds | ShopVendorCreds,
  ): Promise<CommercialComponentLocationEntry[]>;
  buildExternalDeepLinks(vehicle: VehicleRef, dtc?: string): ExternalRepairLink[];
}

// ---------------------------------------------------------------------------
// 3. PartsProcurementProvider
// ---------------------------------------------------------------------------

export interface VendorPartOffer {
  vendorId: string;
  vendorName: string;
  sku: string;
  brand: string | null;
  description: string;
  partCondition: z.infer<typeof PartConditionSchema>;
  unitCostCents: number;
  coreCostCents: number;
  listPriceCents: number | null;
  qtyAvailable: number | null;
  etaIso: string | null;
}

export interface PoOrderLine {
  roLineItemId: string | null;
  sku: string;
  brand: string | null;
  description: string;
  qty: string;
  unitCostCents: number;
  coreCostCents: number;
}

export interface WholesalerCartItem {
  sku: string;
  partNumber?: string | null;
  brand: string | null;
  description: string;
  partCondition: z.infer<typeof PartConditionSchema>;
  qty: number;
  unitCostCents: number;
  coreCostCents: number;
  listPriceCents: number | null;
  vendorName?: string | null;
  binLocation?: string | null;
}

export interface WholesalerCartResult {
  sessionToken: string;
  items: WholesalerCartItem[];
}

export interface PartsProcurementProvider {
  readonly id: string;
  readonly capability: 'LOCAL' | 'DIRECT_API' | 'PUNCHOUT';
  createPunchoutSession?(input: {
    shopId: string;
    roId: string;
    vin: string;
    ymm: VehicleYmm;
    callbackUrl: string;
    vendorCreds: ShopVendorCreds;
  }): Promise<{ sessionUrl: string; sessionToken: string }>;
  fetchPunchoutCart?(
    sessionToken: string,
    vendorCreds: ShopVendorCreds,
  ): Promise<WholesalerCartResult>;
  searchCatalog?(query: {
    vin?: string;
    sku?: string;
    keyword?: string;
    shopCreds: ShopVendorCreds;
  }): Promise<VendorPartOffer[]>;
  submitOrder(input: {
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
  }>;
  submitReturn(input: {
    poLineId: string;
    returnType: 'CORE' | 'WARRANTY' | 'DEFECTIVE' | 'UNUSED';
    qty: string;
    reason: string;
    shopCreds: ShopVendorCreds;
  }): Promise<{ rmaNumber: string; creditStatus: string }>;
}

// ---------------------------------------------------------------------------
// 4. PaymentProvider
// ---------------------------------------------------------------------------

export interface NormalizedPaymentEvent {
  provider: z.infer<typeof PaymentProviderTypeSchema>;
  providerEventId: string;
  eventType: 'PAYMENT_SUCCEEDED' | 'PAYMENT_FAILED' | 'REFUND_SETTLED';
  providerPaymentId: string;
  providerRefundId?: string;
  amountCents: number;
  tipCents: number;
  tenderType: z.infer<typeof TenderTypeSchema>;
  cardLast4: string | null;
  authCode: string | null;
  status: z.infer<typeof PaymentStatusSchema>;
  occurredAtIso: string;
  metadata: Record<string, string>;
}

export interface PaymentProvider {
  readonly id: string;
  createHostedCheckout?(input: {
    shopId: string;
    invoiceId: string;
    amountCents: number;
    idempotencyKey: string;
    returnUrl: string;
    shopCreds: ShopCreds;
  }): Promise<{ checkoutUrl: string; providerIntentId: string }>;
  verifyAndParseWebhook(
    rawBody: Buffer,
    headers: Record<string, string>,
    secret: string,
  ): Promise<NormalizedPaymentEvent>;
  refund(input: {
    providerPaymentId: string;
    amountCents: number;
    idempotencyKey: string;
    shopCreds: ShopCreds;
  }): Promise<{ providerRefundId: string; status: 'PENDING' | 'SETTLED' }>;
}

export interface StripeTerminalConnectionTokenResult {
  secret: string;
  locationId?: string | null;
}

export interface StripeTerminalPaymentIntentInput {
  shopId: string;
  invoiceId: string;
  roId: string;
  amountCents: number;
  tipCents?: number;
  idempotencyKey: string;
  createdByUserId?: string;
  shopCreds: ShopCreds;
}

export interface StripeTerminalPaymentIntentResult {
  paymentIntentId: string;
  clientSecret: string;
  amountCents: number;
  status: string;
}

export interface StripeTerminalAdapter {
  readonly id: 'stripe_terminal';
  createConnectionToken(input: {
    shopCreds: ShopCreds;
    locationId?: string;
  }): Promise<StripeTerminalConnectionTokenResult>;
  createTerminalPaymentIntent(
    input: StripeTerminalPaymentIntentInput,
  ): Promise<StripeTerminalPaymentIntentResult>;
  retrievePaymentIntent(input: {
    paymentIntentId: string;
    shopCreds: ShopCreds;
  }): Promise<{
    paymentIntentId: string;
    status: string;
    amountReceivedCents: number;
    cardLast4: string | null;
    authCode: string | null;
  }>;
}

// ---------------------------------------------------------------------------
// 5. AccountingExporter
// ---------------------------------------------------------------------------

export interface ChartOfAccountsMapping {
  partsSalesAccount: string;
  laborSalesAccount: string;
  subletSalesAccount: string;
  feesAccount: string;
  salesTaxPayableAccount: string;
  coreLiabilityAccount: string;
  discountsAccount: string;
  clearingAccount: string;
  accountsReceivableAccount: string;
}

export interface CoaValidationReport {
  valid: boolean;
  missingAccounts: string[];
  warnings: string[];
}

export interface AccountingBatchArtifact {
  exporterId: 'qbo' | 'xero' | 'iif' | 'csv';
  filename: string;
  mimeType: string;
  content: string;
  invoiceCount: number;
  creditMemoCount: number;
  paymentCount: number;
  refundCount: number;
}

export interface AccountingExporter {
  readonly id: 'qbo' | 'xero' | 'iif' | 'csv';
  validateCoaMapping(
    shopId: string,
    mapping: ChartOfAccountsMapping,
  ): Promise<CoaValidationReport>;
  exportBatch(input: {
    shopId: string;
    fromIso: string;
    toIso: string;
    closedBeforeIso?: string;
  }): Promise<AccountingBatchArtifact>;
}

export interface QboSyncCredentials {
  clientId?: string;
  clientSecret?: string;
  accessToken: string;
  refreshToken?: string;
  realmId: string;
  sandbox?: boolean;
  accessTokenExpiresAt?: string | null;
  refreshTokenExpiresAt?: string | null;
  companyName?: string | null;
  coaMapping?: Partial<QboCoaMapping> | null;
  qboAccounts?: readonly QboAccountOption[];
}

export interface QboSyncResult {
  externalId: string;
  syncToken: string | null;
  entityType: 'INVOICE' | 'PAYMENT' | 'BILL';
  payloadSha256: string;
}

export interface QuickBooksSyncAdapter {
  readonly id: 'quickbooks';
  syncInvoice(input: {
    invoice: Record<string, unknown>;
    lines: readonly Record<string, unknown>[];
    customer: Record<string, unknown>;
    creds: QboSyncCredentials;
    qboCustomerId?: string;
  }): Promise<QboSyncResult>;
  syncPayment(input: {
    payment: Record<string, unknown>;
    qboInvoiceId: string;
    customer: Record<string, unknown>;
    creds: QboSyncCredentials;
    qboCustomerId?: string;
  }): Promise<QboSyncResult>;
  syncBill(input: {
    po: Record<string, unknown>;
    poLines: readonly Record<string, unknown>[];
    vendor: Record<string, unknown>;
    creds: QboSyncCredentials;
    qboVendorId?: string;
  }): Promise<QboSyncResult>;
  pullUpdates(input: {
    sinceIso?: string;
    creds: QboSyncCredentials;
  }): Promise<{
    payments: Array<{
      externalPaymentId: string;
      qboInvoiceId: string | null;
      docNumber: string | null;
      amountCents: number;
      paymentMethod: string | null;
      txnDate: string;
      syncToken: string | null;
    }>;
    invoices: Array<{
      externalInvoiceId: string;
      docNumber: string | null;
      balanceCents: number;
      totalCents: number;
      syncToken: string | null;
    }>;
  }>;
}

// ---------------------------------------------------------------------------
// 6. ImportMigrationProvider
// ---------------------------------------------------------------------------

export interface UploadedImportFile {
  filename: string;
  mimeType: string;
  content: Buffer | string;
}

export interface ImportDryRunSummary {
  dryRunId: string;
  sourceSystem: z.infer<typeof LegacySourceSystemSchema>;
  customersMatched: number;
  customersToCreate: number;
  vehiclesMatched: number;
  vehiclesToCreate: number;
  rosToArchive: number;
  cannedJobsToCreate: number;
  inventoryItemsToCreate: number;
  warnings: string[];
  errors: string[];
}

export interface ImportResult {
  dryRunId: string;
  committed: boolean;
  customersCreated: number;
  vehiclesCreated: number;
  rosArchived: number;
  cannedJobsCreated: number;
  inventoryItemsCreated: number;
}

export const LegacySourceAdapterSystemSchema = z.enum([
  'CSV_JSON',
  'SHOPMONKEY',
  'TEKMETRIC',
  'RO_WRITER',
  'MITCHELL1',
  'SHOP_WARE',
  'AUTOLEAP',
]);

export interface ImportMigrationProvider {
  readonly sourceSystem: z.infer<typeof LegacySourceAdapterSystemSchema>;
  dryRunParse(
    files: UploadedImportFile[],
    shopId: string,
  ): Promise<ImportDryRunSummary>;
  commitImport(
    dryRunId: string,
    options: { roNumberOffset: number; invoiceNumberOffset: number },
  ): Promise<ImportResult>;
}

// ---------------------------------------------------------------------------
// 7. SmsApprovalNotifier (Zero-Config sms: URI + Copy-Link + BYO Twilio Contract)
// ---------------------------------------------------------------------------

export const ByoTwilioConfigSchema = z
  .object({
    accountSid: z.string().regex(/^AC[0-9a-fA-F]{32}$/),
    authToken: z.string().min(16),
    fromPhoneE164: z.string().regex(/^\+[1-9]\d{1,14}$/),
    messagingServiceSid: z.string().regex(/^MG[0-9a-fA-F]{32}$/).optional(),
  })
  .strict();
export type ByoTwilioConfig = z.infer<typeof ByoTwilioConfigSchema>;

export interface SmsApprovalMessageInput {
  toPhoneE164: string;
  shopName: string;
  roNumber: number;
  vehicleLabel: string;
  approvalUrl: string;
  totalFormatted?: string;
}

export interface SmsApprovalDispatchResult {
  mode: 'SMS_URI' | 'BYO_TWILIO';
  deliveredByProvider: boolean;
  providerMessageSid?: string;
  smsUri: string;
  copyMessageText: string;
}

export interface SmsApprovalNotifier {
  readonly id: string;
  readonly mode: 'SMS_URI' | 'BYO_TWILIO';
  sendApprovalLink(
    input: SmsApprovalMessageInput,
    shopCreds?: ShopCreds,
  ): Promise<SmsApprovalDispatchResult>;
}

export function formatSmsApprovalBody(input: SmsApprovalMessageInput): string {
  const totalSegment = input.totalFormatted ? ` (${input.totalFormatted})` : '';
  return `${input.shopName}: Your inspection & estimate for RO #${input.roNumber} (${input.vehicleLabel})${totalSegment} is ready to review & approve: ${input.approvalUrl}`;
}

/**
 * Built-in zero-config OS `sms:` URI builder for self-hosted shops without A2P 10DLC Twilio setup.
 */
export function buildSmsShareUri(input: SmsApprovalMessageInput): string {
  const sanitizedPhone = input.toPhoneE164.trim().replace(/[^\d+]/g, '');
  const body = formatSmsApprovalBody(input);
  return `sms:${sanitizedPhone}?&body=${encodeURIComponent(body)}`;
}

/**
 * Built-in copy-link payload builder for counter advisors.
 */
export function buildApprovalCopyPayload(input: SmsApprovalMessageInput): {
  smsUri: string;
  copyMessageText: string;
  approvalUrl: string;
} {
  return {
    smsUri: buildSmsShareUri(input),
    copyMessageText: formatSmsApprovalBody(input),
    approvalUrl: input.approvalUrl,
  };
}
