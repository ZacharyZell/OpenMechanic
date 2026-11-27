import type {
  CoreCustomerStatus,
  CoreVendorStatus,
  PurchaseOrderStatus,
  RoLaneStatus,
  RoRevisionStatus,
} from '@openmechanic/contracts';

export class InvalidStateTransitionError extends Error {
  readonly machine: string;
  readonly from: string;
  readonly to: string;

  constructor(machine: string, from: string, to: string) {
    super(`Invalid ${machine} transition: ${from} -> ${to}`);
    this.name = 'InvalidStateTransitionError';
    this.machine = machine;
    this.from = from;
    this.to = to;
  }
}

export const RO_REVISION_TRANSITIONS: Record<
  RoRevisionStatus,
  readonly RoRevisionStatus[]
> = {
  DRAFT: ['SENT', 'SUPERSEDED'],
  SENT: ['AUTHORIZED', 'DECLINED', 'SUPERSEDED'],
  AUTHORIZED: ['SUPERSEDED'],
  DECLINED: ['SUPERSEDED'],
  SUPERSEDED: [],
};

export function canTransitionRoRevision(
  from: RoRevisionStatus,
  to: RoRevisionStatus,
): boolean {
  return RO_REVISION_TRANSITIONS[from].includes(to);
}

export function assertTransitionRoRevision(
  from: RoRevisionStatus,
  to: RoRevisionStatus,
): void {
  if (!canTransitionRoRevision(from, to)) {
    throw new InvalidStateTransitionError('ro_revisions', from, to);
  }
}

export function isRoRevisionSnapshotFrozen(status: RoRevisionStatus): boolean {
  return status !== 'DRAFT';
}

export const RO_LANE_TRANSITIONS: Record<RoLaneStatus, readonly RoLaneStatus[]> = {
  INTAKE: ['INSPECTION', 'AWAITING_AUTH', 'VOIDED'],
  INSPECTION: ['AWAITING_AUTH', 'VOIDED'],
  AWAITING_AUTH: ['WAITING_PARTS', 'IN_BAY', 'VOIDED'],
  WAITING_PARTS: ['IN_BAY', 'VOIDED'],
  IN_BAY: ['QC_ROAD_TEST', 'VOIDED'],
  QC_ROAD_TEST: ['READY_PICKUP', 'VOIDED'],
  READY_PICKUP: ['INVOICED', 'VOIDED'],
  INVOICED: ['CLOSED'],
  CLOSED: [],
  VOIDED: [],
};

export function canTransitionRepairOrder(
  from: RoLaneStatus,
  to: RoLaneStatus,
): boolean {
  return RO_LANE_TRANSITIONS[from].includes(to);
}

export function assertTransitionRepairOrder(
  from: RoLaneStatus,
  to: RoLaneStatus,
): void {
  if (!canTransitionRepairOrder(from, to)) {
    throw new InvalidStateTransitionError('repair_orders', from, to);
  }
}

export const PURCHASE_ORDER_TRANSITIONS: Record<
  PurchaseOrderStatus,
  readonly PurchaseOrderStatus[]
> = {
  DRAFT: ['SUBMITTED', 'CANCELLED'],
  SUBMITTED: ['ACKNOWLEDGED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED'],
  ACKNOWLEDGED: ['PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED'],
  PARTIALLY_RECEIVED: ['PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED'],
  RECEIVED: ['BILLED'],
  BILLED: [],
  CANCELLED: [],
};

export function canTransitionPurchaseOrder(
  from: PurchaseOrderStatus,
  to: PurchaseOrderStatus,
): boolean {
  return PURCHASE_ORDER_TRANSITIONS[from].includes(to);
}

export function assertTransitionPurchaseOrder(
  from: PurchaseOrderStatus,
  to: PurchaseOrderStatus,
): void {
  if (!canTransitionPurchaseOrder(from, to)) {
    throw new InvalidStateTransitionError('purchase_orders', from, to);
  }
}

export const CORE_CUSTOMER_TRANSITIONS: Record<
  CoreCustomerStatus,
  readonly CoreCustomerStatus[]
> = {
  CHARGED_TO_CUSTOMER: ['OLD_CORE_RETURNED', 'EXEMPT_WAIVED'],
  OLD_CORE_RETURNED: ['CREDITED_TO_CUSTOMER'],
  CREDITED_TO_CUSTOMER: [],
  EXEMPT_WAIVED: [],
};

export const CORE_VENDOR_TRANSITIONS: Record<
  CoreVendorStatus,
  readonly CoreVendorStatus[]
> = {
  PENDING_REMOVAL: ['IN_CORE_BIN', 'FORFEITED'],
  IN_CORE_BIN: ['AWAITING_PICKUP', 'SHIPPED_TO_VENDOR', 'FORFEITED'],
  AWAITING_PICKUP: ['SHIPPED_TO_VENDOR', 'FORFEITED'],
  SHIPPED_TO_VENDOR: ['VENDOR_CREDITED', 'FORFEITED'],
  VENDOR_CREDITED: [],
  FORFEITED: [],
};

export function canTransitionCoreCustomerStatus(
  from: CoreCustomerStatus,
  to: CoreCustomerStatus,
): boolean {
  return CORE_CUSTOMER_TRANSITIONS[from].includes(to);
}

export function assertTransitionCoreCustomerStatus(
  from: CoreCustomerStatus,
  to: CoreCustomerStatus,
): void {
  if (!canTransitionCoreCustomerStatus(from, to)) {
    throw new InvalidStateTransitionError('core_returns.customer_status', from, to);
  }
}

export function canTransitionCoreVendorStatus(
  from: CoreVendorStatus,
  to: CoreVendorStatus,
): boolean {
  return CORE_VENDOR_TRANSITIONS[from].includes(to);
}

export function assertTransitionCoreVendorStatus(
  from: CoreVendorStatus,
  to: CoreVendorStatus,
): void {
  if (!canTransitionCoreVendorStatus(from, to)) {
    throw new InvalidStateTransitionError('core_returns.vendor_status', from, to);
  }
}
