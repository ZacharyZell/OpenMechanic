import { describe, expect, it } from 'vitest';
import type { Pool, PoolClient } from 'pg';
import { getTableName } from 'drizzle-orm';
import { validateAndSanitizeWiringSvg } from '@openmechanic/contracts';
import {
  withTenantTx,
  schema,
  organizations,
  shops,
  roles,
  users,
  userShopRoles,
  repairOrders,
  roRevisions,
  authorizationEvents,
  approvalTokens,
  jobs,
  lineItems,
  coreReturns,
  invoices,
  creditMemos,
  payments,
  refunds,
  techTimeEntries,
  auditLogs,
  idempotencyKeys,
  webhookEvents,
  legacyRoArchive,
  shopFsmDocuments,
  shopProviderAccounts,
  inventoryMovements,
  tireDotRegistrations,
  accountingSyncRecords,
  nhtsaSyncSchedules,
  repairWiringDiagrams,
  repairProcedures,
  roProcedureProgress,
  dtcDiagnosticTrees,
  confirmedFixes,
  qboOauthStates,
  qboSyncSettings,
  shopOnboardingState,
  userRoleOnboarding,
  shopPayrollSettings,
  employeePayPlans,
  payrollPeriods,
  payrollPeriodLines,
  obdScanSessions,
  plateLookupCache,
  fleetAccountPolicies,
  fleetVehiclePmRules,
  fleetPortalTokens,
  fleetPoAuthorizations,
  partsCoreReturns,
  partsRmaClaims,
  warrantyClaims,
  subletWorkOrders,
  kioskDropoffs,
  loanerVehicles,
  loanerAgreements,
  shuttleRequests,
  interShopTransfers,
  interShopTransferLines,
  backupVerificationDrills,
  goliveReadinessChecks,
  kioskWalkaroundPhotos,
  shopCloseoutSettings,
  dailyCloseoutBatches,
  roBookkeeperAudits,
  employeePtoProfiles,
  ptoRequests,
  ptoLedgerEntries,
  staffInviteTokens,
  US_VEHICLE_SERVICE_SPECS,
  US_MAINTENANCE_SCHEDULES,
  NHTSA_ODI_TSB_SAMPLES,
  BUILT_IN_WIRING_DIAGRAMS,
  BUILT_IN_REPAIR_PROCEDURES,
  BUILT_IN_DTC_TREES,
} from './index.js';

interface RecordedQuery {
  text: string;
  values?: unknown[];
}

function createMockPool(shouldThrowInQuery = false): {
  pool: Pool;
  queries: RecordedQuery[];
  released: () => boolean;
} {
  const queries: RecordedQuery[] = [];
  let isReleased = false;

  const mockClient = {
    async query(text: string, values?: unknown[]) {
      queries.push({ text, values });
      if (shouldThrowInQuery && text === 'SELECT 1') {
        throw new Error('simulated domain query failure');
      }
      return { rows: [], rowCount: 0 };
    },
    release() {
      isReleased = true;
    },
  } as unknown as PoolClient;

  const pool = {
    async connect() {
      return mockClient;
    },
  } as unknown as Pool;

  return { pool, queries, released: () => isReleased };
}

describe('withTenantTx', () => {
  const validShopId = '01933c9e-1111-7000-8000-000000000001';
  const validActorId = '01933c9e-2222-7000-8000-000000000002';

  it('rejects empty or non-UUID shopId before acquiring a connection', async () => {
    const { pool, queries } = createMockPool();
    await expect(withTenantTx(pool, '', validActorId, async () => 'ok')).rejects.toThrow(/valid UUID shopId/);
    await expect(withTenantTx(pool, 'not-a-uuid', validActorId, async () => 'ok')).rejects.toThrow(/valid UUID shopId/);
    expect(queries).toHaveLength(0);
  });

  it('rejects empty or whitespace actorId before acquiring a connection', async () => {
    const { pool, queries } = createMockPool();
    await expect(withTenantTx(pool, validShopId, '   ', async () => 'ok')).rejects.toThrow(/non-empty actorId/);
    expect(queries).toHaveLength(0);
  });

  it('executes BEGIN, transaction-local set_config for shopId & actorId, callback, and COMMIT', async () => {
    const { pool, queries, released } = createMockPool();
    const result = await withTenantTx(pool, validShopId, validActorId, async (client) => {
      await client.query('SELECT 1');
      return 42;
    });

    expect(result).toBe(42);
    expect(released()).toBe(true);
    expect(queries).toEqual([
      { text: 'BEGIN', values: undefined },
      { text: "SELECT set_config('app.current_shop_id', $1, true)", values: [validShopId] },
      { text: "SELECT set_config('app.current_user_id', $1, true)", values: [validActorId] },
      { text: 'SELECT 1', values: undefined },
      { text: 'COMMIT', values: undefined },
    ]);
  });

  it('rolls back and releases the client when the callback throws', async () => {
    const { pool, queries, released } = createMockPool(true);
    await expect(
      withTenantTx(pool, validShopId, 'portal_guest', async (client) => {
        await client.query('SELECT 1');
      }),
    ).rejects.toThrow('simulated domain query failure');

    expect(released()).toBe(true);
    expect(queries.map((q) => q.text)).toEqual([
      'BEGIN',
      "SELECT set_config('app.current_shop_id', $1, true)",
      "SELECT set_config('app.current_user_id', $1, true)",
      'SELECT 1',
      'ROLLBACK',
    ]);
  });
});

describe('Drizzle schema exports', () => {
  it('exposes canonical tables matching SQL migrations', () => {
    expect(getTableName(organizations)).toBe('organizations');
    expect(getTableName(shops)).toBe('shops');
    expect(getTableName(roles)).toBe('roles');
    expect(getTableName(users)).toBe('users');
    expect(getTableName(userShopRoles)).toBe('user_shop_roles');
    expect(getTableName(repairOrders)).toBe('repair_orders');
    expect(getTableName(roRevisions)).toBe('ro_revisions');
    expect(getTableName(authorizationEvents)).toBe('authorization_events');
    expect(getTableName(approvalTokens)).toBe('approval_tokens');
    expect(getTableName(jobs)).toBe('jobs');
    expect(getTableName(lineItems)).toBe('line_items');
    expect(getTableName(coreReturns)).toBe('core_returns');
    expect(getTableName(invoices)).toBe('invoices');
    expect(getTableName(creditMemos)).toBe('credit_memos');
    expect(getTableName(payments)).toBe('payments');
    expect(getTableName(refunds)).toBe('refunds');
    expect(getTableName(techTimeEntries)).toBe('tech_time_entries');
    expect(getTableName(auditLogs)).toBe('audit_logs');
    expect(getTableName(idempotencyKeys)).toBe('idempotency_keys');
    expect(getTableName(webhookEvents)).toBe('webhook_events');
    expect(getTableName(legacyRoArchive)).toBe('legacy_ro_archive');
    expect(getTableName(shopFsmDocuments)).toBe('shop_fsm_documents');
    expect(getTableName(shopProviderAccounts)).toBe('shop_provider_accounts');
    expect(getTableName(inventoryMovements)).toBe('inventory_movements');
    expect(getTableName(tireDotRegistrations)).toBe('tire_dot_registrations');
    expect(getTableName(accountingSyncRecords)).toBe('accounting_sync_records');
    expect(getTableName(nhtsaSyncSchedules)).toBe('nhtsa_sync_schedules');
    expect(getTableName(repairWiringDiagrams)).toBe('repair_wiring_diagrams');
    expect(getTableName(repairProcedures)).toBe('repair_procedures');
    expect(getTableName(roProcedureProgress)).toBe('ro_procedure_progress');
    expect(getTableName(dtcDiagnosticTrees)).toBe('dtc_diagnostic_trees');
    expect(getTableName(confirmedFixes)).toBe('confirmed_fixes');
    expect(getTableName(qboOauthStates)).toBe('qbo_oauth_states');
    expect(getTableName(qboSyncSettings)).toBe('qbo_sync_settings');
    expect(getTableName(shopOnboardingState)).toBe('shop_onboarding_state');
    expect(getTableName(userRoleOnboarding)).toBe('user_role_onboarding');
    expect(getTableName(shopPayrollSettings)).toBe('shop_payroll_settings');
    expect(getTableName(employeePayPlans)).toBe('employee_pay_plans');
    expect(getTableName(payrollPeriods)).toBe('payroll_periods');
    expect(getTableName(payrollPeriodLines)).toBe('payroll_period_lines');
    expect(getTableName(obdScanSessions)).toBe('obd_scan_sessions');
    expect(getTableName(plateLookupCache)).toBe('plate_lookup_cache');
    expect(getTableName(fleetAccountPolicies)).toBe('fleet_account_policies');
    expect(getTableName(fleetVehiclePmRules)).toBe('fleet_vehicle_pm_rules');
    expect(getTableName(fleetPortalTokens)).toBe('fleet_portal_tokens');
    expect(getTableName(fleetPoAuthorizations)).toBe('fleet_po_authorizations');
    expect(getTableName(partsCoreReturns)).toBe('parts_core_returns');
    expect(getTableName(partsRmaClaims)).toBe('parts_rma_claims');
    expect(getTableName(warrantyClaims)).toBe('warranty_claims');
    expect(getTableName(subletWorkOrders)).toBe('sublet_work_orders');
    expect(getTableName(kioskDropoffs)).toBe('kiosk_dropoffs');
    expect(getTableName(loanerVehicles)).toBe('loaner_vehicles');
    expect(getTableName(loanerAgreements)).toBe('loaner_agreements');
    expect(getTableName(shuttleRequests)).toBe('shuttle_requests');
    expect(getTableName(interShopTransfers)).toBe('inter_shop_transfers');
    expect(getTableName(interShopTransferLines)).toBe('inter_shop_transfer_lines');
    expect(getTableName(backupVerificationDrills)).toBe('backup_verification_drills');
    expect(getTableName(goliveReadinessChecks)).toBe('golive_readiness_checks');
    expect(getTableName(kioskWalkaroundPhotos)).toBe('kiosk_walkaround_photos');
    expect(getTableName(shopCloseoutSettings)).toBe('shop_closeout_settings');
    expect(getTableName(dailyCloseoutBatches)).toBe('daily_closeout_batches');
    expect(getTableName(roBookkeeperAudits)).toBe('ro_bookkeeper_audits');
    expect(getTableName(employeePtoProfiles)).toBe('employee_pto_profiles');
    expect(getTableName(ptoRequests)).toBe('pto_requests');
    expect(getTableName(ptoLedgerEntries)).toBe('pto_ledger_entries');
    expect(getTableName(staffInviteTokens)).toBe('staff_invite_tokens');
    expect(Object.keys(schema).length).toBeGreaterThanOrEqual(84);
  });

  it('exposes V1.14 built-in 5 safe SVGs, 12 generic SOPs, and 12 DTC trees (DEBRAND_CLEAN)', () => {
    expect(BUILT_IN_WIRING_DIAGRAMS).toHaveLength(5);
    expect(BUILT_IN_REPAIR_PROCEDURES).toHaveLength(12);
    expect(BUILT_IN_DTC_TREES).toHaveLength(12);

    for (const diagram of BUILT_IN_WIRING_DIAGRAMS) {
      const check = validateAndSanitizeWiringSvg(diagram.svgContent);
      expect(check.ok).toBe(true);
      expect(diagram.pinouts.length).toBeGreaterThanOrEqual(3);
      expect(diagram.wireLegend.length).toBeGreaterThanOrEqual(3);
    }

    const serialized = JSON.stringify([
      BUILT_IN_WIRING_DIAGRAMS,
      BUILT_IN_REPAIR_PROCEDURES,
      BUILT_IN_DTC_TREES,
    ]).toLowerCase();
    expect(serialized).not.toContain('genuine');
  });

  it('exposes >= 1,000 deduplicated objective vehicle specs, >= 150 maintenance schedules, and >= 25 NHTSA TSBs (DEBRAND_CLEAN)', () => {
    expect(US_VEHICLE_SERVICE_SPECS.length).toBeGreaterThanOrEqual(1000);
    expect(US_MAINTENANCE_SCHEDULES.length).toBeGreaterThanOrEqual(150);
    expect(NHTSA_ODI_TSB_SAMPLES.length).toBeGreaterThanOrEqual(25);

    const specKeys = new Set<string>();
    for (const s of US_VEHICLE_SERVICE_SPECS) {
      const k = `${s.make.trim().toLowerCase()}|${s.model.trim().toLowerCase()}|${s.yearFrom}|${s.yearTo}|${s.engine.trim().toLowerCase()}`;
      expect(specKeys.has(k)).toBe(false);
      specKeys.add(k);
    }

    const schedKeys = new Set<string>();
    for (const m of US_MAINTENANCE_SCHEDULES) {
      const k = [
        m.make.trim().toLowerCase(),
        m.model.trim().toLowerCase(),
        m.yearFrom ?? 0,
        m.yearTo ?? 0,
        (m.fuelType ?? '').trim().toLowerCase(),
        (m.engine ?? '').trim().toLowerCase(),
        m.serviceCode.trim(),
        m.isSevereDuty,
      ].join('|');
      expect(schedKeys.has(k)).toBe(false);
      schedKeys.add(k);
    }

    const serialized = JSON.stringify([US_VEHICLE_SERVICE_SPECS, US_MAINTENANCE_SCHEDULES, NHTSA_ODI_TSB_SAMPLES]).toLowerCase();
    expect(serialized).not.toContain('genuine');
  });
});
