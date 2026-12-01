import { z } from 'zod';

export const ComplianceProfileValues = [
  'CA_BAR',
  'FL_559',
  'NY_82',
  'STANDARD',
] as const;
export const ComplianceProfileSchema = z.enum(ComplianceProfileValues);
export type ComplianceProfile = z.infer<typeof ComplianceProfileSchema>;

export const StateRegLabelValues = [
  'BAR ARD #',
  'NY DMV Facility #',
  'FL MV Repair Reg #',
  'State Reg #',
] as const;
export const StateRegLabelSchema = z.enum(StateRegLabelValues);
export type StateRegLabel = z.infer<typeof StateRegLabelSchema>;

export const RoleCodeValues = [
  'OWNER',
  'MANAGER',
  'SERVICE_ADVISOR',
  'PARTS_MANAGER',
  'TECH',
  'BOOKKEEPER',
] as const;
export const RoleCodeSchema = z.enum(RoleCodeValues);
export type RoleCode = z.infer<typeof RoleCodeSchema>;

export const CustomerTypeValues = ['RETAIL', 'FLEET'] as const;
export const CustomerTypeSchema = z.enum(CustomerTypeValues);
export type CustomerType = z.infer<typeof CustomerTypeSchema>;

export const OdometerUnitValues = ['MI', 'KM'] as const;
export const OdometerUnitSchema = z.enum(OdometerUnitValues);
export type OdometerUnit = z.infer<typeof OdometerUnitSchema>;

export const InspectionModeValues = ['QUICK_CHECK', 'FULL_DVI'] as const;
export const InspectionModeSchema = z.enum(InspectionModeValues);
export type InspectionMode = z.infer<typeof InspectionModeSchema>;

export const InspectionStatusValues = ['DRAFT', 'IN_PROGRESS', 'SUBMITTED'] as const;
export const InspectionStatusSchema = z.enum(InspectionStatusValues);
export type InspectionStatus = z.infer<typeof InspectionStatusSchema>;

export const InspectionConditionValues = [
  'UNCHECKED',
  'PASS',
  'MONITOR',
  'URGENT',
  'NA',
] as const;
export const InspectionConditionSchema = z.enum(InspectionConditionValues);
export type InspectionCondition = z.infer<typeof InspectionConditionSchema>;

export const MediaTypeValues = ['PHOTO', 'VIDEO'] as const;
export const MediaTypeSchema = z.enum(MediaTypeValues);
export type MediaType = z.infer<typeof MediaTypeSchema>;

export const MediaUploadStatusValues = ['PENDING', 'UPLOADED', 'FAILED'] as const;
export const MediaUploadStatusSchema = z.enum(MediaUploadStatusValues);
export type MediaUploadStatus = z.infer<typeof MediaUploadStatusSchema>;

export const RoLaneStatusValues = [
  'INTAKE',
  'INSPECTION',
  'AWAITING_AUTH',
  'WAITING_PARTS',
  'IN_BAY',
  'QC_ROAD_TEST',
  'READY_PICKUP',
  'INVOICED',
  'CLOSED',
  'VOIDED',
] as const;
export const RoLaneStatusSchema = z.enum(RoLaneStatusValues);
export type RoLaneStatus = z.infer<typeof RoLaneStatusSchema>;

export const OldPartsReturnPrefValues = [
  'NOT_REQUESTED',
  'RETURN_REQUESTED',
  'WAIVED',
  'EXEMPT_CORE_OR_WARRANTY',
] as const;
export const OldPartsReturnPrefSchema = z.enum(OldPartsReturnPrefValues);
export type OldPartsReturnPref = z.infer<typeof OldPartsReturnPrefSchema>;

export const RoRevisionTypeValues = [
  'INITIAL_ESTIMATE',
  'SUPPLEMENT',
  'TEARDOWN',
  'REVERSAL',
] as const;
export const RoRevisionTypeSchema = z.enum(RoRevisionTypeValues);
export type RoRevisionType = z.infer<typeof RoRevisionTypeSchema>;

export const RoRevisionStatusValues = [
  'DRAFT',
  'SENT',
  'AUTHORIZED',
  'DECLINED',
  'SUPERSEDED',
] as const;
export const RoRevisionStatusSchema = z.enum(RoRevisionStatusValues);
export type RoRevisionStatus = z.infer<typeof RoRevisionStatusSchema>;

export const AuthorizationChannelValues = [
  'PORTAL_ESIGN',
  'SMS_CONFIRM',
  'PHONE_ORAL',
  'IN_PERSON_SIGN',
  'FLEET_PO',
] as const;
export const AuthorizationChannelSchema = z.enum(AuthorizationChannelValues);
export type AuthorizationChannel = z.infer<typeof AuthorizationChannelSchema>;

export const JobOptionTierValues = ['SINGLE', 'GOOD', 'BETTER', 'BEST'] as const;
export const JobOptionTierSchema = z.enum(JobOptionTierValues);
export type JobOptionTier = z.infer<typeof JobOptionTierSchema>;

export const JobApprovalStatusValues = [
  'PENDING',
  'AUTHORIZED',
  'DECLINED',
  'DEFERRED',
] as const;
export const JobApprovalStatusSchema = z.enum(JobApprovalStatusValues);
export type JobApprovalStatus = z.infer<typeof JobApprovalStatusSchema>;

export const JobWorkStatusValues = [
  'NOT_STARTED',
  'WAITING_PARTS',
  'IN_PROGRESS',
  'COMPLETED',
] as const;
export const JobWorkStatusSchema = z.enum(JobWorkStatusValues);
export type JobWorkStatus = z.infer<typeof JobWorkStatusSchema>;

export const LineTypeValues = [
  'PART',
  'REPAIR_LABOR',
  'DIAGNOSTIC_LABOR',
  'SUBLET',
  'SHOP_SUPPLY',
  'HAZMAT_FEE',
  'TIRE_FEE',
  'CORE_DEPOSIT',
  'DISCOUNT',
] as const;
export const LineTypeSchema = z.enum(LineTypeValues);
export type LineType = z.infer<typeof LineTypeSchema>;

export const DiscountTaxScopeValues = [
  'PRO_RATA_BY_SUBTOTAL',
  'PARTS_ONLY',
  'LABOR_ONLY',
  'PRE_TAX_NON_TAXABLE',
] as const;
export const DiscountTaxScopeSchema = z.enum(DiscountTaxScopeValues);
export type DiscountTaxScope = z.infer<typeof DiscountTaxScopeSchema>;

export const PartConditionValues = [
  'NEW',
  'OEM',
  'USED',
  'REBUILT',
  'RECONDITIONED',
  'NONE',
] as const;
export const PartConditionSchema = z.enum(PartConditionValues);
export type PartCondition = z.infer<typeof PartConditionSchema>;

export const TaxCategoryValues = [
  'PARTS',
  'LABOR',
  'DIAG_LABOR',
  'SUBLET',
  'FEE',
  'CORE',
  'EXEMPT',
] as const;
export const TaxCategorySchema = z.enum(TaxCategoryValues);
export type TaxCategory = z.infer<typeof TaxCategorySchema>;

export const TaxCalculationModeValues = ['BUCKET_HALF_UP', 'LINE_HALF_UP'] as const;
export const TaxCalculationModeSchema = z.enum(TaxCalculationModeValues);
export type TaxCalculationMode = z.infer<typeof TaxCalculationModeSchema>;

export const LaborMatrixModeValues = ['FLAT', 'TIERED_HOURS'] as const;
export const LaborMatrixModeSchema = z.enum(LaborMatrixModeValues);
export type LaborMatrixMode = z.infer<typeof LaborMatrixModeSchema>;

export const PartsMatrixModeValues = [
  'MULTIPLIER',
  'TARGET_GP',
  'COMPOUND_GRADUATED',
] as const;
export const PartsMatrixModeSchema = z.enum(PartsMatrixModeValues);
export type PartsMatrixMode = z.infer<typeof PartsMatrixModeSchema>;

export const ShopSupplyBasisValues = [
  'LABOR',
  'PARTS',
  'PARTS_AND_LABOR',
  'FLAT',
  'PER_TIRE',
] as const;
export const ShopSupplyBasisSchema = z.enum(ShopSupplyBasisValues);
export type ShopSupplyBasis = z.infer<typeof ShopSupplyBasisSchema>;

export const VendorAdapterTypeValues = [
  'MANUAL',
  'PARTSTECH',
  'NEXPART',
  'WORLDPAC',
  'LOCAL_CSV',
] as const;
export const VendorAdapterTypeSchema = z.enum(VendorAdapterTypeValues);
export type VendorAdapterType = z.infer<typeof VendorAdapterTypeSchema>;

export const PurchaseOrderStatusValues = [
  'DRAFT',
  'SUBMITTED',
  'ACKNOWLEDGED',
  'PARTIALLY_RECEIVED',
  'RECEIVED',
  'BILLED',
  'CANCELLED',
] as const;
export const PurchaseOrderStatusSchema = z.enum(PurchaseOrderStatusValues);
export type PurchaseOrderStatus = z.infer<typeof PurchaseOrderStatusSchema>;

export const PoLineStatusValues = [
  'OPEN',
  'BACKORDERED',
  'RECEIVED',
  'RETURNED',
  'CANCELLED',
] as const;
export const PoLineStatusSchema = z.enum(PoLineStatusValues);
export type PoLineStatus = z.infer<typeof PoLineStatusSchema>;

export const CoreCustomerStatusValues = [
  'CHARGED_TO_CUSTOMER',
  'OLD_CORE_RETURNED',
  'CREDITED_TO_CUSTOMER',
  'EXEMPT_WAIVED',
] as const;
export const CoreCustomerStatusSchema = z.enum(CoreCustomerStatusValues);
export type CoreCustomerStatus = z.infer<typeof CoreCustomerStatusSchema>;

export const CoreVendorStatusValues = [
  'PENDING_REMOVAL',
  'IN_CORE_BIN',
  'AWAITING_PICKUP',
  'SHIPPED_TO_VENDOR',
  'VENDOR_CREDITED',
  'FORFEITED',
] as const;
export const CoreVendorStatusSchema = z.enum(CoreVendorStatusValues);
export type CoreVendorStatus = z.infer<typeof CoreVendorStatusSchema>;

export const WarrantyClaimTypeValues = [
  'PART_WARRANTY',
  'DEFECTIVE_RMA',
  'UNUSED_RETURN',
] as const;
export const WarrantyClaimTypeSchema = z.enum(WarrantyClaimTypeValues);
export type WarrantyClaimType = z.infer<typeof WarrantyClaimTypeSchema>;

export const WarrantyClaimStatusValues = [
  'OPEN',
  'RMA_ISSUED',
  'SHIPPED',
  'CREDITED',
  'DENIED',
] as const;
export const WarrantyClaimStatusSchema = z.enum(WarrantyClaimStatusValues);
export type WarrantyClaimStatus = z.infer<typeof WarrantyClaimStatusSchema>;

export const InvoiceStatusValues = [
  'OPEN',
  'PARTIALLY_PAID',
  'PAID',
  'VOIDED',
] as const;
export const InvoiceStatusSchema = z.enum(InvoiceStatusValues);
export type InvoiceStatus = z.infer<typeof InvoiceStatusSchema>;

export const PaymentProviderTypeValues = [
  'STRIPE',
  'SQUARE',
  'HELCIM',
  'MANUAL_TERMINAL',
  'CASH',
  'CHECK',
  'ACH',
  'FLEET_AR',
] as const;
export const PaymentProviderTypeSchema = z.enum(PaymentProviderTypeValues);
export type PaymentProviderType = z.infer<typeof PaymentProviderTypeSchema>;

export const TenderTypeValues = [
  'CARD',
  'CASH',
  'CHECK',
  'ACH',
  'WARRANTY_ESC',
  'FLEET_ON_ACCOUNT',
] as const;
export const TenderTypeSchema = z.enum(TenderTypeValues);
export type TenderType = z.infer<typeof TenderTypeSchema>;

export const PaymentStatusValues = ['PENDING', 'SETTLED', 'FAILED'] as const;
export const PaymentStatusSchema = z.enum(PaymentStatusValues);
export type PaymentStatus = z.infer<typeof PaymentStatusSchema>;

export const TechTimeEntryKindValues = [
  'SHIFT_CLOCK',
  'JOB_WORK',
  'NON_PRODUCTIVE_BREAK',
  'REST_BREAK',
  'MEAL_BREAK',
  'FLAT_RATE_FLAG',
  'FLAG_ADJUSTMENT',
] as const;
export const TechTimeEntryKindSchema = z.enum(TechTimeEntryKindValues);
export type TechTimeEntryKind = z.infer<typeof TechTimeEntryKindSchema>;

export const IdempotencyScopeValues = [
  'PO_SUBMIT',
  'MARKETPLACE_ORDER',
  'PAYMENT',
  'PORTAL_AUTH',
  'BATCH_PAYMENT',
  'CAMPAIGN_SEND',
  'PROMO_REDEEM',
  'WHOLESALER_CART_IMPORT',
  'QBO_SYNC',
  'TERMINAL_COLLECT',
  'FLEET_PORTAL_AUTH',
] as const;
export const IdempotencyScopeSchema = z.enum(IdempotencyScopeValues);
export type IdempotencyScope = z.infer<typeof IdempotencyScopeSchema>;

export const LegacySourceSystemValues = [
  'RO_WRITER',
  'MITCHELL1',
  'TEKMETRIC',
  'SHOPMONKEY',
  'CSV',
] as const;
export const LegacySourceSystemSchema = z.enum(LegacySourceSystemValues);
export type LegacySourceSystem = z.infer<typeof LegacySourceSystemSchema>;

// V1.7 Parts Marketplace & Job Intelligence Enums

export const BrandTierValues = ['OEM', 'OE_EQUIVALENT', 'PREMIUM', 'ECONOMY'] as const;
export const BrandTierSchema = z.enum(BrandTierValues);
export type BrandTier = z.infer<typeof BrandTierSchema>;

export const InterchangeSourceTypeValues = [
  'SHOP_UPLOAD',
  'SUPPLIER_FEED',
  'PO_HISTORY',
] as const;
export const InterchangeSourceTypeSchema = z.enum(InterchangeSourceTypeValues);
export type InterchangeSourceType = z.infer<typeof InterchangeSourceTypeSchema>;

export const DeliveryMethodValues = [
  'HOTSHOT_VAN',
  'COURIER',
  'SCHEDULED_ROUTE',
  'WILL_CALL',
  'CARRIER',
] as const;
export const DeliveryMethodSchema = z.enum(DeliveryMethodValues);
export type DeliveryMethod = z.infer<typeof DeliveryMethodSchema>;

export const PoSlaStatusValues = ['PENDING', 'ON_TIME', 'AT_RISK', 'LATE', 'MISSED'] as const;
export const PoSlaStatusSchema = z.enum(PoSlaStatusValues);
export type PoSlaStatus = z.infer<typeof PoSlaStatusSchema>;

export const PoSourceValues = [
  'MANUAL',
  'MARKETPLACE',
  'PARTSTECH',
  'NEXPART',
  'WORLDPAC',
] as const;
export const PoSourceSchema = z.enum(PoSourceValues);
export type PoSource = z.infer<typeof PoSourceSchema>;

export const JobIntelSourceTypeValues = [
  'SHOP_AUTHORED',
  'COMMUNITY_CC_BY_SA',
  'NHTSA_DERIVED',
  'HISTORICAL_LEARNED',
] as const;
export const JobIntelSourceTypeSchema = z.enum(JobIntelSourceTypeValues);
export type JobIntelSourceType = z.infer<typeof JobIntelSourceTypeSchema>;

export const DispatchStageValues = [
  'TO_START',
  'WAITING_PARTS',
  'IN_PROGRESS',
  'FINISHED',
] as const;
export const DispatchStageSchema = z.enum(DispatchStageValues);
export type DispatchStage = z.infer<typeof DispatchStageSchema>;

export const DispatchPartsSlaValues = [
  'NONE',
  'ON_TRACK',
  'DUE_SOON',
  'LATE',
  'BACKORDERED',
  'DELIVERED',
] as const;
export const DispatchPartsSlaSchema = z.enum(DispatchPartsSlaValues);
export type DispatchPartsSla = z.infer<typeof DispatchPartsSlaSchema>;

// V1.10 Business Scheduler, Retention & Campaigns Enums

export const ScheduleExceptionTypeValues = ['CLOSED', 'MODIFIED_HOURS'] as const;
export const ScheduleExceptionTypeSchema = z.enum(ScheduleExceptionTypeValues);
export type ScheduleExceptionType = z.infer<typeof ScheduleExceptionTypeSchema>;

export const TimeOffTypeValues = ['VACATION', 'SICK', 'TRAINING', 'PERSONAL'] as const;
export const TimeOffTypeSchema = z.enum(TimeOffTypeValues);
export type TimeOffType = z.infer<typeof TimeOffTypeSchema>;

export const TimeOffStatusValues = ['PENDING', 'APPROVED', 'DENIED'] as const;
export const TimeOffStatusSchema = z.enum(TimeOffStatusValues);
export type TimeOffStatus = z.infer<typeof TimeOffStatusSchema>;

export const DayKeyValues = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
export const DayKeySchema = z.enum(DayKeyValues);
export type DayKey = z.infer<typeof DayKeySchema>;

export const PromoDiscountTypeValues = ['FIXED_CENTS', 'PERCENT_BPS'] as const;
export const PromoDiscountTypeSchema = z.enum(PromoDiscountTypeValues);
export type PromoDiscountType = z.infer<typeof PromoDiscountTypeSchema>;

export const PromoAppliesToScopeValues = ['ALL', 'LABOR_ONLY', 'PARTS_ONLY'] as const;
export const PromoAppliesToScopeSchema = z.enum(PromoAppliesToScopeValues);
export type PromoAppliesToScope = z.infer<typeof PromoAppliesToScopeSchema>;

export const AutomationRuleTypeValues = [
  'APPT_REMINDER_48H',
  'APPT_REMINDER_2H',
  'OIL_SERVICE_DUE',
  'DECLINED_JOB_FOLLOWUP',
  'POST_VISIT_REVIEW',
  'WIN_BACK_INACTIVE',
] as const;
export const AutomationRuleTypeSchema = z.enum(AutomationRuleTypeValues);
export type AutomationRuleType = z.infer<typeof AutomationRuleTypeSchema>;

export const AutomationChannelValues = ['SMS', 'EMAIL', 'BOTH'] as const;
export const AutomationChannelSchema = z.enum(AutomationChannelValues);
export type AutomationChannel = z.infer<typeof AutomationChannelSchema>;

export const CampaignChannelValues = ['SMS', 'EMAIL'] as const;
export const CampaignChannelSchema = z.enum(CampaignChannelValues);
export type CampaignChannel = z.infer<typeof CampaignChannelSchema>;

export const CampaignSegmentTypeValues = [
  'ALL_OPTED_IN',
  'DECLINED_WORK',
  'DUE_OIL_SERVICE',
  'INACTIVE_180D',
  'VEHICLE_MAKE',
  'FLEET_ACCOUNTS',
  'RETAIL_ONLY',
] as const;
export const CampaignSegmentTypeSchema = z.enum(CampaignSegmentTypeValues);
export type CampaignSegmentType = z.infer<typeof CampaignSegmentTypeSchema>;

export const CampaignStatusValues = [
  'DRAFT',
  'SCHEDULED',
  'SENDING',
  'SENT',
  'CANCELLED',
] as const;
export const CampaignStatusSchema = z.enum(CampaignStatusValues);
export type CampaignStatus = z.infer<typeof CampaignStatusSchema>;

export const DeliveryMessageClassValues = ['TRANSACTIONAL', 'MARKETING'] as const;
export const DeliveryMessageClassSchema = z.enum(DeliveryMessageClassValues);
export type DeliveryMessageClass = z.infer<typeof DeliveryMessageClassSchema>;

export const DeliveryStatusValues = [
  'QUEUED',
  'SENT',
  'MANUAL_URI',
  'FAILED',
  'SKIPPED_OPT_OUT',
  'SKIPPED_FREQUENCY_CAP',
  'DEFERRED_QUIET_HOURS',
  'SKIPPED_MISSING_CONTACT',
] as const;
export const DeliveryStatusSchema = z.enum(DeliveryStatusValues);
export type DeliveryStatus = z.infer<typeof DeliveryStatusSchema>;

// V1.12 Automotive Data Hub, Wholesaler Punchout & Commercial Labor Enums

export const DtcStatusValues = [
  'ACTIVE',
  'PENDING',
  'PERMANENT',
  'HISTORY',
  'CLEARED',
] as const;
export const DtcStatusSchema = z.enum(DtcStatusValues);
export type DtcStatus = z.infer<typeof DtcStatusSchema>;

export const ShopIntegrationProviderValues = [
  'twilio',
  'stripe',
  'partstech',
  'worldpac',
  'nexpart',
  'carfax',
  'smtp',
  'motor_daas',
  'autodata',
  'haynespro',
  'quickbooks',
  'plate_to_vin',
] as const;
export const ShopIntegrationProviderSchema = z.enum(ShopIntegrationProviderValues);
export type ShopIntegrationProvider = z.infer<typeof ShopIntegrationProviderSchema>;

export const WholesalerProviderValues = ['partstech', 'nexpart', 'worldpac'] as const;
export const WholesalerProviderSchema = z.enum(WholesalerProviderValues);
export type WholesalerProvider = z.infer<typeof WholesalerProviderSchema>;

export const CommercialLaborProviderValues = ['motor_daas', 'autodata', 'haynespro'] as const;
export const CommercialLaborProviderSchema = z.enum(CommercialLaborProviderValues);
export type CommercialLaborProvider = z.infer<typeof CommercialLaborProviderSchema>;

export const PunchoutModeValues = ['LIVE', 'SANDBOX'] as const;
export const PunchoutModeSchema = z.enum(PunchoutModeValues);
export type PunchoutMode = z.infer<typeof PunchoutModeSchema>;

export const PunchoutSessionStatusValues = ['OPEN', 'IMPORTED', 'EXPIRED', 'CANCELLED'] as const;
export const PunchoutSessionStatusSchema = z.enum(PunchoutSessionStatusValues);
export type PunchoutSessionStatus = z.infer<typeof PunchoutSessionStatusSchema>;

export const MaintenanceDueStatusValues = ['DUE_NOW', 'UPCOMING', 'OK'] as const;
export const MaintenanceDueStatusSchema = z.enum(MaintenanceDueStatusValues);
export type MaintenanceDueStatus = z.infer<typeof MaintenanceDueStatusSchema>;

export const UnifiedLaborSourceValues = [
  'MOTOR_DAAS',
  'AUTODATA',
  'HAYNESPRO',
  'HISTORICAL_P50',
  'HISTORICAL_P75',
  'PLAYBOOK',
  'CANNED_JOB',
] as const;
export const UnifiedLaborSourceSchema = z.enum(UnifiedLaborSourceValues);
export type UnifiedLaborSource = z.infer<typeof UnifiedLaborSourceSchema>;

export const NhtsaSyncRunStatusValues = ['RUNNING', 'SUCCEEDED', 'FAILED'] as const;
export const NhtsaSyncRunStatusSchema = z.enum(NhtsaSyncRunStatusValues);
export type NhtsaSyncRunStatus = z.infer<typeof NhtsaSyncRunStatusSchema>;

// V1.13 Inventory, Tire/DOT, QBO Two-Way Sync, Stripe Terminal & 2-Way SMS Inbox Enums

export const InventoryCategoryValues = [
  'PART',
  'TIRE',
  'FLUID',
  'SUPPLY',
  'BATTERY',
  'CORE',
] as const;
export const InventoryCategorySchema = z.enum(InventoryCategoryValues);
export type InventoryCategory = z.infer<typeof InventoryCategorySchema>;

export const InventoryPartConditionValues = [
  'NEW_OEM',
  'NEW_AFTERMARKET',
  'REMAN',
  'USED',
  'CUSTOMER_SUPPLIED',
] as const;
export const InventoryPartConditionSchema = z.enum(InventoryPartConditionValues);
export type InventoryPartCondition = z.infer<typeof InventoryPartConditionSchema>;

export const InventoryMovementTypeValues = [
  'OPENING_BALANCE',
  'RECEIVE_PO',
  'RO_RESERVE',
  'RO_RELEASE',
  'RO_CONSUME',
  'CYCLE_COUNT',
  'ADJUSTMENT',
  'TRANSFER_OUT',
  'TRANSFER_IN',
] as const;
export const InventoryMovementTypeSchema = z.enum(InventoryMovementTypeValues);
export type InventoryMovementType = z.infer<typeof InventoryMovementTypeSchema>;

export const TirePositionValues = ['FL', 'FR', 'RL', 'RR', 'SPARE'] as const;
export const TirePositionSchema = z.enum(TirePositionValues);
export type TirePosition = z.infer<typeof TirePositionSchema>;

export const TpmsRelearnModeValues = [
  'AUTO_DRIVE',
  'OBD_TOOL',
  'STATIONARY',
  'INDIRECT_ABS',
] as const;
export const TpmsRelearnModeSchema = z.enum(TpmsRelearnModeValues);
export type TpmsRelearnMode = z.infer<typeof TpmsRelearnModeSchema>;

export const TireRegistrationStatusValues = ['REGISTERED', 'SUBMITTED', 'RETIRED'] as const;
export const TireRegistrationStatusSchema = z.enum(TireRegistrationStatusValues);
export type TireRegistrationStatus = z.infer<typeof TireRegistrationStatusSchema>;

export const AccountingSyncEntityTypeValues = ['INVOICE', 'PAYMENT', 'BILL'] as const;
export const AccountingSyncEntityTypeSchema = z.enum(AccountingSyncEntityTypeValues);
export type AccountingSyncEntityType = z.infer<typeof AccountingSyncEntityTypeSchema>;

export const AccountingSyncStatusValues = ['PENDING', 'SYNCED', 'FAILED'] as const;
export const AccountingSyncStatusSchema = z.enum(AccountingSyncStatusValues);
export type AccountingSyncStatus = z.infer<typeof AccountingSyncStatusSchema>;

export const AccountingSyncModeValues = ['LIVE', 'SANDBOX'] as const;
export const AccountingSyncModeSchema = z.enum(AccountingSyncModeValues);
export type AccountingSyncMode = z.infer<typeof AccountingSyncModeSchema>;

export const SmsDeliveryStatusValues = ['LOCAL', 'QUEUED', 'SENT', 'DELIVERED', 'FAILED'] as const;
export const SmsDeliveryStatusSchema = z.enum(SmsDeliveryStatusValues);
export type SmsDeliveryStatus = z.infer<typeof SmsDeliveryStatusSchema>;
