import {
  bigint,
  boolean,
  customType,
  date,
  doublePrecision,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  time,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return 'bytea';
  },
});

const tsvector = customType<{ data: string; driverData: string }>({
  dataType() {
    return 'tsvector';
  },
});

// ============================================================================
// 1. Tenancy & IAM
// ============================================================================

export const organizations = pgTable('organizations', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  slug: text('slug').notNull(),
  billingTier: text('billing_tier').notNull().default('SELF_HOSTED'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const shops = pgTable('shops', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id')
    .notNull()
    .references(() => organizations.id),
  name: text('name').notNull(),
  phone: text('phone'),
  address: text('address'),
  stateCode: text('state_code').notNull(),
  complianceProfile: text('compliance_profile').notNull(),
  stateRegLabel: text('state_reg_label'),
  stateRegNumber: text('state_reg_number'),
  epaNumber: text('epa_number'),
  warrantyTermsText: text('warranty_terms_text'),
  shopSuppliesDisclosureText: text('shop_supplies_disclosure_text'),
  encryptedProviderSecretsJsonb: jsonb('encrypted_provider_secrets_jsonb'),
  encryptionKeyId: integer('encryption_key_id').notNull().default(1),
  timezone: text('timezone').notNull().default('America/Los_Angeles'),
  nextRoNumber: integer('next_ro_number').notNull().default(1001),
  nextInvoiceNumber: integer('next_invoice_number').notNull().default(1001),
  roNumberOffset: integer('ro_number_offset').notNull().default(1001),
  invoiceNumberOffset: integer('invoice_number_offset').notNull().default(1001),
  publicSlug: text('public_slug'),
  onlineBookingEnabled: boolean('online_booking_enabled').notNull().default(true),
  logoStorageKey: text('logo_storage_key'),
  logoMimeType: text('logo_mime_type'),
  logoUpdatedAt: timestamp('logo_updated_at', { withTimezone: true }),
  latitude: doublePrecision('latitude'),
  longitude: doublePrecision('longitude'),
  defaultCurrency: text('default_currency').notNull().default('USD'),
  bayLabelsJsonb: jsonb('bay_labels_jsonb').notNull().default(['Bay 1', 'Bay 2', 'Bay 3', 'Bay 4']),
  repairDataUrlTemplate: text('repair_data_url_template'),
  amenitiesJsonb: jsonb('amenities_jsonb').notNull().default([]),
  businessHoursJsonb: jsonb('business_hours_jsonb').notNull().default({
    mon: '08:00-17:00',
    tue: '08:00-17:00',
    wed: '08:00-17:00',
    thu: '08:00-17:00',
    fri: '08:00-17:00',
    sat: '08:30-14:00',
    sun: null,
  }),
  afterHoursKioskEnabled: boolean('after_hours_kiosk_enabled').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const roles = pgTable('roles', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id').references(() => shops.id),
  code: text('code').notNull(),
  permissionsJsonb: jsonb('permissions_jsonb').notNull().default([]),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id')
    .notNull()
    .references(() => organizations.id),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  email: text('email').notNull(),
  passwordHash: text('password_hash').notNull(),
  fullName: text('full_name').notNull(),
  hourlyBaseRateCents: bigint('hourly_base_rate_cents', { mode: 'bigint' }).notNull().default(0n),
  flatRateCents: bigint('flat_rate_cents', { mode: 'bigint' }).notNull().default(0n),
  pinHash: text('pin_hash'),
  phone: text('phone'),
  jobTitle: text('job_title'),
  mustChangePassword: boolean('must_change_password').notNull().default(false),
  tokenVersion: integer('token_version').notNull().default(1),
  pinFailedAttempts: integer('pin_failed_attempts').notNull().default(0),
  pinLockedUntil: timestamp('pin_locked_until', { withTimezone: true }),
  lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
  passwordChangedAt: timestamp('password_changed_at', { withTimezone: true }),
  deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const userShopRoles = pgTable('user_shop_roles', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id),
  roleId: uuid('role_id')
    .notNull()
    .references(() => roles.id),
  permissionOverridesJsonb: jsonb('permission_overrides_jsonb').notNull().default({}),
  isActive: boolean('is_active').notNull().default(true),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// 2. Templates, Tax & Pricing Matrices
// ============================================================================

export const taxJurisdictionProfiles = pgTable('tax_jurisdiction_profiles', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  name: text('name').notNull(),
  partsTaxable: boolean('parts_taxable').notNull().default(true),
  repairLaborTaxable: boolean('repair_labor_taxable').notNull().default(false),
  diagLaborTaxable: boolean('diag_labor_taxable').notNull().default(false),
  subletTaxable: boolean('sublet_taxable').notNull().default(false),
  shopSupplyTaxable: boolean('shop_supply_taxable').notNull().default(false),
  hazmatTaxable: boolean('hazmat_taxable').notNull().default(false),
  coreTaxable: boolean('core_taxable').notNull().default(false),
  refundTaxOnCoreReturn: boolean('refund_tax_on_core_return').notNull().default(true),
  taxCalculationMode: text('tax_calculation_mode').notNull().default('BUCKET_HALF_UP'),
  combinedRatePpm: integer('combined_rate_ppm').notNull(),
  componentsJsonb: jsonb('components_jsonb').notNull().default([]),
  shopSupplyRuleJsonb: jsonb('shop_supply_rule_jsonb').notNull().default({}),
  isDefault: boolean('is_default').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const laborMatrices = pgTable('labor_matrices', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  name: text('name').notNull(),
  baseRateCents: bigint('base_rate_cents', { mode: 'bigint' }).notNull(),
  mode: text('mode').notNull(),
  tiersJsonb: jsonb('tiers_jsonb').notNull().default([]),
  isDefault: boolean('is_default').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const partsMatrices = pgTable('parts_matrices', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  name: text('name').notNull(),
  mode: text('mode').notNull(),
  minGpFloorBps: integer('min_gp_floor_bps').notNull().default(0),
  tiersJsonb: jsonb('tiers_jsonb').notNull().default([]),
  isDefault: boolean('is_default').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const cannedJobs = pgTable('canned_jobs', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  code: text('code').notNull(),
  title: text('title').notNull(),
  category: text('category').notNull().default('GENERAL'),
  customerDescription: text('customer_description'),
  defaultHours: numeric('default_hours', { precision: 8, scale: 2 }).notNull().default('0.00'),
  isSmartJob: boolean('is_smart_job').notNull().default(false),
  smartPlaceholdersJsonb: jsonb('smart_placeholders_jsonb').notNull().default([]),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const cannedJobLines = pgTable('canned_job_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  cannedJobId: uuid('canned_job_id')
    .notNull()
    .references(() => cannedJobs.id),
  lineType: text('line_type').notNull(),
  description: text('description').notNull(),
  qty: numeric('qty', { precision: 10, scale: 4 }).notNull().default('1.0000'),
  billedHours: numeric('billed_hours', { precision: 8, scale: 2 }).notNull().default('0.00'),
  unitCostCents: bigint('unit_cost_cents', { mode: 'bigint' }).notNull().default(0n),
  unitPriceCents: bigint('unit_price_cents', { mode: 'bigint' }).notNull().default(0n),
  isPlaceholder: boolean('is_placeholder').notNull().default(false),
  sortOrder: integer('sort_order').notNull().default(0),
});

// ============================================================================
// 3. CRM & Fleet
// ============================================================================

export const customers = pgTable('customers', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  customerType: text('customer_type').notNull().default('RETAIL'),
  firstName: text('first_name').notNull(),
  lastName: text('last_name').notNull(),
  companyName: text('company_name'),
  phoneE164: text('phone_e164'),
  email: text('email'),
  smsOptIn: boolean('sms_opt_in').notNull().default(false),
  smsOptedOutAt: timestamp('sms_opted_out_at', { withTimezone: true }),
  smsOptOut: boolean('sms_opt_out'),
  marketingSmsOptIn: boolean('marketing_sms_opt_in').notNull().default(false),
  marketingEmailOptIn: boolean('marketing_email_opt_in').notNull().default(false),
  marketingOptInUpdatedAt: timestamp('marketing_opt_in_updated_at', { withTimezone: true }),
  unsubscribeTokenHash: bytea('unsubscribe_token_hash'),
  taxExempt: boolean('tax_exempt').notNull().default(false),
  taxExemptCertNo: text('tax_exempt_cert_no'),
  feeExempt: boolean('fee_exempt').notNull().default(false),
  fleetCreditLimitCents: bigint('fleet_credit_limit_cents', { mode: 'bigint' }).notNull().default(0n),
  paymentTermsDays: integer('payment_terms_days').notNull().default(0),
  isFleet: boolean('is_fleet').notNull().default(false),
  netTermsDays: integer('net_terms_days').notNull().default(30),
  creditLimitCents: bigint('credit_limit_cents', { mode: 'bigint' }),
  billingEmail: text('billing_email'),
  accountCode: text('account_code'),
  defaultLaborMatrixId: uuid('default_labor_matrix_id').references(() => laborMatrices.id),
  defaultPartsMatrixId: uuid('default_parts_matrix_id').references(() => partsMatrices.id),
  version: integer('version').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const vehicles = pgTable('vehicles', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  customerId: uuid('customer_id')
    .notNull()
    .references(() => customers.id),
  vin: varchar('vin', { length: 17 }),
  vinCheckDigitValid: boolean('vin_check_digit_valid'),
  licensePlate: text('license_plate'),
  plateState: text('plate_state'),
  year: integer('year'),
  make: text('make'),
  model: text('model'),
  trim: text('trim'),
  engine: text('engine'),
  transmission: text('transmission'),
  drivetrain: text('drivetrain'),
  gvwr: text('gvwr'),
  odometerLast: integer('odometer_last'),
  odometerUnit: text('odometer_unit').notNull().default('MI'),
  nhtsaDecodeJsonb: jsonb('nhtsa_decode_jsonb'),
  overrideLaborRateCents: bigint('override_labor_rate_cents', { mode: 'bigint' }),
  notes: text('notes'),
  version: integer('version').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// 4. Vendors, Provider Accounts & Inventory
// ============================================================================

export const vendors = pgTable('vendors', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  name: text('name').notNull(),
  accountNumber: text('account_number'),
  adapterType: text('adapter_type').notNull().default('MANUAL'),
  encryptedCredentialsJsonb: jsonb('encrypted_credentials_jsonb'),
  encryptionKeyId: integer('encryption_key_id').notNull().default(1),
  paymentTerms: text('payment_terms'),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const shopProviderAccounts = pgTable('shop_provider_accounts', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  provider: text('provider').notNull(),
  providerAccountId: text('provider_account_id').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const inventoryItems = pgTable('inventory_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  sku: text('sku').notNull(),
  brand: text('brand'),
  description: text('description').notNull(),
  binLocation: text('bin_location'),
  qtyOnHand: numeric('qty_on_hand', { precision: 10, scale: 4 }).notNull().default('0.0000'),
  qtyReserved: numeric('qty_reserved', { precision: 10, scale: 4 }).notNull().default('0.0000'),
  reorderPoint: numeric('reorder_point', { precision: 10, scale: 4 }).notNull().default('0.0000'),
  avgCostCents: bigint('avg_cost_cents', { mode: 'bigint' }).notNull().default(0n),
  defaultRetailCents: bigint('default_retail_cents', { mode: 'bigint' }).notNull().default(0n),
  defaultCoreCents: bigint('default_core_cents', { mode: 'bigint' }).notNull().default(0n),
  isConsumableSupply: boolean('is_consumable_supply').notNull().default(false),
  category: text('category').notNull().default('PART'),
  partCondition: text('part_condition').notNull().default('NEW_AFTERMARKET'),
  tireSize: text('tire_size'),
  isTire: boolean('is_tire').notNull().default(false),
  preferredVendorId: uuid('preferred_vendor_id').references(() => vendors.id),
  lastCountedAt: timestamp('last_counted_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// 5. Repair Orders, Revisions, Authorizations & Approval Portal
// ============================================================================

export const repairOrders = pgTable('repair_orders', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  roNumber: integer('ro_number').notNull(),
  customerId: uuid('customer_id')
    .notNull()
    .references(() => customers.id),
  vehicleId: uuid('vehicle_id')
    .notNull()
    .references(() => vehicles.id),
  advisorUserId: uuid('advisor_user_id').references(() => users.id),
  leadTechUserId: uuid('lead_tech_user_id').references(() => users.id),
  bayLabel: text('bay_label'),
  keyTag: text('key_tag'),
  isWaiter: boolean('is_waiter').notNull().default(false),
  fleetPoNumber: text('fleet_po_number'),
  laneStatus: text('lane_status').notNull().default('INTAKE'),
  odometerIn: integer('odometer_in'),
  odometerOut: integer('odometer_out'),
  customerConcern: text('customer_concern'),
  isTeardown: boolean('is_teardown').notNull().default(false),
  teardownMetaJsonb: jsonb('teardown_meta_jsonb'),
  oldPartsReturnPref: text('old_parts_return_pref').notNull().default('NOT_REQUESTED'),
  promisedAt: timestamp('promised_at', { withTimezone: true }),
  activeAuthorizedRevisionId: uuid('active_authorized_revision_id'),
  lockedFinancialVersion: integer('locked_financial_version').notNull().default(0),
  finalizedInvoiceId: uuid('finalized_invoice_id'),
  promisedCeilingCents: bigint('promised_ceiling_cents', { mode: 'bigint' }).notNull().default(0n),
  promoCouponId: uuid('promo_coupon_id'),
  attributedCampaignId: uuid('attributed_campaign_id'),
  version: integer('version').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const roRevisions = pgTable('ro_revisions', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  roId: uuid('ro_id')
    .notNull()
    .references(() => repairOrders.id),
  revisionNumber: integer('revision_number').notNull(),
  revisionType: text('revision_type').notNull(),
  status: text('status').notNull().default('DRAFT'),
  snapshotJsonb: jsonb('snapshot_jsonb').notNull(),
  snapshotSha256: text('snapshot_sha256').notNull(),
  authorizedCeilingCents: bigint('authorized_ceiling_cents', { mode: 'bigint' }).notNull().default(0n),
  partsSubtotalCents: bigint('parts_subtotal_cents', { mode: 'bigint' }).notNull().default(0n),
  laborSubtotalCents: bigint('labor_subtotal_cents', { mode: 'bigint' }).notNull().default(0n),
  subletSubtotalCents: bigint('sublet_subtotal_cents', { mode: 'bigint' }).notNull().default(0n),
  feesSubtotalCents: bigint('fees_subtotal_cents', { mode: 'bigint' }).notNull().default(0n),
  coresSubtotalCents: bigint('cores_subtotal_cents', { mode: 'bigint' }).notNull().default(0n),
  discountCents: bigint('discount_cents', { mode: 'bigint' }).notNull().default(0n),
  taxCents: bigint('tax_cents', { mode: 'bigint' }).notNull().default(0n),
  grandTotalCents: bigint('grand_total_cents', { mode: 'bigint' }).notNull().default(0n),
  createdByUserId: uuid('created_by_user_id')
    .notNull()
    .references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const authorizationEvents = pgTable('authorization_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  roId: uuid('ro_id')
    .notNull()
    .references(() => repairOrders.id),
  roRevisionId: uuid('ro_revision_id')
    .notNull()
    .references(() => roRevisions.id),
  channel: text('channel').notNull(),
  authorizerName: text('authorizer_name').notNull(),
  authorizerContact: text('authorizer_contact').notNull(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  signatureSvgOrS3Key: text('signature_svg_or_s3_key'),
  oldPartsReturnAck: boolean('old_parts_return_ack').notNull().default(false),
  deltaCents: bigint('delta_cents', { mode: 'bigint' }).notNull().default(0n),
  authorizedTotalCents: bigint('authorized_total_cents', { mode: 'bigint' }).notNull().default(0n),
  recordedByUserId: uuid('recorded_by_user_id').references(() => users.id),
  authorizedAt: timestamp('authorized_at', { withTimezone: true }).notNull().defaultNow(),
});

export const approvalTokens = pgTable('approval_tokens', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  roId: uuid('ro_id')
    .notNull()
    .references(() => repairOrders.id),
  roRevisionId: uuid('ro_revision_id')
    .notNull()
    .references(() => roRevisions.id),
  tokenHash: bytea('token_hash').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  lastViewedAt: timestamp('last_viewed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// 6. Digital Vehicle Inspections (DVI)
// ============================================================================

export const inspections = pgTable('inspections', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  roId: uuid('ro_id')
    .notNull()
    .references(() => repairOrders.id),
  vehicleId: uuid('vehicle_id')
    .notNull()
    .references(() => vehicles.id),
  techUserId: uuid('tech_user_id').references(() => users.id),
  templateName: text('template_name').notNull(),
  mode: text('mode').notNull().default('FULL_DVI'),
  status: text('status').notNull().default('DRAFT'),
  introVideoMediaId: uuid('intro_video_media_id'),
  techSummary: text('tech_summary'),
  measurementsJsonb: jsonb('measurements_jsonb').notNull().default({}),
  submittedAt: timestamp('submitted_at', { withTimezone: true }),
  version: integer('version').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const inspectionItems = pgTable('inspection_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  inspectionId: uuid('inspection_id')
    .notNull()
    .references(() => inspections.id),
  category: text('category').notNull(),
  label: text('label').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
  condition: text('condition').notNull().default('UNCHECKED'),
  measurementText: text('measurement_text'),
  techNote: text('tech_note'),
  advisorNote: text('advisor_note'),
  suggestedCannedJobId: uuid('suggested_canned_job_id').references(() => cannedJobs.id),
  updatedByDeviceId: text('updated_by_device_id'),
  conditionUpdatedAt: timestamp('condition_updated_at', { withTimezone: true }),
  measurementUpdatedAt: timestamp('measurement_updated_at', { withTimezone: true }),
  techNoteUpdatedAt: timestamp('tech_note_updated_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  version: integer('version').notNull().default(1),
});

export const inspectionMedia = pgTable('inspection_media', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  inspectionId: uuid('inspection_id')
    .notNull()
    .references(() => inspections.id),
  inspectionItemId: uuid('inspection_item_id').references(() => inspectionItems.id),
  clientMediaUuid: uuid('client_media_uuid').notNull(),
  mediaType: text('media_type').notNull(),
  s3Key: text('s3_key').notNull(),
  thumbS3Key: text('thumb_s3_key'),
  annotationJsonb: jsonb('annotation_jsonb'),
  mimeType: text('mime_type').notNull(),
  byteSize: bigint('byte_size', { mode: 'bigint' }).notNull(),
  durationSec: integer('duration_sec'),
  uploadStatus: text('upload_status').notNull().default('PENDING'),
  needsAdvisorReview: boolean('needs_advisor_review').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// 7. Jobs, Line Items, Purchase Orders, Cores & Warranty/RMA
// ============================================================================

export const jobs = pgTable('jobs', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  roId: uuid('ro_id')
    .notNull()
    .references(() => repairOrders.id),
  optionGroupId: uuid('option_group_id'),
  optionTier: text('option_tier').notNull().default('SINGLE'),
  title: text('title').notNull(),
  customerDescription: text('customer_description'),
  techUserId: uuid('tech_user_id').references(() => users.id),
  cannedJobId: uuid('canned_job_id').references(() => cannedJobs.id),
  inspectionItemId: uuid('inspection_item_id').references(() => inspectionItems.id),
  approvalStatus: text('approval_status').notNull().default('PENDING'),
  workStatus: text('work_status').notNull().default('NOT_STARTED'),
  authorizedRevisionId: uuid('authorized_revision_id').references(() => roRevisions.id),
  sortOrder: integer('sort_order').notNull().default(0),
  version: integer('version').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const purchaseOrders = pgTable('purchase_orders', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  poNumber: text('po_number').notNull(),
  roId: uuid('ro_id').references(() => repairOrders.id),
  vendorId: uuid('vendor_id')
    .notNull()
    .references(() => vendors.id),
  idempotencyKey: text('idempotency_key').notNull(),
  vendorOrderId: text('vendor_order_id'),
  vendorInvoiceNo: text('vendor_invoice_no'),
  status: text('status').notNull().default('DRAFT'),
  expectedAt: timestamp('expected_at', { withTimezone: true }),
  orderedAt: timestamp('ordered_at', { withTimezone: true }),
  supplierBranchId: uuid('supplier_branch_id'),
  deliveryMethod: text('delivery_method').notNull().default('HOTSHOT_VAN'),
  trackingNumber: text('tracking_number'),
  promisedEtaAt: timestamp('promised_eta_at', { withTimezone: true }),
  dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
  deliveredAt: timestamp('delivered_at', { withTimezone: true }),
  slaStatus: text('sla_status').notNull().default('PENDING'),
  marketplaceCommissionBps: integer('marketplace_commission_bps').notNull().default(0),
  estimatedMarketplaceFeeCents: bigint('estimated_marketplace_fee_cents', { mode: 'bigint' })
    .notNull()
    .default(0n),
  poSource: text('po_source').notNull().default('MANUAL'),
  isSandbox: boolean('is_sandbox').notNull().default(false),
  version: integer('version').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const lineItems = pgTable('line_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  roId: uuid('ro_id')
    .notNull()
    .references(() => repairOrders.id),
  jobId: uuid('job_id')
    .notNull()
    .references(() => jobs.id),
  lineType: text('line_type').notNull(),
  discountTaxScope: text('discount_tax_scope'),
  partCondition: text('part_condition').notNull().default('NONE'),
  description: text('description').notNull(),
  sku: text('sku'),
  brand: text('brand'),
  vendorId: uuid('vendor_id').references(() => vendors.id),
  inventoryItemId: uuid('inventory_item_id').references(() => inventoryItems.id),
  poLineId: uuid('po_line_id'),
  qty: numeric('qty', { precision: 10, scale: 4 }).notNull().default('1.0000'),
  billedHours: numeric('billed_hours', { precision: 8, scale: 2 }).notNull().default('0.00'),
  flaggedHours: numeric('flagged_hours', { precision: 8, scale: 2 }).notNull().default('0.00'),
  unitCostCents: bigint('unit_cost_cents', { mode: 'bigint' }).notNull().default(0n),
  unitPriceCents: bigint('unit_price_cents', { mode: 'bigint' }).notNull().default(0n),
  coreCostCents: bigint('core_cost_cents', { mode: 'bigint' }).notNull().default(0n),
  corePriceCents: bigint('core_price_cents', { mode: 'bigint' }).notNull().default(0n),
  discountCents: bigint('discount_cents', { mode: 'bigint' }).notNull().default(0n),
  lineSubtotalCents: bigint('line_subtotal_cents', { mode: 'bigint' }).notNull().default(0n),
  isTaxable: boolean('is_taxable').notNull().default(true),
  taxCategory: text('tax_category').notNull(),
  laborRateCents: bigint('labor_rate_cents', { mode: 'bigint' }).notNull().default(0n),
  matrixTierLabel: text('matrix_tier_label'),
  techUserId: uuid('tech_user_id').references(() => users.id),
  isLockedByAuth: boolean('is_locked_by_auth').notNull().default(false),
  sortOrder: integer('sort_order').notNull().default(0),
  version: integer('version').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const poLines = pgTable('po_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  poId: uuid('po_id')
    .notNull()
    .references(() => purchaseOrders.id),
  roLineItemId: uuid('ro_line_item_id').references(() => lineItems.id),
  sku: text('sku').notNull(),
  brand: text('brand'),
  description: text('description').notNull(),
  qtyOrdered: numeric('qty_ordered', { precision: 10, scale: 4 }).notNull(),
  qtyReceived: numeric('qty_received', { precision: 10, scale: 4 }).notNull().default('0.0000'),
  qtyReturned: numeric('qty_returned', { precision: 10, scale: 4 }).notNull().default('0.0000'),
  unitCostCents: bigint('unit_cost_cents', { mode: 'bigint' }).notNull().default(0n),
  coreCostCents: bigint('core_cost_cents', { mode: 'bigint' }).notNull().default(0n),
  status: text('status').notNull().default('OPEN'),
  receivedAt: timestamp('received_at', { withTimezone: true }),
  binLocation: text('bin_location'),
});

export const coreReturns = pgTable('core_returns', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  roId: uuid('ro_id')
    .notNull()
    .references(() => repairOrders.id),
  roLineItemId: uuid('ro_line_item_id')
    .notNull()
    .references(() => lineItems.id),
  poLineId: uuid('po_line_id').references(() => poLines.id),
  unitIndex: integer('unit_index').notNull(),
  vendorId: uuid('vendor_id').references(() => vendors.id),
  partSku: text('part_sku'),
  description: text('description').notNull(),
  customerCoreCents: bigint('customer_core_cents', { mode: 'bigint' }).notNull().default(0n),
  customerCoreTaxCents: bigint('customer_core_tax_cents', { mode: 'bigint' }).notNull().default(0n),
  vendorCoreCents: bigint('vendor_core_cents', { mode: 'bigint' }).notNull().default(0n),
  customerStatus: text('customer_status').notNull().default('CHARGED_TO_CUSTOMER'),
  vendorStatus: text('vendor_status').notNull().default('PENDING_REMOVAL'),
  vendorCreditMemoNo: text('vendor_credit_memo_no'),
  pickupDriverName: text('pickup_driver_name'),
  pickupSlipMediaKey: text('pickup_slip_media_key'),
  creditedAt: timestamp('credited_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const warrantyRmaClaims = pgTable('warranty_rma_claims', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  originalRoId: uuid('original_ro_id')
    .notNull()
    .references(() => repairOrders.id),
  originalPoLineId: uuid('original_po_line_id').references(() => poLines.id),
  replacementRoId: uuid('replacement_ro_id').references(() => repairOrders.id),
  vendorId: uuid('vendor_id')
    .notNull()
    .references(() => vendors.id),
  claimType: text('claim_type').notNull(),
  rmaNumber: text('rma_number'),
  installDate: timestamp('install_date', { withTimezone: true }),
  installOdometer: integer('install_odometer'),
  failureOdometer: integer('failure_odometer'),
  partCreditCents: bigint('part_credit_cents', { mode: 'bigint' }).notNull().default(0n),
  laborClaimCents: bigint('labor_claim_cents', { mode: 'bigint' }).notNull().default(0n),
  status: text('status').notNull().default('OPEN'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// 8. Invoicing, Credit Memos, Payments & Refunds
// ============================================================================

export const invoices = pgTable('invoices', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  roId: uuid('ro_id')
    .notNull()
    .references(() => repairOrders.id),
  invoiceNumber: integer('invoice_number').notNull(),
  authorizedRevisionId: uuid('authorized_revision_id')
    .notNull()
    .references(() => roRevisions.id),
  snapshotJsonb: jsonb('snapshot_jsonb').notNull(),
  partsSubtotalCents: bigint('parts_subtotal_cents', { mode: 'bigint' }).notNull().default(0n),
  laborSubtotalCents: bigint('labor_subtotal_cents', { mode: 'bigint' }).notNull().default(0n),
  subletSubtotalCents: bigint('sublet_subtotal_cents', { mode: 'bigint' }).notNull().default(0n),
  feesSubtotalCents: bigint('fees_subtotal_cents', { mode: 'bigint' }).notNull().default(0n),
  coresSubtotalCents: bigint('cores_subtotal_cents', { mode: 'bigint' }).notNull().default(0n),
  discountCents: bigint('discount_cents', { mode: 'bigint' }).notNull().default(0n),
  taxCents: bigint('tax_cents', { mode: 'bigint' }).notNull().default(0n),
  grandTotalCents: bigint('grand_total_cents', { mode: 'bigint' }).notNull().default(0n),
  amountPaidCents: bigint('amount_paid_cents', { mode: 'bigint' }).notNull().default(0n),
  balanceDueCents: bigint('balance_due_cents', { mode: 'bigint' }).notNull().default(0n),
  arDueDate: timestamp('ar_due_date', { withTimezone: true }),
  status: text('status').notNull().default('OPEN'),
  voidReason: text('void_reason'),
  finalizedAt: timestamp('finalized_at', { withTimezone: true }).notNull().defaultNow(),
  finalizedByUserId: uuid('finalized_by_user_id')
    .notNull()
    .references(() => users.id),
});

export const creditMemos = pgTable('credit_memos', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  invoiceId: uuid('invoice_id')
    .notNull()
    .references(() => invoices.id),
  creditMemoNumber: text('credit_memo_number').notNull(),
  reason: text('reason').notNull(),
  linesJsonb: jsonb('lines_jsonb').notNull(),
  subtotalCents: bigint('subtotal_cents', { mode: 'bigint' }).notNull().default(0n),
  taxCents: bigint('tax_cents', { mode: 'bigint' }).notNull().default(0n),
  totalCents: bigint('total_cents', { mode: 'bigint' }).notNull().default(0n),
  coreReturnId: uuid('core_return_id').references(() => coreReturns.id),
  createdByUserId: uuid('created_by_user_id')
    .notNull()
    .references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const payments = pgTable('payments', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  invoiceId: uuid('invoice_id').references(() => invoices.id),
  roId: uuid('ro_id')
    .notNull()
    .references(() => repairOrders.id),
  customerId: uuid('customer_id')
    .notNull()
    .references(() => customers.id),
  idempotencyKey: text('idempotency_key').notNull(),
  provider: text('provider').notNull(),
  tenderType: text('tender_type').notNull(),
  amountCents: bigint('amount_cents', { mode: 'bigint' }).notNull(),
  tipCents: bigint('tip_cents', { mode: 'bigint' }).notNull().default(0n),
  providerPaymentId: text('provider_payment_id'),
  cardLast4: varchar('card_last4', { length: 4 }),
  authCode: text('auth_code'),
  status: text('status').notNull().default('PENDING'),
  settledAt: timestamp('settled_at', { withTimezone: true }),
  createdByUserId: uuid('created_by_user_id')
    .notNull()
    .references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const refunds = pgTable('refunds', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  paymentId: uuid('payment_id')
    .notNull()
    .references(() => payments.id),
  invoiceId: uuid('invoice_id')
    .notNull()
    .references(() => invoices.id),
  creditMemoId: uuid('credit_memo_id').references(() => creditMemos.id),
  idempotencyKey: text('idempotency_key').notNull(),
  amountCents: bigint('amount_cents', { mode: 'bigint' }).notNull(),
  reason: text('reason').notNull(),
  providerRefundId: text('provider_refund_id'),
  status: text('status').notNull().default('PENDING'),
  refundedAt: timestamp('refunded_at', { withTimezone: true }),
  createdByUserId: uuid('created_by_user_id')
    .notNull()
    .references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// 9. Payroll & Timekeeping
// ============================================================================

export const techTimeEntries = pgTable('tech_time_entries', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  techUserId: uuid('tech_user_id')
    .notNull()
    .references(() => users.id),
  entryKind: text('entry_kind').notNull(),
  roId: uuid('ro_id').references(() => repairOrders.id),
  jobId: uuid('job_id').references(() => jobs.id),
  lineItemId: uuid('line_item_id').references(() => lineItems.id),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  clockedMinutes: integer('clocked_minutes').notNull().default(0),
  flaggedHours: numeric('flagged_hours', { precision: 8, scale: 2 }).notNull().default('0.00'),
  overrideReason: text('override_reason'),
  adjustedByUserId: uuid('adjusted_by_user_id').references(() => users.id),
  payPeriodId: uuid('pay_period_id'),
  isLockedForPayroll: boolean('is_locked_for_payroll').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// 10. Audit, Idempotency, Webhooks, Legacy Archive & Shop FSM Knowledge
// ============================================================================

export const auditLogs = pgTable('audit_logs', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  actorUserId: uuid('actor_user_id'),
  actorRole: text('actor_role'),
  entityType: text('entity_type').notNull(),
  entityId: uuid('entity_id').notNull(),
  action: text('action').notNull(),
  beforeJsonb: jsonb('before_jsonb'),
  afterJsonb: jsonb('after_jsonb'),
  ipAddress: text('ip_address'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const idempotencyKeys = pgTable('idempotency_keys', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  scope: text('scope').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  requestHash: text('request_hash').notNull(),
  responseStatus: integer('response_status'),
  responseJsonb: jsonb('response_jsonb'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const webhookEvents = pgTable('webhook_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  provider: text('provider').notNull(),
  providerEventId: text('provider_event_id').notNull(),
  eventType: text('event_type'),
  signatureVerified: boolean('signature_verified').notNull().default(false),
  errorMessage: text('error_message'),
  payloadJsonb: jsonb('payload_jsonb').notNull(),
  processedAt: timestamp('processed_at', { withTimezone: true }),
  status: text('status').notNull().default('RECEIVED'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const legacyRoArchive = pgTable('legacy_ro_archive', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  sourceSystem: text('source_system').notNull(),
  legacyRoNumber: text('legacy_ro_number').notNull(),
  vin: varchar('vin', { length: 17 }),
  customerName: text('customer_name'),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  rawJsonb: jsonb('raw_jsonb').notNull(),
  searchTsv: tsvector('search_tsv'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const shopFsmDocuments = pgTable('shop_fsm_documents', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  title: text('title').notNull(),
  make: text('make'),
  modelYearRange: text('model_year_range'),
  s3Key: text('s3_key').notNull(),
  pageCount: integer('page_count'),
  ocrStatus: text('ocr_status').notNull().default('PENDING'),
  uploadedByUserId: uuid('uploaded_by_user_id').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// 11. Scheduling & Advisor-Routed Customer Comms (V1.2)
// ============================================================================

export const appointments = pgTable('appointments', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  customerId: uuid('customer_id')
    .notNull()
    .references(() => customers.id),
  vehicleId: uuid('vehicle_id')
    .notNull()
    .references(() => vehicles.id),
  roId: uuid('ro_id').references(() => repairOrders.id),
  advisorUserId: uuid('advisor_user_id').references(() => users.id),
  techUserId: uuid('tech_user_id').references(() => users.id),
  bayLabel: text('bay_label'),
  scheduledStart: timestamp('scheduled_start', { withTimezone: true }).notNull(),
  scheduledEnd: timestamp('scheduled_end', { withTimezone: true }).notNull(),
  estimatedHours: numeric('estimated_hours', { precision: 8, scale: 2 }).notNull().default('1.00'),
  isWaiter: boolean('is_waiter').notNull().default(false),
  status: text('status').notNull().default('BOOKED'),
  source: text('source').notNull().default('COUNTER'),
  requestRef: text('request_ref'),
  promoCode: text('promo_code'),
  preferredTechUserId: uuid('preferred_tech_user_id').references(() => users.id),
  virtualDiagnosisJsonb: jsonb('virtual_diagnosis_jsonb'),
  safetyTriageLevel: text('safety_triage_level'),
  concernSummary: text('concern_summary'),
  notes: text('notes'),
  version: integer('version').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const customerMessages = pgTable('customer_messages', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  roId: uuid('ro_id').references(() => repairOrders.id),
  customerId: uuid('customer_id')
    .notNull()
    .references(() => customers.id),
  advisorUserId: uuid('advisor_user_id').references(() => users.id),
  direction: text('direction').notNull(),
  channel: text('channel').notNull().default('SMS'),
  body: text('body').notNull(),
  fromContact: text('from_contact'),
  toContact: text('to_contact'),
  providerMessageSid: text('provider_message_sid'),
  deliveryStatus: text('delivery_status').notNull().default('LOCAL'),
  deliveryError: text('delivery_error'),
  readAt: timestamp('read_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// 12. Vendor Catalog & Encrypted BYO Shop Integrations (V1.3)
// ============================================================================

export const vendorCatalogItems = pgTable('vendor_catalog_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  vendorId: uuid('vendor_id')
    .notNull()
    .references(() => vendors.id),
  sku: text('sku').notNull(),
  partNumber: text('part_number'),
  description: text('description').notNull(),
  brand: text('brand'),
  category: text('category'),
  unitCostCents: bigint('unit_cost_cents', { mode: 'bigint' }).notNull().default(0n),
  coreCents: bigint('core_cents', { mode: 'bigint' }).notNull().default(0n),
  listPriceCents: bigint('list_price_cents', { mode: 'bigint' }),
  packQty: integer('pack_qty').notNull().default(1),
  inStockQty: integer('in_stock_qty'),
  supplierBranchId: uuid('supplier_branch_id'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const shopIntegrations = pgTable('shop_integrations', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  provider: text('provider').notNull(),
  encryptedConfigJsonb: jsonb('encrypted_config_jsonb'),
  encryptionKeyId: text('encryption_key_id').notNull().default('v1'),
  maskedPreview: text('masked_preview'),
  accountLabel: text('account_label'),
  isActive: boolean('is_active').notNull().default(true),
  lastTestedAt: timestamp('last_tested_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// 13. Retention Follow-Ups & Verified Shop Backup Snapshots (V1.4)
// ============================================================================

export const retentionFollowups = pgTable('retention_followups', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  customerId: uuid('customer_id')
    .notNull()
    .references(() => customers.id),
  vehicleId: uuid('vehicle_id')
    .notNull()
    .references(() => vehicles.id),
  sourceRoId: uuid('source_ro_id').references(() => repairOrders.id),
  sourceJobId: uuid('source_job_id').references(() => jobs.id),
  kind: text('kind').notNull(),
  title: text('title').notNull(),
  reasonSummary: text('reason_summary'),
  dueDate: date('due_date').notNull(),
  estimatedCents: bigint('estimated_cents', { mode: 'bigint' }).notNull().default(0n),
  status: text('status').notNull().default('OPEN'),
  snoozedUntil: date('snoozed_until'),
  sentAt: timestamp('sent_at', { withTimezone: true }),
  sentChannel: text('sent_channel'),
  bookedAppointmentId: uuid('booked_appointment_id').references(() => appointments.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const shopBackupSnapshots = pgTable('shop_backup_snapshots', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  createdByUserId: uuid('created_by_user_id').references(() => users.id),
  label: text('label').notNull(),
  format: text('format').notNull().default('JSON_BUNDLE'),
  schemaVersion: text('schema_version').notNull(),
  recordCountsJsonb: jsonb('record_counts_jsonb').notNull().default({}),
  sha256Checksum: text('sha256_checksum').notNull(),
  byteSize: bigint('byte_size', { mode: 'bigint' }).notNull(),
  storagePath: text('storage_path').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// 14. DVI Measurements & OBD-II Diagnostic Trouble Codes (V1.5)
// ============================================================================

export const inspectionDtcs = pgTable('inspection_dtcs', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  inspectionId: uuid('inspection_id')
    .notNull()
    .references(() => inspections.id),
  roId: uuid('ro_id')
    .notNull()
    .references(() => repairOrders.id),
  vehicleId: uuid('vehicle_id')
    .notNull()
    .references(() => vehicles.id),
  code: text('code').notNull(),
  system: text('system').notNull(),
  severity: text('severity').notNull().default('WARNING'),
  status: text('status').notNull().default('ACTIVE'),
  description: text('description').notNull(),
  freezeFrameNote: text('freeze_frame_note'),
  scanToolSource: text('scan_tool_source'),
  linkedJobId: uuid('linked_job_id').references(() => jobs.id),
  lastScanSessionId: uuid('last_scan_session_id'),
  freezeFrameJsonb: jsonb('freeze_frame_jsonb').notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// 15. Parts Marketplace, Interchange, Reviews & Job Intel Playbooks (V1.7)
// ============================================================================

export const supplierBranches = pgTable('supplier_branches', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  vendorId: uuid('vendor_id')
    .notNull()
    .references(() => vendors.id),
  branchCode: text('branch_code').notNull(),
  branchName: text('branch_name').notNull(),
  address: text('address'),
  city: text('city'),
  stateCode: text('state_code'),
  postalCode: text('postal_code'),
  phone: text('phone'),
  latitude: doublePrecision('latitude'),
  longitude: doublePrecision('longitude'),
  deliveryRadiusMiles: integer('delivery_radius_miles').notNull().default(25),
  hotshotEtaMinutes: integer('hotshot_eta_minutes').notNull().default(45),
  cutoffTimeLocal: time('cutoff_time_local').notNull().default('16:30:00'),
  timezone: text('timezone').notNull().default('America/Los_Angeles'),
  supportsHotshot: boolean('supports_hotshot').notNull().default(true),
  supportsWillCall: boolean('supports_will_call').notNull().default(true),
  marketplaceCommissionBps: integer('marketplace_commission_bps').notNull().default(0),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const partInterchangeCodes = pgTable('part_interchange_codes', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  vendorCatalogItemId: uuid('vendor_catalog_item_id').references(() => vendorCatalogItems.id),
  oemPartNumber: text('oem_part_number').notNull(),
  oemPartNorm: text('oem_part_norm'),
  interchangeSku: text('interchange_sku').notNull(),
  interchangeSkuNorm: text('interchange_sku_norm'),
  brand: text('brand'),
  brandTier: text('brand_tier').notNull(),
  yearFrom: smallint('year_from'),
  yearTo: smallint('year_to'),
  makeNorm: text('make_norm'),
  modelNorm: text('model_norm'),
  engineSpec: text('engine_spec'),
  sourceType: text('source_type').notNull().default('SHOP_UPLOAD'),
  confidenceScore: smallint('confidence_score').notNull().default(80),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const supplierPartReviews = pgTable('supplier_part_reviews', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  vendorId: uuid('vendor_id')
    .notNull()
    .references(() => vendors.id),
  supplierBranchId: uuid('supplier_branch_id').references(() => supplierBranches.id),
  purchaseOrderId: uuid('purchase_order_id')
    .notNull()
    .references(() => purchaseOrders.id),
  reviewerUserId: uuid('reviewer_user_id')
    .notNull()
    .references(() => users.id),
  rating: smallint('rating').notNull(),
  fitmentOk: boolean('fitment_ok').notNull().default(true),
  deliveryOnTime: boolean('delivery_on_time').notNull().default(true),
  comebackFlag: boolean('comeback_flag').notNull().default(false),
  comment: text('comment'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const jobIntelPlaybooks = pgTable('job_intel_playbooks', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  make: text('make'),
  model: text('model'),
  yearFrom: smallint('year_from'),
  yearTo: smallint('year_to'),
  enginePattern: text('engine_pattern'),
  dtcCode: text('dtc_code'),
  jobKeyword: text('job_keyword').notNull(),
  title: text('title').notNull(),
  likelyCausesJsonb: jsonb('likely_causes_jsonb').notNull().default([]),
  preBidGotchas: text('pre_bid_gotchas').array().notNull().default([]),
  companionPartsJsonb: jsonb('companion_parts_jsonb').notNull().default([]),
  techStepsJsonb: jsonb('tech_steps_jsonb').notNull().default([]),
  typicalHours: numeric('typical_hours', { precision: 6, scale: 2 }),
  sourceType: text('source_type').notNull(),
  attributionText: text('attribution_text'),
  verifiedCount: integer('verified_count').notNull().default(0),
  lastVerifiedAt: timestamp('last_verified_at', { withTimezone: true }),
  lastVerifiedByUserId: uuid('last_verified_by_user_id').references(() => users.id),
  createdByUserId: uuid('created_by_user_id').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// 16. Objective Vehicle Mechanical Quick-Specs (V1.8)
// ============================================================================

export const vehicleServiceSpecs = pgTable('vehicle_service_specs', {
  id: uuid('id').primaryKey().defaultRandom(),
  yearFrom: integer('year_from'),
  yearTo: integer('year_to'),
  make: text('make').notNull(),
  model: text('model').notNull(),
  engine: text('engine'),
  oilViscosity: text('oil_viscosity'),
  oilCapacityQuarts: text('oil_capacity_quarts'),
  oilFilterPart: text('oil_filter_part'),
  drainPlugTorqueFtLb: integer('drain_plug_torque_ft_lb'),
  lugNutTorqueFtLb: integer('lug_nut_torque_ft_lb'),
  tirePsiFront: integer('tire_psi_front'),
  tirePsiRear: integer('tire_psi_rear'),
  coolantSpec: text('coolant_spec'),
  transmissionFluidSpec: text('transmission_fluid_spec'),
  brakeFluidSpec: text('brake_fluid_spec'),
  fuelType: text('fuel_type'),
  sparkPlugGapIn: text('spark_plug_gap_in'),
  batteryBciGroup: text('battery_bci_group'),
  notes: text('notes'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// 17. Customer Companion App: Mechanic Profiles & Verified Reviews (V1.9)
// ============================================================================

export const mechanicProfiles = pgTable('mechanic_profiles', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id),
  displayName: text('display_name').notNull(),
  title: text('title').notNull().default('Certified Automotive Technician'),
  bio: text('bio'),
  yearsExperience: smallint('years_experience').notNull().default(1),
  aseCertifications: jsonb('ase_certifications').notNull().default([]),
  specialties: jsonb('specialties').notNull().default([]),
  avatarColor: text('avatar_color').notNull().default('#1D4ED8'),
  isPublic: boolean('is_public').notNull().default(true),
  acceptingRequests: boolean('accepting_requests').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const customerReviews = pgTable('customer_reviews', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  roId: uuid('ro_id')
    .notNull()
    .references(() => repairOrders.id),
  techUserId: uuid('tech_user_id').references(() => users.id),
  overallRating: smallint('overall_rating').notNull(),
  communicationRating: smallint('communication_rating').notNull(),
  transparencyRating: smallint('transparency_rating').notNull(),
  workmanshipRating: smallint('workmanship_rating').notNull(),
  timelinessRating: smallint('timeliness_rating').notNull(),
  reviewerDisplayName: text('reviewer_display_name').notNull(),
  vehicleSummary: text('vehicle_summary').notNull(),
  serviceSummary: text('service_summary'),
  comment: text('comment'),
  shopResponseText: text('shop_response_text'),
  shopRespondedAt: timestamp('shop_responded_at', { withTimezone: true }),
  isVerifiedRo: boolean('is_verified_ro').notNull().default(true),
  isPublished: boolean('is_published').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// 18. Business Scheduler, Promotions, Lifecycle Rules & Campaigns (V1.10)
// ============================================================================

export const shopScheduleExceptions = pgTable('shop_schedule_exceptions', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  exceptionDate: date('exception_date').notNull(),
  exceptionType: text('exception_type').notNull(),
  openTime: time('open_time'),
  closeTime: time('close_time'),
  label: text('label').notNull(),
  notes: text('notes'),
  createdByUserId: uuid('created_by_user_id').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const employeeWeeklySchedules = pgTable('employee_weekly_schedules', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id),
  dayOfWeek: smallint('day_of_week').notNull(),
  isWorking: boolean('is_working').notNull().default(true),
  shiftStartLocal: time('shift_start_local').notNull().default('08:00:00'),
  shiftEndLocal: time('shift_end_local').notNull().default('17:00:00'),
  lunchStartLocal: time('lunch_start_local'),
  lunchEndLocal: time('lunch_end_local'),
  primaryBayLabel: text('primary_bay_label'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const employeeTimeOff = pgTable('employee_time_off', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id),
  startDate: date('start_date').notNull(),
  endDate: date('end_date').notNull(),
  timeOffType: text('time_off_type').notNull().default('VACATION'),
  status: text('status').notNull().default('PENDING'),
  reason: text('reason'),
  reviewedByUserId: uuid('reviewed_by_user_id').references(() => users.id),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  reviewNote: text('review_note'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const promoCoupons = pgTable('promo_coupons', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  code: text('code').notNull(),
  title: text('title').notNull(),
  description: text('description'),
  discountType: text('discount_type').notNull(),
  discountValue: bigint('discount_value', { mode: 'bigint' }).notNull(),
  minRoSubtotalCents: bigint('min_ro_subtotal_cents', { mode: 'bigint' }).notNull().default(0n),
  maxDiscountCents: bigint('max_discount_cents', { mode: 'bigint' }),
  appliesToScope: text('applies_to_scope').notNull().default('ALL'),
  startsAt: timestamp('starts_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  maxRedemptions: integer('max_redemptions'),
  redemptionCount: integer('redemption_count').notNull().default(0),
  showOnStorefront: boolean('show_on_storefront').notNull().default(false),
  isActive: boolean('is_active').notNull().default(true),
  createdByUserId: uuid('created_by_user_id').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const automationRules = pgTable('automation_rules', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  ruleType: text('rule_type').notNull(),
  name: text('name').notNull(),
  channel: text('channel').notNull().default('SMS'),
  isEnabled: boolean('is_enabled').notNull().default(false),
  delayHours: integer('delay_hours').notNull().default(0),
  delayDays: integer('delay_days').notNull().default(0),
  cadenceDays: integer('cadence_days').notNull().default(90),
  cadenceMiles: integer('cadence_miles'),
  messageTemplate: text('message_template').notNull(),
  promoCouponId: uuid('promo_coupon_id').references(() => promoCoupons.id),
  lastRunAt: timestamp('last_run_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const campaigns = pgTable('campaigns', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  name: text('name').notNull(),
  channel: text('channel').notNull().default('SMS'),
  segmentType: text('segment_type').notNull(),
  segmentFilterJsonb: jsonb('segment_filter_jsonb').notNull().default({}),
  subjectLine: text('subject_line'),
  messageBody: text('message_body').notNull(),
  promoCouponId: uuid('promo_coupon_id').references(() => promoCoupons.id),
  status: text('status').notNull().default('DRAFT'),
  scheduledFor: timestamp('scheduled_for', { withTimezone: true }),
  sentAt: timestamp('sent_at', { withTimezone: true }),
  recipientsTargeted: integer('recipients_targeted').notNull().default(0),
  sentCount: integer('sent_count').notNull().default(0),
  failedCount: integer('failed_count').notNull().default(0),
  suppressedCount: integer('suppressed_count').notNull().default(0),
  createdByUserId: uuid('created_by_user_id').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const campaignDeliveries = pgTable('campaign_deliveries', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  campaignId: uuid('campaign_id').references(() => campaigns.id),
  automationRuleId: uuid('automation_rule_id').references(() => automationRules.id),
  customerId: uuid('customer_id')
    .notNull()
    .references(() => customers.id),
  vehicleId: uuid('vehicle_id').references(() => vehicles.id),
  appointmentId: uuid('appointment_id').references(() => appointments.id),
  roId: uuid('ro_id').references(() => repairOrders.id),
  messageClass: text('message_class').notNull(),
  channel: text('channel').notNull(),
  status: text('status').notNull(),
  dedupKey: text('dedup_key').notNull(),
  renderedBody: text('rendered_body').notNull(),
  providerMessageId: text('provider_message_id'),
  smsShareUri: text('sms_share_uri'),
  errorMessage: text('error_message'),
  sentAt: timestamp('sent_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// 19. Automotive Data Hub, NHTSA Catalogs & Wholesaler Punchout (V1.12)
// ============================================================================

export const vehicleMaintenanceSchedules = pgTable('vehicle_maintenance_schedules', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id').references(() => shops.id),
  yearFrom: integer('year_from'),
  yearTo: integer('year_to'),
  make: text('make').notNull(),
  model: text('model').notNull(),
  engine: text('engine'),
  fuelType: text('fuel_type'),
  serviceCode: text('service_code').notNull(),
  title: text('title').notNull(),
  category: text('category').notNull().default('MAINTENANCE'),
  intervalMiles: integer('interval_miles'),
  intervalMonths: integer('interval_months'),
  isSevereDuty: boolean('is_severe_duty').notNull().default(false),
  notes: text('notes'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const nhtsaTsbRecords = pgTable('nhtsa_tsb_records', {
  id: uuid('id').primaryKey().defaultRandom(),
  tsbId: text('tsb_id').notNull(),
  nhtsaId: text('nhtsa_id'),
  documentId: text('document_id'),
  make: text('make').notNull(),
  model: text('model').notNull(),
  modelYear: integer('model_year'),
  component: text('component'),
  summary: text('summary').notNull(),
  issueDate: text('issue_date'),
  mfrCommType: text('mfr_comm_type'),
  sourceUrl: text('source_url'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const nhtsaRecallRecords = pgTable('nhtsa_recall_records', {
  id: uuid('id').primaryKey().defaultRandom(),
  make: text('make').notNull(),
  model: text('model').notNull(),
  modelYear: integer('model_year').notNull(),
  campaignNumber: text('campaign_number').notNull(),
  component: text('component').notNull(),
  summary: text('summary').notNull(),
  consequence: text('consequence'),
  remedy: text('remedy'),
  reportReceivedDate: text('report_received_date'),
  parkIt: boolean('park_it').notNull().default(false),
  parkOutside: boolean('park_outside').notNull().default(false),
  fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const nhtsaSyncRuns = pgTable('nhtsa_sync_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id').references(() => shops.id),
  triggeredByUserId: uuid('triggered_by_user_id').references(() => users.id),
  feedUrl: text('feed_url').notNull(),
  status: text('status').notNull().default('RUNNING'),
  totalLinesRead: integer('total_lines_read').notNull().default(0),
  parsedCount: integer('parsed_count').notNull().default(0),
  upsertedCount: integer('upserted_count').notNull().default(0),
  skippedMalformedCount: integer('skipped_malformed_count').notNull().default(0),
  errorMessage: text('error_message'),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
});

export const wholesalerPunchoutSessions = pgTable('wholesaler_punchout_sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  roId: uuid('ro_id').references(() => repairOrders.id),
  jobId: uuid('job_id').references(() => jobs.id),
  provider: text('provider').notNull(),
  mode: text('mode').notNull().default('LIVE'),
  status: text('status').notNull().default('OPEN'),
  sessionToken: text('session_token').notNull(),
  launchUrl: text('launch_url'),
  callbackUrl: text('callback_url'),
  vin: varchar('vin', { length: 17 }),
  year: integer('year'),
  make: text('make'),
  model: text('model'),
  cartItemsJsonb: jsonb('cart_items_jsonb').notNull().default([]),
  importedPoId: uuid('imported_po_id').references(() => purchaseOrders.id),
  idempotencyKey: text('idempotency_key'),
  createdByUserId: uuid('created_by_user_id').references(() => users.id),
  importedAt: timestamp('imported_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// 20. Stockroom Movements, Tire/DOT, QBO Two-Way Sync & NHTSA Schedules (V1.13)
// ============================================================================

export const inventoryMovements = pgTable('inventory_movements', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  inventoryItemId: uuid('inventory_item_id')
    .notNull()
    .references(() => inventoryItems.id),
  roId: uuid('ro_id').references(() => repairOrders.id),
  roLineItemId: uuid('ro_line_item_id').references(() => lineItems.id),
  poId: uuid('po_id').references(() => purchaseOrders.id),
  movementType: text('movement_type').notNull(),
  qtyDelta: numeric('qty_delta', { precision: 10, scale: 4 }).notNull(),
  qtyAfter: numeric('qty_after', { precision: 10, scale: 4 }).notNull(),
  reservedAfter: numeric('reserved_after', { precision: 10, scale: 4 }).notNull().default('0.0000'),
  unitCostCents: bigint('unit_cost_cents', { mode: 'bigint' }).notNull().default(0n),
  valueDeltaCents: bigint('value_delta_cents', { mode: 'bigint' }).notNull().default(0n),
  binLocation: text('bin_location'),
  reason: text('reason'),
  createdByUserId: uuid('created_by_user_id').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const tireDotRegistrations = pgTable('tire_dot_registrations', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  vehicleId: uuid('vehicle_id')
    .notNull()
    .references(() => vehicles.id),
  roId: uuid('ro_id').references(() => repairOrders.id),
  inventoryItemId: uuid('inventory_item_id').references(() => inventoryItems.id),
  position: text('position').notNull(),
  dotTin: text('dot_tin').notNull(),
  plantCode: text('plant_code').notNull(),
  dateCodeWwyy: varchar('date_code_wwyy', { length: 4 }).notNull(),
  manufacturedWeek: smallint('manufactured_week').notNull(),
  manufacturedYear: smallint('manufactured_year').notNull(),
  tireBrand: text('tire_brand'),
  tireModel: text('tire_model'),
  tireSize: text('tire_size'),
  treadDepth32nds: numeric('tread_depth_32nds', { precision: 4, scale: 1 }),
  mountedOdometer: integer('mounted_odometer'),
  roadHazardEnrolled: boolean('road_hazard_enrolled').notNull().default(false),
  roadHazardExpiresAt: timestamp('road_hazard_expires_at', { withTimezone: true }),
  roadHazardMaxMiles: integer('road_hazard_max_miles'),
  tpmsSensorId: text('tpms_sensor_id'),
  tpmsRelearnMode: text('tpms_relearn_mode').notNull().default('OBD_TOOL'),
  tpmsResetNotes: text('tpms_reset_notes'),
  registrationStatus: text('registration_status').notNull().default('REGISTERED'),
  createdByUserId: uuid('created_by_user_id').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const accountingSyncRecords = pgTable('accounting_sync_records', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  provider: text('provider').notNull().default('quickbooks'),
  entityType: text('entity_type').notNull(),
  localEntityId: uuid('local_entity_id').notNull(),
  externalId: text('external_id'),
  syncToken: text('sync_token'),
  mode: text('mode').notNull().default('LIVE'),
  status: text('status').notNull().default('PENDING'),
  payloadSha256: text('payload_sha256').notNull(),
  lastError: text('last_error'),
  syncedAt: timestamp('synced_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const nhtsaSyncSchedules = pgTable('nhtsa_sync_schedules', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id').references(() => shops.id),
  feedUrl: text('feed_url').notNull(),
  intervalMinutes: integer('interval_minutes').notNull().default(1440),
  isEnabled: boolean('is_enabled').notNull().default(true),
  lastRunAt: timestamp('last_run_at', { withTimezone: true }),
  nextRunAt: timestamp('next_run_at', { withTimezone: true }).notNull().defaultNow(),
  lastSyncRunId: uuid('last_sync_run_id').references(() => nhtsaSyncRuns.id),
  lastStatus: text('last_status'),
  lastError: text('last_error'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// 21. V1.14 Repair Information Engine (Wiring, SOPs, Torque, DTC Trees, Fixes)
// ============================================================================

export const repairWiringDiagrams = pgTable('repair_wiring_diagrams', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id').references(() => shops.id),
  title: text('title').notNull(),
  systemCategory: text('system_category').notNull(),
  make: text('make'),
  model: text('model'),
  yearFrom: integer('year_from'),
  yearTo: integer('year_to'),
  engine: text('engine'),
  diagramFormat: text('diagram_format').notNull().default('SVG'),
  svgContent: text('svg_content'),
  fsmDocumentId: uuid('fsm_document_id').references(() => shopFsmDocuments.id),
  fsmPageNumber: integer('fsm_page_number'),
  pinoutsJsonb: jsonb('pinouts_jsonb').notNull().default([]),
  wireLegendJsonb: jsonb('wire_legend_jsonb').notNull().default([]),
  sourceType: text('source_type').notNull().default('SHOP_AUTHORED'),
  isActive: boolean('is_active').notNull().default(true),
  createdByUserId: uuid('created_by_user_id').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const repairProcedures = pgTable('repair_procedures', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id').references(() => shops.id),
  title: text('title').notNull(),
  systemCategory: text('system_category').notNull(),
  make: text('make'),
  model: text('model'),
  yearFrom: integer('year_from'),
  yearTo: integer('year_to'),
  engine: text('engine'),
  estimatedHours: numeric('estimated_hours', { precision: 5, scale: 2 }).notNull().default('1.00'),
  specialToolsJsonb: jsonb('special_tools_jsonb').notNull().default([]),
  torqueSpecsJsonb: jsonb('torque_specs_jsonb').notNull().default([]),
  cautionsJsonb: jsonb('cautions_jsonb').notNull().default([]),
  stepsJsonb: jsonb('steps_jsonb').notNull().default([]),
  sourceType: text('source_type').notNull().default('SHOP_AUTHORED'),
  sourceFsmDocumentId: uuid('source_fsm_document_id').references(() => shopFsmDocuments.id),
  isActive: boolean('is_active').notNull().default(true),
  createdByUserId: uuid('created_by_user_id').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const roProcedureProgress = pgTable('ro_procedure_progress', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  roId: uuid('ro_id')
    .notNull()
    .references(() => repairOrders.id),
  procedureId: uuid('procedure_id')
    .notNull()
    .references(() => repairProcedures.id),
  jobId: uuid('job_id').references(() => jobs.id),
  completedStepsJsonb: jsonb('completed_steps_jsonb').notNull().default([]),
  recordedTorquesJsonb: jsonb('recorded_torques_jsonb').notNull().default([]),
  notes: text('notes'),
  updatedByUserId: uuid('updated_by_user_id').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const dtcDiagnosticTrees = pgTable('dtc_diagnostic_trees', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id').references(() => shops.id),
  dtcCode: text('dtc_code').notNull(),
  make: text('make'),
  model: text('model'),
  yearFrom: integer('year_from'),
  yearTo: integer('year_to'),
  title: text('title').notNull(),
  systemCategory: text('system_category').notNull(),
  summary: text('summary').notNull(),
  symptomsJsonb: jsonb('symptoms_jsonb').notNull().default([]),
  branchesJsonb: jsonb('branches_jsonb').notNull().default([]),
  sourceType: text('source_type').notNull().default('BUILT_IN'),
  isActive: boolean('is_active').notNull().default(true),
  createdByUserId: uuid('created_by_user_id').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const confirmedFixes = pgTable('confirmed_fixes', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  dtcCode: text('dtc_code').notNull(),
  make: text('make').notNull(),
  model: text('model').notNull(),
  yearFrom: integer('year_from'),
  yearTo: integer('year_to'),
  engine: text('engine'),
  symptom: text('symptom').notNull(),
  fixTitle: text('fix_title').notNull(),
  verifiedPartsJsonb: jsonb('verified_parts_jsonb').notNull().default([]),
  medianLaborHours: numeric('median_labor_hours', { precision: 5, scale: 2 }).notNull().default('1.00'),
  successCount: integer('success_count').notNull().default(1),
  sourceRoId: uuid('source_ro_id').references(() => repairOrders.id),
  isAutoHarvested: boolean('is_auto_harvested').notNull().default(false),
  lastConfirmedAt: timestamp('last_confirmed_at', { withTimezone: true }).notNull().defaultNow(),
  createdByUserId: uuid('created_by_user_id').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// 22. V1.15 QuickBooks Online OAuth 2.0 States & COA Auto-Sync Settings
// ============================================================================

export const qboOauthStates = pgTable('qbo_oauth_states', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id),
  stateHash: text('state_hash').notNull(),
  environment: text('environment').notNull().default('production'),
  redirectUri: text('redirect_uri').notNull(),
  returnTo: text('return_to').notNull().default('/counter/settings'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const qboSyncSettings = pgTable('qbo_sync_settings', {
  shopId: uuid('shop_id')
    .primaryKey()
    .references(() => shops.id),
  autoSyncOnFinalize: boolean('auto_sync_on_finalize').notNull().default(false),
  dailyAutoSyncEnabled: boolean('daily_auto_sync_enabled').notNull().default(false),
  dailySyncHourLocal: smallint('daily_sync_hour_local').notNull().default(22),
  coaMappingJsonb: jsonb('coa_mapping_jsonb').notNull().default({}),
  cachedAccountsJsonb: jsonb('cached_accounts_jsonb').notNull().default([]),
  accountsFetchedAt: timestamp('accounts_fetched_at', { withTimezone: true }),
  lastAutoSyncAt: timestamp('last_auto_sync_at', { withTimezone: true }),
  lastAutoSyncStatus: text('last_auto_sync_status'),
  lastAutoSyncError: text('last_auto_sync_error'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// 23. V1.16 Per-Shop Onboarding Wizard State
// ============================================================================

export const shopOnboardingState = pgTable('shop_onboarding_state', {
  shopId: uuid('shop_id')
    .primaryKey()
    .references(() => shops.id, { onDelete: 'cascade' }),
  currentStep: text('current_step').notNull().default('shop_profile'),
  completedStepsJsonb: jsonb('completed_steps_jsonb').notNull().default([]),
  skippedStepsJsonb: jsonb('skipped_steps_jsonb').notNull().default([]),
  dismissedAt: timestamp('dismissed_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  starterPacksAppliedAt: timestamp('starter_packs_applied_at', { withTimezone: true }),
  metadataJsonb: jsonb('metadata_jsonb').notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// 24. V1.17 Per-User + Per-Role Onboarding State
// ============================================================================

export const userRoleOnboarding = pgTable(
  'user_role_onboarding',
  {
    shopId: uuid('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    roleCode: text('role_code').notNull(),
    currentStep: text('current_step').notNull(),
    completedStepsJsonb: jsonb('completed_steps_jsonb').notNull().default([]),
    skippedStepsJsonb: jsonb('skipped_steps_jsonb').notNull().default([]),
    preferencesJsonb: jsonb('preferences_jsonb').notNull().default({}),
    dismissedAt: timestamp('dismissed_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.shopId, table.userId, table.roleCode] }),
  ],
);

// ============================================================================
// 25. V1.18 Weekly Payroll Engine, Pay Plans & Period Lines
// ============================================================================

export const shopPayrollSettings = pgTable('shop_payroll_settings', {
  shopId: uuid('shop_id')
    .primaryKey()
    .references(() => shops.id, { onDelete: 'cascade' }),
  cadence: text('cadence').notNull().default('WEEKLY'),
  weekStartDay: smallint('week_start_day').notNull().default(1),
  biweeklyAnchorDate: date('biweekly_anchor_date'),
  overtimeThresholdMinutes: integer('overtime_threshold_minutes').notNull().default(2400),
  overtimeMultiplierBps: integer('overtime_multiplier_bps').notNull().default(15000),
  ca2262Enabled: boolean('ca_226_2_enabled').notNull().default(true),
  minimumWageCents: bigint('minimum_wage_cents', { mode: 'bigint' }).notNull().default(1650n),
  flagAttributionMode: text('flag_attribution_mode').notNull().default('FLAG_ON_COMPLETE'),
  defaultExportProvider: text('default_export_provider').notNull().default('GUSTO'),
  adpCompanyCode: text('adp_company_code'),
  adpBatchId: text('adp_batch_id'),
  paydayDayOfWeek: smallint('payday_day_of_week').notNull().default(5),
  ptoSickAnnualMinutes: integer('pto_sick_annual_minutes').notNull().default(2400),
  ptoVacationAccrualMode: text('pto_vacation_accrual_mode').notNull().default('MILESTONE_ANNUAL'),
  ptoVacationTiersJsonb: jsonb('pto_vacation_tiers_jsonb')
    .notNull()
    .default([
      { minMonths: 0, maxMonths: 23, annualHours: 40 },
      { minMonths: 24, maxMonths: 59, annualHours: 80 },
      { minMonths: 60, maxMonths: null, annualHours: 120 },
    ]),
  ptoRequireApprovalForAdp: boolean('pto_require_approval_for_adp').notNull().default(true),
  adpRegularCode: text('adp_regular_code').notNull().default('REG'),
  adpOvertimeCode: text('adp_overtime_code').notNull().default('OT'),
  adpSickCode: text('adp_sick_code').notNull().default('SICK'),
  adpVacationCode: text('adp_vacation_code').notNull().default('VAC'),
  adpPtoOtherCode: text('adp_pto_other_code').notNull().default('PTO'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const employeePayPlans = pgTable('employee_pay_plans', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id, { onDelete: 'cascade' }),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  payPlanType: text('pay_plan_type').notNull(),
  hourlyRateCents: bigint('hourly_rate_cents', { mode: 'bigint' }).notNull().default(0n),
  flatRateCents: bigint('flat_rate_cents', { mode: 'bigint' }).notNull().default(0n),
  nonProductiveRateCents: bigint('non_productive_rate_cents', { mode: 'bigint' })
    .notNull()
    .default(0n),
  guaranteeHoursHundredths: integer('guarantee_hours_hundredths').notNull().default(0),
  guaranteeFloorCents: bigint('guarantee_floor_cents', { mode: 'bigint' }).notNull().default(0n),
  periodSalaryCents: bigint('period_salary_cents', { mode: 'bigint' }).notNull().default(0n),
  efficiencyTiersJsonb: jsonb('efficiency_tiers_jsonb').notNull().default([]),
  commissionBasis: text('commission_basis'),
  commissionScope: text('commission_scope').notNull().default('ADVISOR_OWN_ROS'),
  commissionRateBps: integer('commission_rate_bps').notNull().default(0),
  commissionTiersJsonb: jsonb('commission_tiers_jsonb').notNull().default([]),
  minGpGateBps: integer('min_gp_gate_bps').notNull().default(0),
  periodDrawCents: bigint('period_draw_cents', { mode: 'bigint' }).notNull().default(0n),
  payrollExternalId: text('payroll_external_id'),
  effectiveFrom: date('effective_from').notNull().defaultNow(),
  isActive: boolean('is_active').notNull().default(true),
  notes: text('notes'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const payrollPeriods = pgTable('payroll_periods', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id, { onDelete: 'cascade' }),
  cadence: text('cadence').notNull(),
  periodStart: date('period_start').notNull(),
  periodEnd: date('period_end').notNull(),
  periodStartAt: timestamp('period_start_at', { withTimezone: true }).notNull(),
  periodEndAt: timestamp('period_end_at', { withTimezone: true }).notNull(),
  status: text('status').notNull().default('DRAFT'),
  employeeCount: integer('employee_count').notNull().default(0),
  totalFlaggedHours: numeric('total_flagged_hours', { precision: 10, scale: 2 })
    .notNull()
    .default('0.00'),
  totalClockedMinutes: integer('total_clocked_minutes').notNull().default(0),
  totalGrossCents: bigint('total_gross_cents', { mode: 'bigint' }).notNull().default(0n),
  payrollDisclaimer: text('payroll_disclaimer').notNull(),
  approvedByUserId: uuid('approved_by_user_id').references(() => users.id, {
    onDelete: 'restrict',
  }),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  lockedByUserId: uuid('locked_by_user_id').references(() => users.id, {
    onDelete: 'restrict',
  }),
  lockedAt: timestamp('locked_at', { withTimezone: true }),
  voidedByUserId: uuid('voided_by_user_id').references(() => users.id, {
    onDelete: 'restrict',
  }),
  voidedAt: timestamp('voided_at', { withTimezone: true }),
  voidReason: text('void_reason'),
  lastExportedAt: timestamp('last_exported_at', { withTimezone: true }),
  lastExportProvider: text('last_export_provider'),
  createdByUserId: uuid('created_by_user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'restrict' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const payrollPeriodLines = pgTable('payroll_period_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id, { onDelete: 'cascade' }),
  payrollPeriodId: uuid('payroll_period_id')
    .notNull()
    .references(() => payrollPeriods.id, { onDelete: 'cascade' }),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'restrict' }),
  status: text('status').notNull().default('DRAFT'),
  employeeName: text('employee_name').notNull(),
  employeeEmail: text('employee_email').notNull(),
  roleCode: text('role_code').notNull(),
  payrollExternalId: text('payroll_external_id'),
  payPlanType: text('pay_plan_type').notNull(),
  planSnapshotJsonb: jsonb('plan_snapshot_jsonb').notNull().default({}),
  billedHours: numeric('billed_hours', { precision: 10, scale: 2 }).notNull().default('0.00'),
  flaggedHours: numeric('flagged_hours', { precision: 10, scale: 2 }).notNull().default('0.00'),
  productiveMinutes: integer('productive_minutes').notNull().default(0),
  nonProductiveMinutes: integer('non_productive_minutes').notNull().default(0),
  restBreakMinutes: integer('rest_break_minutes').notNull().default(0),
  unpaidMealMinutes: integer('unpaid_meal_minutes').notNull().default(0),
  regularMinutes: integer('regular_minutes').notNull().default(0),
  overtimeMinutes: integer('overtime_minutes').notNull().default(0),
  efficiencyBps: integer('efficiency_bps').notNull().default(0),
  pieceEarningsCents: bigint('piece_earnings_cents', { mode: 'bigint' }).notNull().default(0n),
  hourlyEarningsCents: bigint('hourly_earnings_cents', { mode: 'bigint' }).notNull().default(0n),
  overtimeEarningsCents: bigint('overtime_earnings_cents', { mode: 'bigint' }).notNull().default(0n),
  guaranteeTopupCents: bigint('guarantee_topup_cents', { mode: 'bigint' }).notNull().default(0n),
  efficiencyBonusCents: bigint('efficiency_bonus_cents', { mode: 'bigint' }).notNull().default(0n),
  salaryCents: bigint('salary_cents', { mode: 'bigint' }).notNull().default(0n),
  commissionBasisCents: bigint('commission_basis_cents', { mode: 'bigint' }).notNull().default(0n),
  realizedGpBps: integer('realized_gp_bps').notNull().default(0),
  commissionCents: bigint('commission_cents', { mode: 'bigint' }).notNull().default(0n),
  drawTopupCents: bigint('draw_topup_cents', { mode: 'bigint' }).notNull().default(0n),
  nonProductivePayCents: bigint('non_productive_pay_cents', { mode: 'bigint' })
    .notNull()
    .default(0n),
  restBreakPayCents: bigint('rest_break_pay_cents', { mode: 'bigint' }).notNull().default(0n),
  adjustmentCents: bigint('adjustment_cents', { mode: 'bigint' }).notNull().default(0n),
  adjustmentHours: numeric('adjustment_hours', { precision: 8, scale: 2 })
    .notNull()
    .default('0.00'),
  adjustmentReason: text('adjustment_reason'),
  adjustedByUserId: uuid('adjusted_by_user_id').references(() => users.id, {
    onDelete: 'restrict',
  }),
  adjustedAt: timestamp('adjusted_at', { withTimezone: true }),
  sickMinutesUsed: integer('sick_minutes_used').notNull().default(0),
  vacationMinutesUsed: integer('vacation_minutes_used').notNull().default(0),
  sickPayCents: bigint('sick_pay_cents', { mode: 'bigint' }).notNull().default(0n),
  vacationPayCents: bigint('vacation_pay_cents', { mode: 'bigint' }).notNull().default(0n),
  grossPayCents: bigint('gross_pay_cents', { mode: 'bigint' }).notNull().default(0n),
  jobBreakdownJsonb: jsonb('job_breakdown_jsonb').notNull().default([]),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// 26. V1.19 Live OBD-II Scan Sessions & Tenant Plate-to-VIN Cache
// ============================================================================

export const obdScanSessions = pgTable('obd_scan_sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id, { onDelete: 'cascade' }),
  roId: uuid('ro_id')
    .notNull()
    .references(() => repairOrders.id, { onDelete: 'cascade' }),
  inspectionId: uuid('inspection_id')
    .notNull()
    .references(() => inspections.id, { onDelete: 'cascade' }),
  vehicleId: uuid('vehicle_id')
    .notNull()
    .references(() => vehicles.id, { onDelete: 'cascade' }),
  scannedByUserId: uuid('scanned_by_user_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  scanPhase: text('scan_phase').notNull(),
  transportType: text('transport_type').notNull(),
  adapterName: text('adapter_name'),
  protocolName: text('protocol_name'),
  ecuVin: varchar('ecu_vin', { length: 17 }),
  vinMatchStatus: text('vin_match_status').notNull().default('NOT_AVAILABLE'),
  batteryVoltageMv: integer('battery_voltage_mv'),
  odometerKm: integer('odometer_km'),
  milOn: boolean('mil_on').notNull().default(false),
  confirmedDtcCount: integer('confirmed_dtc_count').notNull().default(0),
  readinessJsonb: jsonb('readiness_jsonb').notNull().default({}),
  freezeFrameJsonb: jsonb('freeze_frame_jsonb').notNull().default({}),
  dtcsJsonb: jsonb('dtcs_jsonb').notNull().default([]),
  rawSummaryText: text('raw_summary_text'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const plateLookupCache = pgTable('plate_lookup_cache', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id, { onDelete: 'cascade' }),
  stateCode: text('state_code').notNull(),
  plateNormalized: text('plate_normalized').notNull(),
  provider: text('provider').notNull(),
  vin: varchar('vin', { length: 17 }).notNull(),
  vinCheckDigitValid: boolean('vin_check_digit_valid').notNull().default(false),
  year: integer('year'),
  make: text('make'),
  model: text('model'),
  trim: text('trim'),
  engine: text('engine'),
  transmission: text('transmission'),
  drivetrain: text('drivetrain'),
  commercialPayloadJsonb: jsonb('commercial_payload_jsonb').notNull().default({}),
  nhtsaDecodeJsonb: jsonb('nhtsa_decode_jsonb'),
  safetyAlertsJsonb: jsonb('safety_alerts_jsonb'),
  hitCount: integer('hit_count').notNull().default(1),
  fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// 27. V1.20 Commercial Fleet Portal, PM Schedules & Consolidated Billing
// ============================================================================

export const fleetAccountPolicies = pgTable('fleet_account_policies', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id, { onDelete: 'cascade' }),
  customerId: uuid('customer_id')
    .notNull()
    .references(() => customers.id, { onDelete: 'cascade' }),
  poRequired: boolean('po_required').notNull().default(true),
  poRegexPattern: text('po_regex_pattern'),
  autoApproveCapCents: bigint('auto_approve_cap_cents', { mode: 'bigint' }),
  requireDotTracking: boolean('require_dot_tracking').notNull().default(false),
  pmDueSoonMiles: integer('pm_due_soon_miles').notNull().default(500),
  pmDueSoonDays: integer('pm_due_soon_days').notNull().default(14),
  dotExpiringWindowDays: integer('dot_expiring_window_days').notNull().default(30),
  fleetManagerName: text('fleet_manager_name'),
  fleetManagerPhone: text('fleet_manager_phone'),
  fleetManagerEmail: text('fleet_manager_email'),
  billingCycleDay: integer('billing_cycle_day').notNull().default(1),
  notes: text('notes'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const fleetVehiclePmRules = pgTable('fleet_vehicle_pm_rules', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id, { onDelete: 'cascade' }),
  customerId: uuid('customer_id')
    .notNull()
    .references(() => customers.id, { onDelete: 'cascade' }),
  vehicleId: uuid('vehicle_id')
    .notNull()
    .references(() => vehicles.id, { onDelete: 'cascade' }),
  pmTier: text('pm_tier').notNull(),
  title: text('title').notNull(),
  cannedJobId: uuid('canned_job_id').references(() => cannedJobs.id, {
    onDelete: 'set null',
  }),
  intervalMiles: integer('interval_miles'),
  intervalDays: integer('interval_days'),
  lastServiceOdometer: integer('last_service_odometer'),
  lastServiceDate: date('last_service_date'),
  nextDueMileage: integer('next_due_mileage'),
  nextDueDate: date('next_due_date'),
  dotInspectionTracked: boolean('dot_inspection_tracked').notNull().default(false),
  dotLastInspectedDate: date('dot_last_inspected_date'),
  dotAnnualDueDate: date('dot_annual_due_date'),
  dotInspectorName: text('dot_inspector_name'),
  dotDecalNumber: text('dot_decal_number'),
  lastServiceRoId: uuid('last_service_ro_id').references(() => repairOrders.id, {
    onDelete: 'set null',
  }),
  isActive: boolean('is_active').notNull().default(true),
  notes: text('notes'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const fleetPortalTokens = pgTable('fleet_portal_tokens', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id, { onDelete: 'cascade' }),
  customerId: uuid('customer_id')
    .notNull()
    .references(() => customers.id, { onDelete: 'cascade' }),
  tokenHash: bytea('token_hash').notNull(),
  label: text('label').notNull().default('Fleet Manager Portal'),
  recipientName: text('recipient_name'),
  recipientEmail: text('recipient_email'),
  canApproveEstimates: boolean('can_approve_estimates').notNull().default(true),
  canViewStatements: boolean('can_view_statements').notNull().default(true),
  canViewDotCompliance: boolean('can_view_dot_compliance').notNull().default(true),
  createdByUserId: uuid('created_by_user_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  revokedByUserId: uuid('revoked_by_user_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  lastViewedAt: timestamp('last_viewed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const fleetPoAuthorizations = pgTable('fleet_po_authorizations', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id, { onDelete: 'cascade' }),
  customerId: uuid('customer_id')
    .notNull()
    .references(() => customers.id, { onDelete: 'restrict' }),
  roId: uuid('ro_id')
    .notNull()
    .references(() => repairOrders.id, { onDelete: 'restrict' }),
  roRevisionId: uuid('ro_revision_id')
    .notNull()
    .references(() => roRevisions.id, { onDelete: 'restrict' }),
  authorizationEventId: uuid('authorization_event_id').references(() => authorizationEvents.id, {
    onDelete: 'restrict',
  }),
  fleetPortalTokenId: uuid('fleet_portal_token_id').references(() => fleetPortalTokens.id, {
    onDelete: 'set null',
  }),
  fleetPoNumber: text('fleet_po_number'),
  authorizerName: text('authorizer_name').notNull(),
  authorizerContact: text('authorizer_contact').notNull(),
  authorizedTotalCents: bigint('authorized_total_cents', { mode: 'bigint' }).notNull(),
  policyCapCents: bigint('policy_cap_cents', { mode: 'bigint' }),
  exceededAutoApproveCap: boolean('exceeded_auto_approve_cap').notNull().default(false),
  creditLimitOverride: boolean('credit_limit_override').notNull().default(false),
  decision: text('decision').notNull().default('APPROVED'),
  notes: text('notes'),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  authorizedAt: timestamp('authorized_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// 28. V1.21 Warranty Split Billing, Parts Core & RMA Returns, and Sublet Work Orders
// ============================================================================

export const partsCoreReturns = pgTable('parts_core_returns', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id, { onDelete: 'cascade' }),
  roId: uuid('ro_id').references(() => repairOrders.id, { onDelete: 'set null' }),
  roLineItemId: uuid('ro_line_item_id').references(() => lineItems.id, { onDelete: 'set null' }),
  poId: uuid('po_id').references(() => purchaseOrders.id, { onDelete: 'set null' }),
  poLineId: uuid('po_line_id').references(() => poLines.id, { onDelete: 'set null' }),
  vendorId: uuid('vendor_id').references(() => vendors.id, { onDelete: 'set null' }),
  partSku: text('part_sku'),
  partDescription: text('part_description').notNull(),
  qty: numeric('qty', { precision: 10, scale: 4 }).notNull().default('1.0000'),
  customerCoreCents: bigint('customer_core_cents', { mode: 'bigint' }).notNull().default(0n),
  customerCoreTaxCents: bigint('customer_core_tax_cents', { mode: 'bigint' })
    .notNull()
    .default(0n),
  vendorCoreCents: bigint('vendor_core_cents', { mode: 'bigint' }).notNull().default(0n),
  vendorCreditedCents: bigint('vendor_credited_cents', { mode: 'bigint' }).notNull().default(0n),
  status: text('status').notNull().default('PENDING_REMOVAL'),
  returnDeadlineDate: date('return_deadline_date').notNull(),
  rmaNumber: text('rma_number'),
  vendorCreditMemoNo: text('vendor_credit_memo_no'),
  pickupDriverName: text('pickup_driver_name'),
  creditMemoId: uuid('credit_memo_id').references(() => creditMemos.id, { onDelete: 'set null' }),
  shippedAt: timestamp('shipped_at', { withTimezone: true }),
  creditedAt: timestamp('credited_at', { withTimezone: true }),
  notes: text('notes'),
  createdByUserId: uuid('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const partsRmaClaims = pgTable('parts_rma_claims', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id, { onDelete: 'cascade' }),
  claimNumber: text('claim_number').notNull(),
  claimType: text('claim_type').notNull(),
  status: text('status').notNull().default('OPEN'),
  vendorId: uuid('vendor_id')
    .notNull()
    .references(() => vendors.id, { onDelete: 'restrict' }),
  originalRoId: uuid('original_ro_id').references(() => repairOrders.id, { onDelete: 'set null' }),
  replacementRoId: uuid('replacement_ro_id').references(() => repairOrders.id, {
    onDelete: 'set null',
  }),
  roLineItemId: uuid('ro_line_item_id').references(() => lineItems.id, { onDelete: 'set null' }),
  poId: uuid('po_id').references(() => purchaseOrders.id, { onDelete: 'set null' }),
  poLineId: uuid('po_line_id').references(() => poLines.id, { onDelete: 'set null' }),
  partSku: text('part_sku'),
  partDescription: text('part_description').notNull(),
  qty: numeric('qty', { precision: 10, scale: 4 }).notNull().default('1.0000'),
  rmaNumber: text('rma_number'),
  trackingNumber: text('tracking_number'),
  vendorCreditMemoNo: text('vendor_credit_memo_no'),
  failureReason: text('failure_reason').notNull(),
  installDate: date('install_date'),
  installOdometer: integer('install_odometer'),
  failureOdometer: integer('failure_odometer'),
  partsClaimCents: bigint('parts_claim_cents', { mode: 'bigint' }).notNull().default(0n),
  laborClaimCents: bigint('labor_claim_cents', { mode: 'bigint' }).notNull().default(0n),
  creditedCents: bigint('credited_cents', { mode: 'bigint' }).notNull().default(0n),
  submittedAt: timestamp('submitted_at', { withTimezone: true }),
  shippedAt: timestamp('shipped_at', { withTimezone: true }),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  notes: text('notes'),
  createdByUserId: uuid('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const warrantyClaims = pgTable('warranty_claims', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id, { onDelete: 'cascade' }),
  roId: uuid('ro_id')
    .notNull()
    .references(() => repairOrders.id, { onDelete: 'restrict' }),
  invoiceId: uuid('invoice_id').references(() => invoices.id, { onDelete: 'set null' }),
  providerName: text('provider_name').notNull(),
  contractNumber: text('contract_number').notNull(),
  claimNumber: text('claim_number'),
  adjusterName: text('adjuster_name'),
  adjusterPhone: text('adjuster_phone'),
  adjusterEmail: text('adjuster_email'),
  authorizationCode: text('authorization_code'),
  deductibleCents: bigint('deductible_cents', { mode: 'bigint' }).notNull().default(0n),
  authorizedLaborRateCents: bigint('authorized_labor_rate_cents', { mode: 'bigint' }),
  authorizedPartsCents: bigint('authorized_parts_cents', { mode: 'bigint' }).notNull().default(0n),
  authorizedLaborCents: bigint('authorized_labor_cents', { mode: 'bigint' }).notNull().default(0n),
  authorizedSubletCents: bigint('authorized_sublet_cents', { mode: 'bigint' }).notNull().default(0n),
  authorizedTaxCents: bigint('authorized_tax_cents', { mode: 'bigint' }).notNull().default(0n),
  authorizedTotalCents: bigint('authorized_total_cents', { mode: 'bigint' }).notNull().default(0n),
  warrantyPayableCents: bigint('warranty_payable_cents', { mode: 'bigint' }).notNull().default(0n),
  customerResponsibilityCents: bigint('customer_responsibility_cents', { mode: 'bigint' })
    .notNull()
    .default(0n),
  warrantyPaidCents: bigint('warranty_paid_cents', { mode: 'bigint' }).notNull().default(0n),
  warrantyPaymentId: uuid('warranty_payment_id').references(() => payments.id, {
    onDelete: 'set null',
  }),
  customerPaymentId: uuid('customer_payment_id').references(() => payments.id, {
    onDelete: 'set null',
  }),
  status: text('status').notNull().default('DRAFT'),
  submittedAt: timestamp('submitted_at', { withTimezone: true }),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  splitPaidAt: timestamp('split_paid_at', { withTimezone: true }),
  notes: text('notes'),
  createdByUserId: uuid('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const subletWorkOrders = pgTable('sublet_work_orders', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id, { onDelete: 'cascade' }),
  subletPoNumber: text('sublet_po_number').notNull(),
  roId: uuid('ro_id')
    .notNull()
    .references(() => repairOrders.id, { onDelete: 'restrict' }),
  jobId: uuid('job_id').references(() => jobs.id, { onDelete: 'set null' }),
  roLineItemId: uuid('ro_line_item_id').references(() => lineItems.id, { onDelete: 'set null' }),
  vendorId: uuid('vendor_id')
    .notNull()
    .references(() => vendors.id, { onDelete: 'restrict' }),
  category: text('category').notNull(),
  description: text('description').notNull(),
  vendorInvoiceNo: text('vendor_invoice_no'),
  vendorCostCents: bigint('vendor_cost_cents', { mode: 'bigint' }).notNull().default(0n),
  customerPriceCents: bigint('customer_price_cents', { mode: 'bigint' }).notNull().default(0n),
  isTaxable: boolean('is_taxable').notNull().default(false),
  status: text('status').notNull().default('REQUESTED'),
  dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  notes: text('notes'),
  createdByUserId: uuid('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// 29. V1.22 After-Hours Key-Drop Kiosk, Loaner Vehicles & Shuttle Dispatch
// ============================================================================

export const kioskDropoffs = pgTable('kiosk_dropoffs', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id, { onDelete: 'cascade' }),
  keyTagCode: text('key_tag_code').notNull(),
  customerName: text('customer_name').notNull(),
  customerPhone: text('customer_phone').notNull(),
  customerEmail: text('customer_email'),
  smsOptIn: boolean('sms_opt_in').notNull().default(true),
  vehicleYear: integer('vehicle_year'),
  vehicleMake: text('vehicle_make').notNull(),
  vehicleModel: text('vehicle_model').notNull(),
  vehicleColor: text('vehicle_color'),
  licensePlate: text('license_plate'),
  plateState: text('plate_state'),
  vin: varchar('vin', { length: 17 }),
  odometer: integer('odometer'),
  concernSummary: text('concern_summary').notNull(),
  walkaroundNotes: text('walkaround_notes'),
  walkaroundPhotosJsonb: jsonb('walkaround_photos_jsonb')
    .$type<Array<{ label: string; url_or_key: string }>>()
    .notNull()
    .default([]),
  signatureSvg: text('signature_svg'),
  authorizedDiagCents: bigint('authorized_diag_cents', { mode: 'bigint' }).notNull().default(0n),
  authorizationAccepted: boolean('authorization_accepted').notNull().default(false),
  authorizedAt: timestamp('authorized_at', { withTimezone: true }),
  dropoffLockerNumber: text('dropoff_locker_number'),
  keyReceivedAt: timestamp('key_received_at', { withTimezone: true }),
  preferredPickupAt: timestamp('preferred_pickup_at', { withTimezone: true }),
  status: text('status').notNull().default('WAITING_KEYS'),
  customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
  vehicleId: uuid('vehicle_id').references(() => vehicles.id, { onDelete: 'set null' }),
  convertedRoId: uuid('converted_ro_id').references(() => repairOrders.id, {
    onDelete: 'set null',
  }),
  convertedByUserId: uuid('converted_by_user_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  convertedAt: timestamp('converted_at', { withTimezone: true }),
  sourceIp: text('source_ip'),
  notes: text('notes'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const loanerVehicles = pgTable('loaner_vehicles', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id, { onDelete: 'cascade' }),
  unitNumber: text('unit_number').notNull(),
  year: integer('year').notNull(),
  make: text('make').notNull(),
  model: text('model').notNull(),
  color: text('color'),
  vin: varchar('vin', { length: 17 }),
  licensePlate: text('license_plate').notNull(),
  plateState: text('plate_state'),
  currentOdometer: integer('current_odometer').notNull().default(0),
  fuelLevelPct: integer('fuel_level_pct').notNull().default(100),
  dailyRateCents: bigint('daily_rate_cents', { mode: 'bigint' }).notNull().default(0n),
  includedMilesPerDay: integer('included_miles_per_day').notNull().default(100),
  excessMileRateCents: bigint('excess_mile_rate_cents', { mode: 'bigint' })
    .notNull()
    .default(50n),
  fuelFullTankFeeCents: bigint('fuel_full_tank_fee_cents', { mode: 'bigint' })
    .notNull()
    .default(8000n),
  lateDailyFeeCents: bigint('late_daily_fee_cents', { mode: 'bigint' }).notNull().default(4500n),
  insurancePolicyNumber: text('insurance_policy_number'),
  insuranceExpiresDate: date('insurance_expires_date').notNull(),
  registrationExpiresDate: date('registration_expires_date').notNull(),
  status: text('status').notNull().default('AVAILABLE'),
  notes: text('notes'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const loanerAgreements = pgTable('loaner_agreements', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id, { onDelete: 'cascade' }),
  agreementNumber: text('agreement_number').notNull(),
  loanerVehicleId: uuid('loaner_vehicle_id')
    .notNull()
    .references(() => loanerVehicles.id, { onDelete: 'restrict' }),
  roId: uuid('ro_id').references(() => repairOrders.id, { onDelete: 'set null' }),
  customerId: uuid('customer_id')
    .notNull()
    .references(() => customers.id, { onDelete: 'restrict' }),
  driverLicenseNumber: text('driver_license_number').notNull(),
  driverLicenseState: text('driver_license_state').notNull(),
  driverLicenseExpiresDate: date('driver_license_expires_date').notNull(),
  customerInsuranceCarrier: text('customer_insurance_carrier').notNull(),
  customerInsurancePolicyNo: text('customer_insurance_policy_no').notNull(),
  customerInsuranceExpiresDate: date('customer_insurance_expires_date').notNull(),
  status: text('status').notNull().default('ACTIVE'),
  checkedOutAt: timestamp('checked_out_at', { withTimezone: true }).notNull().defaultNow(),
  dueBackAt: timestamp('due_back_at', { withTimezone: true }).notNull(),
  returnedAt: timestamp('returned_at', { withTimezone: true }),
  odometerOut: integer('odometer_out').notNull(),
  odometerIn: integer('odometer_in'),
  fuelOutPct: integer('fuel_out_pct').notNull(),
  fuelInPct: integer('fuel_in_pct'),
  dailyRateCents: bigint('daily_rate_cents', { mode: 'bigint' }).notNull().default(0n),
  includedMilesPerDay: integer('included_miles_per_day').notNull().default(100),
  excessMileRateCents: bigint('excess_mile_rate_cents', { mode: 'bigint' })
    .notNull()
    .default(50n),
  fuelFullTankFeeCents: bigint('fuel_full_tank_fee_cents', { mode: 'bigint' })
    .notNull()
    .default(8000n),
  lateDailyFeeCents: bigint('late_daily_fee_cents', { mode: 'bigint' }).notNull().default(4500n),
  rentalChargeCents: bigint('rental_charge_cents', { mode: 'bigint' }).notNull().default(0n),
  excessMileageFeeCents: bigint('excess_mileage_fee_cents', { mode: 'bigint' })
    .notNull()
    .default(0n),
  fuelFeeCents: bigint('fuel_fee_cents', { mode: 'bigint' }).notNull().default(0n),
  lateFeeCents: bigint('late_fee_cents', { mode: 'bigint' }).notNull().default(0n),
  damageFeeCents: bigint('damage_fee_cents', { mode: 'bigint' }).notNull().default(0n),
  totalChargeCents: bigint('total_charge_cents', { mode: 'bigint' }).notNull().default(0n),
  damageNotesOut: text('damage_notes_out'),
  damageNotesIn: text('damage_notes_in'),
  signatureSvg: text('signature_svg'),
  signedAt: timestamp('signed_at', { withTimezone: true }),
  checkedOutByUserId: uuid('checked_out_by_user_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  checkedInByUserId: uuid('checked_in_by_user_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  notes: text('notes'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const shuttleRequests = pgTable('shuttle_requests', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id, { onDelete: 'cascade' }),
  roId: uuid('ro_id').references(() => repairOrders.id, { onDelete: 'set null' }),
  customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
  passengerName: text('passenger_name').notNull(),
  passengerPhone: text('passenger_phone').notNull(),
  direction: text('direction').notNull(),
  pickupAddress: text('pickup_address').notNull(),
  dropoffAddress: text('dropoff_address').notNull(),
  scheduledWindowStart: timestamp('scheduled_window_start', { withTimezone: true }).notNull(),
  scheduledWindowEnd: timestamp('scheduled_window_end', { withTimezone: true }).notNull(),
  passengerCount: integer('passenger_count').notNull().default(1),
  needsChildSeat: boolean('needs_child_seat').notNull().default(false),
  assignedDriverUserId: uuid('assigned_driver_user_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  status: text('status').notNull().default('REQUESTED'),
  dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  notes: text('notes'),
  createdByUserId: uuid('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// 30. V1.23 Multi-Location Rollup & Inter-Shop Parts Transfers
// ============================================================================

export const interShopTransfers = pgTable('inter_shop_transfers', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'restrict' }),
  transferNumber: text('transfer_number').notNull(),
  fromShopId: uuid('from_shop_id')
    .notNull()
    .references(() => shops.id, { onDelete: 'restrict' }),
  toShopId: uuid('to_shop_id')
    .notNull()
    .references(() => shops.id, { onDelete: 'restrict' }),
  status: text('status').notNull().default('REQUESTED'),
  totalCostCents: bigint('total_cost_cents', { mode: 'bigint' }).notNull().default(0n),
  notes: text('notes'),
  requestedByUserId: uuid('requested_by_user_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  approvedByUserId: uuid('approved_by_user_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  shippedByUserId: uuid('shipped_by_user_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  receivedByUserId: uuid('received_by_user_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  cancelledByUserId: uuid('cancelled_by_user_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  shippedAt: timestamp('shipped_at', { withTimezone: true }),
  receivedAt: timestamp('received_at', { withTimezone: true }),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  cancelReason: text('cancel_reason'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const interShopTransferLines = pgTable('inter_shop_transfer_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  transferId: uuid('transfer_id')
    .notNull()
    .references(() => interShopTransfers.id, { onDelete: 'cascade' }),
  sourceStockItemId: uuid('source_stock_item_id')
    .notNull()
    .references(() => inventoryItems.id, { onDelete: 'restrict' }),
  destinationStockItemId: uuid('destination_stock_item_id').references(
    () => inventoryItems.id,
    { onDelete: 'set null' },
  ),
  sku: text('sku').notNull(),
  brand: text('brand'),
  description: text('description').notNull(),
  qtyRequestedMicro: bigint('qty_requested_micro', { mode: 'bigint' }).notNull(),
  qtyShippedMicro: bigint('qty_shipped_micro', { mode: 'bigint' }).notNull().default(0n),
  qtyReceivedMicro: bigint('qty_received_micro', { mode: 'bigint' }).notNull().default(0n),
  unitCostCents: bigint('unit_cost_cents', { mode: 'bigint' }).notNull().default(0n),
  lineCostCents: bigint('line_cost_cents', { mode: 'bigint' }).notNull().default(0n),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// 31. V1.24 Real-Shop Go-Live Hardening & Production Readiness
// ============================================================================

export const backupVerificationDrills = pgTable('backup_verification_drills', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id, { onDelete: 'cascade' }),
  backupJobId: uuid('backup_job_id').references(() => shopBackupSnapshots.id, {
    onDelete: 'set null',
  }),
  encryptionAlgo: text('encryption_algo').notNull().default('AES-256-GCM'),
  sha256Checksum: text('sha256_checksum').notNull(),
  verifiedTableCountsJsonb: jsonb('verified_table_counts_jsonb').notNull().default({}),
  restoreDurationMs: integer('restore_duration_ms').notNull().default(0),
  status: text('status').notNull(),
  errorSummary: text('error_summary'),
  runByUserId: uuid('run_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  verifiedAt: timestamp('verified_at', { withTimezone: true }).notNull().defaultNow(),
});

export const goliveReadinessChecks = pgTable('golive_readiness_checks', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id, { onDelete: 'cascade' }),
  overallStatus: text('overall_status').notNull(),
  scorePct: integer('score_pct').notNull(),
  checksJsonb: jsonb('checks_jsonb').notNull().default([]),
  runByUserId: uuid('run_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// 32. V1.25 Dad-Proof UX Hardening (Public Kiosk Walkaround Photo Blobs)
// ============================================================================

export const kioskWalkaroundPhotos = pgTable('kiosk_walkaround_photos', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id, { onDelete: 'cascade' }),
  mimeType: text('mime_type').notNull(),
  byteSize: integer('byte_size').notNull(),
  blobBytes: bytea('blob_bytes').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// 33. V1.26 Bookkeeper Daily Closeout, CA CDTFA Sales Tax & Weekly Mon-Fri ADP/PTO
// ============================================================================

export const shopCloseoutSettings = pgTable('shop_closeout_settings', {
  shopId: uuid('shop_id')
    .primaryKey()
    .references(() => shops.id, { onDelete: 'cascade' }),
  qbdDepositBankAccount: text('qbd_deposit_bank_account').notNull().default('Checking'),
  qbdUndepositedFundsAccount: text('qbd_undeposited_funds_account')
    .notNull()
    .default('Undeposited Funds'),
  qbdClearingAccount: text('qbd_clearing_account').notNull().default('OpenMechanic Daily Clearing'),
  qbdPartsCogsAccount: text('qbd_parts_cogs_account').notNull().default('Cost of Goods Sold:Parts'),
  qbdInventoryAssetAccount: text('qbd_inventory_asset_account').notNull().default('Inventory Asset'),
  qbdPayrollWageAccount: text('qbd_payroll_wage_account')
    .notNull()
    .default('Payroll Expenses:Wages'),
  qbdPayrollPtoAccount: text('qbd_payroll_pto_account')
    .notNull()
    .default('Payroll Expenses:PTO & Sick'),
  qbdPayrollLiabilityAccount: text('qbd_payroll_liability_account')
    .notNull()
    .default('Payroll Liabilities'),
  enableIifCogsSplit: boolean('enable_iif_cogs_split').notNull().default(true),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const dailyCloseoutBatches = pgTable('daily_closeout_batches', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id, { onDelete: 'cascade' }),
  businessDate: date('business_date').notNull(),
  status: text('status').notNull().default('OPEN'),
  roCount: integer('ro_count').notNull().default(0),
  cardSettledCents: bigint('card_settled_cents', { mode: 'bigint' }).notNull().default(0n),
  cashSettledCents: bigint('cash_settled_cents', { mode: 'bigint' }).notNull().default(0n),
  checkSettledCents: bigint('check_settled_cents', { mode: 'bigint' }).notNull().default(0n),
  achSettledCents: bigint('ach_settled_cents', { mode: 'bigint' }).notNull().default(0n),
  fleetArChargedCents: bigint('fleet_ar_charged_cents', { mode: 'bigint' }).notNull().default(0n),
  warrantyEscCents: bigint('warranty_esc_cents', { mode: 'bigint' }).notNull().default(0n),
  tipsCents: bigint('tips_cents', { mode: 'bigint' }).notNull().default(0n),
  salesTaxCents: bigint('sales_tax_cents', { mode: 'bigint' }).notNull().default(0n),
  partsCogsCents: bigint('parts_cogs_cents', { mode: 'bigint' }).notNull().default(0n),
  countedCashCents: bigint('counted_cash_cents', { mode: 'bigint' }),
  cashVarianceCents: bigint('cash_variance_cents', { mode: 'bigint' }).notNull().default(0n),
  notes: text('notes'),
  closedByUserId: uuid('closed_by_user_id').references(() => users.id, { onDelete: 'restrict' }),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  reopenedByUserId: uuid('reopened_by_user_id').references(() => users.id, { onDelete: 'restrict' }),
  reopenedAt: timestamp('reopened_at', { withTimezone: true }),
  reopenReason: text('reopen_reason'),
  lastIifExportedAt: timestamp('last_iif_exported_at', { withTimezone: true }),
  version: integer('version').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const roBookkeeperAudits = pgTable('ro_bookkeeper_audits', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id, { onDelete: 'cascade' }),
  roId: uuid('ro_id')
    .notNull()
    .references(() => repairOrders.id, { onDelete: 'cascade' }),
  businessDate: date('business_date').notNull(),
  auditStatus: text('audit_status').notNull().default('PENDING'),
  flagReason: text('flag_reason'),
  auditedByUserId: uuid('audited_by_user_id').references(() => users.id, { onDelete: 'restrict' }),
  auditedAt: timestamp('audited_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const employeePtoProfiles = pgTable('employee_pto_profiles', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id, { onDelete: 'cascade' }),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  hireDate: date('hire_date').notNull(),
  sickBalanceMinutes: integer('sick_balance_minutes').notNull().default(0),
  vacationBalanceMinutes: integer('vacation_balance_minutes').notNull().default(0),
  sickAnnualGrantMinutes: integer('sick_annual_grant_minutes'),
  vacationAnnualOverrideMinutes: integer('vacation_annual_override_minutes'),
  lastSickResetYear: integer('last_sick_reset_year'),
  lastVacationAccruedWeek: date('last_vacation_accrued_week'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const ptoRequests = pgTable('pto_requests', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id, { onDelete: 'cascade' }),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  ptoType: text('pto_type').notNull(),
  startDate: date('start_date').notNull(),
  endDate: date('end_date').notNull(),
  requestedMinutes: integer('requested_minutes').notNull(),
  status: text('status').notNull().default('PENDING'),
  reason: text('reason'),
  decisionNotes: text('decision_notes'),
  reviewedByUserId: uuid('reviewed_by_user_id').references(() => users.id, { onDelete: 'restrict' }),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  appliedPayrollPeriodId: uuid('applied_payroll_period_id').references(() => payrollPeriods.id, {
    onDelete: 'restrict',
  }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const ptoLedgerEntries = pgTable('pto_ledger_entries', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id, { onDelete: 'cascade' }),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  ptoType: text('pto_type').notNull(),
  entryKind: text('entry_kind').notNull(),
  deltaMinutes: integer('delta_minutes').notNull(),
  balanceAfterMinutes: integer('balance_after_minutes').notNull(),
  ptoRequestId: uuid('pto_request_id').references(() => ptoRequests.id, { onDelete: 'restrict' }),
  payrollPeriodId: uuid('payroll_period_id').references(() => payrollPeriods.id, {
    onDelete: 'restrict',
  }),
  effectiveDate: date('effective_date').notNull(),
  notes: text('notes'),
  createdByUserId: uuid('created_by_user_id').references(() => users.id, { onDelete: 'restrict' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// 34. V1.27 Team, Employee Profiles, Staff Login & Granular Permissions
// ============================================================================

export const staffInviteTokens = pgTable('staff_invite_tokens', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id, { onDelete: 'cascade' }),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  createdByUserId: uuid('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  tokenHash: bytea('token_hash').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
