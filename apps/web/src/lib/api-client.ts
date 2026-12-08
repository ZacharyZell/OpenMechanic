import type {
  AccountingSyncEntityType,
  AccrueVacationBody,
  AccountingSyncMode,
  AccountingSyncRecordDto,
  AccountingSyncStatus,
  AddConfirmedFixToRoBody,
  AdjustInventoryBody,
  AdjustPayrollPeriodLineBody,
  ApplyEcuVinBody,
  ApplyEcuVinResponse,
  ApplyRoPromoBody,
  ApproveInterShopTransferBody,
  AseCertificationCode,
  AuditRoCloseoutBody,
  AuthMethod,
  AcceptInviteBody,
  BackupDrillStatus,
  BackupEncryptedEnvelopeMeta,
  BackupVerificationDrillDto,
  BookkeeperCreateTimeEntryBody,
  BookkeeperPatchTimeEntryBody,
  CancelInterShopTransferBody,
  Cdtfa401ASummaryDto,
  ChangePasswordBody,
  CloseDailyBatchBody,
  CloseoutCatchupDayDto,
  CloseoutRoEntryDto,
  CloseoutRoPaymentSplit,
  CommitTimecardScanBody,
  CommitTimecardScanResponse,
  ConvertKioskDropoffToRoBody,
  CreateInterShopTransferBody,
  CreateInterShopTransferLineInput,
  CreateLoanerAgreementBody,
  CreateLoanerVehicleBody,
  CreatePtoRequestBody,
  CreateShuttleRequestBody,
  CreateTeamMemberBody,
  CreateTeamMemberResponse,
  DailyCloseoutBatchDto,
  DailyCloseoutResponse,
  DailyCloseoutStatus,
  DecisionPtoRequestBody,
  EmployeePtoProfileDto,
  EnhancedSalesTaxReportResponse,
  ExportTimecardScanBody,
  InvitePreviewResponse,
  OcrProvider,
  PermissionCategory,
  PermissionCode,
  PermissionOverrides,
  PinLoginBody,
  PtoLedgerEntryDto,
  PtoRequestDto,
  PtoRequestStatus,
  PtoType,
  QbdPayrollJournalLine,
  QbdPayrollJournalResponse,
  ResetMemberPasswordBody,
  ResetMemberPasswordResponse,
  RoAuditStatus,
  RunJan1SickResetBody,
  SalesTaxCategoryTotals,
  SalesTaxResellerSummaryDto,
  SalesTaxRoFlatRowDto,
  ScannedTimecardDay,
  SetPinBody,
  ShopCloseoutSettings,
  ShopPayrollV126Settings,
  StaffOnboardingMode,
  TeamMemberDetailDto,
  TeamMembersListResponse,
  TechPtoSummaryResponse,
  TimecardGridDayCell,
  TimecardGridEmployeeRow,
  TimecardGridPunch,
  TimecardOvertimeRule,
  TimecardRoundingMode,
  TimecardScanResponse,
  UpdateShopCloseoutSettingsBody,
  UpdateShopPayrollV126SettingsBody,
  UpdateTeamMemberBody,
  UpsertEmployeePtoProfileItem,
  UpsertEmployeePtoProfilesBody,
  VacationMilestoneTier,
  WeeklyTimecardGridResponse,
  CsvDryRunBody,
  CsvDryRunDataset,
  CsvDryRunDuplicate,
  CsvDryRunIssue,
  CsvDryRunPreviewRow,
  CsvDryRunResponse,
  CustomerApprovalPreviewDto,
  CommercialComponentLocationEntry,
  CommercialHydrateBody,
  CommercialHydrateKind,
  CommercialHydrateMode,
  CommercialHydrateResponse,
  CommercialProcedureEntry,
  CommercialWiringDiagramEntry,
  CommissionBasis,
  CommissionScope,
  CommissionTier,
  ConfirmedFixDto,
  CoreAgingBucket,
  CreateConfirmedFixBody,
  CreateFleetPmRuleBody,
  CreateFleetPortalTokenBody,
  CreateObdScanBody,
  CreateObdScanResponse,
  CreatePartsCoreReturnBody,
  CreatePartsRmaClaimBody,
  CreatePayrollPeriodBody,
  CreateRepairProcedureBody,
  CreateSubletWorkOrderBody,
  CreateWarrantyClaimBody,
  CreateWiringDiagramBody,
  DtcBranchNode,
  DtcDiagnosticTreeDto,
  DtcTestType,
  EfficiencyBonusMode,
  EfficiencyTier,
  Elm327RawFramesBody,
  Elm327SimulatorPreset,
  EmployeePayPlan,
  EnterpriseAuthorizedShopDto,
  EnterpriseConsolidatedRollup,
  EnterpriseRollupPeriodPreset,
  EnterpriseRollupQuery,
  EnterpriseRollupResponse,
  EnterpriseShopRollupMetrics,
  EnterpriseSourceStockItemDto,
  ExtendedWarrantyClaimStatus,
  FlagAttributionMode,
  FleetAccountPolicy,
  FleetConsolidatedStatementDto,
  FleetDotComplianceSummaryDto,
  FleetDotStatus,
  FleetPmStatus,
  FleetPmTier,
  FleetPoAuthorization,
  FleetPoDecision,
  FleetPolicyUpsertBody,
  FleetPortalApprovalBody,
  FleetPortalAuthorizeBody,
  FleetPortalJobDTO,
  FleetPortalLineItemDTO,
  FleetPortalPendingApprovalDTO,
  FleetPortalPmRuleDTO,
  FleetPortalPoAuthHistoryDTO,
  FleetPortalSnapshotDTO,
  FleetPortalStatementDTO,
  FleetPortalTokenMeta,
  FleetPortalVehicleDTO,
  GoLiveCheckCategory,
  GoLiveCheckStatus,
  GoLiveOverallStatus,
  GoLiveReadinessCheckItem,
  GoLiveReadinessResponse,
  ImportFsmProcedureBody,
  IntegrationPreflightItem,
  IntegrationPreflightProvider,
  IntegrationPreflightStatus,
  ListObdScansResponse,
  MarkFleetPmServicedBody,
  ObdScanDiff,
  ObdScanMatchedDtc,
  ObdScanPhase,
  ObdScanSessionDto,
  ObdTransportType,
  PayPlanType,
  PayrollCadence,
  PayrollExportFormat,
  PayrollExportProvider,
  PayrollOpenTimerItem,
  PayrollPeriod,
  PayrollPeriodDetailResponse,
  PayrollPeriodLine,
  PayrollPeriodLineJobBreakdown,
  PayrollPeriodPreset,
  PayrollPeriodReadiness,
  PayrollPeriodStatus,
  PlateLookupSource,
  PlateToVinBody,
  PlateToVinResponse,
  PlateVendorDriver,
  PrintCalibrationFormat,
  PrintCalibrationPayload,
  PrintCalibrationShopHeader,
  ProcedureCaution,
  ProcedureStep,
  ProcedureSystemCategory,
  ProcedureTorqueSpec,
  QboAccountOption,
  QboCoaMapping,
  QboEnvironment,
  QboOAuthConfigDto,
  QboOAuthMode,
  QboOAuthStartBody,
  QboSyncSettingsDto,
  QboTokenHealth,
  RepairInfoSourceType,
  SelfServiceMyStubsResponse,
  SelfServicePayStubDetail,
  SelfServicePayStubSummary,
  SelfServicePlanSummary,
  SelfServiceStubJobLine,
  ShopPayrollSettings,
  UpdateQboSyncSettingsBody,
  UpdateShopPayrollSettingsBody,
  UpsertEmployeePayPlanItem,
  UpsertEmployeePayPlansBody,
  VinMatchStatus,
  VoidPayrollPeriodBody,
  ApplyStarterPacksRequest,
  ApplyStarterPacksResponse,
  OnboardingSignalsDto,
  OnboardingStateResponse,
  OnboardingStepId,
  OnboardingStepStatus,
  OnboardingStepSummary,
  UpdateOnboardingStateRequest,
  BookkeeperStepId,
  DriverOnboardingLocalState,
  DriverOnboardingStepId,
  OwnerManagerStepId,
  PartsManagerStepId,
  RoleOnboardingSignals,
  RoleOnboardingStateResponse,
  RoleOnboardingStepId,
  RoleOnboardingStepSummary,
  ServiceAdvisorStepId,
  TechStepId,
  UpdateRoleOnboardingRequest,
  RepairProcedureDto,
  RoCompletedStep,
  RoProcedureProgressDto,
  RoRecordedTorque,
  TorqueUnit,
  UpsertRoProcedureProgressBody,
  VerifiedFixPart,
  WiringDiagramDto,
  WiringPinoutEntry,
  WiringSystemCategory,
  WiringWireLegendEntry,
  CollectTerminalPaymentBody,
  CommitCycleCountBody,
  CreateTerminalPaymentIntentBody,
  CreateTireDotRegistrationBody,
  CycleCountLine,
  InboxThreadDto,
  InventoryCategory,
  InventoryMovementDto,
  InventoryMovementType,
  InventoryPartCondition,
  PatchTireDotRegistrationBody,
  QboPullBody,
  QboSyncBody,
  SendInboxMessageBody,
  SmsDeliveryStatus,
  TerminalConnectionTokenBody,
  TireDotRegistrationDto,
  TirePosition,
  TireRegistrationStatus,
  TpmsRelearnMode,
  UpsertInventoryItemBody,
  UpsertNhtsaSyncScheduleBody,
  AuthorizationChannel,
  AuthorizationEvent,
  AutomationChannel,
  AutomationRuleDto,
  AutomationRuleType,
  BatteryHealthStatus,
  BrandTier,
  BusinessHoursMap,
  CampaignChannel,
  CampaignDeliveryDto,
  CampaignDto,
  CampaignReachabilityPreview,
  CampaignSegmentFilter,
  CampaignSegmentType,
  CampaignStatus,
  CommercialLaborProvider,
  CommercialProviderStatus,
  CompanionPartHint,
  ComplianceProfile,
  CoreCustomerStatus,
  CoreReturn,
  CoreVendorStatus,
  CreateCampaignBody,
  CreateJobIntelPlaybookBody,
  CreateMarketplaceOrderBody,
  CreatePartInterchangeBody,
  CreatePortalReviewBody,
  CreatePromoCouponBody,
  CreateSupplierBranchBody,
  CreateSupplierPartReviewBody,
  CreateTimeOffBody,
  CreateWholesalerPunchoutBody,
  Customer,
  DailyCapacityBar,
  DeliveryMethod,
  DeliveryMessageClass,
  DeliveryStatus,
  DiagnosticTroubleCode,
  DiscountTaxScope,
  DispatchPartsEtaSummary,
  DispatchPartsSla,
  DispatchStage,
  DtcSeverity,
  DtcStatus,
  DtcSystem,
  EmployeeDayScheduleInput,
  EmployeeTimeOff,
  EmployeeWeeklyShift,
  EvaluatedMaintenanceItem,
  IdempotencyScope,
  ImportWholesalerCartBody,
  ImportWholesalerCartResponse,
  Inspection,
  InspectionItem,
  InspectionMedia,
  InterchangeSourceType,
  InterShopTransferDto,
  InterShopTransferLineDto,
  InterShopTransferStatus,
  Invoice,
  Job,
  JobIntelSourceType,
  JobOptionTier,
  LaborMatrixMode,
  LegacySourceSystem,
  LineItem,
  LineType,
  MaintenanceDueStatus,
  MaintenanceIntervalRecord,
  MechanicRatingSummary,
  ModerateCustomerReviewBody,
  NhtsaRecallRecordDto,
  NhtsaSyncRunDto,
  NhtsaSyncRunStatus,
  NhtsaTsbRecordDto,
  OldPartsReturnPref,
  PartCondition,
  PartsCoreReturnDto,
  PartsCoreReturnStatus,
  PartsMatrixMode,
  PartsRmaClaimDto,
  PartsRmaClaimStatus,
  PartsRmaClaimType,
  PatchPartsCoreReturnBody,
  PatchPartsRmaClaimBody,
  PatchSubletWorkOrderBody,
  PatchWarrantyClaimBody,
  Payment,
  PaymentProviderType,
  PoLine,
  PoSlaStatus,
  PoSource,
  PortalApprovalDTO,
  PromoAppliesToScope,
  PromoCouponDto,
  PromoDiscountType,
  PublicCustomerReviewDTO,
  PublicDriverSlot,
  PublicMechanicProfileDTO,
  PublicShopDetailDTO,
  PublicShopDirectoryItemDTO,
  PublicShopSpecialDTO,
  PublicUnsubscribeActionBody,
  PublicUnsubscribeStatusDTO,
  PublicUpcomingClosure,
  PublicVinDecodeResponseDTO,
  PublicVirtualDiagnosisDTO,
  PublicVirtualDiagnosisPartTier,
  PunchoutMode,
  PunchoutSessionStatus,
  PurchaseOrder,
  RepairOrder,
  ReviewTimeOffBody,
  RoLaneStatus,
  RoRevision,
  RoleCode,
  RoRevisionType,
  RoWarrantySubletSummaryDto,
  SaeJ2012Classification,
  SafetyTriageLevel,
  ScheduleExceptionType,
  SchedulerWorkspaceResponse,
  ShopAmenity,
  ShopIntegrationProvider,
  ShopReviewBreakdown,
  ShopScheduleException,
  SparseInspectionItemPatch,
  StateRegLabel,
  SubletCategory,
  SubletWorkOrderDto,
  SubletWorkOrderStatus,
  SymptomCategoryId,
  SyncCoresFromRoBody,
  SyncSubletToRoBody,
  TaxCategory,
  TeamMemberScheduleDto,
  TechPendingWeekSummaryDto,
  TechShiftEntryDto,
  TechShiftStateDto,
  TechTimeEntry,
  TenderType,
  TeardownMeta,
  TimeOffStatus,
  TimeOffType,
  TriageCode,
  TriggerNhtsaSyncBody,
  UnifiedLaborEntry,
  UnifiedLaborSearchResponse,
  UnifiedLaborSource,
  UpdatePoDeliveryBody,
  UpdatePromoCouponBody,
  UpdateFleetPmRuleBody,
  UpsertAutomationRuleBody,
  UpsertEmployeeWeeklyScheduleBody,
  UpsertMechanicProfileBody,
  UpsertScheduleExceptionBody,
  Vehicle,
  VehicleDecodeResult,
  VehicleDossierResponse,
  VehicleHealthMeasurements,
  VehicleSafetyAlertsResult,
  Vendor,
  VerifyJobIntelPlaybookBody,
  KioskDropoffDto,
  KioskDropoffStatus,
  KioskLoanersShuttleSummaryDto,
  LoanerAgreementDto,
  LoanerAgreementStatus,
  LoanerComplianceStatus,
  LoanerVehicleDto,
  LoanerVehicleStatus,
  PatchKioskDropoffStatusBody,
  PatchLoanerVehicleBody,
  PatchShuttleRequestStatusBody,
  PublicKioskReceiptDto,
  PublicKioskShopInfoDto,
  PublicKioskSubmitBody,
  ReceiveInterShopTransferBody,
  ReceiveInterShopTransferLineInput,
  ReturnLoanerAgreementBody,
  RunBackupDrillBody,
  RunBackupDrillResponse,
  ShipInterShopTransferBody,
  ShipInterShopTransferLineInput,
  ShiftBreakBody,
  ShiftBreakKind,
  ShiftClockBody,
  ShuttleDirection,
  ShuttleRequestDto,
  ShuttleRequestStatus,
  WalkaroundPhotoItem,
  WarrantyClaimDto,
  WarrantyHubSummaryDto,
  WarrantySplitPayBody,
  WholesalerCartItem,
  WholesalerCartItemInput,
  WholesalerCommissionLedgerResponse,
  WholesalerCommissionLedgerRow,
  WholesalerCommissionLedgerSummary,
  WholesalerProvider,
  WholesalerPunchoutSessionDto,
} from '@openmechanic/contracts';

export type {
  AccountingSyncEntityType,
  AccountingSyncMode,
  AccountingSyncRecordDto,
  AccountingSyncStatus,
  AdjustInventoryBody,
  AdjustPayrollPeriodLineBody,
  ApplyEcuVinBody,
  ApplyEcuVinResponse,
  ApplyRoPromoBody,
  ApproveInterShopTransferBody,
  CancelInterShopTransferBody,
  CommissionBasis,
  CommissionScope,
  CommissionTier,
  ConvertKioskDropoffToRoBody,
  CoreAgingBucket,
  CreateFleetPmRuleBody,
  CreateFleetPortalTokenBody,
  CreateInterShopTransferBody,
  CreateInterShopTransferLineInput,
  CreateLoanerAgreementBody,
  CreateLoanerVehicleBody,
  CreateObdScanBody,
  CreateObdScanResponse,
  CreatePartsCoreReturnBody,
  CreatePartsRmaClaimBody,
  CreatePayrollPeriodBody,
  CreateShuttleRequestBody,
  CreateSubletWorkOrderBody,
  CreateWarrantyClaimBody,
  DtcStatus,
  EfficiencyBonusMode,
  EfficiencyTier,
  Elm327RawFramesBody,
  Elm327SimulatorPreset,
  EmployeePayPlan,
  EnterpriseAuthorizedShopDto,
  EnterpriseConsolidatedRollup,
  EnterpriseRollupPeriodPreset,
  EnterpriseRollupQuery,
  EnterpriseRollupResponse,
  EnterpriseShopRollupMetrics,
  EnterpriseSourceStockItemDto,
  ExtendedWarrantyClaimStatus,
  FlagAttributionMode,
  FleetAccountPolicy,
  FleetConsolidatedStatementDto,
  FleetDotComplianceSummaryDto,
  FleetDotStatus,
  FleetPmStatus,
  FleetPmTier,
  FleetPoAuthorization,
  FleetPoDecision,
  FleetPolicyUpsertBody,
  FleetPortalApprovalBody,
  FleetPortalAuthorizeBody,
  FleetPortalJobDTO,
  FleetPortalLineItemDTO,
  FleetPortalPendingApprovalDTO,
  FleetPortalPmRuleDTO,
  FleetPortalPoAuthHistoryDTO,
  FleetPortalSnapshotDTO,
  FleetPortalStatementDTO,
  FleetPortalTokenMeta,
  FleetPortalVehicleDTO,
  InterShopTransferDto,
  InterShopTransferLineDto,
  InterShopTransferStatus,
  ListObdScansResponse,
  MarkFleetPmServicedBody,
  ObdScanDiff,
  ObdScanMatchedDtc,
  ObdScanPhase,
  ObdScanSessionDto,
  ObdTransportType,
  PayPlanType,
  PayrollCadence,
  PayrollExportFormat,
  PayrollExportProvider,
  PayrollOpenTimerItem,
  PayrollPeriod,
  PayrollPeriodDetailResponse,
  PayrollPeriodLine,
  PayrollPeriodLineJobBreakdown,
  PayrollPeriodPreset,
  PayrollPeriodReadiness,
  PayrollPeriodStatus,
  PlateLookupSource,
  PlateToVinBody,
  PlateToVinResponse,
  PlateVendorDriver,
  SelfServiceMyStubsResponse,
  SelfServicePayStubDetail,
  SelfServicePayStubSummary,
  SelfServicePlanSummary,
  SelfServiceStubJobLine,
  ShopPayrollSettings,
  UpdateShopPayrollSettingsBody,
  UpsertEmployeePayPlanItem,
  UpsertEmployeePayPlansBody,
  VinMatchStatus,
  VoidPayrollPeriodBody,
  CollectTerminalPaymentBody,
  CommitCycleCountBody,
  CreateTerminalPaymentIntentBody,
  CreateTireDotRegistrationBody,
  CycleCountLine,
  InboxThreadDto,
  InventoryCategory,
  InventoryMovementDto,
  InventoryMovementType,
  InventoryPartCondition,
  PatchTireDotRegistrationBody,
  QboPullBody,
  QboSyncBody,
  SendInboxMessageBody,
  SmsDeliveryStatus,
  TerminalConnectionTokenBody,
  TireDotRegistrationDto,
  TirePosition,
  TireRegistrationStatus,
  TpmsRelearnMode,
  UpsertInventoryItemBody,
  UpsertNhtsaSyncScheduleBody,
  AddConfirmedFixToRoBody,
  CommercialComponentLocationEntry,
  CommercialHydrateBody,
  CommercialHydrateKind,
  CommercialHydrateMode,
  CommercialHydrateResponse,
  CommercialProcedureEntry,
  CommercialWiringDiagramEntry,
  ConfirmedFixDto,
  CreateConfirmedFixBody,
  CreateRepairProcedureBody,
  CreateWiringDiagramBody,
  DtcBranchNode,
  DtcDiagnosticTreeDto,
  DtcTestType,
  ImportFsmProcedureBody,
  ProcedureCaution,
  ProcedureStep,
  ProcedureSystemCategory,
  ProcedureTorqueSpec,
  QboAccountOption,
  QboCoaMapping,
  QboEnvironment,
  QboOAuthConfigDto,
  QboOAuthMode,
  QboOAuthStartBody,
  QboSyncSettingsDto,
  QboTokenHealth,
  RepairInfoSourceType,
  UpdateQboSyncSettingsBody,
  ApplyStarterPacksRequest,
  ApplyStarterPacksResponse,
  OnboardingSignalsDto,
  OnboardingStateResponse,
  OnboardingStepId,
  OnboardingStepStatus,
  OnboardingStepSummary,
  UpdateOnboardingStateRequest,
  BookkeeperStepId,
  DriverOnboardingLocalState,
  DriverOnboardingStepId,
  OwnerManagerStepId,
  PartsManagerStepId,
  RoleOnboardingSignals,
  RoleOnboardingStateResponse,
  RoleOnboardingStepId,
  RoleOnboardingStepSummary,
  ServiceAdvisorStepId,
  TechStepId,
  UpdateRoleOnboardingRequest,
  RepairProcedureDto,
  RoCompletedStep,
  RoProcedureProgressDto,
  RoRecordedTorque,
  TorqueUnit,
  UpsertRoProcedureProgressBody,
  VerifiedFixPart,
  WiringDiagramDto,
  WiringPinoutEntry,
  WiringSystemCategory,
  WiringWireLegendEntry,
  AseCertificationCode,
  AutomationChannel,
  AutomationRuleDto,
  AutomationRuleType,
  BusinessHoursMap,
  CampaignChannel,
  CampaignDeliveryDto,
  CampaignDto,
  CampaignReachabilityPreview,
  CampaignSegmentFilter,
  CampaignSegmentType,
  CampaignStatus,
  CommercialLaborProvider,
  CommercialProviderStatus,
  CreateCampaignBody,
  CreatePortalReviewBody,
  CreatePromoCouponBody,
  CreateTimeOffBody,
  CreateWholesalerPunchoutBody,
  DailyCapacityBar,
  DeliveryMessageClass,
  DeliveryStatus,
  EmployeeDayScheduleInput,
  EmployeeTimeOff,
  EmployeeWeeklyShift,
  EvaluatedMaintenanceItem,
  IdempotencyScope,
  ImportWholesalerCartBody,
  ImportWholesalerCartResponse,
  MaintenanceDueStatus,
  MaintenanceIntervalRecord,
  MechanicRatingSummary,
  ModerateCustomerReviewBody,
  NhtsaRecallRecordDto,
  NhtsaSyncRunDto,
  NhtsaSyncRunStatus,
  NhtsaTsbRecordDto,
  PartsCoreReturnDto,
  PartsCoreReturnStatus,
  PartsRmaClaimDto,
  PartsRmaClaimStatus,
  PartsRmaClaimType,
  PatchPartsCoreReturnBody,
  PatchPartsRmaClaimBody,
  PatchSubletWorkOrderBody,
  PatchWarrantyClaimBody,
  PromoAppliesToScope,
  PromoCouponDto,
  PromoDiscountType,
  PublicCustomerReviewDTO,
  PublicDriverSlot,
  PublicMechanicProfileDTO,
  PublicShopDetailDTO,
  PublicShopDirectoryItemDTO,
  PublicShopSpecialDTO,
  PublicUnsubscribeActionBody,
  PublicUnsubscribeStatusDTO,
  PublicUpcomingClosure,
  PublicVinDecodeResponseDTO,
  PublicVirtualDiagnosisDTO,
  PublicVirtualDiagnosisPartTier,
  PunchoutMode,
  PunchoutSessionStatus,
  ReviewTimeOffBody,
  RoWarrantySubletSummaryDto,
  SafetyTriageLevel,
  ScheduleExceptionType,
  SchedulerWorkspaceResponse,
  ShopAmenity,
  ShopIntegrationProvider,
  ShopReviewBreakdown,
  ShopScheduleException,
  SubletCategory,
  SubletWorkOrderDto,
  SubletWorkOrderStatus,
  SymptomCategoryId,
  SyncCoresFromRoBody,
  SyncSubletToRoBody,
  TeamMemberScheduleDto,
  TimeOffStatus,
  TimeOffType,
  TriageCode,
  TriggerNhtsaSyncBody,
  UnifiedLaborEntry,
  UnifiedLaborSearchResponse,
  UnifiedLaborSource,
  UpdateFleetPmRuleBody,
  UpdatePromoCouponBody,
  UpsertAutomationRuleBody,
  UpsertEmployeeWeeklyScheduleBody,
  UpsertMechanicProfileBody,
  UpsertScheduleExceptionBody,
  VehicleDossierResponse,
  KioskDropoffDto,
  KioskDropoffStatus,
  KioskLoanersShuttleSummaryDto,
  LoanerAgreementDto,
  LoanerAgreementStatus,
  LoanerComplianceStatus,
  LoanerVehicleDto,
  LoanerVehicleStatus,
  PatchKioskDropoffStatusBody,
  PatchLoanerVehicleBody,
  PatchShuttleRequestStatusBody,
  PublicKioskReceiptDto,
  PublicKioskShopInfoDto,
  PublicKioskSubmitBody,
  ReceiveInterShopTransferBody,
  ReceiveInterShopTransferLineInput,
  ReturnLoanerAgreementBody,
  RunBackupDrillBody,
  RunBackupDrillResponse,
  ShipInterShopTransferBody,
  ShipInterShopTransferLineInput,
  ShiftBreakBody,
  ShiftBreakKind,
  ShiftClockBody,
  CustomerApprovalPreviewDto,
  TechPendingWeekSummaryDto,
  TechShiftEntryDto,
  TechShiftStateDto,
  ShuttleDirection,
  ShuttleRequestDto,
  ShuttleRequestStatus,
  WalkaroundPhotoItem,
  WarrantyClaimDto,
  WarrantyHubSummaryDto,
  WarrantySplitPayBody,
  WholesalerCartItem,
  WholesalerCartItemInput,
  WholesalerCommissionLedgerResponse,
  WholesalerCommissionLedgerRow,
  WholesalerCommissionLedgerSummary,
  WholesalerProvider,
  WholesalerPunchoutSessionDto,
  BackupDrillStatus,
  BackupEncryptedEnvelopeMeta,
  BackupVerificationDrillDto,
  CsvDryRunBody,
  CsvDryRunDataset,
  CsvDryRunDuplicate,
  CsvDryRunIssue,
  CsvDryRunPreviewRow,
  CsvDryRunResponse,
  GoLiveCheckCategory,
  GoLiveCheckStatus,
  GoLiveOverallStatus,
  GoLiveReadinessCheckItem,
  GoLiveReadinessResponse,
  IntegrationPreflightItem,
  IntegrationPreflightProvider,
  IntegrationPreflightStatus,
  PrintCalibrationFormat,
  PrintCalibrationPayload,
  PrintCalibrationShopHeader,
  RoleCode,
};

export const API_BASE = (
  process.env.NEXT_PUBLIC_API_URL ?? '/api'
).replace(/\/+$/, '');

export function buildApiUrl(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${API_BASE}${normalized}`;
}

export function resolveApiAssetUrl(
  url: string | null | undefined,
): string | null {
  if (!url) return null;
  if (/^https?:\/\//i.test(url) || url.startsWith('data:')) {
    return url;
  }
  if (url.startsWith('/api/')) {
    return url;
  }
  if (url.startsWith('/v1/')) {
    return buildApiUrl(url);
  }
  return url;
}

export function getEventsStreamUrl(): string {
  return buildApiUrl('/v1/events/stream');
}

export function getMediaBlobUrl(mediaId: string): string {
  return buildApiUrl(`/v1/media/${encodeURIComponent(mediaId)}/blob`);
}

export function generateIdempotencyKey(): string {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID();
  }
  return `om-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

export function formatCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const dollars = (abs / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${sign}$${dollars}`;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export class ApiConflictError extends ApiError {
  readonly serverState?: unknown;

  constructor(
    message: string,
    code = 'CONFLICT',
    details?: Record<string, unknown>,
  ) {
    super(409, code, message, details);
    this.name = 'ApiConflictError';
    this.serverState = details?.serverState ?? details;
  }
}

export interface ApiFetchOptions extends Omit<RequestInit, 'body'> {
  body?: unknown;
  idempotencyKey?: string;
}

function isBinaryOrFormBody(body: unknown): boolean {
  if (body == null) return false;
  if (typeof FormData !== 'undefined' && body instanceof FormData) return true;
  if (typeof Blob !== 'undefined' && body instanceof Blob) return true;
  if (typeof ArrayBuffer !== 'undefined' && body instanceof ArrayBuffer)
    return true;
  if (ArrayBuffer.isView(body)) return true;
  return false;
}

export async function apiFetch<T = unknown>(
  path: string,
  options: ApiFetchOptions = {},
): Promise<T> {
  const { body, headers: rawHeaders, idempotencyKey, ...rest } = options;
  const headers = new Headers(rawHeaders);

  if (idempotencyKey) {
    headers.set('Idempotency-Key', idempotencyKey);
  }

  let preparedBody: BodyInit | undefined;
  if (body !== undefined) {
    if (isBinaryOrFormBody(body) || typeof body === 'string') {
      preparedBody = body as BodyInit;
    } else {
      if (!headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
      }
      preparedBody = JSON.stringify(body);
    }
  }

  const response = await fetch(buildApiUrl(path), {
    credentials: 'include',
    ...rest,
    headers,
    body: preparedBody,
  });

  if (response.status === 204) {
    return undefined as T;
  }

  const contentType = response.headers.get('content-type') ?? '';
  const isJson = contentType.includes('application/json');
  const payload = isJson
    ? ((await response.json().catch(() => null)) as Record<
        string,
        unknown
      > | null)
    : await response.text().catch(() => '');

  if (!response.ok) {
    const errObj =
      payload && typeof payload === 'object' ? payload : undefined;
    const code =
      typeof errObj?.code === 'string'
        ? errObj.code
        : `HTTP_${response.status}`;
    const message =
      typeof errObj?.message === 'string'
        ? errObj.message
        : typeof errObj?.error === 'string'
          ? errObj.error
          : typeof payload === 'string' && payload
            ? payload
            : `Request failed with status ${response.status}`;

    if (response.status === 409) {
      throw new ApiConflictError(message, code, errObj);
    }
    throw new ApiError(response.status, code, message, errObj);
  }

  return payload as T;
}

// ---------------------------------------------------------------------------
// Shared Domain DTOs
// ---------------------------------------------------------------------------

export interface AuthUserSummary {
  id: string;
  email: string;
  full_name: string;
  organization_id: string;
  phone?: string | null;
  job_title?: string | null;
  must_change_password?: boolean;
  has_pin?: boolean;
  last_login_at?: string | null;
  password_changed_at?: string | null;
}

export interface ShopMembershipSummary {
  shop_id: string;
  organization_id?: string;
  shop_name: string;
  role_code: RoleCode;
  logo_url?: string | null;
  effective_permissions?: PermissionCode[];
  permission_overrides?: Record<string, boolean>;
}

export interface AuthSessionResponse {
  user: AuthUserSummary;
  activeShop: ShopMembershipSummary;
  shops: ShopMembershipSummary[];
  token?: string;
  auth_method?: AuthMethod;
}

export interface VinDecodeApiResponse {
  vin: string;
  vin_check_digit_valid: boolean;
  decode: VehicleDecodeResult;
  safety_alerts: VehicleSafetyAlertsResult | null;
}

export interface DispatchCard {
  id: string;
  ro_number: number;
  lane_status: RoLaneStatus;
  bay_label: string | null;
  key_tag: string | null;
  is_waiter: boolean;
  promised_at: string | null;
  customer_concern: string | null;
  customer_name: string;
  vehicle_label: string;
  license_plate: string | null;
  vin: string | null;
  lead_tech_user_id: string | null;
  lead_tech_name: string | null;
  grand_total_cents: number;
  version: number;
  updated_at?: string;
  dispatch_stage?: DispatchStage;
  parts_eta_summary?: DispatchPartsEtaSummary | null;
}

export interface RoFinancialSummary {
  parts_subtotal_cents: number;
  labor_subtotal_cents: number;
  sublet_subtotal_cents: number;
  fees_subtotal_cents: number;
  cores_subtotal_cents: number;
  discount_cents: number;
  tax_cents: number;
  grand_total_cents: number;
  parts_cost_cents?: number;
  parts_gp_bps?: number;
  labor_gp_bps?: number;
  total_gp_bps?: number;
  effective_labor_rate_cents?: number;
  authorized_ceiling_cents?: number | null;
  pending_delta_cents?: number;
}

export interface RepairOrderDetailResponse {
  ro: RepairOrder;
  customer: Customer;
  vehicle: Vehicle;
  jobs: Array<Job & { line_items: LineItem[] }>;
  revisions: RoRevision[];
  authorizations: AuthorizationEvent[];
  financials: RoFinancialSummary;
  invoice?: Invoice | null;
  inspection?: (Inspection & { items: InspectionItem[]; media?: InspectionMedia[] }) | null;
  promo_coupon_id?: string | null;
  attributed_campaign_id?: string | null;
  applied_promo?: PromoCouponDto | PublicShopSpecialDTO | null;
  booked_promo_code?: string | null;
  promo_discount_cents?: number;
}

export interface CannedJobSummary {
  id: string;
  code: string;
  title: string;
  category: string | null;
  customer_description: string | null;
  default_hours: number;
  is_smart_job: boolean;
}

export interface CreateRevisionResponse {
  revision: RoRevision;
  portalPath: string;
  portalToken: string;
  smsShareUri: string;
}

export interface MultipartInitResponse {
  mediaId: string;
  uploadId: string;
  partSizeBytes: number;
  parts: Array<{ partNumber: number; uploadUrl: string }>;
  deduplicated?: boolean;
}

export interface MultipartStatusResponse {
  mediaId: string;
  uploadId: string;
  uploadStatus: 'PENDING' | 'UPLOADED' | 'FAILED';
  uploadedParts: Array<{ partNumber: number; eTag: string }>;
  missingParts: Array<{ partNumber: number; uploadUrl: string }>;
}

export interface BayQueueItem {
  ro_id: string;
  ro_number: number;
  bay_label: string | null;
  key_tag: string | null;
  is_waiter: boolean;
  lane_status: RoLaneStatus;
  vehicle_label: string;
  vin: string | null;
  customer_concern: string | null;
  parts_readiness: 'AT_COUNTER' | 'ORDERED_ETA' | 'BACKORDERED' | 'NONE';
  parts_eta: string | null;
  parts_eta_summary?: DispatchPartsEtaSummary | null;
  jobs: Array<{
    id: string;
    title: string;
    approval_status: string;
    work_status: string;
    flagged_hours: number;
    billed_hours: number;
  }>;
}

export interface TechTimecardResponse {
  activeTimer: TechTimeEntry | null;
  entries: TechTimeEntry[];
  summary: {
    clocked_minutes: number;
    non_productive_minutes: number;
    rest_break_minutes?: number;
    unpaid_meal_minutes?: number;
    flagged_hours: number;
    billed_hours: number;
  };
  payrollDisclaimer: string;
}

export interface InventoryItemSummary {
  id: string;
  sku: string;
  brand: string | null;
  description: string;
  bin_location: string | null;
  qty_on_hand: number;
  qty_reserved: number;
  qty_available?: number;
  reorder_point?: number;
  avg_cost_cents: number;
  default_retail_cents: number;
  default_core_cents: number;
  extended_cost_cents?: number;
  is_low_stock?: boolean;
  category?: InventoryCategory;
  part_condition?: InventoryPartCondition;
  tire_size?: string | null;
  is_tire?: boolean;
  preferred_vendor_id?: string | null;
  last_counted_at?: string | null;
}

export interface ShopProfileSettings {
  id: string;
  name: string;
  phone: string;
  address: string;
  state_code: string;
  compliance_profile: ComplianceProfile;
  state_reg_label: StateRegLabel;
  state_reg_number: string | null;
  epa_number: string | null;
  warranty_terms_text: string | null;
  shop_supplies_disclosure_text: string | null;
  timezone: string;
  public_slug?: string | null;
  after_hours_kiosk_enabled?: boolean;
  next_ro_number: number;
  next_invoice_number: number;
  ro_number_offset?: number;
  invoice_number_offset?: number;
  logo_url?: string | null;
  default_currency?: string;
  bay_labels_jsonb?: string[];
  repair_data_url_template?: string | null;
  amenities_jsonb?: ShopAmenity[];
  business_hours_jsonb?: BusinessHoursMap;
}

export interface TaxProfileSettings {
  id: string;
  name: string;
  parts_taxable: boolean;
  repair_labor_taxable: boolean;
  diag_labor_taxable: boolean;
  sublet_taxable: boolean;
  shop_supply_taxable: boolean;
  hazmat_taxable: boolean;
  core_taxable: boolean;
  refund_tax_on_core_return: boolean;
  combined_rate_ppm: number;
}

export interface LaborMatrixSettings {
  id: string;
  name: string;
  base_rate_cents: number;
  mode: LaborMatrixMode;
  tiers_jsonb: Array<Record<string, unknown>>;
}

export interface PartsMatrixTier {
  minCostCents: number;
  maxCostCents: number | null;
  multiplierBps?: number;
  targetGpBps?: number;
  label?: string;
}

export interface PartsMatrixSettings {
  id: string;
  name: string;
  mode: PartsMatrixMode;
  min_gp_floor_bps: number;
  tiers_jsonb: PartsMatrixTier[];
}

export interface CannedJobLineDetail {
  id?: string;
  line_type: LineType;
  description: string;
  qty: number;
  billed_hours: number;
  unit_cost_cents: number;
  unit_price_cents: number;
  is_placeholder?: boolean;
  sort_order?: number;
}

export interface CannedJobDetail extends CannedJobSummary {
  is_active: boolean;
  lines?: CannedJobLineDetail[];
}

export interface TeamMemberSummary {
  id: string;
  email: string;
  full_name: string;
  role_code: RoleCode;
  hourly_base_rate_cents: number | null;
  flat_rate_cents: number | null;
  is_active: boolean;
}

export interface AdapterStatusSummary {
  id: string;
  name: string;
  category:
    | 'PARTS'
    | 'PAYMENTS'
    | 'ACCOUNTING'
    | 'SMS'
    | 'VEHICLE_DATA'
    | 'LABOR_DATA';
  mode: 'BUILT_IN_FREE' | 'BYO_CREDENTIALS' | 'OUT_OF_PROCESS';
  configured: boolean;
  description: string;
}

export interface ShopSettingsResponse {
  shop: ShopProfileSettings;
  tax_profile: TaxProfileSettings | null;
  labor_matrix: LaborMatrixSettings | null;
  parts_matrix: PartsMatrixSettings | null;
  canned_jobs: CannedJobDetail[];
  adapters?: AdapterStatusSummary[];
  integrations?: ShopIntegrationSummary[];
}

export type IntegrationProvider = ShopIntegrationProvider;

export interface ShopIntegrationSummary {
  id?: string;
  provider: IntegrationProvider;
  masked_preview: string | null;
  account_label: string | null;
  is_active: boolean;
  encryption_key_id?: string;
  last_verified_at?: string | null;
  updated_at?: string;
}

export interface UnifiedCatalogItem {
  source: 'INVENTORY' | 'VENDOR_CATALOG';
  id: string;
  vendor_id: string | null;
  vendor_name: string | null;
  sku: string;
  part_number: string | null;
  description: string;
  brand: string | null;
  category: string | null;
  unit_cost_cents: number;
  core_cents: number;
  list_price_cents: number | null;
  matrix_retail_cents: number;
  matrix_tier_label?: string | null;
  in_stock_qty: number | null;
  pack_qty: number;
}

export interface VendorCatalogImportResult {
  vendor_id: string;
  imported_count: number;
  updated_count: number;
  skipped_count: number;
  errors: string[];
}

export interface OilStickerPayload {
  roId: string;
  roNumber: number;
  shopName: string;
  shopPhone: string;
  vehicleDisplay: string;
  vin: string | null;
  plate: string | null;
  serviceDate: string;
  nextServiceDate: string;
  currentMileage: number | null;
  nextServiceMileage: number | null;
  odometerUnit?: 'MI' | 'KM';
  oilSpec: string;
  intervalMiles?: number;
  intervalMonths?: number;
}

export interface PortalCheckoutResponse {
  mode: 'STRIPE_HOSTED' | 'SELF_HOSTED_RECEIPT';
  checkout_url: string | null;
  session_id: string;
  amount_cents: number;
  status: 'PENDING' | 'SETTLED';
  invoice_id?: string | null;
}

export interface UpdateShopSettingsInput {
  shop?: Partial<{
    name: string;
    phone: string;
    address: string;
    state_code: string;
    compliance_profile: ComplianceProfile;
    state_reg_label: StateRegLabel;
    state_reg_number: string | null;
    epa_number: string | null;
    warranty_terms_text: string | null;
    shop_supplies_disclosure_text: string | null;
    timezone: string;
    ro_number_offset: number;
    invoice_number_offset: number;
    default_currency: string;
    bay_labels_jsonb: string[];
    repair_data_url_template: string | null;
    amenities_jsonb: ShopAmenity[];
    business_hours_jsonb: BusinessHoursMap;
  }>;
  tax_profile?: Partial<{
    name: string;
    combined_rate_ppm: number;
    parts_taxable: boolean;
    repair_labor_taxable: boolean;
    diag_labor_taxable: boolean;
    sublet_taxable: boolean;
    shop_supply_taxable: boolean;
    hazmat_taxable: boolean;
    core_taxable: boolean;
    refund_tax_on_core_return: boolean;
  }>;
  labor_matrix?: Partial<{
    name: string;
    base_rate_cents: number;
    mode: LaborMatrixMode;
  }>;
  parts_matrix?: Partial<{
    name: string;
    mode: PartsMatrixMode;
    min_gp_floor_bps: number;
    tiers_jsonb: PartsMatrixTier[];
  }>;
}

export type ImportSourceSystem =
  | LegacySourceSystem
  | 'CSV_JSON'
  | 'SHOP_WARE'
  | 'AUTOLEAP'
  | 'AUTO';

export interface ImportPresetInfo {
  id: string;
  label: string;
  source_system: Exclude<ImportSourceSystem, 'AUTO'>;
  description: string;
  expected_headers: string[];
  sample_csv: string;
}

export interface ImportDryRunResult {
  dry_run_id: string;
  source_system: ImportSourceSystem;
  detected_source_system?: string;
  customers_matched: number;
  customers_to_create: number;
  vehicles_matched: number;
  vehicles_to_create: number;
  duplicate_vin_count?: number;
  duplicate_phone_count?: number;
  ros_to_archive: number;
  warnings: string[];
  errors: string[];
  preview_rows?: Array<
    Record<string, unknown> & { dedup_action?: 'CREATE' | 'MERGE' }
  >;
}

export interface ShopNetworkInfoResponse {
  app_origin: string;
  public_slug: string | null;
  lan_urls: Array<{
    interface_name: string;
    address: string;
    bay_url: string;
    counter_url: string;
    booking_url: string | null;
  }>;
  primary_urls: {
    bay_url: string;
    counter_url: string;
    booking_url: string | null;
  };
}

export interface ImportCommitResult {
  committed: boolean;
  customers_created: number;
  vehicles_created: number;
  ros_archived: number;
  warnings?: string[];
}

export interface LegacyRoArchiveItem {
  id: string;
  source_system: LegacySourceSystem;
  legacy_ro_number: string;
  vin: string | null;
  customer_name: string | null;
  closed_at: string | null;
  raw_jsonb: Record<string, unknown>;
}

export interface ShopFsmManual {
  id: string;
  title: string;
  make: string | null;
  model_year_range: string | null;
  s3_key?: string;
  page_count: number | null;
  ocr_status: 'PENDING' | 'READY' | 'FAILED';
  created_at?: string;
}

export interface FsmSearchMatch {
  document_id: string;
  title: string;
  make: string | null;
  model_year_range: string | null;
  page_number: number | null;
  snippet: string;
}

export interface PrintLineItemDTO {
  id: string;
  line_type: LineType;
  part_condition: PartCondition;
  description: string;
  sku: string | null;
  brand: string | null;
  qty: number;
  billed_hours: number;
  unit_price_cents: number;
  core_price_cents: number;
  discount_cents: number;
  line_subtotal_cents: number;
  is_taxable: boolean;
}

export interface PrintPayloadDTO {
  document_kind: 'ESTIMATE' | 'INVOICE';
  shop: {
    name: string;
    phone: string;
    address: string;
    state_code: string;
    compliance_profile: ComplianceProfile;
    state_reg_label: StateRegLabel;
    state_reg_number: string | null;
    epa_number: string | null;
    warranty_terms_text: string | null;
    shop_supplies_disclosure_text: string | null;
    logo_url?: string | null;
  };
  customer: {
    display_name: string;
    phone_e164: string | null;
    email: string | null;
    company_name: string | null;
  };
  vehicle: {
    year: number | null;
    make: string | null;
    model: string | null;
    trim: string | null;
    vin: string | null;
    license_plate: string | null;
    plate_state: string | null;
    odometer_in: number | null;
    odometer_out: number | null;
    odometer_unit: 'MI' | 'KM';
  };
  ro: {
    id: string;
    ro_number: number;
    lane_status: RoLaneStatus;
    customer_concern: string | null;
    old_parts_return_pref: OldPartsReturnPref;
    is_teardown: boolean;
    teardown_meta: TeardownMeta | null;
    promised_at: string | null;
    created_at?: string;
  };
  jobs: Array<{
    id: string;
    title: string;
    customer_description: string | null;
    approval_status: string;
    option_tier: JobOptionTier;
    line_items: PrintLineItemDTO[];
  }>;
  totals: {
    parts_subtotal_cents: number;
    labor_subtotal_cents: number;
    sublet_subtotal_cents: number;
    fees_subtotal_cents: number;
    cores_subtotal_cents: number;
    discount_cents: number;
    tax_cents: number;
    grand_total_cents: number;
    amount_paid_cents: number;
    balance_due_cents: number;
  };
  authorizations: AuthorizationEvent[];
  invoice: {
    id: string;
    invoice_number: number;
    status: string;
    finalized_at: string;
  } | null;
  payments: Array<{
    id: string;
    provider: PaymentProviderType;
    tender_type: TenderType;
    amount_cents: number;
    tip_cents: number;
    card_last4: string | null;
    auth_code: string | null;
    settled_at: string | null;
  }>;
}

// ---------------------------------------------------------------------------
// V1.2 Owner Command Center DTOs (Reports, CRM/Fleet, Schedule & Comms)
// ---------------------------------------------------------------------------

export interface KpiReportResponse {
  from: string;
  to: string;
  ro_count: number;
  closed_invoice_count: number;
  invoiced_revenue_cents?: number;
  estimated_pipeline_cents?: number;
  aro_cents: number;
  parts_retail_cents: number;
  parts_cost_cents: number;
  parts_gp_bps: number;
  labor_revenue_cents: number;
  labor_hours: number;
  effective_labor_rate_cents: number;
  total_revenue_cents: number;
  total_cost_cents: number;
  total_gp_bps: number;
  dvi_sent_count: number;
  dvi_authorized_count: number;
  dvi_conversion_bps: number;
  open_wip_count: number;
  open_wip_cents: number;
  pending_vendor_core_cents: number;
  pending_customer_core_cents: number;
  sales_tax_collected_cents: number;
}

export interface TechPayrollSummaryRow {
  tech_user_id: string;
  tech_name: string;
  billed_hours: number;
  flagged_hours: number;
  clocked_minutes: number;
  non_productive_minutes: number;
  efficiency_pct: number;
  clocked_incomplete?: boolean;
  flat_rate_cents: number | null;
  hourly_base_rate_cents: number | null;
}

export interface PayrollReportResponse {
  from: string;
  to: string;
  technicians: TechPayrollSummaryRow[];
  payrollDisclaimer: string;
}

export interface ArAgingRow {
  customer_id: string;
  customer_name: string;
  customer_type: 'RETAIL' | 'FLEET';
  payment_terms_days: number;
  net_terms_days?: number;
  is_overdue?: boolean;
  fleet_credit_limit_cents: number | null;
  current_cents: number;
  days_1_30_cents: number;
  days_31_60_cents: number;
  days_61_90_cents: number;
  days_90_plus_cents: number;
  total_ar_cents: number;
  open_invoice_count: number;
}

export interface ArAgingReportResponse {
  as_of: string;
  total_ar_cents: number;
  rows: ArAgingRow[];
}

export interface CrmCustomerListItem extends Customer {
  display_name: string;
  vehicle_count?: number;
  open_ar_cents?: number;
  vehicles?: Array<{
    id: string;
    year: number | null;
    make: string | null;
    model: string | null;
    vin: string | null;
    license_plate: string | null;
  }>;
}

export interface CrmTimelineResponse {
  customer: Customer & { display_name: string };
  vehicles: Vehicle[];
  repair_orders: Array<{
    id: string;
    ro_number: number;
    lane_status: RoLaneStatus;
    vehicle_id: string;
    vehicle_label: string;
    customer_concern: string | null;
    grand_total_cents: number;
    created_at: string;
  }>;
  declined_jobs: Array<{
    id: string;
    ro_id: string;
    ro_number: number;
    vehicle_id: string;
    vehicle_label: string;
    title: string;
    customer_description: string | null;
    approval_status: 'DECLINED' | 'DEFERRED';
    estimated_total_cents: number;
    line_items: LineItem[];
  }>;
  open_invoices: Invoice[];
  legacy_archive: LegacyRoArchiveItem[];
}

export interface VehicleHistoryResponse {
  vehicle: Vehicle;
  customer: Customer & { display_name: string };
  repair_orders: Array<{
    id: string;
    ro_number: number;
    lane_status: RoLaneStatus;
    odometer_in: number | null;
    customer_concern: string | null;
    grand_total_cents: number;
    created_at: string;
  }>;
}

export type AppointmentStatus =
  | 'REQUESTED'
  | 'BOOKED'
  | 'CONFIRMED'
  | 'CHECKED_IN'
  | 'NO_SHOW'
  | 'CANCELLED';

export type AppointmentSource = 'COUNTER' | 'ONLINE_BOOKING' | 'FOLLOWUP';

export interface AppointmentRecord {
  id: string;
  shop_id: string;
  customer_id: string;
  vehicle_id: string;
  ro_id: string | null;
  advisor_user_id: string | null;
  tech_user_id: string | null;
  bay_label: string | null;
  scheduled_start: string;
  scheduled_end: string;
  estimated_hours: number;
  is_waiter: boolean;
  status: AppointmentStatus;
  source?: AppointmentSource;
  request_ref?: string | null;
  concern_summary: string | null;
  notes: string | null;
  version: number;
  customer_name?: string;
  customer_phone?: string | null;
  vehicle_label?: string;
  advisor_name?: string | null;
  tech_name?: string | null;
  preferred_tech_user_id?: string | null;
  preferred_tech_name?: string | null;
  safety_triage_level?: SafetyTriageLevel | null;
  virtual_diagnosis_jsonb?: PublicVirtualDiagnosisDTO | null;
  promo_code?: string | null;
}

// ---------------------------------------------------------------------------
// V1.4 Retention, Public Online Booking, Live Tech Efficiency & Backups DTOs
// ---------------------------------------------------------------------------

export type RetentionFollowupKind =
  | 'DECLINED_JOB'
  | 'OIL_SERVICE_DUE'
  | 'ANNUAL_INSPECTION'
  | 'POST_VISIT_CHECKIN';

export type RetentionFollowupStatus =
  | 'OPEN'
  | 'SENT'
  | 'BOOKED'
  | 'DISMISSED'
  | 'SNOOZED';

export interface RetentionFollowupRecord {
  id: string;
  shop_id: string;
  customer_id: string;
  vehicle_id: string;
  source_ro_id: string | null;
  source_job_id: string | null;
  kind: RetentionFollowupKind;
  title: string;
  reason_summary: string | null;
  due_date: string;
  estimated_cents: number;
  status: RetentionFollowupStatus;
  snoozed_until: string | null;
  sent_at: string | null;
  sent_channel: string | null;
  booked_appointment_id: string | null;
  created_at: string;
  updated_at: string;
  customer_name?: string;
  customer_phone?: string | null;
  vehicle_label?: string;
  vin?: string | null;
  source_ro_number?: number | null;
  sms_share_uri?: string | null;
}

export interface RetentionFollowupListResponse {
  followups: RetentionFollowupRecord[];
  summary: {
    total_open_cents: number;
    open_count: number;
    sent_count: number;
    booked_count: number;
    by_kind: Record<string, { count: number; estimated_cents: number }>;
  };
}

export interface PublicBookingSlot {
  start_iso: string;
  end_iso: string;
  label: string;
  day_label: string;
  available_bays: number;
  available?: boolean;
  available_tech_user_ids?: string[];
}

export interface PublicBookingShopResponse {
  shop: {
    name: string;
    phone: string;
    address: string;
    timezone: string;
    state_code: string;
    warranty_terms_text: string | null;
    public_slug: string;
    logo_url?: string | null;
    amenities?: ShopAmenity[];
    business_hours?: Record<string, string | null>;
  };
  mechanics?: PublicMechanicProfileDTO[];
  slots: PublicBookingSlot[];
}

export interface ReportTrendBucket {
  label: string;
  period_start: string;
  revenue_cents: number;
  parts_cents: number;
  labor_cents: number;
  ro_count: number;
  gp_bps: number;
  gp_pct: number;
}

export interface ReportTrendsResponse {
  from: string;
  to: string;
  buckets: ReportTrendBucket[];
  mix: {
    parts_cents: number;
    labor_cents: number;
    fees_sublet_cents: number;
  };
}

export interface PublicBookingRequestInput {
  first_name: string;
  last_name: string;
  phone_e164: string;
  email?: string | null;
  year?: number | null;
  make: string;
  model: string;
  vin?: string | null;
  license_plate?: string | null;
  scheduled_start: string;
  scheduled_end?: string;
  is_waiter?: boolean;
  concern_summary: string;
  notes?: string | null;
  virtual_diagnosis_jsonb?: PublicVirtualDiagnosisDTO | null;
  promo_code?: string | null;
  marketing_sms_opt_in?: boolean;
  marketing_email_opt_in?: boolean;
}

export interface PublicDriverDiagnosisInput {
  shop_slug?: string | null;
  symptom_id: string;
  followup_answers?: Record<string, boolean>;
  dtc_code?: string | null;
  vin?: string | null;
  year?: number | null;
  make?: string | null;
  model?: string | null;
  trim?: string | null;
}

export interface PortalReviewEligibilityResponse {
  eligible: boolean;
  reason?: 'RO_NOT_COMPLETED' | 'ALREADY_REVIEWED';
  ro_number: number;
  lane_status: RoLaneStatus;
  tech_user_id: string | null;
  tech_display_name: string | null;
  vehicle_summary: string;
  existing_review: PublicCustomerReviewDTO | null;
  can_review?: boolean;
}

export interface ShopMechanicProfileRow {
  user_id: string;
  full_name: string;
  role_code: RoleCode;
  is_active: boolean;
  profile: {
    id?: string;
    display_name: string;
    title: string;
    bio: string | null;
    years_experience: number;
    ase_certifications: AseCertificationCode[];
    specialties: string[];
    avatar_color: string;
    is_public: boolean;
    accepting_requests: boolean;
  } | null;
  rating_summary: MechanicRatingSummary;
}

export interface ShopReviewsResponse {
  breakdown: ShopReviewBreakdown;
  reviews: Array<
    PublicCustomerReviewDTO & {
      ro_id?: string;
      ro_number?: number;
      is_published: boolean;
    }
  >;
}

export interface PublicBookingRequestResponse {
  appointment: AppointmentRecord;
  request_ref: string;
  status: 'REQUESTED';
  shop_name: string;
  shop_phone: string;
}

export interface TechEfficiencyRow {
  tech_user_id: string;
  tech_name: string;
  active_timer: {
    entry_id: string;
    ro_id: string | null;
    ro_number: number | null;
    job_id: string | null;
    job_title: string | null;
    bay_label: string | null;
    started_at: string;
    elapsed_seconds: number;
  } | null;
  clocked_minutes: number;
  non_productive_minutes: number;
  flagged_hours: number;
  billed_hours: number;
  efficiency_bps: number;
  efficiency_pct: number;
}

export interface TechEfficiencyReportResponse {
  from: string;
  to: string;
  generated_at: string;
  technicians: TechEfficiencyRow[];
  payroll_disclaimer: string;
}

export interface ShopBackupSnapshotRecord {
  id: string;
  shop_id: string;
  created_by_user_id: string | null;
  label: string;
  format: 'JSON_BUNDLE';
  schema_version: string;
  record_counts_jsonb: Record<string, number>;
  sha256_checksum: string;
  byte_size: number;
  created_at: string;
}

export interface BackupVerifyResponse {
  valid: boolean;
  snapshot_id: string;
  expected_sha256: string;
  actual_sha256: string;
  record_counts: Record<string, number>;
}

export interface BackupRestoreSummary {
  dry_run: boolean;
  valid: boolean;
  sha256_checksum: string;
  counts: {
    canned_jobs: number;
    vendors: number;
    vendor_catalog_items: number;
    customers: number;
    vehicles: number;
  };
  warnings: string[];
}

export type MessageDirection = 'INBOUND' | 'OUTBOUND';
export type MessageChannel = 'SMS' | 'CALL_NOTE' | 'EMAIL' | 'PORTAL';

export interface CustomerMessageRecord {
  id: string;
  shop_id: string;
  ro_id: string | null;
  ro_number?: number | null;
  customer_id: string;
  customer_name?: string;
  customer_phone?: string | null;
  advisor_user_id: string | null;
  advisor_name?: string | null;
  direction: MessageDirection;
  channel: MessageChannel;
  body: string;
  from_contact: string | null;
  to_contact: string | null;
  provider_message_sid: string | null;
  delivery_status?: SmsDeliveryStatus;
  delivery_error?: string | null;
  read_at: string | null;
  created_at: string;
}

// ---------------------------------------------------------------------------
// V1.8 First-Run Setup, Multi-Shop Rollup, Fleet AR & Vehicle Specs DTOs
// ---------------------------------------------------------------------------

export interface BootstrapStatusResponse {
  initialized: boolean;
  shopCount: number;
  shopName: string | null;
  publicSlug: string | null;
  demo_enabled: boolean;
  shop_count?: number;
  shop_name?: string | null;
  public_slug?: string | null;
}

export interface BootstrapFirstShopInput {
  shop_name: string;
  public_slug?: string;
  phone?: string;
  address?: string;
  state_code?: string;
  compliance_profile?: ComplianceProfile;
  timezone?: string;
  labor_rate_cents?: number;
  tax_rate_bps?: number;
  default_currency?: string;
  bay_labels?: string[];
  owner_email: string;
  owner_full_name: string;
  owner_password: string;
}

export interface BootstrapFirstShopResponse {
  org_id: string;
  shop_id: string;
  user_id: string;
  public_slug: string;
  shop_name?: string;
}

export interface CreateShopInput {
  name: string;
  public_slug?: string;
  phone?: string;
  address?: string;
  state_code?: string;
  compliance_profile?: ComplianceProfile;
  timezone?: string;
  labor_rate_cents?: number;
  tax_rate_bps?: number;
  default_currency?: string;
  bay_labels_jsonb?: string[];
}

export interface OrgRollupShopRow {
  shop_id: string;
  shop_name: string;
  public_slug?: string | null;
  ro_count: number;
  open_ro_count?: number;
  invoiced_ro_count?: number;
  revenue_cents: number;
  avg_ticket_cents: number;
  unpaid_ar_cents: number;
  bay_utilization_pct?: number;
}

export interface OrgRollupResponse {
  organization_id?: string;
  org_name?: string;
  from?: string;
  to?: string;
  totals: {
    shop_count: number;
    ro_count: number;
    revenue_cents: number;
    avg_ticket_cents: number;
    unpaid_ar_cents: number;
  };
  shops: OrgRollupShopRow[];
}

export interface SalesTaxCategoryBreakdown {
  category: string;
  taxable_cents: number;
  exempt_cents: number;
  tax_cents: number;
}

export interface SalesTaxReportResponse {
  from?: string;
  to?: string;
  shop_name?: string;
  month?: string | null;
  from_date?: string;
  to_date?: string;
  sellers_permit_no?: string | null;
  invoice_count?: number;
  taxable_sales_cents: number;
  exempt_sales_cents: number;
  non_taxable_labor_cents?: number;
  collected_tax_cents: number;
  effective_tax_rate_bps?: number;
  breakdown?: SalesTaxCategoryBreakdown[];
  cdtfa_401a?: Cdtfa401ASummaryDto;
  category_totals?: SalesTaxCategoryTotals;
  resellers?: SalesTaxResellerSummaryDto[];
  invoices?: SalesTaxRoFlatRowDto[];
}

export interface AdvisorPerformanceRow {
  advisor_user_id: string;
  advisor_name: string;
  ro_count: number;
  invoiced_ro_count: number;
  billed_hours: number;
  total_revenue_cents: number;
  avg_ticket_cents?: number;
  effective_labor_rate_cents: number;
  sent_count: number;
  authorized_count: number;
  approval_conversion_pct: number;
}

export interface AdvisorPerformanceResponse {
  from: string;
  to: string;
  advisors: AdvisorPerformanceRow[];
}

export interface CustomerStatementInvoiceRow {
  invoice_id: string;
  invoice_number: number;
  ro_id: string;
  ro_number: number;
  finalized_at: string;
  due_date?: string | null;
  days_past_due: number;
  grand_total_cents: number;
  amount_paid_cents: number;
  balance_due_cents: number;
  status: string;
}

export interface CustomerStatementResponse {
  customer: Customer & {
    display_name: string;
    is_fleet?: boolean;
    net_terms_days?: number;
    credit_limit_cents?: number | null;
    billing_email?: string | null;
    account_code?: string | null;
  };
  as_of: string;
  total_ar_cents: number;
  aging: {
    current_cents: number;
    days_1_30_cents: number;
    days_31_60_cents: number;
    days_61_90_cents: number;
    days_90_plus_cents: number;
  };
  open_invoices: CustomerStatementInvoiceRow[];
  recent_payments: Array<{
    id: string;
    invoice_id: string;
    invoice_number?: number;
    tender_type: TenderType;
    amount_cents: number;
    settled_at: string | null;
    auth_code?: string | null;
  }>;
}

export interface BatchPaymentInput {
  amount_cents: number;
  provider?: PaymentProviderType;
  tender_type?: TenderType;
  card_last4?: string | null;
  auth_code?: string | null;
  reference?: string | null;
  invoice_ids?: string[];
}

export interface BatchPaymentAllocation {
  invoice_id: string;
  invoice_number: number;
  applied_cents: number;
  remaining_balance_cents: number;
  status: string;
}

export interface BatchPaymentResponse {
  batch_id?: string;
  total_applied_cents: number;
  unapplied_cents?: number;
  allocations: BatchPaymentAllocation[];
  payments?: Payment[];
  idempotent_replay?: boolean;
}

export interface VehicleServiceSpecRecord {
  id: string;
  year_from: number | null;
  year_to: number | null;
  make: string;
  model: string;
  engine: string | null;
  oil_viscosity: string | null;
  oil_capacity_quarts: number | string | null;
  oil_filter_part: string | null;
  drain_plug_torque_ft_lb: number | null;
  lug_nut_torque_ft_lb: number | null;
  tire_psi_front: number | null;
  tire_psi_rear: number | null;
  coolant_spec: string | null;
  transmission_fluid_spec?: string | null;
  brake_fluid_spec?: string | null;
  fuel_type?: string | null;
  spark_plug_gap_in: string | null;
  battery_bci_group: string | null;
  notes: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface VehicleSpecsLookupResponse {
  matched: boolean;
  spec: VehicleServiceSpecRecord | null;
  candidates?: VehicleServiceSpecRecord[];
}

export interface UpsertVehicleSpecsInput {
  year_from: number;
  year_to?: number;
  make: string;
  model: string;
  engine?: string | null;
  oil_viscosity?: string | null;
  oil_capacity_quarts?: number | string | null;
  oil_filter_part?: string | null;
  drain_plug_torque_ft_lb?: number | null;
  lug_nut_torque_ft_lb?: number | null;
  tire_psi_front?: number | null;
  tire_psi_rear?: number | null;
  coolant_spec?: string | null;
  transmission_fluid_spec?: string | null;
  brake_fluid_spec?: string | null;
  fuel_type?: string | null;
  spark_plug_gap_in?: string | null;
  battery_bci_group?: string | null;
  notes?: string | null;
}

// ---------------------------------------------------------------------------
// Typed API Helpers
// ---------------------------------------------------------------------------

export type {
  AcceptInviteBody,
  AuthMethod,
  ChangePasswordBody,
  CreateTeamMemberBody,
  CreateTeamMemberResponse,
  InvitePreviewResponse,
  PermissionCategory,
  PermissionCode,
  PermissionOverrides,
  PinLoginBody,
  ResetMemberPasswordBody,
  ResetMemberPasswordResponse,
  SetPinBody,
  StaffOnboardingMode,
  TeamMemberDetailDto,
  TeamMembersListResponse,
  UpdateTeamMemberBody,
};

export const authApi = {
  login: (input: { email: string; password: string; shop_id?: string }) =>
    apiFetch<AuthSessionResponse>('/v1/auth/login', {
      method: 'POST',
      body: input,
    }),
  pinLogin: (input: PinLoginBody) =>
    apiFetch<AuthSessionResponse>('/v1/auth/pin-login', {
      method: 'POST',
      body: input,
    }),
  logout: () =>
    apiFetch<{ ok: boolean }>('/v1/auth/logout', { method: 'POST' }),
  me: () => apiFetch<AuthSessionResponse>('/v1/auth/me'),
  switchShop: (shopId: string) =>
    apiFetch<{
      activeShop: ShopMembershipSummary;
      shops: ShopMembershipSummary[];
      token?: string;
      auth_method?: AuthMethod;
    }>('/v1/auth/switch-shop', {
      method: 'POST',
      body: { shop_id: shopId },
    }),
  changePassword: (body: ChangePasswordBody) =>
    apiFetch<{ ok: boolean; must_change_password?: boolean; auth_method?: AuthMethod }>(
      '/v1/auth/change-password',
      { method: 'POST', body },
    ),
  setPin: (body: SetPinBody) =>
    apiFetch<{ ok: boolean; has_pin: boolean }>('/v1/auth/set-pin', {
      method: 'POST',
      body,
    }),
  getInvite: (token: string) =>
    apiFetch<InvitePreviewResponse>(
      `/v1/public/invites/${encodeURIComponent(token)}`,
    ),
  acceptInvite: (token: string, body: AcceptInviteBody) =>
    apiFetch<AuthSessionResponse>(
      `/v1/public/invites/${encodeURIComponent(token)}/accept`,
      { method: 'POST', body },
    ),
};

export const teamApi = {
  listMembers: () => apiFetch<TeamMembersListResponse>('/v1/team/members'),
  createMember: (body: CreateTeamMemberBody) =>
    apiFetch<CreateTeamMemberResponse>('/v1/team/members', {
      method: 'POST',
      body,
    }),
  updateMember: (userId: string, body: UpdateTeamMemberBody) =>
    apiFetch<{ member: TeamMemberDetailDto }>(
      `/v1/team/members/${encodeURIComponent(userId)}`,
      { method: 'PATCH', body },
    ),
  resetPassword: (userId: string, body: ResetMemberPasswordBody) =>
    apiFetch<ResetMemberPasswordResponse>(
      `/v1/team/members/${encodeURIComponent(userId)}/reset-password`,
      { method: 'POST', body },
    ),
  deactivateMember: (userId: string) =>
    apiFetch<{ member: TeamMemberDetailDto }>(
      `/v1/team/members/${encodeURIComponent(userId)}/deactivate`,
      { method: 'POST', body: {} },
    ),
  reactivateMember: (userId: string) =>
    apiFetch<{ member: TeamMemberDetailDto }>(
      `/v1/team/members/${encodeURIComponent(userId)}/reactivate`,
      { method: 'POST', body: {} },
    ),
};

export const intakeApi = {
  decodeVin: (vin: string, includeSafetyAlerts = true) =>
    apiFetch<VinDecodeApiResponse>('/v1/intake/vin-decode', {
      method: 'POST',
      body: { vin, include_safety_alerts: includeSafetyAlerts },
    }),
  listCustomers: (q?: string) =>
    apiFetch<{ customers: Customer[] }>(
      `/v1/customers${q ? `?q=${encodeURIComponent(q)}` : ''}`,
    ),
  createCustomer: (input: {
    customer_type?: 'RETAIL' | 'FLEET';
    first_name: string;
    last_name: string;
    company_name?: string | null;
    phone_e164?: string | null;
    email?: string | null;
    sms_opt_in?: boolean;
    tax_exempt?: boolean;
    fee_exempt?: boolean;
  }) =>
    apiFetch<{ customer: Customer }>('/v1/customers', {
      method: 'POST',
      body: input,
    }),
  listVehicles: (params?: { customer_id?: string; vin?: string }) => {
    const qs = new URLSearchParams();
    if (params?.customer_id) qs.set('customer_id', params.customer_id);
    if (params?.vin) qs.set('vin', params.vin);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<{ vehicles: Vehicle[] }>(`/v1/vehicles${suffix}`);
  },
  createVehicle: (input: {
    customer_id: string;
    vin?: string | null;
    license_plate?: string | null;
    plate_state?: string | null;
    year?: number | null;
    make?: string | null;
    model?: string | null;
    trim?: string | null;
    engine?: string | null;
    transmission?: string | null;
    drivetrain?: string | null;
    odometer_last?: number | null;
    odometer_unit?: 'MI' | 'KM';
    nhtsa_decode_jsonb?: Record<string, unknown> | null;
  }) =>
    apiFetch<{ vehicle: Vehicle }>('/v1/vehicles', {
      method: 'POST',
      body: input,
    }),
  createRepairOrder: (input: {
    customer_id: string;
    vehicle_id: string;
    bay_label?: string | null;
    key_tag?: string | null;
    is_waiter?: boolean;
    odometer_in?: number | null;
    customer_concern?: string | null;
    old_parts_return_pref?: OldPartsReturnPref;
    promised_at?: string | null;
    create_initial_job?: boolean;
    initial_job_title?: string;
  }) =>
    apiFetch<{ repair_order: RepairOrder }>('/v1/repair-orders', {
      method: 'POST',
      body: input,
    }),
};

export const dispatchApi = {
  list: (params?: {
    lane_status?: RoLaneStatus;
    is_waiter?: boolean;
    q?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.lane_status) qs.set('lane_status', params.lane_status);
    if (params?.is_waiter !== undefined)
      qs.set('is_waiter', String(params.is_waiter));
    if (params?.q) qs.set('q', params.q);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<{
      cards: DispatchCard[];
      repair_orders?: DispatchCard[];
      open_wip_cents?: number;
      pending_kiosk_dropoffs_count?: number;
      pending_kiosk_dropoffs?: Array<{
        id: string;
        key_tag_code: string;
        status: string;
        customer_name?: string;
      }>;
    }>(`/v1/dispatch${suffix}`);
  },
};

export const roApi = {
  get: (roId: string) =>
    apiFetch<RepairOrderDetailResponse>(`/v1/repair-orders/${roId}`),
  update: (
    roId: string,
    patch: Partial<{
      expected_version: number;
      lane_status: RoLaneStatus;
      bay_label: string | null;
      key_tag: string | null;
      is_waiter: boolean;
      odometer_in: number | null;
      odometer_out: number | null;
      customer_concern: string | null;
      is_teardown: boolean;
      teardown_meta_jsonb: TeardownMeta | null;
      old_parts_return_pref: OldPartsReturnPref;
      lead_tech_user_id: string | null;
      promised_at: string | null;
    }>,
  ) =>
    apiFetch<RepairOrderDetailResponse>(`/v1/repair-orders/${roId}`, {
      method: 'PATCH',
      body: patch,
    }),
  createJob: (
    roId: string,
    input: {
      title: string;
      customer_description?: string | null;
      option_group_id?: string | null;
      option_tier?: JobOptionTier;
    },
  ) =>
    apiFetch<{ job: Job }>(`/v1/repair-orders/${roId}/jobs`, {
      method: 'POST',
      body: input,
    }),
  addLineItem: (
    roId: string,
    input: {
      job_id: string;
      line_type: LineType;
      part_condition?: PartCondition;
      description: string;
      sku?: string | null;
      brand?: string | null;
      vendor_id?: string | null;
      inventory_item_id?: string | null;
      qty?: number;
      billed_hours?: number;
      flagged_hours?: number;
      unit_cost_cents?: number;
      unit_price_cents?: number;
      core_cost_cents?: number;
      core_price_cents?: number;
      discount_cents?: number;
      discount_tax_scope?: DiscountTaxScope | null;
      is_taxable?: boolean;
      tax_category?: TaxCategory;
      expected_version?: number;
    },
  ) =>
    apiFetch<{ line_item: LineItem; financials?: RoFinancialSummary }>(
      `/v1/repair-orders/${roId}/line-items`,
      { method: 'POST', body: input },
    ),
  updateLineItem: (
    roId: string,
    lineItemId: string,
    patch: Record<string, unknown> & { expected_version?: number },
  ) =>
    apiFetch<{ line_item: LineItem; financials?: RoFinancialSummary }>(
      `/v1/repair-orders/${roId}/line-items/${lineItemId}`,
      { method: 'PATCH', body: patch },
    ),
  deleteLineItem: (roId: string, lineItemId: string) =>
    apiFetch<{ ok: boolean }>(
      `/v1/repair-orders/${roId}/line-items/${lineItemId}`,
      { method: 'DELETE' },
    ),
  listCannedJobs: () =>
    apiFetch<{ canned_jobs: CannedJobSummary[] }>('/v1/canned-jobs'),
  applyCannedJob: (roId: string, cannedJobId: string) =>
    apiFetch<RepairOrderDetailResponse>(
      `/v1/repair-orders/${roId}/apply-canned-job`,
      {
        method: 'POST',
        body: { canned_job_id: cannedJobId },
      },
    ),
  createRevision: (
    roId: string,
    input?: {
      revision_type?: RoRevisionType;
      teardown_meta?: TeardownMeta;
      expires_in_hours?: number;
    },
  ) =>
    apiFetch<CreateRevisionResponse>(`/v1/repair-orders/${roId}/revisions`, {
      method: 'POST',
      body: input ?? {},
    }),
  getApprovalPreview: (roId: string) =>
    apiFetch<CustomerApprovalPreviewDto>(
      `/v1/repair-orders/${encodeURIComponent(roId)}/approval-preview`,
    ),
  reissueApprovalLink: (roId: string) =>
    apiFetch<CustomerApprovalPreviewDto>(
      `/v1/repair-orders/${encodeURIComponent(roId)}/reissue-approval-link`,
      { method: 'POST', body: {} },
    ),
  recordManualAuthorization: (
    roId: string,
    input: {
      ro_revision_id: string;
      channel: AuthorizationChannel;
      authorizer_name: string;
      authorizer_contact: string;
      old_parts_return_ack: OldPartsReturnPref;
    },
  ) =>
    apiFetch<{ authorization: AuthorizationEvent }>(
      `/v1/repair-orders/${roId}/authorizations`,
      { method: 'POST', body: input },
    ),
  applyPromo: (
    roId: string,
    input: ApplyRoPromoBody,
    idempotencyKey = generateIdempotencyKey(),
  ) =>
    apiFetch<
      RepairOrderDetailResponse & {
        applied_promo?: PromoCouponDto | null;
        promo_discount_cents?: number;
        idempotent_replay?: boolean;
      }
    >(`/v1/repair-orders/${encodeURIComponent(roId)}/apply-promo`, {
      method: 'POST',
      body: input,
      idempotencyKey,
    }),
};

export const repairOrdersApi = roApi;

export const dviApi = {
  getOrCreateForRo: (roId: string) =>
    apiFetch<{
      inspection: Inspection & {
        measurements_jsonb?: VehicleHealthMeasurements;
      };
      items: InspectionItem[];
      media: InspectionMedia[];
      measurements?: VehicleHealthMeasurements;
      dtcs?: DiagnosticTroubleCode[];
    }>(`/v1/repair-orders/${roId}/inspection`),
  createForRo: (
    roId: string,
    input?: { template_name?: string; mode?: 'QUICK_CHECK' | 'FULL_DVI' },
  ) =>
    apiFetch<{ inspection: Inspection; items: InspectionItem[] }>(
      `/v1/repair-orders/${roId}/inspection`,
      { method: 'POST', body: input ?? {} },
    ),
  patchItem: (
    inspectionId: string,
    itemId: string,
    patch: SparseInspectionItemPatch,
  ) =>
    apiFetch<{ item: InspectionItem }>(
      `/v1/inspections/${inspectionId}/items/${itemId}`,
      { method: 'PATCH', body: patch },
    ),
  updateMeasurements: (
    inspectionId: string,
    measurements: VehicleHealthMeasurements,
  ) =>
    apiFetch<{
      inspection: Inspection;
      measurements: VehicleHealthMeasurements;
    }>(`/v1/inspections/${encodeURIComponent(inspectionId)}/measurements`, {
      method: 'PATCH',
      body: measurements,
    }),
  addDtcs: (
    inspectionId: string,
    input: {
      code?: string;
      description?: string;
      system?: DtcSystem;
      severity?: DtcSeverity;
      status?: DtcStatus;
      freeze_frame_note?: string | null;
      scan_tool_source?: string | null;
      scan_text?: string;
    },
  ) =>
    apiFetch<{ dtcs: DiagnosticTroubleCode[]; added_count: number }>(
      `/v1/inspections/${encodeURIComponent(inspectionId)}/dtcs`,
      { method: 'POST', body: input },
    ),
  deleteDtc: (inspectionId: string, dtcId: string) =>
    apiFetch<{ ok: boolean }>(
      `/v1/inspections/${encodeURIComponent(inspectionId)}/dtcs/${encodeURIComponent(dtcId)}`,
      { method: 'DELETE' },
    ),
  createJobFromDtc: (
    inspectionId: string,
    dtcId: string,
    input?: { billed_hours?: number; title?: string },
  ) =>
    apiFetch<{ dtc: DiagnosticTroubleCode; job: Job; ro_totals?: unknown }>(
      `/v1/inspections/${encodeURIComponent(inspectionId)}/dtcs/${encodeURIComponent(dtcId)}/create-job`,
      { method: 'POST', body: input ?? {} },
    ),
  submit: (inspectionId: string, techSummary?: string) =>
    apiFetch<{ inspection: Inspection }>(
      `/v1/inspections/${inspectionId}/submit`,
      { method: 'POST', body: { tech_summary: techSummary ?? null } },
    ),
};

export const mediaApi = {
  initMultipart: (input: {
    inspection_id: string;
    inspection_item_id: string | null;
    client_media_uuid: string;
    media_type: 'PHOTO' | 'VIDEO';
    mime_type: string;
    byte_size: number;
    duration_sec?: number | null;
    annotation_jsonb?: Record<string, unknown> | null;
  }) =>
    apiFetch<MultipartInitResponse>('/v1/media/multipart/init', {
      method: 'POST',
      body: input,
    }),
  uploadPart: async (
    uploadUrl: string,
    chunk: Blob,
  ): Promise<{ partNumber?: number; eTag: string }> => {
    const resolvedUrl = uploadUrl.startsWith('http')
      ? uploadUrl
      : buildApiUrl(uploadUrl.replace(/^\/api(?=\/)/, ''));
    const res = await fetch(resolvedUrl, {
      method: 'PUT',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/octet-stream',
      },
      body: chunk,
    });
    if (!res.ok) {
      throw new ApiError(
        res.status,
        'MEDIA_PART_UPLOAD_FAILED',
        `Part upload failed with HTTP ${res.status}`,
      );
    }
    const eTag = (res.headers.get('ETag') ?? res.headers.get('etag') ?? '').replace(/"/g, '');
    return { eTag };
  },
  getUploadStatus: (mediaId: string) =>
    apiFetch<MultipartStatusResponse>(
      `/v1/media/${encodeURIComponent(mediaId)}/upload-status`,
    ),
  completeMultipart: (
    mediaId: string,
    parts: Array<{ partNumber: number; eTag: string }>,
  ) =>
    apiFetch<{ media: InspectionMedia }>(
      `/v1/media/${encodeURIComponent(mediaId)}/complete`,
      { method: 'POST', body: { parts } },
    ),
};

export const partsApi = {
  listPurchaseOrders: (roId?: string) =>
    apiFetch<{ purchase_orders: Array<PurchaseOrder & { lines?: PoLine[] }> }>(
      `/v1/purchase-orders${roId ? `?ro_id=${encodeURIComponent(roId)}` : ''}`,
    ),
  createPurchaseOrder: (input: {
    vendor_id: string;
    ro_id?: string | null;
    lines: Array<{
      ro_line_item_id?: string | null;
      sku?: string | null;
      brand?: string | null;
      description: string;
      qty_ordered: number;
      unit_cost_cents: number;
      core_cost_cents?: number;
    }>;
  }) =>
    apiFetch<{ purchase_order: PurchaseOrder; lines: PoLine[] }>(
      '/v1/purchase-orders',
      { method: 'POST', body: input },
    ),
  submitPurchaseOrder: (
    poId: string,
    idempotencyKey = generateIdempotencyKey(),
  ) =>
    apiFetch<{ purchase_order: PurchaseOrder }>(
      `/v1/purchase-orders/${poId}/submit`,
      { method: 'POST', idempotencyKey },
    ),
  receivePurchaseOrder: (
    poId: string,
    input: {
      lines: Array<{
        po_line_id: string;
        outcome: 'EXACT' | 'SHORT_SHIP' | 'BACKORDER' | 'DAMAGED_RMA';
        qty_received: number;
        bin_location?: string | null;
        notes?: string | null;
      }>;
    },
  ) =>
    apiFetch<{ purchase_order: PurchaseOrder; lines: PoLine[] }>(
      `/v1/purchase-orders/${poId}/receive`,
      { method: 'POST', body: input },
    ),
  listCoreReturns: (status?: CoreVendorStatus) =>
    apiFetch<{ core_returns: CoreReturn[] }>(
      `/v1/core-returns${status ? `?vendor_status=${encodeURIComponent(status)}` : ''}`,
    ),
  updateCoreReturn: (
    coreReturnId: string,
    patch: {
      customer_status?: CoreCustomerStatus;
      vendor_status?: CoreVendorStatus;
      vendor_credit_memo_no?: string | null;
      pickup_driver_name?: string | null;
      issue_customer_credit_memo?: boolean;
    },
  ) =>
    apiFetch<{ core_return: CoreReturn; credit_memo?: unknown }>(
      `/v1/core-returns/${coreReturnId}`,
      { method: 'PATCH', body: patch },
    ),
  listInventory: (q?: string) =>
    apiFetch<{ items: InventoryItemSummary[] }>(
      `/v1/inventory${q ? `?q=${encodeURIComponent(q)}` : ''}`,
    ),
  listVendors: () => apiFetch<{ vendors: Vendor[] }>('/v1/vendors'),
  getDelivery: (poId: string) =>
    apiFetch<PoDeliveryStatusResponse>(
      `/v1/purchase-orders/${encodeURIComponent(poId)}/delivery`,
    ),
  updateDelivery: (poId: string, patch: UpdatePoDeliveryBody) =>
    apiFetch<PoDeliveryStatusResponse>(
      `/v1/purchase-orders/${encodeURIComponent(poId)}/delivery`,
      { method: 'PATCH', body: patch },
    ),
};

export const bayApi = {
  getQueue: () => apiFetch<{ queue: BayQueueItem[] }>('/v1/bay/queue'),
  startTimer: (input: { ro_id: string; job_id: string }) =>
    apiFetch<{ activeTimer: TechTimeEntry }>(
      '/v1/tech/timers/start',
      { method: 'POST', body: input },
    ),
  pauseTimer: (input?: {
    entry_id?: string;
    break_kind?: 'NON_PRODUCTIVE_BREAK' | 'REST_BREAK' | 'MEAL_BREAK';
    start_break?: boolean;
  }) =>
    apiFetch<{ pausedTimer: TechTimeEntry | null }>(
      '/v1/tech/timers/pause',
      { method: 'POST', body: input ?? {} },
    ),
  flagJobComplete: (jobId: string, flaggedHours?: number) =>
    apiFetch<{ job: Job; timeEntry: TechTimeEntry }>(
      `/v1/tech/jobs/${jobId}/flag-complete`,
      { method: 'POST', body: { flagged_hours: flaggedHours } },
    ),
  getTimecard: () =>
    apiFetch<TechTimecardResponse & Partial<TechShiftStateDto>>('/v1/tech/timecard'),
  clockInShift: (body: ShiftClockBody = {}) =>
    apiFetch<{ already_active: boolean; shift_entry: TechShiftEntryDto } & TechShiftStateDto>(
      '/v1/tech/shift/clock-in',
      { method: 'POST', body },
    ),
  clockOutShift: (body: ShiftClockBody = {}) =>
    apiFetch<
      {
        shift_entry: TechShiftEntryDto;
        closed_job_timers: number;
        closed_breaks: number;
      } & TechShiftStateDto
    >('/v1/tech/shift/clock-out', { method: 'POST', body }),
  startBreak: (body: ShiftBreakBody = { break_kind: 'REST_BREAK' }) =>
    apiFetch<{ break_entry: TechShiftEntryDto } & TechShiftStateDto>(
      '/v1/tech/shift/break-start',
      { method: 'POST', body },
    ),
  endBreak: () =>
    apiFetch<{ break_entry: TechShiftEntryDto } & TechShiftStateDto>(
      '/v1/tech/shift/break-end',
      { method: 'POST', body: {} },
    ),
};

export const portalApi = {
  get: (token: string) =>
    apiFetch<PortalApprovalDTO>(`/v1/portal/${encodeURIComponent(token)}`),
  authorize: (
    token: string,
    input: {
      authorizer_name: string;
      authorizer_contact?: string;
      signature_svg: string;
      old_parts_return_ack: OldPartsReturnPref;
      approved_job_ids: string[];
      declined_job_ids?: string[];
    },
    idempotencyKey = generateIdempotencyKey(),
  ) =>
    apiFetch<{
      authorized: boolean;
      authorization_event: AuthorizationEvent;
      promised_at: string | null;
    }>(`/v1/portal/${encodeURIComponent(token)}/authorize`, {
      method: 'POST',
      body: input,
      idempotencyKey,
    }),
  checkout: (
    token: string,
    input?: { amount_cents?: number; return_url?: string },
    idempotencyKey = generateIdempotencyKey(),
  ) =>
    apiFetch<PortalCheckoutResponse>(
      `/v1/portal/${encodeURIComponent(token)}/checkout`,
      {
        method: 'POST',
        body: input ?? {},
        idempotencyKey,
      },
    ),
  getReviewEligibility: (token: string) =>
    apiFetch<PortalReviewEligibilityResponse>(
      `/v1/portal/${encodeURIComponent(token)}/review-eligibility`,
    ),
  submitReview: (token: string, input: CreatePortalReviewBody) =>
    apiFetch<{ review: PublicCustomerReviewDTO }>(
      `/v1/portal/${encodeURIComponent(token)}/review`,
      { method: 'POST', body: input },
    ),
};

export const invoiceApi = {
  finalizeForRo: (roId: string, input: { odometer_out?: number | null }) =>
    apiFetch<{ invoice: Invoice }>(
      `/v1/repair-orders/${roId}/finalize-invoice`,
      { method: 'POST', body: input },
    ),
  get: (invoiceId: string) =>
    apiFetch<{ invoice: Invoice; payments: Payment[] }>(
      `/v1/invoices/${invoiceId}`,
    ),
  recordPayment: (
    invoiceId: string,
    input: {
      provider: PaymentProviderType;
      tender_type: TenderType;
      amount_cents: number;
      tip_cents?: number;
      card_last4?: string | null;
      auth_code?: string | null;
    },
    idempotencyKey = generateIdempotencyKey(),
  ) =>
    apiFetch<{ payment: Payment; invoice: Invoice }>(
      `/v1/invoices/${invoiceId}/payments`,
      { method: 'POST', body: input, idempotencyKey },
    ),
};

export const exportApi = {
  getAccountingExportUrl: (format: 'csv' | 'iif') =>
    buildApiUrl(`/v1/exports/accounting?format=${format}`),
  getFullBackupUrl: () => buildApiUrl('/v1/exports/backup'),
  downloadAccounting: (format: 'csv' | 'iif') =>
    apiFetch<string>(`/v1/exports/accounting?format=${format}`),
  downloadBackup: () =>
    apiFetch<Record<string, unknown>>('/v1/exports/backup'),
};

export const settingsApi = {
  getSettings: () => apiFetch<ShopSettingsResponse>('/v1/shop/settings'),
  updateSettings: (input: UpdateShopSettingsInput) =>
    apiFetch<ShopSettingsResponse>('/v1/shop/settings', {
      method: 'PATCH',
      body: input,
    }),
  getTeam: () => apiFetch<{ team: TeamMemberSummary[] }>('/v1/team'),
  getNetworkInfo: () =>
    apiFetch<ShopNetworkInfoResponse>('/v1/shop/network-info'),
  uploadLogo: (input: File | Blob | { data_url: string }) => {
    if (
      (typeof File !== 'undefined' && input instanceof File) ||
      (typeof Blob !== 'undefined' && input instanceof Blob)
    ) {
      const form = new FormData();
      form.append('file', input);
      return apiFetch<{ logo_url: string }>('/v1/shop/logo', {
        method: 'POST',
        body: form,
      });
    }
    return apiFetch<{ logo_url: string }>('/v1/shop/logo', {
      method: 'POST',
      body: input,
    });
  },
  deleteLogo: () =>
    apiFetch<{ ok: boolean }>('/v1/shop/logo', {
      method: 'DELETE',
    }),
  listCannedJobs: () =>
    apiFetch<{ canned_jobs: CannedJobDetail[] }>('/v1/canned-jobs'),
  createCannedJob: (input: {
    code: string;
    title: string;
    category?: string | null;
    customer_description?: string | null;
    default_hours: number;
    is_smart_job?: boolean;
    lines?: CannedJobLineDetail[];
  }) =>
    apiFetch<{ canned_job: CannedJobDetail }>('/v1/canned-jobs', {
      method: 'POST',
      body: input,
    }),
  updateCannedJob: (
    id: string,
    input: Partial<{
      code: string;
      title: string;
      category: string | null;
      customer_description: string | null;
      default_hours: number;
      is_smart_job: boolean;
      is_active: boolean;
      lines: CannedJobLineDetail[];
    }>,
  ) =>
    apiFetch<{ canned_job: CannedJobDetail }>(
      `/v1/canned-jobs/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: input,
      },
    ),
  deleteCannedJob: (id: string) =>
    apiFetch<{ ok: boolean }>(`/v1/canned-jobs/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  listMechanics: () =>
    apiFetch<{ mechanics: ShopMechanicProfileRow[] }>('/v1/shop/mechanics'),
  upsertMechanic: (userId: string, input: UpsertMechanicProfileBody) =>
    apiFetch<{ mechanic: ShopMechanicProfileRow }>(
      `/v1/shop/mechanics/${encodeURIComponent(userId)}`,
      { method: 'PATCH', body: input },
    ),
  listReviews: () => apiFetch<ShopReviewsResponse>('/v1/shop/reviews'),
  moderateReview: (reviewId: string, input: ModerateCustomerReviewBody) =>
    apiFetch<{ review: ShopReviewsResponse['reviews'][number] }>(
      `/v1/shop/reviews/${encodeURIComponent(reviewId)}`,
      { method: 'PATCH', body: input },
    ),
};

export const importApi = {
  listPresets: () =>
    apiFetch<{ presets: ImportPresetInfo[] }>('/v1/import/presets'),
  dryRun: (input: {
    source_system: ImportSourceSystem;
    csv_text?: string;
    payload?: unknown;
    filename?: string;
  }) =>
    apiFetch<ImportDryRunResult>('/v1/import/dry-run', {
      method: 'POST',
      body: input,
    }),
  commit: (input: {
    dry_run_id?: string;
    source_system?: ImportSourceSystem;
    csv_text?: string;
    payload?: unknown;
    ro_number_offset?: number;
    invoice_number_offset?: number;
  }) =>
    apiFetch<ImportCommitResult>('/v1/import/commit', {
      method: 'POST',
      body: input,
    }),
  searchArchive: (q?: string) =>
    apiFetch<{ items: LegacyRoArchiveItem[] }>(
      `/v1/legacy-archive${q ? `?q=${encodeURIComponent(q)}` : ''}`,
    ),
};

export const manualsApi = {
  list: () => apiFetch<{ manuals: ShopFsmManual[] }>('/v1/manuals'),
  upload: (
    input:
      | {
          title: string;
          make?: string | null;
          model_year_range?: string | null;
          content_text: string;
          filename?: string;
        }
      | FormData,
  ) =>
    apiFetch<{ manual: ShopFsmManual }>('/v1/manuals', {
      method: 'POST',
      body: input,
    }),
  search: (q: string, make?: string) =>
    apiFetch<{ matches: FsmSearchMatch[] }>(
      `/v1/manuals/search?q=${encodeURIComponent(q)}${
        make ? `&make=${encodeURIComponent(make)}` : ''
      }`,
    ),
  remove: (id: string) =>
    apiFetch<{ ok: boolean }>(`/v1/manuals/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
};

export type PrintData = PrintPayloadDTO;

export const printApi = {
  getPrintPayload: (roId: string) =>
    apiFetch<PrintPayloadDTO>(
      `/v1/repair-orders/${encodeURIComponent(roId)}/print-payload`,
    ),
};

export const reportsApi = {
  getKpi: (params?: { from?: string; to?: string }) => {
    const qs = new URLSearchParams();
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<KpiReportResponse>(`/v1/reports/kpi${suffix}`);
  },
  getPayroll: (params?: { from?: string; to?: string }) => {
    const qs = new URLSearchParams();
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<PayrollReportResponse>(`/v1/reports/payroll${suffix}`);
  },
  getPayrollCsvUrl: (params?: { from?: string; to?: string }) => {
    const qs = new URLSearchParams();
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return buildApiUrl(`/v1/reports/payroll.csv${suffix}`);
  },
  getArAging: () => apiFetch<ArAgingReportResponse>('/v1/reports/ar-aging'),
  getTechEfficiency: (params?: { from?: string; to?: string }) => {
    const qs = new URLSearchParams();
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<TechEfficiencyReportResponse>(
      `/v1/reports/tech-efficiency${suffix}`,
    );
  },
  getTrends: (params?: { from?: string; to?: string }) => {
    const qs = new URLSearchParams();
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<ReportTrendsResponse>(`/v1/reports/trends${suffix}`);
  },
  orgRollup: (params?: { from?: string; to?: string }) => {
    const qs = new URLSearchParams();
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<OrgRollupResponse>(`/v1/reports/org-rollup${suffix}`);
  },
  salesTax: (params?: { from?: string; to?: string; month?: string }) => {
    const qs = new URLSearchParams();
    if (params?.month) qs.set('month', params.month);
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<SalesTaxReportResponse>(`/v1/reports/sales-tax${suffix}`);
  },
  salesTaxCsvUrl: (params?: { from?: string; to?: string; month?: string }) => {
    const qs = new URLSearchParams();
    qs.set('format', 'csv');
    if (params?.month) qs.set('month', params.month);
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    return buildApiUrl(`/v1/reports/sales-tax?${qs.toString()}`);
  },
  advisorPerformance: (params?: { from?: string; to?: string }) => {
    const qs = new URLSearchParams();
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<AdvisorPerformanceResponse>(
      `/v1/reports/advisor-performance${suffix}`,
    );
  },
};

export const crmApi = {
  listCustomers: (params?: { q?: string; type?: 'RETAIL' | 'FLEET' }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set('q', params.q);
    if (params?.type) qs.set('type', params.type);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<{ customers: CrmCustomerListItem[] }>(
      `/v1/customers${suffix}`,
    );
  },
  getCustomerTimeline: (customerId: string) =>
    apiFetch<CrmTimelineResponse>(
      `/v1/customers/${encodeURIComponent(customerId)}/timeline`,
    ),
  getVehicleHistory: (vehicleId: string) =>
    apiFetch<VehicleHistoryResponse>(
      `/v1/vehicles/${encodeURIComponent(vehicleId)}/history`,
    ),
  updateVehicle: (
    vehicleId: string,
    patch: {
      override_labor_rate_cents?: number | null;
      odometer_last?: number | null;
      license_plate?: string | null;
      plate_state?: string | null;
      notes?: string | null;
      expected_version?: number;
    },
  ) =>
    apiFetch<{ vehicle: Vehicle }>(
      `/v1/vehicles/${encodeURIComponent(vehicleId)}`,
      { method: 'PATCH', body: patch },
    ),
  requoteDeclined: (
    roId: string,
    input: { job_id: string; target_ro_id?: string | null },
  ) =>
    apiFetch<{ ro: RepairOrder; job: Job; created_new_ro?: boolean }>(
      `/v1/repair-orders/${encodeURIComponent(roId)}/requote-declined`,
      { method: 'POST', body: input },
    ),
  customerStatement: (customerId: string) =>
    apiFetch<CustomerStatementResponse>(
      `/v1/customers/${encodeURIComponent(customerId)}/statement`,
    ),
  batchPayment: (
    customerId: string,
    input: BatchPaymentInput,
    idempotencyKey: string = generateIdempotencyKey(),
  ) =>
    apiFetch<BatchPaymentResponse>(
      `/v1/customers/${encodeURIComponent(customerId)}/batch-payment`,
      {
        method: 'POST',
        body: input,
        idempotencyKey,
      },
    ),
};

export const scheduleApi = {
  listAppointments: (params?: {
    from?: string;
    to?: string;
    status?: AppointmentStatus;
    bay_label?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    if (params?.status) qs.set('status', params.status);
    if (params?.bay_label) qs.set('bay_label', params.bay_label);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<{ appointments: AppointmentRecord[] }>(
      `/v1/appointments${suffix}`,
    );
  },
  createAppointment: (input: {
    customer_id: string;
    vehicle_id: string;
    advisor_user_id?: string | null;
    tech_user_id?: string | null;
    bay_label?: string | null;
    scheduled_start: string;
    scheduled_end: string;
    estimated_hours?: number;
    is_waiter?: boolean;
    concern_summary?: string | null;
    notes?: string | null;
  }) =>
    apiFetch<{ appointment: AppointmentRecord }>('/v1/appointments', {
      method: 'POST',
      body: input,
    }),
  updateAppointment: (
    id: string,
    patch: Partial<{
      bay_label: string | null;
      tech_user_id: string | null;
      advisor_user_id: string | null;
      scheduled_start: string;
      scheduled_end: string;
      estimated_hours: number;
      is_waiter: boolean;
      status: AppointmentStatus;
      concern_summary: string | null;
      notes: string | null;
      expected_version: number;
    }>,
  ) =>
    apiFetch<{ appointment: AppointmentRecord }>(
      `/v1/appointments/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: patch },
    ),
  checkInAppointment: (
    id: string,
    input?: {
      bay_label?: string | null;
      key_tag?: string | null;
      odometer_in?: number | null;
    },
  ) =>
    apiFetch<{ appointment: AppointmentRecord; repair_order: RepairOrder }>(
      `/v1/appointments/${encodeURIComponent(id)}/check-in`,
      { method: 'POST', body: input ?? {} },
    ),
  confirm: (
    id: string,
    input?: {
      bay_label?: string | null;
      tech_user_id?: string | null;
      advisor_user_id?: string | null;
      scheduled_start?: string;
      scheduled_end?: string;
    },
  ) =>
    apiFetch<{ appointment: AppointmentRecord }>(
      `/v1/appointments/${encodeURIComponent(id)}/confirm`,
      { method: 'POST', body: input ?? {} },
    ),
};

export const appointmentsApi = {
  ...scheduleApi,
};

export const commsApi = {
  listMessages: (params?: {
    ro_id?: string;
    customer_id?: string;
    advisor_id?: string;
    unread_only?: boolean;
  }) => {
    const qs = new URLSearchParams();
    if (params?.ro_id) qs.set('ro_id', params.ro_id);
    if (params?.customer_id) qs.set('customer_id', params.customer_id);
    if (params?.advisor_id) qs.set('advisor_id', params.advisor_id);
    if (params?.unread_only) qs.set('unread_only', 'true');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<{ messages: CustomerMessageRecord[] }>(
      `/v1/messages${suffix}`,
    );
  },
  sendMessage: (input: {
    ro_id?: string | null;
    customer_id: string;
    advisor_user_id?: string | null;
    direction?: MessageDirection;
    channel?: MessageChannel;
    body: string;
    from_contact?: string | null;
    to_contact?: string | null;
  }) =>
    apiFetch<{ message: CustomerMessageRecord; smsShareUri?: string }>(
      '/v1/messages',
      { method: 'POST', body: input },
    ),
  markRead: (id: string) =>
    apiFetch<{ message: CustomerMessageRecord }>(
      `/v1/messages/${encodeURIComponent(id)}/read`,
      { method: 'PATCH', body: {} },
    ),
};

export const integrationsApi = {
  save: (
    provider: IntegrationProvider,
    input: {
      config: Record<string, string>;
      account_label?: string | null;
      is_active?: boolean;
    },
  ) =>
    apiFetch<{ integration: ShopIntegrationSummary }>(
      `/v1/shop/integrations/${encodeURIComponent(provider)}`,
      { method: 'PUT', body: input },
    ),
  remove: (provider: IntegrationProvider) =>
    apiFetch<{ ok: boolean }>(
      `/v1/shop/integrations/${encodeURIComponent(provider)}`,
      { method: 'DELETE' },
    ),
};

export const catalogApi = {
  importVendorCsv: (
    vendorId: string,
    input: { csv_text: string; filename?: string },
  ) =>
    apiFetch<VendorCatalogImportResult>(
      `/v1/vendors/${encodeURIComponent(vendorId)}/catalog/import`,
      { method: 'POST', body: input },
    ),
  searchUnified: (q: string, vendorId?: string) => {
    const qs = new URLSearchParams({ q });
    if (vendorId) qs.set('vendor_id', vendorId);
    return apiFetch<{ items: UnifiedCatalogItem[] }>(
      `/v1/parts/catalog-search?${qs.toString()}`,
    );
  },
};

export const stickersApi = {
  getStickers: (
    roId: string,
    params?: {
      interval_miles?: number;
      interval_months?: number;
      oil_spec?: string;
    },
  ) => {
    const qs = new URLSearchParams();
    if (params?.interval_miles !== undefined) {
      qs.set('interval_miles', String(params.interval_miles));
    }
    if (params?.interval_months !== undefined) {
      qs.set('interval_months', String(params.interval_months));
    }
    if (params?.oil_spec) {
      qs.set('oil_spec', params.oil_spec);
    }
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<OilStickerPayload>(
      `/v1/repair-orders/${encodeURIComponent(roId)}/stickers${suffix}`,
    );
  },
};

export const retentionApi = {
  listFollowups: (params?: {
    status?: RetentionFollowupStatus;
    kind?: RetentionFollowupKind;
  }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.kind) qs.set('kind', params.kind);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<RetentionFollowupListResponse>(
      `/v1/retention/followups${suffix}`,
    );
  },
  scan: () =>
    apiFetch<{
      created_count: number;
      total_open_count: number;
      followups: RetentionFollowupRecord[];
    }>('/v1/retention/scan', { method: 'POST', body: {} }),
  send: (
    id: string,
    input?: {
      channel?: 'SMS' | 'EMAIL' | 'CALL_NOTE';
      message_body?: string;
    },
  ) =>
    apiFetch<{
      followup: RetentionFollowupRecord;
      message: CustomerMessageRecord;
      sms_share_uri: string;
    }>(`/v1/retention/followups/${encodeURIComponent(id)}/send`, {
      method: 'POST',
      body: input ?? {},
    }),
  updateStatus: (
    id: string,
    input: {
      status: 'SNOOZED' | 'DISMISSED' | 'OPEN';
      snoozed_until?: string | null;
    },
  ) =>
    apiFetch<{ followup: RetentionFollowupRecord }>(
      `/v1/retention/followups/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: input },
    ),
  book: (
    id: string,
    input?: {
      scheduled_start?: string;
      scheduled_end?: string;
      bay_label?: string | null;
      is_waiter?: boolean;
      estimated_hours?: number;
    },
  ) =>
    apiFetch<{
      followup: RetentionFollowupRecord;
      appointment: AppointmentRecord;
    }>(`/v1/retention/followups/${encodeURIComponent(id)}/book`, {
      method: 'POST',
      body: input ?? {},
    }),
};

export const bookingApi = {
  getPublicShop: (slug: string) =>
    apiFetch<PublicBookingShopResponse>(
      `/v1/public/book/${encodeURIComponent(slug)}`,
    ),
  submitRequest: (slug: string, input: PublicBookingRequestInput) =>
    apiFetch<PublicBookingRequestResponse>(
      `/v1/public/book/${encodeURIComponent(slug)}/requests`,
      { method: 'POST', body: input },
    ),
};

export const backupsApi = {
  list: () =>
    apiFetch<{ snapshots: ShopBackupSnapshotRecord[] }>('/v1/shop/backups'),
  create: (input?: { label?: string }) =>
    apiFetch<{ snapshot: ShopBackupSnapshotRecord }>('/v1/shop/backups', {
      method: 'POST',
      body: input ?? {},
    }),
  getDownloadUrl: (id: string) =>
    buildApiUrl(`/v1/shop/backups/${encodeURIComponent(id)}/download`),
  verify: (id: string) =>
    apiFetch<BackupVerifyResponse>(
      `/v1/shop/backups/${encodeURIComponent(id)}/verify`,
      { method: 'POST', body: {} },
    ),
  restorePreview: (bundle: Record<string, unknown>) =>
    apiFetch<BackupRestoreSummary>('/v1/shop/backups/restore-preview', {
      method: 'POST',
      body: { bundle },
    }),
  restore: (bundle: Record<string, unknown>) =>
    apiFetch<BackupRestoreSummary>('/v1/shop/backups/restore', {
      method: 'POST',
      body: { bundle },
    }),
};

export interface MarketplaceScorecardSummary {
  avg_rating: number | null;
  review_count: number;
  on_time_pct: number | null;
  fitment_accuracy_pct: number | null;
}

export interface MarketplaceSearchOffer {
  id: string;
  source: 'INVENTORY' | 'MARKETPLACE_CATALOG' | 'INTERCHANGE_MATCH';
  vendor_id: string | null;
  vendor_name: string | null;
  supplier_branch_id: string | null;
  branch_name: string | null;
  branch_code: string | null;
  distance_miles: number | null;
  delivery_radius_miles: number | null;
  hotshot_eta_minutes: number | null;
  cutoff_time_local: string | null;
  promised_eta_at: string | null;
  cutoff_passed: boolean;
  delivery_method: DeliveryMethod;
  sku: string;
  part_number: string | null;
  oem_part_number: string | null;
  brand: string | null;
  brand_tier: BrandTier | null;
  description: string;
  unit_cost_cents: number;
  core_cents: number;
  list_price_cents: number | null;
  sell_price_cents: number;
  matrix_tier_label?: string | null;
  in_stock_qty: number | null;
  pack_qty: number;
  marketplace_commission_bps: number;
  estimated_marketplace_fee_cents: number;
  source_type?: InterchangeSourceType | null;
  scorecard: MarketplaceScorecardSummary;
}

export interface MarketplaceSearchResponse {
  query: string;
  normalized_code: string;
  shop_coordinates: { latitude: number | null; longitude: number | null };
  items: MarketplaceSearchOffer[];
}

export interface SupplierBranchRecord {
  id: string;
  shop_id: string;
  vendor_id: string;
  vendor_name?: string;
  branch_code: string;
  branch_name: string;
  address: string | null;
  city: string | null;
  state_code: string | null;
  postal_code: string | null;
  phone: string | null;
  latitude: number | null;
  longitude: number | null;
  delivery_radius_miles: number;
  hotshot_eta_minutes: number;
  cutoff_time_local: string;
  timezone: string;
  supports_hotshot: boolean;
  supports_will_call: boolean;
  marketplace_commission_bps: number;
  is_active: boolean;
}

export interface MarketplaceOrderResponse {
  purchase_order: PurchaseOrder & {
    supplier_branch_id?: string | null;
    delivery_method?: DeliveryMethod;
    tracking_number?: string | null;
    promised_eta_at?: string | null;
    sla_status?: PoSlaStatus;
    marketplace_commission_bps?: number;
    estimated_marketplace_fee_cents?: number;
    po_source?: PoSource;
  };
  lines: PoLine[];
  commission_summary: {
    parts_subtotal_cents: number;
    marketplace_commission_bps: number;
    estimated_marketplace_fee_cents: number;
  };
  idempotent_replay: boolean;
}

export interface PoDeliveryStatusResponse {
  purchase_order: PurchaseOrder & {
    supplier_branch_id?: string | null;
    vendor_name?: string | null;
    branch_name?: string | null;
    delivery_method: DeliveryMethod;
    tracking_number: string | null;
    ordered_at: string | null;
    dispatched_at: string | null;
    delivered_at: string | null;
    promised_eta_at: string | null;
    sla_status: PoSlaStatus;
    effective_sla_status: PoSlaStatus | DispatchPartsSla;
    late_minutes: number;
    marketplace_commission_bps: number;
    estimated_marketplace_fee_cents: number;
    po_source?: PoSource;
  };
  lines: PoLine[];
}

export interface SupplierScorecardRow {
  vendor_id: string;
  vendor_name: string;
  branches: Array<{
    id: string;
    branch_code: string;
    branch_name: string;
    city: string | null;
    hotshot_eta_minutes: number;
    delivery_radius_miles: number;
    marketplace_commission_bps: number;
    cutoff_time_local: string;
  }>;
  total_orders: number;
  delivered_orders: number;
  on_time_orders: number;
  late_orders: number;
  on_time_pct: number | null;
  avg_delivery_variance_minutes: number | null;
  review_count: number;
  avg_rating: number | null;
  fitment_accuracy_pct: number | null;
  comeback_rate_pct: number | null;
  total_parts_spend_cents: number;
  total_estimated_marketplace_fee_cents: number;
}

export interface SupplierPartReviewRecord {
  id: string;
  shop_id: string;
  vendor_id: string;
  vendor_name?: string;
  supplier_branch_id: string | null;
  branch_name?: string | null;
  purchase_order_id: string;
  po_number?: string;
  reviewer_user_id: string;
  reviewer_name?: string;
  rating: number;
  fitment_ok: boolean;
  delivery_on_time: boolean;
  comeback_flag: boolean;
  comment: string | null;
  created_at: string;
}

export interface JobIntelPlaybookRecord {
  id: string;
  shop_id: string;
  make: string | null;
  model: string | null;
  year_from: number | null;
  year_to: number | null;
  engine_pattern: string | null;
  dtc_code: string | null;
  job_keyword: string;
  title: string;
  likely_causes_jsonb: string[];
  pre_bid_gotchas: string[];
  companion_parts_jsonb: CompanionPartHint[];
  tech_steps_jsonb: string[];
  typical_hours: number | null;
  source_type: JobIntelSourceType;
  attribution_text: string | null;
  verified_count: number;
  last_verified_at: string | null;
  created_at: string;
  updated_at: string;
  match_score?: number;
}

export interface JobIntelLaborBenchmark {
  matched_keyword: string | null;
  scope: 'YMM' | 'SHOP_WIDE';
  sample_count: number;
  confidence: 'NONE' | 'LOW' | 'VERIFIED';
  actual_p25_hours: number | null;
  actual_median_hours: number | null;
  actual_p75_hours: number | null;
  billed_median_hours: number | null;
  underbilled_warning: boolean;
}

export interface JobIntelLookupResponse {
  vehicle: {
    year: number | null;
    make: string | null;
    model: string | null;
    engine: string | null;
  };
  dtc_classification: SaeJ2012Classification | null;
  playbooks: JobIntelPlaybookRecord[];
  historical_labor: JobIntelLaborBenchmark;
  nhtsa_signals: {
    degraded: boolean;
    recalls: Array<{
      campaignNumber: string;
      component: string;
      summary: string;
      remedy: string | null;
      parkIt: boolean;
      parkOutside: boolean;
    }>;
    tsbs: Array<{
      tsbId: string;
      nhtsaId: string | null;
      component: string | null;
      summary: string;
      issueDate: string | null;
    }>;
    complaint_clusters: Array<{
      component: string;
      count: number;
      crash_count: number;
      fire_count: number;
      sample_summaries: string[];
    }>;
  };
}

export const marketplaceApi = {
  search: (params?: {
    q?: string;
    oem_part_number?: string;
    vin?: string;
    year?: number;
    make?: string;
    model?: string;
    brand_tier?: BrandTier;
    vendor_id?: string;
    max_radius_miles?: number;
    shop_lat?: number;
    shop_lng?: number;
    in_stock_only?: boolean;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set('q', params.q);
    if (params?.oem_part_number)
      qs.set('oem_part_number', params.oem_part_number);
    if (params?.vin) qs.set('vin', params.vin);
    if (params?.year !== undefined) qs.set('year', String(params.year));
    if (params?.make) qs.set('make', params.make);
    if (params?.model) qs.set('model', params.model);
    if (params?.brand_tier) qs.set('brand_tier', params.brand_tier);
    if (params?.vendor_id) qs.set('vendor_id', params.vendor_id);
    if (params?.max_radius_miles !== undefined)
      qs.set('max_radius_miles', String(params.max_radius_miles));
    if (params?.shop_lat !== undefined)
      qs.set('shop_lat', String(params.shop_lat));
    if (params?.shop_lng !== undefined)
      qs.set('shop_lng', String(params.shop_lng));
    if (params?.in_stock_only !== undefined)
      qs.set('in_stock_only', String(params.in_stock_only));
    if (params?.limit !== undefined) qs.set('limit', String(params.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<MarketplaceSearchResponse>(
      `/v1/marketplace/search${suffix}`,
    );
  },
  listBranches: (vendorId?: string) =>
    apiFetch<{ branches: SupplierBranchRecord[] }>(
      `/v1/marketplace/branches${vendorId ? `?vendor_id=${encodeURIComponent(vendorId)}` : ''}`,
    ),
  createBranch: (input: CreateSupplierBranchBody) =>
    apiFetch<{ branch: SupplierBranchRecord }>('/v1/marketplace/branches', {
      method: 'POST',
      body: input,
    }),
  createInterchange: (input: CreatePartInterchangeBody) =>
    apiFetch<{ interchange: Record<string, unknown> }>(
      '/v1/marketplace/interchange',
      { method: 'POST', body: input },
    ),
  createOrder: (
    input: CreateMarketplaceOrderBody,
    idempotencyKey = generateIdempotencyKey(),
  ) =>
    apiFetch<MarketplaceOrderResponse>('/v1/marketplace/orders', {
      method: 'POST',
      body: input,
      idempotencyKey,
    }),
  getPoDelivery: (poId: string) =>
    apiFetch<PoDeliveryStatusResponse>(
      `/v1/purchase-orders/${encodeURIComponent(poId)}/delivery`,
    ),
  updatePoDelivery: (poId: string, patch: UpdatePoDeliveryBody) =>
    apiFetch<PoDeliveryStatusResponse>(
      `/v1/purchase-orders/${encodeURIComponent(poId)}/delivery`,
      { method: 'PATCH', body: patch },
    ),
  getScorecards: (params?: { window_days?: number; vendor_id?: string }) => {
    const qs = new URLSearchParams();
    if (params?.window_days !== undefined)
      qs.set('window_days', String(params.window_days));
    if (params?.vendor_id) qs.set('vendor_id', params.vendor_id);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<{ window_days: number; scorecards: SupplierScorecardRow[] }>(
      `/v1/marketplace/suppliers/scorecards${suffix}`,
    );
  },
  listReviews: (params?: {
    vendor_id?: string;
    supplier_branch_id?: string;
    purchase_order_id?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.vendor_id) qs.set('vendor_id', params.vendor_id);
    if (params?.supplier_branch_id)
      qs.set('supplier_branch_id', params.supplier_branch_id);
    if (params?.purchase_order_id)
      qs.set('purchase_order_id', params.purchase_order_id);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<{ reviews: SupplierPartReviewRecord[] }>(
      `/v1/marketplace/reviews${suffix}`,
    );
  },
  createReview: (input: CreateSupplierPartReviewBody) =>
    apiFetch<{ review: SupplierPartReviewRecord }>('/v1/marketplace/reviews', {
      method: 'POST',
      body: input,
    }),
};

export const jobIntelApi = {
  lookup: (params?: {
    year?: number;
    make?: string;
    model?: string;
    engine?: string;
    dtc?: string;
    q?: string;
    ro_id?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.year !== undefined) qs.set('year', String(params.year));
    if (params?.make) qs.set('make', params.make);
    if (params?.model) qs.set('model', params.model);
    if (params?.engine) qs.set('engine', params.engine);
    if (params?.dtc) qs.set('dtc', params.dtc);
    if (params?.q) qs.set('q', params.q);
    if (params?.ro_id) qs.set('ro_id', params.ro_id);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<JobIntelLookupResponse>(`/v1/job-intel/lookup${suffix}`);
  },
  listPlaybooks: (params?: {
    make?: string;
    dtc?: string;
    q?: string;
    source_type?: JobIntelSourceType;
  }) => {
    const qs = new URLSearchParams();
    if (params?.make) qs.set('make', params.make);
    if (params?.dtc) qs.set('dtc', params.dtc);
    if (params?.q) qs.set('q', params.q);
    if (params?.source_type) qs.set('source_type', params.source_type);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<{ playbooks: JobIntelPlaybookRecord[] }>(
      `/v1/job-intel/playbooks${suffix}`,
    );
  },
  createPlaybook: (input: CreateJobIntelPlaybookBody) =>
    apiFetch<{ playbook: JobIntelPlaybookRecord }>('/v1/job-intel/playbooks', {
      method: 'POST',
      body: input,
    }),
  verifyPlaybook: (id: string, input?: VerifyJobIntelPlaybookBody) =>
    apiFetch<{ playbook: JobIntelPlaybookRecord }>(
      `/v1/job-intel/playbooks/${encodeURIComponent(id)}/verify`,
      { method: 'POST', body: input ?? {} },
    ),
};

export const setupApi = {
  bootstrapStatus: () =>
    apiFetch<BootstrapStatusResponse>('/v1/public/bootstrap-status'),
  bootstrapShop: (input: BootstrapFirstShopInput) =>
    apiFetch<BootstrapFirstShopResponse>('/v1/public/bootstrap', {
      method: 'POST',
      body: input,
    }),
  createShop: (input: CreateShopInput) =>
    apiFetch<{ shop: ShopProfileSettings }>('/v1/shops', {
      method: 'POST',
      body: input,
    }),
};

export const vehicleSpecsApi = {
  lookup: (params: {
    year?: number;
    make?: string;
    model?: string;
    engine?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params.year !== undefined) qs.set('year', String(params.year));
    if (params.make) qs.set('make', params.make);
    if (params.model) qs.set('model', params.model);
    if (params.engine) qs.set('engine', params.engine);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<VehicleSpecsLookupResponse>(
      `/v1/vehicle-specs/lookup${suffix}`,
    );
  },
  upsert: (input: UpsertVehicleSpecsInput) =>
    apiFetch<{ spec: VehicleServiceSpecRecord }>('/v1/vehicle-specs', {
      method: 'POST',
      body: input,
    }),
};

export const driversApi = {
  listShops: (params?: {
    lat?: number;
    lng?: number;
    radius_miles?: number;
    q?: string;
    amenity?: ShopAmenity;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.lat !== undefined) qs.set('lat', String(params.lat));
    if (params?.lng !== undefined) qs.set('lng', String(params.lng));
    if (params?.radius_miles !== undefined)
      qs.set('radius_miles', String(params.radius_miles));
    if (params?.q) qs.set('q', params.q);
    if (params?.amenity) qs.set('amenity', params.amenity);
    if (params?.limit !== undefined) qs.set('limit', String(params.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<{ shops: PublicShopDirectoryItemDTO[] }>(
      `/v1/public/drivers/shops${suffix}`,
    );
  },
  getShop: (slug: string) =>
    apiFetch<PublicShopDetailDTO>(
      `/v1/public/drivers/shops/${encodeURIComponent(slug)}`,
    ),
  diagnose: (input: PublicDriverDiagnosisInput) =>
    apiFetch<PublicVirtualDiagnosisDTO>('/v1/public/drivers/diagnose', {
      method: 'POST',
      body: input,
    }),
  decodeVin: (vin: string) =>
    apiFetch<PublicVinDecodeResponseDTO>('/v1/public/drivers/decode-vin', {
      method: 'POST',
      body: { vin },
    }),
};

export interface CampaignRoiSummaryDTO {
  sent_count: number;
  promo_redemptions?: number;
  attributed_ro_count: number;
  attributed_gross_revenue_cents: number;
  attributed_discount_cents: number;
  conversion_rate_bps: number;
  revenue_per_sent_cents: number;
}

export interface CampaignsListResponse {
  campaigns: CampaignDto[];
  roi: CampaignRoiSummaryDTO;
}

export interface AutomationRunSummary {
  evaluated_rules?: number;
  deliveries: CampaignDeliveryDto[];
  sent_count: number;
  deferred_count: number;
  skipped_count: number;
  failed_count: number;
}

export const schedulerApi = {
  getWorkspace: (params?: { from?: string; days?: number }) => {
    const qs = new URLSearchParams();
    if (params?.from) qs.set('from', params.from);
    if (params?.days !== undefined) qs.set('days', String(params.days));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<SchedulerWorkspaceResponse>(
      `/v1/scheduler/workspace${suffix}`,
    );
  },
  updateBusinessHours: (businessHours: BusinessHoursMap) =>
    apiFetch<{ business_hours: Record<string, string | null> }>(
      '/v1/scheduler/business-hours',
      {
        method: 'PUT',
        body: { business_hours: businessHours },
      },
    ),
  upsertException: (input: UpsertScheduleExceptionBody) =>
    apiFetch<{ exception: ShopScheduleException }>(
      '/v1/scheduler/exceptions',
      { method: 'POST', body: input },
    ),
  deleteException: (id: string) =>
    apiFetch<{ ok: boolean }>(
      `/v1/scheduler/exceptions/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),
  updateEmployeeWeeklySchedule: (
    userId: string,
    input: UpsertEmployeeWeeklyScheduleBody,
  ) =>
    apiFetch<{ user_id: string; days: EmployeeWeeklyShift[] }>(
      `/v1/scheduler/employees/${encodeURIComponent(userId)}/weekly-schedule`,
      { method: 'PUT', body: input },
    ),
  requestTimeOff: (input: CreateTimeOffBody) =>
    apiFetch<{ time_off: EmployeeTimeOff }>('/v1/scheduler/time-off', {
      method: 'POST',
      body: input,
    }),
  reviewTimeOff: (id: string, input: ReviewTimeOffBody) =>
    apiFetch<{ time_off: EmployeeTimeOff }>(
      `/v1/scheduler/time-off/${encodeURIComponent(id)}/review`,
      { method: 'PATCH', body: input },
    ),
};

export const campaignsApi = {
  listPromos: () =>
    apiFetch<{ promos: PromoCouponDto[] }>('/v1/campaigns/promos'),
  createPromo: (input: CreatePromoCouponBody) =>
    apiFetch<{ promo: PromoCouponDto }>('/v1/campaigns/promos', {
      method: 'POST',
      body: input,
    }),
  updatePromo: (id: string, input: UpdatePromoCouponBody) =>
    apiFetch<{ promo: PromoCouponDto }>(
      `/v1/campaigns/promos/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: input },
    ),
  listAutomations: () =>
    apiFetch<{ rules: AutomationRuleDto[] }>('/v1/campaigns/automations'),
  updateAutomation: (
    ruleType: AutomationRuleType,
    input: UpsertAutomationRuleBody,
  ) =>
    apiFetch<{ rule: AutomationRuleDto }>(
      `/v1/campaigns/automations/${encodeURIComponent(ruleType)}`,
      { method: 'PUT', body: input },
    ),
  runAutomations: (input?: { now_override_iso?: string }) =>
    apiFetch<AutomationRunSummary>('/v1/campaigns/automations/run', {
      method: 'POST',
      body: input ?? {},
    }),
  listCampaigns: () => apiFetch<CampaignsListResponse>('/v1/campaigns'),
  createCampaign: (input: CreateCampaignBody) =>
    apiFetch<{ campaign: CampaignDto }>('/v1/campaigns', {
      method: 'POST',
      body: input,
    }),
  previewAudience: (input: {
    segment_type: CampaignSegmentType;
    channel: CampaignChannel;
    segment_filter_jsonb?: CampaignSegmentFilter;
  }) =>
    apiFetch<CampaignReachabilityPreview>('/v1/campaigns/preview-audience', {
      method: 'POST',
      body: input,
    }),
  sendCampaign: (id: string, idempotencyKey = generateIdempotencyKey()) =>
    apiFetch<{
      campaign: CampaignDto;
      deliveries: CampaignDeliveryDto[];
      idempotent_replay?: boolean;
    }>(`/v1/campaigns/${encodeURIComponent(id)}/send`, {
      method: 'POST',
      body: { idempotency_key: idempotencyKey },
      idempotencyKey,
    }),
  drainDeferred: () =>
    apiFetch<AutomationRunSummary>('/v1/campaigns/drain-deferred', {
      method: 'POST',
      body: {},
    }),
};

export const unsubscribeApi = {
  getStatus: (token: string) =>
    apiFetch<PublicUnsubscribeStatusDTO>(
      `/v1/public/unsubscribe/${encodeURIComponent(token)}`,
    ),
  unsubscribe: (token: string, input?: PublicUnsubscribeActionBody) =>
    apiFetch<{
      unsubscribed: boolean;
      shop_name: string;
      marketing_sms_opt_in: boolean;
      marketing_email_opt_in: boolean;
    }>(`/v1/public/unsubscribe/${encodeURIComponent(token)}`, {
      method: 'POST',
      body: input ?? { channel: 'ALL' },
    }),
};

export interface WholesalerProviderStatusSummary {
  provider: WholesalerProvider;
  name?: string;
  configured: boolean;
  masked_preview: string | null;
  scraping_forbidden: boolean;
  sandbox_available: boolean;
}

export interface WholesalerStatusResponse {
  providers: WholesalerProviderStatusSummary[];
  recent_sessions: WholesalerPunchoutSessionDto[];
}

export const dataHubApi = {
  getDossier: (params?: {
    ro_id?: string;
    vehicle_id?: string;
    year?: number;
    make?: string;
    model?: string;
    engine?: string;
    vin?: string;
    mileage?: number;
    q?: string;
    dtc?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.ro_id) qs.set('ro_id', params.ro_id);
    if (params?.vehicle_id) qs.set('vehicle_id', params.vehicle_id);
    if (params?.year !== undefined) qs.set('year', String(params.year));
    if (params?.make) qs.set('make', params.make);
    if (params?.model) qs.set('model', params.model);
    if (params?.engine) qs.set('engine', params.engine);
    if (params?.vin) qs.set('vin', params.vin);
    if (params?.mileage !== undefined) qs.set('mileage', String(params.mileage));
    if (params?.q) qs.set('q', params.q);
    if (params?.dtc) qs.set('dtc', params.dtc);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<VehicleDossierResponse>(`/v1/data-hub/dossier${suffix}`);
  },
  listSpecs: (params?: {
    q?: string;
    make?: string;
    model?: string;
    year?: number;
    fuel_type?: string;
    limit?: number;
    offset?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set('q', params.q);
    if (params?.make) qs.set('make', params.make);
    if (params?.model) qs.set('model', params.model);
    if (params?.year !== undefined) qs.set('year', String(params.year));
    if (params?.fuel_type) qs.set('fuel_type', params.fuel_type);
    if (params?.limit !== undefined) qs.set('limit', String(params.limit));
    if (params?.offset !== undefined) qs.set('offset', String(params.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<{
      total: number;
      limit?: number;
      offset?: number;
      has_more?: boolean;
      items: VehicleServiceSpecRecord[];
    }>(`/v1/data-hub/specs${suffix}`);
  },
  getNhtsaSchedules: () =>
    apiFetch<{ schedules: NhtsaSyncScheduleRecord[] }>(
      '/v1/data-hub/nhtsa/schedule',
    ),
  upsertNhtsaSchedule: (input: UpsertNhtsaSyncScheduleBody) =>
    apiFetch<{ schedule: NhtsaSyncScheduleRecord }>(
      '/v1/data-hub/nhtsa/schedule',
      { method: 'PUT', body: input },
    ),
  listTsbs: (params?: {
    make?: string;
    model?: string;
    year?: number;
    component?: string;
    q?: string;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.make) qs.set('make', params.make);
    if (params?.model) qs.set('model', params.model);
    if (params?.year !== undefined) qs.set('year', String(params.year));
    if (params?.component) qs.set('component', params.component);
    if (params?.q) qs.set('q', params.q);
    if (params?.limit !== undefined) qs.set('limit', String(params.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<{
      items: NhtsaTsbRecordDto[];
      last_sync_run: NhtsaSyncRunDto | null;
    }>(`/v1/data-hub/tsbs${suffix}`);
  },
  syncNhtsa: (input?: TriggerNhtsaSyncBody) =>
    apiFetch<{ sync_run: NhtsaSyncRunDto; recalls_refreshed: number }>(
      '/v1/data-hub/nhtsa/sync',
      { method: 'POST', body: input ?? {} },
    ),
  searchLabor: (params: {
    year?: number;
    make?: string;
    model?: string;
    engine?: string;
    vin?: string;
    q: string;
    provider?: CommercialLaborProvider;
  }) => {
    const qs = new URLSearchParams({ q: params.q });
    if (params.year !== undefined) qs.set('year', String(params.year));
    if (params.make) qs.set('make', params.make);
    if (params.model) qs.set('model', params.model);
    if (params.engine) qs.set('engine', params.engine);
    if (params.vin) qs.set('vin', params.vin);
    if (params.provider) qs.set('provider', params.provider);
    return apiFetch<UnifiedLaborSearchResponse>(
      `/v1/data-hub/labor/search?${qs.toString()}`,
    );
  },
};

export const wholesalerApi = {
  getStatus: () => apiFetch<WholesalerStatusResponse>('/v1/wholesaler/status'),
  createSession: (input: CreateWholesalerPunchoutBody) =>
    apiFetch<{ session: WholesalerPunchoutSessionDto; sandbox_warning?: string }>(
      '/v1/wholesaler/punchout/sessions',
      { method: 'POST', body: input },
    ),
  importCart: (
    sessionId: string,
    input: ImportWholesalerCartBody,
    idempotencyKey = generateIdempotencyKey(),
  ) =>
    apiFetch<ImportWholesalerCartResponse>(
      `/v1/wholesaler/punchout/sessions/${encodeURIComponent(sessionId)}/import`,
      {
        method: 'POST',
        body: {
          ...input,
          idempotency_key: input.idempotency_key ?? idempotencyKey,
        },
        idempotencyKey,
      },
    ),
  listCommissions: () =>
    apiFetch<WholesalerCommissionLedgerResponse>('/v1/wholesaler/commissions'),
};

export interface NhtsaSyncScheduleRecord {
  id: string;
  shop_id: string | null;
  feed_url: string;
  interval_minutes: number;
  is_enabled: boolean;
  last_run_at: string | null;
  next_run_at: string;
  last_sync_run_id: string | null;
  last_status: string | null;
  last_error: string | null;
}

export interface InventoryListResponse {
  items: InventoryItemSummary[];
  inventory_items: InventoryItemSummary[];
  vendors: Vendor[];
  bins: string[];
  summary: {
    total_skus: number;
    low_stock_count: number;
    total_inventory_value_cents: number;
  };
}

export const inventoryApi = {
  list: (params?: {
    q?: string;
    bin?: string;
    low_stock?: boolean;
    is_tire?: boolean;
    limit?: number;
    offset?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set('q', params.q);
    if (params?.bin) qs.set('bin', params.bin);
    if (params?.low_stock) qs.set('low_stock', 'true');
    if (params?.is_tire) qs.set('is_tire', 'true');
    if (params?.limit !== undefined) qs.set('limit', String(params.limit));
    if (params?.offset !== undefined) qs.set('offset', String(params.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<InventoryListResponse>(`/v1/inventory${suffix}`);
  },
  upsert: (input: UpsertInventoryItemBody) =>
    apiFetch<{ inventory_item: InventoryItemSummary }>('/v1/inventory', {
      method: 'POST',
      body: input,
    }),
  adjust: (id: string, input: AdjustInventoryBody) =>
    apiFetch<{
      inventory_item: InventoryItemSummary;
      movement: InventoryMovementDto;
    }>(`/v1/inventory/${encodeURIComponent(id)}/adjust`, {
      method: 'POST',
      body: input,
    }),
  commitCycleCount: (input: CommitCycleCountBody) =>
    apiFetch<{
      results: Array<Record<string, unknown>>;
      total_variance_value_cents: number;
      total_shrinkage_cents: number;
    }>('/v1/inventory/cycle-counts', {
      method: 'POST',
      body: input,
    }),
  listMovements: (params?: {
    inventory_item_id?: string;
    ro_id?: string;
    movement_type?: string;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.inventory_item_id)
      qs.set('inventory_item_id', params.inventory_item_id);
    if (params?.ro_id) qs.set('ro_id', params.ro_id);
    if (params?.movement_type) qs.set('movement_type', params.movement_type);
    if (params?.limit !== undefined) qs.set('limit', String(params.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<{ movements: InventoryMovementDto[] }>(
      `/v1/inventory/movements${suffix}`,
    );
  },
};

export const tiresApi = {
  listDotRegistrations: (params?: {
    vehicle_id?: string;
    ro_id?: string;
    q?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.vehicle_id) qs.set('vehicle_id', params.vehicle_id);
    if (params?.ro_id) qs.set('ro_id', params.ro_id);
    if (params?.q) qs.set('q', params.q);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<{ registrations: TireDotRegistrationDto[] }>(
      `/v1/tires/dot-registrations${suffix}`,
    );
  },
  registerDot: (input: CreateTireDotRegistrationBody) =>
    apiFetch<{ registration: TireDotRegistrationDto }>(
      '/v1/tires/dot-registrations',
      { method: 'POST', body: input },
    ),
  updateDot: (id: string, input: PatchTireDotRegistrationBody) =>
    apiFetch<{ registration: TireDotRegistrationDto }>(
      `/v1/tires/dot-registrations/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: input },
    ),
};

export interface QboStatusResponse {
  connected: boolean;
  account_label: string | null;
  masked_preview: string | null;
  environment: string;
  missing_fields: string[];
  oauth_mode?: QboOAuthMode;
  company_name?: string | null;
  token_health?: QboTokenHealth;
  reconnect_required?: boolean;
  access_token_expires_at?: string | null;
  coa_mapped_count?: number;
  counts: { synced: number; failed: number };
  records: AccountingSyncRecordDto[];
}

export const qboApi = {
  getStatus: () => apiFetch<QboStatusResponse>('/v1/accounting/qbo/status'),
  getOAuthConfig: () =>
    apiFetch<QboOAuthConfigDto>('/v1/accounting/qbo/oauth/config'),
  startOAuth: (body: QboOAuthStartBody) =>
    apiFetch<{
      authorize_url: string;
      environment: QboEnvironment;
      redirect_uri: string;
      expires_at: string;
    }>('/v1/accounting/qbo/oauth/start', {
      method: 'POST',
      body,
    }),
  disconnectOAuth: () =>
    apiFetch<{ ok: boolean; connected: boolean }>(
      '/v1/accounting/qbo/oauth/disconnect',
      { method: 'POST', body: {} },
    ),
  getAccounts: (opts?: { refresh?: boolean }) =>
    apiFetch<{
      accounts: QboAccountOption[];
      suggested_mapping: QboCoaMapping;
      fetched_at: string | null;
    }>(`/v1/accounting/qbo/accounts${opts?.refresh ? '?refresh=1' : ''}`),
  getSettings: () =>
    apiFetch<{ settings: QboSyncSettingsDto }>('/v1/accounting/qbo/settings'),
  updateSettings: (body: UpdateQboSyncSettingsBody) =>
    apiFetch<{ settings: QboSyncSettingsDto }>('/v1/accounting/qbo/settings', {
      method: 'PUT',
      body,
    }),
  sync: (
    input: QboSyncBody,
    idempotencyKey = generateIdempotencyKey(),
  ) =>
    apiFetch<{
      mode: AccountingSyncMode;
      synced_count: number;
      records: AccountingSyncRecordDto[];
      sandbox_warning?: string;
      idempotent_replay?: boolean;
    }>('/v1/accounting/qbo/sync', {
      method: 'POST',
      body: {
        ...input,
        idempotency_key: input.idempotency_key ?? idempotencyKey,
      },
      idempotencyKey,
    }),
  pull: (input: QboPullBody) =>
    apiFetch<{
      mode: AccountingSyncMode;
      reconciled_invoices: number;
      recorded_payments: number;
      sandbox_warning?: string;
    }>('/v1/accounting/qbo/pull', {
      method: 'POST',
      body: input,
    }),
};

export const stripeTerminalApi = {
  createConnectionToken: (input?: TerminalConnectionTokenBody) =>
    apiFetch<{
      secret: string;
      location_id: string | null;
      mode: AccountingSyncMode;
      sandbox_warning?: string;
    }>('/v1/payments/stripe-terminal/connection-token', {
      method: 'POST',
      body: input ?? {},
    }),
  createPaymentIntent: (
    invoiceId: string,
    input: CreateTerminalPaymentIntentBody,
    idempotencyKey = generateIdempotencyKey(),
  ) =>
    apiFetch<{
      payment_intent_id: string;
      client_secret: string;
      amount_cents: number;
      tip_cents: number;
      mode: AccountingSyncMode;
      sandbox_warning?: string;
      idempotent_replay?: boolean;
    }>(`/v1/invoices/${encodeURIComponent(invoiceId)}/stripe-terminal/payment-intent`, {
      method: 'POST',
      body: {
        ...input,
        idempotency_key: input.idempotency_key ?? idempotencyKey,
      },
      idempotencyKey,
    }),
  collectPayment: (
    invoiceId: string,
    input: CollectTerminalPaymentBody,
    idempotencyKey = generateIdempotencyKey(),
  ) =>
    apiFetch<{
      payment: Payment;
      invoice: Invoice;
      sandbox_warning?: string;
      idempotent_replay?: boolean;
    }>(`/v1/invoices/${encodeURIComponent(invoiceId)}/stripe-terminal/collect`, {
      method: 'POST',
      body: {
        ...input,
        idempotency_key: input.idempotency_key ?? idempotencyKey,
      },
      idempotencyKey,
    }),
};

export interface InboxThreadDetailResponse {
  customer: {
    id: string;
    first_name: string;
    last_name: string;
    company_name: string | null;
    customer_name: string;
    phone_e164: string | null;
    email: string | null;
    sms_opt_in: boolean;
    sms_opt_out: boolean;
    sms_opted_out_at: string | null;
  };
  active_ros: Array<{
    id: string;
    ro_number: number;
    lane_status: RoLaneStatus;
    updated_at: string;
    year: number | null;
    make: string | null;
    model: string | null;
    license_plate: string | null;
  }>;
  messages: CustomerMessageRecord[];
}

export const inboxApi = {
  listThreads: (params?: { q?: string; unread_only?: boolean }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set('q', params.q);
    if (params?.unread_only) qs.set('unread_only', 'true');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<{ threads: InboxThreadDto[]; total_unread: number }>(
      `/v1/inbox/threads${suffix}`,
    );
  },
  getThread: (customerId: string) =>
    apiFetch<InboxThreadDetailResponse>(
      `/v1/inbox/threads/${encodeURIComponent(customerId)}`,
    ),
  markThreadRead: (customerId: string) =>
    apiFetch<{ ok: boolean; updated_count: number }>(
      `/v1/inbox/threads/${encodeURIComponent(customerId)}/read`,
      { method: 'POST', body: {} },
    ),
  sendMessage: (customerId: string, input: SendInboxMessageBody) =>
    apiFetch<{
      message: CustomerMessageRecord;
      smsShareUri?: string;
    }>(`/v1/inbox/threads/${encodeURIComponent(customerId)}/messages`, {
      method: 'POST',
      body: input,
    }),
};

export const repairInfoApi = {
  listWiringDiagrams: (params?: {
    system_category?: string;
    make?: string;
    model?: string;
    year?: number | string;
    q?: string;
    limit?: number;
    offset?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.system_category) qs.set('system_category', params.system_category);
    if (params?.make) qs.set('make', params.make);
    if (params?.model) qs.set('model', params.model);
    if (params?.year !== undefined && params?.year !== '') {
      qs.set('year', String(params.year));
    }
    if (params?.q) qs.set('q', params.q);
    if (params?.limit !== undefined) qs.set('limit', String(params.limit));
    if (params?.offset !== undefined) qs.set('offset', String(params.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<{ items: WiringDiagramDto[]; total: number }>(
      `/v1/repair-info/wiring-diagrams${suffix}`,
    );
  },
  getWiringDiagram: (id: string) =>
    apiFetch<{ diagram: WiringDiagramDto }>(
      `/v1/repair-info/wiring-diagrams/${encodeURIComponent(id)}`,
    ),
  createWiringDiagram: (body: CreateWiringDiagramBody) =>
    apiFetch<{ diagram: WiringDiagramDto }>('/v1/repair-info/wiring-diagrams', {
      method: 'POST',
      body,
    }),
  deleteWiringDiagram: (id: string) =>
    apiFetch<{ ok: boolean; id: string }>(
      `/v1/repair-info/wiring-diagrams/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),
  listProcedures: (params?: {
    system_category?: string;
    make?: string;
    model?: string;
    year?: number | string;
    q?: string;
    limit?: number;
    offset?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.system_category) qs.set('system_category', params.system_category);
    if (params?.make) qs.set('make', params.make);
    if (params?.model) qs.set('model', params.model);
    if (params?.year !== undefined && params?.year !== '') {
      qs.set('year', String(params.year));
    }
    if (params?.q) qs.set('q', params.q);
    if (params?.limit !== undefined) qs.set('limit', String(params.limit));
    if (params?.offset !== undefined) qs.set('offset', String(params.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<{ items: RepairProcedureDto[]; total: number }>(
      `/v1/repair-info/procedures${suffix}`,
    );
  },
  getProcedure: (id: string) =>
    apiFetch<{ procedure: RepairProcedureDto }>(
      `/v1/repair-info/procedures/${encodeURIComponent(id)}`,
    ),
  createProcedure: (body: CreateRepairProcedureBody) =>
    apiFetch<{ procedure: RepairProcedureDto }>('/v1/repair-info/procedures', {
      method: 'POST',
      body,
    }),
  importFsmProcedure: (body: ImportFsmProcedureBody) =>
    apiFetch<{ procedure: RepairProcedureDto }>(
      '/v1/repair-info/procedures/import-fsm',
      { method: 'POST', body },
    ),
  getRoProcedureProgress: (roId: string, procedureId: string) =>
    apiFetch<{ progress: RoProcedureProgressDto }>(
      `/v1/repair-info/ros/${encodeURIComponent(roId)}/procedures/${encodeURIComponent(procedureId)}/progress`,
    ),
  upsertRoProcedureProgress: (
    roId: string,
    procedureId: string,
    body: UpsertRoProcedureProgressBody,
  ) =>
    apiFetch<{ progress: RoProcedureProgressDto }>(
      `/v1/repair-info/ros/${encodeURIComponent(roId)}/procedures/${encodeURIComponent(procedureId)}/progress`,
      { method: 'PUT', body },
    ),
  listDtcTrees: (params?: {
    dtc_code?: string;
    make?: string;
    model?: string;
    q?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.dtc_code) qs.set('dtc_code', params.dtc_code);
    if (params?.make) qs.set('make', params.make);
    if (params?.model) qs.set('model', params.model);
    if (params?.q) qs.set('q', params.q);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<{ items: DtcDiagnosticTreeDto[] }>(
      `/v1/repair-info/dtc-trees${suffix}`,
    );
  },
  getDtcTree: (id: string) =>
    apiFetch<{ tree: DtcDiagnosticTreeDto }>(
      `/v1/repair-info/dtc-trees/${encodeURIComponent(id)}`,
    ),
  listConfirmedFixes: (params?: {
    dtc_code?: string;
    make?: string;
    model?: string;
    year?: number | string;
    q?: string;
    limit?: number;
    offset?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.dtc_code) qs.set('dtc_code', params.dtc_code);
    if (params?.make) qs.set('make', params.make);
    if (params?.model) qs.set('model', params.model);
    if (params?.year !== undefined && params?.year !== '') {
      qs.set('year', String(params.year));
    }
    if (params?.q) qs.set('q', params.q);
    if (params?.limit !== undefined) qs.set('limit', String(params.limit));
    if (params?.offset !== undefined) qs.set('offset', String(params.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<{ items: ConfirmedFixDto[]; total: number }>(
      `/v1/repair-info/confirmed-fixes${suffix}`,
    );
  },
  createConfirmedFix: (body: CreateConfirmedFixBody) =>
    apiFetch<{ confirmed_fix: ConfirmedFixDto }>(
      '/v1/repair-info/confirmed-fixes',
      { method: 'POST', body },
    ),
  addConfirmedFixToRo: (id: string, body: AddConfirmedFixToRoBody) =>
    apiFetch<{
      ok: boolean;
      job_id: string;
      ro_id: string;
      added_lines_count: number;
      version: number;
    }>(
      `/v1/repair-info/confirmed-fixes/${encodeURIComponent(id)}/add-to-ro`,
      { method: 'POST', body },
    ),
  hydrateCommercialRepairInfo: (body: CommercialHydrateBody) =>
    apiFetch<CommercialHydrateResponse>('/v1/repair-info/commercial/hydrate', {
      method: 'POST',
      body,
    }),
};

export const onboardingApi = {
  getState: () => apiFetch<OnboardingStateResponse>('/v1/onboarding/state'),
  updateState: (body: UpdateOnboardingStateRequest) =>
    apiFetch<OnboardingStateResponse>('/v1/onboarding/state', {
      method: 'PATCH',
      body,
    }),
  applyStarterPacks: (body?: ApplyStarterPacksRequest) =>
    apiFetch<ApplyStarterPacksResponse>('/v1/onboarding/starter-packs', {
      method: 'POST',
      body: body ?? {},
    }),
  complete: () =>
    apiFetch<OnboardingStateResponse>('/v1/onboarding/complete', {
      method: 'POST',
      body: {},
    }),
  reset: () =>
    apiFetch<OnboardingStateResponse>('/v1/onboarding/reset', {
      method: 'POST',
      body: {},
    }),
};

export const roleOnboardingApi = {
  getMe: () => apiFetch<RoleOnboardingStateResponse>('/v1/onboarding/me'),
  updateMe: (body: UpdateRoleOnboardingRequest) =>
    apiFetch<RoleOnboardingStateResponse>('/v1/onboarding/me', {
      method: 'PATCH',
      body,
    }),
  completeMe: () =>
    apiFetch<RoleOnboardingStateResponse>('/v1/onboarding/me/complete', {
      method: 'POST',
      body: {},
    }),
  resetMe: () =>
    apiFetch<RoleOnboardingStateResponse>('/v1/onboarding/me/reset', {
      method: 'POST',
      body: {},
    }),
};

export type {
  AccrueVacationBody,
  AuditRoCloseoutBody,
  BookkeeperCreateTimeEntryBody,
  BookkeeperPatchTimeEntryBody,
  Cdtfa401ASummaryDto,
  CloseDailyBatchBody,
  CloseoutCatchupDayDto,
  CloseoutRoEntryDto,
  CloseoutRoPaymentSplit,
  CommitTimecardScanBody,
  CommitTimecardScanResponse,
  CreatePtoRequestBody,
  DailyCloseoutBatchDto,
  DailyCloseoutResponse,
  DailyCloseoutStatus,
  DecisionPtoRequestBody,
  EmployeePtoProfileDto,
  EnhancedSalesTaxReportResponse,
  ExportTimecardScanBody,
  OcrProvider,
  PtoLedgerEntryDto,
  PtoRequestDto,
  PtoRequestStatus,
  PtoType,
  QbdPayrollJournalLine,
  QbdPayrollJournalResponse,
  RoAuditStatus,
  RunJan1SickResetBody,
  SalesTaxCategoryTotals,
  SalesTaxResellerSummaryDto,
  SalesTaxRoFlatRowDto,
  ScannedTimecardDay,
  ShopCloseoutSettings,
  ShopPayrollV126Settings,
  TechPtoSummaryResponse,
  TimecardGridDayCell,
  TimecardGridEmployeeRow,
  TimecardGridPunch,
  TimecardOvertimeRule,
  TimecardRoundingMode,
  TimecardScanResponse,
  UpdateShopCloseoutSettingsBody,
  UpdateShopPayrollV126SettingsBody,
  UpsertEmployeePtoProfileItem,
  UpsertEmployeePtoProfilesBody,
  VacationMilestoneTier,
  WeeklyTimecardGridResponse,
};

export interface ShopPayrollSettingsResponse extends ShopPayrollSettings {
  timezone?: string;
  payroll_disclaimer?: string;
  payrollDisclaimer?: string;
  workweek_days?: number[];
  payday_offset_days?: number;
  prep_cutoff_day?: number;
  sick_frontload_minutes?: number;
  sick_reset_month?: number;
  sick_reset_day?: number;
  sick_allow_rollover?: boolean;
  sick_waiting_period_days?: number;
  vacation_milestones?: VacationMilestoneTier[];
  vacation_cap_multiplier_bps?: number | null;
  adp_sick_code?: string;
  adp_vacation_code?: string;
}

export interface PayrollPeriodLineV126 extends PayrollPeriodLine {
  sick_minutes_used?: number;
  vacation_minutes_used?: number;
  sick_hours_used?: number;
  vacation_hours_used?: number;
  sick_pay_cents?: number;
  vacation_pay_cents?: number;
}

export interface PayrollTeamPlanMember {
  user_id: string;
  full_name?: string;
  name?: string;
  employee_name?: string;
  email?: string;
  employee_email?: string;
  role_code: RoleCode;
  hourly_base_rate_cents?: number;
  flat_rate_cents?: number;
  plan?: EmployeePayPlan | null;
  pay_plan_type?: PayPlanType;
  hourly_rate_cents?: number;
  non_productive_rate_cents?: number;
  guarantee_hours_hundredths?: number;
  guarantee_floor_cents?: number;
  period_salary_cents?: number;
  efficiency_tiers?: EfficiencyTier[];
  commission_basis?: CommissionBasis | null;
  commission_scope?: CommissionScope;
  commission_rate_bps?: number;
  commission_tiers?: CommissionTier[];
  min_gp_gate_bps?: number;
  period_draw_cents?: number;
  payroll_external_id?: string | null;
  effective_from?: string | null;
  is_active?: boolean;
  notes?: string | null;
}

export const closeoutApi = {
  getDay: (params?: { date?: string; from?: string; to?: string }) => {
    const qs = new URLSearchParams();
    if (params?.date) qs.set('date', params.date);
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<DailyCloseoutResponse>(`/v1/closeout${suffix}`);
  },
  auditRo: (roId: string, body: AuditRoCloseoutBody) =>
    apiFetch<DailyCloseoutResponse | { audit: unknown }>(
      `/v1/closeout/ro/${encodeURIComponent(roId)}/audit`,
      { method: 'POST', body },
    ),
  closeDay: (date: string, body: CloseDailyBatchBody) =>
    apiFetch<DailyCloseoutResponse>(
      `/v1/closeout/${encodeURIComponent(date)}/close`,
      { method: 'POST', body },
    ),
  getSettings: () =>
    apiFetch<{ settings: ShopCloseoutSettings } | ShopCloseoutSettings>(
      '/v1/closeout/settings',
    ),
  updateSettings: (body: UpdateShopCloseoutSettingsBody) =>
    apiFetch<{ settings: ShopCloseoutSettings } | ShopCloseoutSettings>(
      '/v1/closeout/settings',
      { method: 'PUT', body },
    ),
  getDepositIifUrl: (date: string) =>
    buildApiUrl(`/v1/closeout/${encodeURIComponent(date)}/deposit.iif`),
  getDepositCsvUrl: (date: string) =>
    buildApiUrl(`/v1/closeout/${encodeURIComponent(date)}/deposit.csv`),
};

export const payrollApi = {
  getSettings: () =>
    apiFetch<
      | ShopPayrollSettingsResponse
      | ShopPayrollV126Settings
      | { settings: ShopPayrollSettingsResponse; timezone?: string }
    >('/v1/payroll/settings'),
  updateSettings: (body: UpdateShopPayrollSettingsBody | UpdateShopPayrollV126SettingsBody) =>
    apiFetch<
      | ShopPayrollSettingsResponse
      | ShopPayrollV126Settings
      | { settings: ShopPayrollSettingsResponse; timezone?: string }
    >('/v1/payroll/settings', { method: 'PUT', body }),
  listPayPlans: () =>
    apiFetch<
      | { plans?: PayrollTeamPlanMember[]; members?: PayrollTeamPlanMember[] }
      | PayrollTeamPlanMember[]
    >('/v1/payroll/pay-plans'),
  upsertPayPlan: (body: UpsertEmployeePayPlansBody) =>
    apiFetch<{ plans?: EmployeePayPlan[]; plan?: EmployeePayPlan }>(
      '/v1/payroll/pay-plans',
      { method: 'PUT', body },
    ),
  listPeriods: () =>
    apiFetch<{ periods: PayrollPeriod[] } | PayrollPeriod[]>('/v1/payroll/periods'),
  createPeriod: (body: CreatePayrollPeriodBody) =>
    apiFetch<PayrollPeriodDetailResponse | { period: PayrollPeriod } | PayrollPeriod>(
      '/v1/payroll/periods',
      { method: 'POST', body },
    ),
  getPeriod: (periodId: string) =>
    apiFetch<PayrollPeriodDetailResponse>(
      `/v1/payroll/periods/${encodeURIComponent(periodId)}`,
    ),
  adjustLine: (
    periodId: string,
    lineId: string,
    body: AdjustPayrollPeriodLineBody,
  ) =>
    apiFetch<{ line: PayrollPeriodLine; period?: PayrollPeriod }>(
      `/v1/payroll/periods/${encodeURIComponent(periodId)}/lines/${encodeURIComponent(lineId)}`,
      { method: 'PATCH', body },
    ),
  approvePeriod: (periodId: string) =>
    apiFetch<{ period: PayrollPeriod; lines?: PayrollPeriodLine[] }>(
      `/v1/payroll/periods/${encodeURIComponent(periodId)}/approve`,
      { method: 'POST', body: {} },
    ),
  lockPeriod: (periodId: string) =>
    apiFetch<{ period: PayrollPeriod; lines?: PayrollPeriodLine[] }>(
      `/v1/payroll/periods/${encodeURIComponent(periodId)}/lock`,
      { method: 'POST', body: {} },
    ),
  voidPeriod: (periodId: string, body: VoidPayrollPeriodBody) =>
    apiFetch<{ period: PayrollPeriod; lines?: PayrollPeriodLine[] }>(
      `/v1/payroll/periods/${encodeURIComponent(periodId)}/void`,
      { method: 'POST', body },
    ),
  getExportUrl: (periodId: string, format: PayrollExportFormat = 'openmechanic') =>
    buildApiUrl(
      `/v1/payroll/periods/${encodeURIComponent(periodId)}/export?format=${encodeURIComponent(format)}`,
    ),
  getAdpCsvUrl: (periodId: string) =>
    buildApiUrl(`/v1/payroll/periods/${encodeURIComponent(periodId)}/adp.csv`),
  getQbdJournal: (periodId: string) =>
    apiFetch<QbdPayrollJournalResponse>(
      `/v1/payroll/periods/${encodeURIComponent(periodId)}/qbd-journal`,
    ),
  getQbdJournalIifUrl: (periodId: string) =>
    buildApiUrl(`/v1/payroll/periods/${encodeURIComponent(periodId)}/qbd-journal?format=iif`),
  getTimecardGrid: (week?: string) =>
    apiFetch<WeeklyTimecardGridResponse>(
      week
        ? `/v1/payroll/timecard-grid?week=${encodeURIComponent(week)}`
        : '/v1/payroll/timecard-grid',
    ),
  patchTimeEntry: (entryId: string, body: BookkeeperPatchTimeEntryBody) =>
    apiFetch<unknown>(`/v1/payroll/time-entries/${encodeURIComponent(entryId)}`, {
      method: 'PATCH',
      body,
    }),
  createTimeEntry: (body: BookkeeperCreateTimeEntryBody) =>
    apiFetch<unknown>('/v1/payroll/time-entries', {
      method: 'POST',
      body,
    }),
  getPtoProfiles: () =>
    apiFetch<{
      profiles: EmployeePtoProfileDto[];
      milestones?: VacationMilestoneTier[];
      settings?: ShopPayrollV126Settings;
    }>('/v1/payroll/pto/profiles'),
  updatePtoProfiles: (body: UpsertEmployeePtoProfilesBody) =>
    apiFetch<{ profiles: EmployeePtoProfileDto[] }>('/v1/payroll/pto/profiles', {
      method: 'PUT',
      body,
    }),
  runJan1SickReset: (body?: RunJan1SickResetBody) =>
    apiFetch<{ year?: number; reset_count?: number; profiles?: EmployeePtoProfileDto[] }>(
      '/v1/payroll/pto/run-jan1-sick-reset',
      { method: 'POST', body: body ?? {} },
    ),
  accrueVacation: (body?: AccrueVacationBody) =>
    apiFetch<{
      as_of_date?: string;
      accrued_count?: number;
      profiles?: EmployeePtoProfileDto[];
    }>('/v1/payroll/pto/accrue-vacation', { method: 'POST', body: body ?? {} }),
  listPtoRequests: (status?: PtoRequestStatus | 'ALL') =>
    apiFetch<{ requests: PtoRequestDto[] } | PtoRequestDto[]>(
      status && status !== 'ALL'
        ? `/v1/payroll/pto/requests?status=${encodeURIComponent(status)}`
        : '/v1/payroll/pto/requests',
    ),
  decidePtoRequest: (requestId: string, body: DecisionPtoRequestBody) =>
    apiFetch<{ request: PtoRequestDto }>(
      `/v1/payroll/pto/requests/${encodeURIComponent(requestId)}/decision`,
      { method: 'POST', body },
    ),
  listMyStubs: () =>
    apiFetch<SelfServiceMyStubsResponse>('/v1/payroll/my-stubs'),
  getMyStub: (periodId: string) =>
    apiFetch<SelfServicePayStubDetail>(
      `/v1/payroll/my-stubs/${encodeURIComponent(periodId)}`,
    ),
  scanTimecard: (formData: FormData) =>
    apiFetch<TimecardScanResponse>('/v1/payroll/timecard-scanner/scan', {
      method: 'POST',
      body: formData,
    }),
  exportScannedTimecard: async (
    body: ExportTimecardScanBody,
  ): Promise<{ blob: Blob; filename: string }> => {
    const res = await fetch(buildApiUrl('/v1/payroll/timecard-scanner/export'), {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const contentType = res.headers.get('content-type') ?? '';
      const payload = contentType.includes('application/json')
        ? ((await res.json().catch(() => null)) as Record<string, unknown> | null)
        : await res.text().catch(() => '');
      const errObj = payload && typeof payload === 'object' ? payload : undefined;
      const code = typeof errObj?.code === 'string' ? errObj.code : `HTTP_${res.status}`;
      const message =
        typeof errObj?.message === 'string'
          ? errObj.message
          : typeof errObj?.error === 'string'
            ? errObj.error
            : typeof payload === 'string' && payload
              ? payload
              : `Request failed with status ${res.status}`;
      throw new ApiError(res.status, code, message, errObj);
    }
    const blob = await res.blob();
    const disposition = res.headers.get('content-disposition') ?? '';
    const match = /filename="([^"]+)"/i.exec(disposition);
    const safeDate = body.week_start_date.replace(/[^a-zA-Z0-9._-]/g, '');
    const filename = match?.[1] ?? `openmechanic-timecard-${safeDate}.${body.format}`;
    return { blob, filename };
  },
  commitScannedTimecard: (body: CommitTimecardScanBody) =>
    apiFetch<CommitTimecardScanResponse>('/v1/payroll/timecard-scanner/commit', {
      method: 'POST',
      body,
    }),
};

export const obdApi = {
  listScans: (inspectionId: string) =>
    apiFetch<ListObdScansResponse>(
      `/v1/inspections/${encodeURIComponent(inspectionId)}/obd-scans`,
    ),
  createScan: (inspectionId: string, body: CreateObdScanBody) =>
    apiFetch<CreateObdScanResponse>(
      `/v1/inspections/${encodeURIComponent(inspectionId)}/obd-scans`,
      { method: 'POST', body },
    ),
  applyEcuVin: (
    inspectionId: string,
    scanId: string,
    body?: ApplyEcuVinBody,
  ) =>
    apiFetch<ApplyEcuVinResponse>(
      `/v1/inspections/${encodeURIComponent(inspectionId)}/obd-scans/${encodeURIComponent(scanId)}/apply-ecu-vin`,
      { method: 'POST', body: body ?? { force_overwrite: false } },
    ),
};

export const plateLookupApi = {
  lookupPlate: (body: PlateToVinBody) =>
    apiFetch<PlateToVinResponse>('/v1/vehicles/plate-to-vin', {
      method: 'POST',
      body,
    }),
};

export interface FleetAccountSummary {
  customer_id: string;
  id?: string;
  display_name: string;
  company_name?: string | null;
  account_code?: string | null;
  billing_email?: string | null;
  phone_e164?: string | null;
  net_terms_days: number;
  credit_limit_cents: number | null;
  open_ar_cents: number;
  utilization_bps: number;
  vehicle_count: number;
  active_ro_count?: number;
  open_ro_count?: number;
  overdue_pm_count: number;
  due_soon_pm_count: number;
  dot_expired_count?: number;
  dot_expiring_30d_count?: number;
  dot_alert_count?: number;
  pending_approval_count?: number;
  active_token_count: number;
  policy?: FleetAccountPolicy | null;
}

export interface FleetActiveRoSummary {
  id: string;
  ro_number: number;
  status?: string;
  lane?: string;
  lane_status?: string;
  status_label?: string;
}

export interface FleetStaffVehicleDetail extends Omit<FleetPortalVehicleDTO, 'active_ro'> {
  active_ro?: FleetActiveRoSummary | null;
  active_ros?: FleetActiveRoSummary[];
}

export interface FleetAccountDetailResponse {
  customer?: {
    id: string;
    display_name: string;
    company_name: string | null;
    account_code: string | null;
    billing_email: string | null;
    phone_e164: string | null;
    email: string | null;
    net_terms_days: number;
    credit_limit_cents: number | null;
    is_fleet: boolean;
    customer_type: string;
  };
  account?: {
    id: string;
    display_name: string;
    company_name: string | null;
    account_code: string | null;
    billing_email: string | null;
    phone_e164: string | null;
    email: string | null;
    net_terms_days: number;
    credit_limit_cents: number | null;
    is_fleet: boolean;
    customer_type: string;
  };
  policy: FleetAccountPolicy | null;
  vehicles: FleetStaffVehicleDetail[];
  pending_approvals: FleetPortalPendingApprovalDTO[];
  portal_tokens?: FleetPortalTokenMeta[];
  tokens?: FleetPortalTokenMeta[];
  po_authorizations: FleetPoAuthorization[];
  statement?: FleetConsolidatedStatementDto | null;
  statement_summary?: FleetConsolidatedStatementDto | null;
}

export interface FleetPortalTokenCreateResponse {
  token_meta?: FleetPortalTokenMeta;
  token_record?: FleetPortalTokenMeta;
  raw_token: string;
  portal_url: string;
  portal_path?: string;
}

export const fleetApi = {
  listAccounts: () =>
    apiFetch<{ accounts: FleetAccountSummary[] } | FleetAccountSummary[]>(
      '/v1/fleet/accounts',
    ),
  enableAccount: (customerId: string) =>
    apiFetch<{ account?: FleetAccountSummary; customer?: unknown; policy?: FleetAccountPolicy }>(
      `/v1/fleet/accounts/${encodeURIComponent(customerId)}/enable`,
      { method: 'POST', body: {} },
    ),
  getAccount: (customerId: string) =>
    apiFetch<FleetAccountDetailResponse>(
      `/v1/fleet/accounts/${encodeURIComponent(customerId)}`,
    ),
  upsertPolicy: (customerId: string, body: FleetPolicyUpsertBody) =>
    apiFetch<{ policy: FleetAccountPolicy }>(
      `/v1/fleet/accounts/${encodeURIComponent(customerId)}/policy`,
      { method: 'PUT', body },
    ),
  listPmRules: (customerId: string) =>
    apiFetch<{ rules: FleetPortalPmRuleDTO[] }>(
      `/v1/fleet/accounts/${encodeURIComponent(customerId)}/pm-rules`,
    ),
  createPmRule: (
    customerId: string,
    vehicleId: string,
    body: CreateFleetPmRuleBody,
  ) =>
    apiFetch<{ rule: FleetPortalPmRuleDTO }>(
      `/v1/fleet/accounts/${encodeURIComponent(customerId)}/vehicles/${encodeURIComponent(vehicleId)}/pm-rules`,
      { method: 'POST', body },
    ),
  updatePmRule: (ruleId: string, body: UpdateFleetPmRuleBody) =>
    apiFetch<{ rule: FleetPortalPmRuleDTO }>(
      `/v1/fleet/pm-rules/${encodeURIComponent(ruleId)}`,
      { method: 'PATCH', body },
    ),
  deletePmRule: (ruleId: string) =>
    apiFetch<{ ok: boolean }>(
      `/v1/fleet/pm-rules/${encodeURIComponent(ruleId)}`,
      { method: 'DELETE' },
    ),
  markPmServiced: (ruleId: string, body: MarkFleetPmServicedBody) =>
    apiFetch<{ rule: FleetPortalPmRuleDTO }>(
      `/v1/fleet/pm-rules/${encodeURIComponent(ruleId)}/mark-serviced`,
      { method: 'POST', body },
    ),
  createPortalToken: (
    customerId: string,
    body: CreateFleetPortalTokenBody,
  ) =>
    apiFetch<FleetPortalTokenCreateResponse>(
      `/v1/fleet/accounts/${encodeURIComponent(customerId)}/portal-tokens`,
      { method: 'POST', body },
    ),
  revokePortalToken: (tokenId: string) =>
    apiFetch<{ ok: boolean; token?: FleetPortalTokenMeta }>(
      `/v1/fleet/portal-tokens/${encodeURIComponent(tokenId)}`,
      { method: 'DELETE' },
    ),
  getConsolidatedStatement: (customerId: string) =>
    apiFetch<FleetConsolidatedStatementDto>(
      `/v1/fleet/accounts/${encodeURIComponent(customerId)}/consolidated-statement`,
    ),
  getConsolidatedStatementCsvUrl: (customerId: string) =>
    buildApiUrl(
      `/v1/fleet/accounts/${encodeURIComponent(customerId)}/consolidated-statement?format=csv`,
    ),
  getDotCompliance: (customerId: string) =>
    apiFetch<FleetDotComplianceSummaryDto>(
      `/v1/fleet/accounts/${encodeURIComponent(customerId)}/dot-compliance`,
    ),
};

export const publicFleetApi = {
  getSnapshot: (token: string) =>
    apiFetch<FleetPortalSnapshotDTO>(
      `/v1/public/fleet/${encodeURIComponent(token)}`,
    ),
  submitApproval: (
    token: string,
    body: FleetPortalApprovalBody,
    idempotencyKey = generateIdempotencyKey(),
  ) =>
    apiFetch<{
      ok?: boolean;
      idempotent_replay?: boolean;
      authorization?: FleetPoAuthorization;
      decision: FleetPoDecision;
      ro_id: string;
      ro_number?: number;
      lane_status?: string;
    }>(`/v1/public/fleet/${encodeURIComponent(token)}/approvals`, {
      method: 'POST',
      body: { ...body, idempotency_key: body.idempotency_key ?? idempotencyKey },
      headers: {
        'Idempotency-Key': idempotencyKey,
      },
    }),
  getStatementCsvUrl: (token: string) =>
    buildApiUrl(`/v1/public/fleet/${encodeURIComponent(token)}/statement.csv`),
  getDotCompliance: (token: string) =>
    apiFetch<FleetDotComplianceSummaryDto>(
      `/v1/public/fleet/${encodeURIComponent(token)}/dot-compliance`,
    ),
};

function buildQuery(params?: Record<string, string | undefined>): string {
  if (!params) return '';
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v && v.trim()) qs.set(k, v.trim());
  }
  const str = qs.toString();
  return str ? `?${str}` : '';
}

export const warrantyHubApi = {
  getSummary: () =>
    apiFetch<WarrantyHubSummaryDto>('/v1/warranty-hub/summary'),
  listCores: (params?: {
    status?: string;
    aging?: string;
    vendor_id?: string;
    ro_id?: string;
  }) =>
    apiFetch<{ cores: PartsCoreReturnDto[] }>(
      `/v1/parts-cores${buildQuery(params)}`,
    ),
  createCore: (body: CreatePartsCoreReturnBody) =>
    apiFetch<{ core: PartsCoreReturnDto }>('/v1/parts-cores', {
      method: 'POST',
      body,
    }),
  syncCoresFromRo: (body?: SyncCoresFromRoBody) =>
    apiFetch<{
      synced_count: number;
      skipped_count: number;
      cores: PartsCoreReturnDto[];
    }>('/v1/parts-cores/sync-from-ro', {
      method: 'POST',
      body: body ?? { default_return_window_days: 30 },
    }),
  patchCore: (id: string, body: PatchPartsCoreReturnBody) =>
    apiFetch<{ core: PartsCoreReturnDto }>(
      `/v1/parts-cores/${encodeURIComponent(id)}`,
      { method: 'PATCH', body },
    ),
  listRmas: (params?: {
    status?: string;
    claim_type?: string;
    vendor_id?: string;
    ro_id?: string;
  }) =>
    apiFetch<{ rmas: PartsRmaClaimDto[] }>(
      `/v1/parts-rmas${buildQuery(params)}`,
    ),
  createRma: (body: CreatePartsRmaClaimBody) =>
    apiFetch<{ rma: PartsRmaClaimDto }>('/v1/parts-rmas', {
      method: 'POST',
      body,
    }),
  patchRma: (id: string, body: PatchPartsRmaClaimBody) =>
    apiFetch<{ rma: PartsRmaClaimDto }>(
      `/v1/parts-rmas/${encodeURIComponent(id)}`,
      { method: 'PATCH', body },
    ),
  listWarrantyClaims: (params?: { status?: string; ro_id?: string }) =>
    apiFetch<{ warranty_claims: WarrantyClaimDto[] }>(
      `/v1/warranty-claims${buildQuery(params)}`,
    ),
  createWarrantyClaim: (body: CreateWarrantyClaimBody) =>
    apiFetch<{ warranty_claim: WarrantyClaimDto }>('/v1/warranty-claims', {
      method: 'POST',
      body,
    }),
  patchWarrantyClaim: (id: string, body: PatchWarrantyClaimBody) =>
    apiFetch<{ warranty_claim: WarrantyClaimDto }>(
      `/v1/warranty-claims/${encodeURIComponent(id)}`,
      { method: 'PATCH', body },
    ),
  splitPayWarrantyClaim: (
    id: string,
    body: WarrantySplitPayBody,
    idempotencyKey = generateIdempotencyKey(),
  ) =>
    apiFetch<{
      warranty_claim: WarrantyClaimDto;
      invoice?: Record<string, unknown>;
      warranty_payment_id?: string | null;
      customer_payment_id?: string | null;
      idempotent_replay?: boolean;
    }>(`/v1/warranty-claims/${encodeURIComponent(id)}/split-pay`, {
      method: 'POST',
      body: { ...body, idempotency_key: body.idempotency_key ?? idempotencyKey },
      headers: {
        'Idempotency-Key': idempotencyKey,
      },
    }),
  listSublets: (params?: {
    status?: string;
    category?: string;
    vendor_id?: string;
    ro_id?: string;
  }) =>
    apiFetch<{ sublets: SubletWorkOrderDto[] }>(
      `/v1/sublets${buildQuery(params)}`,
    ),
  createSublet: (body: CreateSubletWorkOrderBody) =>
    apiFetch<{ sublet: SubletWorkOrderDto }>('/v1/sublets', {
      method: 'POST',
      body,
    }),
  patchSublet: (id: string, body: PatchSubletWorkOrderBody) =>
    apiFetch<{ sublet: SubletWorkOrderDto }>(
      `/v1/sublets/${encodeURIComponent(id)}`,
      { method: 'PATCH', body },
    ),
  syncSubletToRo: (id: string, body?: SyncSubletToRoBody) =>
    apiFetch<{ sublet: SubletWorkOrderDto; ro_line_item_id?: string }>(
      `/v1/sublets/${encodeURIComponent(id)}/sync-to-ro`,
      { method: 'POST', body: body ?? {} },
    ),
  getRoSummary: (roId: string) =>
    apiFetch<RoWarrantySubletSummaryDto>(
      `/v1/repair-orders/${encodeURIComponent(roId)}/warranty-sublet-summary`,
    ),
};

export interface LoanerReturnSummaryDto {
  days_out?: number;
  late_days?: number;
  miles_driven?: number;
  included_miles?: number;
  excess_miles?: number;
  fuel_deficit_pct?: number;
  rental_charge_cents: number;
  excess_mileage_fee_cents: number;
  fuel_fee_cents: number;
  late_fee_cents: number;
  damage_fee_cents: number;
  total_charge_cents: number;
}

export interface LoanerAgreementPrintContractDto {
  generated_at?: string;
  shop?: {
    id?: string;
    name: string;
    phone?: string | null;
    address?: string | null;
    state_code?: string | null;
    timezone?: string | null;
    logo_url?: string | null;
    warranty_terms_text?: string | null;
  } | null;
  vehicle?: {
    id?: string;
    unit_number: string;
    year: number;
    make: string;
    model: string;
    color?: string | null;
    vin?: string | null;
    license_plate: string;
    plate_state?: string | null;
    included_miles_per_day?: number;
    daily_rate_cents?: number;
    excess_mile_rate_cents?: number;
    fuel_full_tank_fee_cents?: number;
    late_daily_fee_cents?: number;
  } | null;
  customer?: {
    id?: string;
    name?: string;
    display_name?: string;
    first_name?: string | null;
    last_name?: string | null;
    company_name?: string | null;
    phone?: string | null;
    phone_e164?: string | null;
    email?: string | null;
  } | null;
  agreement?: LoanerAgreementDto | null;
  return_summary?: LoanerReturnSummaryDto | null;
}

export const kioskPublicApi = {
  getShop: (slug: string) =>
    apiFetch<{ shop: PublicKioskShopInfoDto } | PublicKioskShopInfoDto>(
      `/v1/public/kiosk/${encodeURIComponent(slug)}`,
    ),
  submitDropoff: (slug: string, body: PublicKioskSubmitBody) =>
    apiFetch<{ receipt: PublicKioskReceiptDto } | PublicKioskReceiptDto>(
      `/v1/public/kiosk/${encodeURIComponent(slug)}`,
      { method: 'POST', body },
    ),
};

export const kioskLoanersShuttleApi = {
  getSummary: () =>
    apiFetch<{ summary: KioskLoanersShuttleSummaryDto } | KioskLoanersShuttleSummaryDto>(
      '/v1/kiosk-loaners-shuttle/summary',
    ),
  listDropoffs: (params?: { status?: string }) =>
    apiFetch<{ dropoffs: KioskDropoffDto[] } | KioskDropoffDto[]>(
      `/v1/kiosk/dropoffs${buildQuery(params)}`,
    ),
  patchDropoffStatus: (id: string, body: PatchKioskDropoffStatusBody) =>
    apiFetch<{ dropoff: KioskDropoffDto } | KioskDropoffDto>(
      `/v1/kiosk/dropoffs/${encodeURIComponent(id)}/status`,
      { method: 'PATCH', body },
    ),
  convertDropoffToRo: (id: string, body?: Partial<ConvertKioskDropoffToRoBody>) =>
    apiFetch<{ dropoff: KioskDropoffDto; ro_id: string; ro_number: number }>(
      `/v1/kiosk/dropoffs/${encodeURIComponent(id)}/convert-to-ro`,
      { method: 'POST', body: body ?? {} },
    ),
  listVehicles: (params?: { status?: string; compliance_status?: string }) =>
    apiFetch<{ vehicles: LoanerVehicleDto[] } | LoanerVehicleDto[]>(
      `/v1/loaners/vehicles${buildQuery(params)}`,
    ),
  createVehicle: (body: CreateLoanerVehicleBody) =>
    apiFetch<{ vehicle: LoanerVehicleDto } | LoanerVehicleDto>(
      '/v1/loaners/vehicles',
      { method: 'POST', body },
    ),
  patchVehicle: (id: string, body: PatchLoanerVehicleBody) =>
    apiFetch<{ vehicle: LoanerVehicleDto } | LoanerVehicleDto>(
      `/v1/loaners/vehicles/${encodeURIComponent(id)}`,
      { method: 'PATCH', body },
    ),
  listAgreements: (params?: {
    status?: string;
    loaner_vehicle_id?: string;
    ro_id?: string;
  }) =>
    apiFetch<{ agreements: LoanerAgreementDto[] } | LoanerAgreementDto[]>(
      `/v1/loaners/agreements${buildQuery(params)}`,
    ),
  getPrintPayload: (id: string) =>
    apiFetch<{ contract: LoanerAgreementPrintContractDto } | LoanerAgreementPrintContractDto>(
      `/v1/loaners/agreements/${encodeURIComponent(id)}/print-payload`,
    ),
  createAgreement: (body: CreateLoanerAgreementBody) =>
    apiFetch<{ agreement: LoanerAgreementDto; vehicle?: LoanerVehicleDto }>(
      '/v1/loaners/agreements',
      { method: 'POST', body },
    ),
  returnAgreement: (id: string, body: ReturnLoanerAgreementBody) =>
    apiFetch<{
      agreement: LoanerAgreementDto;
      vehicle?: LoanerVehicleDto;
      return_summary?: LoanerReturnSummaryDto;
    }>(`/v1/loaners/agreements/${encodeURIComponent(id)}/return`, {
      method: 'POST',
      body,
    }),
  listShuttles: (params?: {
    status?: string;
    direction?: string;
    assigned_driver_user_id?: string;
  }) =>
    apiFetch<{ requests: ShuttleRequestDto[] } | ShuttleRequestDto[]>(
      `/v1/shuttle/requests${buildQuery(params)}`,
    ),
  createShuttle: (body: CreateShuttleRequestBody) =>
    apiFetch<{ request: ShuttleRequestDto } | ShuttleRequestDto>(
      '/v1/shuttle/requests',
      { method: 'POST', body },
    ),
  patchShuttleStatus: (id: string, body: PatchShuttleRequestStatusBody) =>
    apiFetch<{ request: ShuttleRequestDto } | ShuttleRequestDto>(
      `/v1/shuttle/requests/${encodeURIComponent(id)}/status`,
      { method: 'PATCH', body },
    ),
};

export const enterpriseApi = {
  getRollup: (params?: {
    from?: string;
    to?: string;
    shop_id?: string;
    organization_id?: string;
  }) =>
    apiFetch<EnterpriseRollupResponse>(
      `/v1/enterprise/rollup${buildQuery(params)}`,
    ),
  getRollupCsvUrl: (params?: {
    from?: string;
    to?: string;
    shop_id?: string;
    organization_id?: string;
  }) =>
    buildApiUrl(
      `/v1/enterprise/rollup${buildQuery({ ...params, format: 'csv' })}`,
    ),
  listTransfers: (params?: { status?: string; shop_id?: string }) =>
    apiFetch<{ transfers: InterShopTransferDto[] } | InterShopTransferDto[]>(
      `/v1/enterprise/transfers${buildQuery(params)}`,
    ),
  listSourceStock: (shopId: string) =>
    apiFetch<
      { items: EnterpriseSourceStockItemDto[] } | EnterpriseSourceStockItemDto[]
    >(`/v1/enterprise/source-stock?shop_id=${encodeURIComponent(shopId)}`),
  createTransfer: (body: CreateInterShopTransferBody) =>
    apiFetch<{ transfer: InterShopTransferDto } | InterShopTransferDto>(
      '/v1/enterprise/transfers',
      { method: 'POST', body },
    ),
  approveTransfer: (id: string, body?: ApproveInterShopTransferBody) =>
    apiFetch<{ transfer: InterShopTransferDto } | InterShopTransferDto>(
      `/v1/enterprise/transfers/${encodeURIComponent(id)}/approve`,
      { method: 'POST', body: body ?? {} },
    ),
  shipTransfer: (id: string, body?: ShipInterShopTransferBody) =>
    apiFetch<{ transfer: InterShopTransferDto } | InterShopTransferDto>(
      `/v1/enterprise/transfers/${encodeURIComponent(id)}/ship`,
      { method: 'POST', body: body ?? {} },
    ),
  receiveTransfer: (id: string, body?: ReceiveInterShopTransferBody) =>
    apiFetch<{ transfer: InterShopTransferDto } | InterShopTransferDto>(
      `/v1/enterprise/transfers/${encodeURIComponent(id)}/receive`,
      { method: 'POST', body: body ?? {} },
    ),
  cancelTransfer: (id: string, body: CancelInterShopTransferBody) =>
    apiFetch<{ transfer: InterShopTransferDto } | InterShopTransferDto>(
      `/v1/enterprise/transfers/${encodeURIComponent(id)}/cancel`,
      { method: 'POST', body },
    ),
};

export const goliveApi = {
  getReadiness: (persist = false) =>
    apiFetch<GoLiveReadinessResponse>(
      `/v1/golive/readiness${persist ? '?persist=true' : ''}`,
    ),
  runBackupDrill: (body?: Partial<RunBackupDrillBody>) =>
    apiFetch<RunBackupDrillResponse>('/v1/golive/backup-drill', {
      method: 'POST',
      body: { simulate_tamper: false, ...(body ?? {}) },
    }),
  runImportDryRun: (body: CsvDryRunBody) =>
    apiFetch<CsvDryRunResponse>('/v1/golive/import-dry-run', {
      method: 'POST',
      body,
    }),
  getPrintCalibration: (format: PrintCalibrationFormat) =>
    apiFetch<PrintCalibrationPayload>(
      `/v1/golive/print-calibration/${encodeURIComponent(format)}`,
    ),
};

export const bootstrapStatus = setupApi.bootstrapStatus;
export const bootstrapShop = setupApi.bootstrapShop;
export const createShop = setupApi.createShop;
export const orgRollup = reportsApi.orgRollup;
export const salesTax = reportsApi.salesTax;
export const advisorPerformance = reportsApi.advisorPerformance;
export const customerStatement = crmApi.customerStatement;
export const batchPayment = crmApi.batchPayment;
export const lookupVehicleSpecs = vehicleSpecsApi.lookup;
export const upsertVehicleSpecs = vehicleSpecsApi.upsert;

export const apiClient = {
  auth: authApi,
  intake: intakeApi,
  dispatch: dispatchApi,
  ro: roApi,
  dvi: dviApi,
  media: mediaApi,
  parts: partsApi,
  bay: bayApi,
  portal: portalApi,
  invoice: invoiceApi,
  exports: exportApi,
  settings: settingsApi,
  import: importApi,
  manuals: manualsApi,
  print: printApi,
  reports: reportsApi,
  crm: crmApi,
  schedule: scheduleApi,
  appointments: appointmentsApi,
  comms: commsApi,
  integrations: integrationsApi,
  catalog: catalogApi,
  stickers: stickersApi,
  retention: retentionApi,
  booking: bookingApi,
  backups: backupsApi,
  marketplace: marketplaceApi,
  jobIntel: jobIntelApi,
  setup: setupApi,
  vehicleSpecs: vehicleSpecsApi,
  drivers: driversApi,
  scheduler: schedulerApi,
  campaigns: campaignsApi,
  unsubscribe: unsubscribeApi,
  repairOrders: roApi,
  dataHub: dataHubApi,
  wholesaler: wholesalerApi,
  inventory: inventoryApi,
  tires: tiresApi,
  qbo: qboApi,
  stripeTerminal: stripeTerminalApi,
  inbox: inboxApi,
  repairInfo: repairInfoApi,
  onboarding: onboardingApi,
  roleOnboarding: roleOnboardingApi,
  payroll: payrollApi,
  obd: obdApi,
  plateLookup: plateLookupApi,
  fleet: fleetApi,
  publicFleet: publicFleetApi,
  warrantyHub: warrantyHubApi,
  kioskPublic: kioskPublicApi,
  kioskLoanersShuttle: kioskLoanersShuttleApi,
  enterprise: enterpriseApi,
  golive: goliveApi,
  closeout: closeoutApi,
  team: teamApi,
};
