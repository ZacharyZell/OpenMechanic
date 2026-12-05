import { createHash, randomBytes } from 'node:crypto';
import {
  decryptTenantSecret,
  encryptTenantSecret,
  parseEncryptionKeyringFromEnv,
  rotateTenantSecret,
  TenantSecretCryptoError,
  type EncryptedSecretEnvelope,
} from '@openmechanic/contracts';
import { seedV120FleetDemo, seedV123MultiShopDemo, seedV127TeamDemo, withTenantTx } from '@openmechanic/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startEphemeralPg17, type EphemeralPgCluster } from './pg-harness.js';

describe('Stage 2A SECURITY DEFINER Hardening & Tenant Secret Encryption AAD/Rotation', () => {
  let pg: EphemeralPgCluster;

  beforeAll(async () => {
    pg = await startEphemeralPg17();
  });

  afterAll(async () => {
    if (pg) {
      await pg.cleanup();
    }
  });

  it('verifies search_path pinning and PUBLIC privilege revocation on all 7 SECURITY DEFINER helpers', async () => {
    const fnRes = await pg.adminPool.query<{
      proname: string;
      prosecdef: boolean;
      proconfig: string[] | null;
      public_exec: boolean;
      app_exec: boolean;
      portal_exec: boolean;
    }>(
      `SELECT
         p.proname,
         p.prosecdef,
         p.proconfig,
         has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec,
         has_function_privilege('om_app', p.oid, 'EXECUTE') AS app_exec,
         has_function_privilege('om_portal', p.oid, 'EXECUTE') AS portal_exec
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public'
         AND p.proname IN (
           'authenticate_user_lookup',
           'list_user_shops',
           'resolve_webhook_shop',
           'resolve_approval_token',
           'resolve_unsubscribe_token',
           'list_qbo_daily_sync_candidates',
           'resolve_fleet_portal_token'
         )
       ORDER BY p.proname`,
    );

    expect(fnRes.rows).toHaveLength(7);
    for (const fn of fnRes.rows) {
      expect(fn.prosecdef, `${fn.proname} must be SECURITY DEFINER`).toBe(true);
      expect(fn.proconfig ?? [], `${fn.proname} must pin search_path`).toContain(
        'search_path=pg_catalog, public',
      );
      expect(fn.public_exec, `PUBLIC must not execute ${fn.proname}`).toBe(false);
      expect(fn.app_exec, `om_app must be able to execute ${fn.proname}`).toBe(true);
      if (
        fn.proname === 'resolve_approval_token' ||
        fn.proname === 'resolve_unsubscribe_token' ||
        fn.proname === 'resolve_fleet_portal_token'
      ) {
        expect(fn.portal_exec).toBe(true);
      } else {
        expect(fn.portal_exec, `om_portal must NOT execute ${fn.proname}`).toBe(false);
      }
    }
  });

  it('exercises authenticate_user_lookup, list_user_shops, and resolve_webhook_shop safely without leaking cross-org users', async () => {
    const {
      orgAId,
      shopAId,
      shopBId,
      advisorAId,
      multiShopOwnerId,
    } = pg.seed;

    // Pre-tenant login lookup (outside withTenantTx)
    const loginRes = await pg.appPool.query<{
      user_id: string;
      organization_id: string;
      default_shop_id: string;
      email: string;
      is_active: boolean;
      shop_memberships: Array<{ shop_id: string; role_code: string }>;
    }>('SELECT * FROM public.authenticate_user_lookup($1)', ['  ADVISOR@SHOPA.LOCAL  ']);

    expect(loginRes.rows).toHaveLength(1);
    expect(loginRes.rows[0]!.user_id).toBe(advisorAId);
    expect(loginRes.rows[0]!.organization_id).toBe(orgAId);
    expect(loginRes.rows[0]!.default_shop_id).toBe(shopAId);
    expect(loginRes.rows[0]!.shop_memberships).toEqual([
      { shop_id: shopAId, role_code: 'SERVICE_ADVISOR' },
    ]);

    // Single-shop advisor cannot see Shop B via list_user_shops
    const advisorShops = await pg.appPool.query<{ shop_id: string; role_code: string }>(
      'SELECT shop_id, role_code FROM public.list_user_shops($1)',
      [advisorAId],
    );
    expect(advisorShops.rows).toEqual([{ shop_id: shopAId, role_code: 'SERVICE_ADVISOR' }]);

    // Multi-shop owner sees both Shop A and Shop B
    const ownerShops = await pg.appPool.query<{ shop_id: string; role_code: string }>(
      'SELECT shop_id, role_code FROM public.list_user_shops($1)',
      [multiShopOwnerId],
    );
    expect(ownerShops.rows.map((r) => r.shop_id).sort()).toEqual([shopAId, shopBId].sort());

    // Webhook account resolution
    const webhookA = await pg.appPool.query<{ shop_id: string | null }>(
      'SELECT public.resolve_webhook_shop($1, $2) AS shop_id',
      ['STRIPE', 'acct_shop_a_001'],
    );
    expect(webhookA.rows[0]!.shop_id).toBe(shopAId);

    const webhookUnknown = await pg.appPool.query<{ shop_id: string | null }>(
      'SELECT public.resolve_webhook_shop($1, $2) AS shop_id',
      ['STRIPE', 'acct_nonexistent'],
    );
    expect(webhookUnknown.rows[0]!.shop_id).toBeNull();

    // om_portal is denied executing auth/webhook helpers
    await expect(
      pg.portalPool.query('SELECT * FROM public.authenticate_user_lookup($1)', ['advisor@shopa.local']),
    ).rejects.toMatchObject({ code: '42501' });

    // Case-insensitive + trimmed email uniqueness (uq_users_email_lower) prevents login collision
    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO users (organization_id, shop_id, email, password_hash, full_name)
           VALUES ($1, $2, '  ADVISOR@SHOPA.LOCAL  ', '$argon2id$dummy', 'Duplicate Case Advisor')`,
          [orgAId, shopAId],
        );
      }),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('enforces resolve_approval_token expiry and revocation checks under om_portal', async () => {
    const { shopAId, fiftyLineRoId, shopARevisionId, rawApprovalTokenA } = pg.seed;
    const validHash = createHash('sha256').update(rawApprovalTokenA).digest();

    // Valid token resolves cleanly via om_portal
    const validRes = await pg.portalPool.query<{
      shop_id: string;
      ro_id: string;
      ro_revision_id: string;
    }>('SELECT * FROM public.resolve_approval_token($1)', [validHash]);

    expect(validRes.rows).toEqual([
      { shop_id: shopAId, ro_id: fiftyLineRoId, ro_revision_id: shopARevisionId },
    ]);

    // Mutated / unknown token returns 0 rows
    const badHash = createHash('sha256').update(`${rawApprovalTokenA}_tampered`).digest();
    const badRes = await pg.portalPool.query('SELECT * FROM public.resolve_approval_token($1)', [badHash]);
    expect(badRes.rows).toHaveLength(0);

    // Expired token is rejected
    const expiredRaw = 'expired_portal_token_256bit_value';
    const expiredHash = createHash('sha256').update(expiredRaw).digest();
    await pg.adminPool.query(
      `INSERT INTO approval_tokens (shop_id, ro_id, ro_revision_id, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() - interval '1 minute')`,
      [shopAId, fiftyLineRoId, shopARevisionId, expiredHash],
    );
    const expiredRes = await pg.portalPool.query('SELECT * FROM public.resolve_approval_token($1)', [expiredHash]);
    expect(expiredRes.rows).toHaveLength(0);

    // Revoked token is rejected
    const revokedRaw = 'revoked_portal_token_256bit_value';
    const revokedHash = createHash('sha256').update(revokedRaw).digest();
    await pg.adminPool.query(
      `INSERT INTO approval_tokens (shop_id, ro_id, ro_revision_id, token_hash, expires_at, revoked_at)
       VALUES ($1, $2, $3, $4, now() + interval '7 days', now() - interval '1 second')`,
      [shopAId, fiftyLineRoId, shopARevisionId, revokedHash],
    );
    const revokedRes = await pg.portalPool.query('SELECT * FROM public.resolve_approval_token($1)', [revokedHash]);
    expect(revokedRes.rows).toHaveLength(0);
  });

  it('enforces resolve_unsubscribe_token zero-PII contract under om_portal', async () => {
    const { shopAId, customerAId } = pg.seed;
    const unsubRaw = 'rls_test_unsub_token_seed_value';
    const unsubHash = createHash('sha256').update(unsubRaw).digest();

    await pg.adminPool.query(
      `UPDATE customers
       SET marketing_sms_opt_in = true,
           marketing_email_opt_in = false,
           unsubscribe_token_hash = $1
       WHERE id = $2 AND shop_id = $3`,
      [unsubHash, customerAId, shopAId],
    );

    const resolved = await pg.portalPool.query<Record<string, unknown>>(
      'SELECT * FROM public.resolve_unsubscribe_token($1)',
      [unsubHash],
    );
    expect(resolved.rows).toHaveLength(1);
    const row = resolved.rows[0]!;
    expect(row.shop_id).toBe(shopAId);
    expect(row.customer_id).toBe(customerAId);
    expect(typeof row.shop_name).toBe('string');
    expect(row.marketing_sms_opt_in).toBe(true);
    expect(row.marketing_email_opt_in).toBe(false);
    // Strict zero-PII contract: no name, email, or phone columns returned
    expect(Object.keys(row).sort()).toEqual([
      'customer_id',
      'marketing_email_opt_in',
      'marketing_sms_opt_in',
      'shop_id',
      'shop_name',
    ]);

    const badHash = createHash('sha256').update(`${unsubRaw}_unknown`).digest();
    const missing = await pg.portalPool.query('SELECT * FROM public.resolve_unsubscribe_token($1)', [badHash]);
    expect(missing.rows).toHaveLength(0);
  });

  it('rejects cross-tenant AES-256-GCM AAD tampering and supports key rotation via encryption_key_id on persisted vendor credentials', async () => {
    const { shopAId, shopBId, advisorAId, vendorAId, vendorBId } = pg.seed;
    const key1Hex = randomBytes(32).toString('hex');
    const key2Hex = randomBytes(32).toString('hex');

    const initialKeyring = parseEncryptionKeyringFromEnv({
      ENCRYPTION_KEYRING_JSON: JSON.stringify({
        activeKeyId: '1',
        keys: { '1': key1Hex },
      }),
    });

    const plaintextSecret = JSON.stringify({
      apiKey: 'pt_live_shopA_secret_9910',
      webhookSecret: 'whsec_shopA_8812',
    });

    const envelopeV1 = encryptTenantSecret(plaintextSecret, {
      shopId: shopAId,
      entityId: vendorAId,
      keyring: initialKeyring,
    });

    // Persist in PostgreSQL vendors table inside Shop A tenant tx
    await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      await client.query(
        `UPDATE vendors
         SET encrypted_credentials_jsonb = $1::jsonb,
             encryption_key_id = $2
         WHERE id = $3`,
        [JSON.stringify(envelopeV1), Number(envelopeV1.encryption_key_id), vendorAId],
      );
    });

    const loaded = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      const res = await client.query<{
        encrypted_credentials_jsonb: EncryptedSecretEnvelope;
        encryption_key_id: number;
      }>('SELECT encrypted_credentials_jsonb, encryption_key_id FROM vendors WHERE id = $1', [vendorAId]);
      return res.rows[0]!;
    });

    expect(loaded.encryption_key_id).toBe(1);
    expect(
      decryptTenantSecret(loaded.encrypted_credentials_jsonb, {
        shopId: shopAId,
        entityId: vendorAId,
        keyring: initialKeyring,
      }),
    ).toBe(plaintextSecret);

    // Tamper test 1: Decrypting Shop A ciphertext under Shop B AAD fails
    expect(() =>
      decryptTenantSecret(loaded.encrypted_credentials_jsonb, {
        shopId: shopBId,
        entityId: vendorBId,
        keyring: initialKeyring,
      }),
    ).toThrow(TenantSecretCryptoError);

    // Tamper test 2: Even if envelope.aad field is rewritten to Shop B's AAD, GCM auth tag fails
    const tamperedEnvelope: EncryptedSecretEnvelope = {
      ...loaded.encrypted_credentials_jsonb,
      aad: `${shopBId}:${vendorBId}`,
    };
    expect(() =>
      decryptTenantSecret(tamperedEnvelope, {
        shopId: shopBId,
        entityId: vendorBId,
        keyring: initialKeyring,
      }),
    ).toThrow(TenantSecretCryptoError);

    // Key rotation: introduce key '2' and rotate persisted Shop A vendor secret
    const rotationKeyring = parseEncryptionKeyringFromEnv({
      ENCRYPTION_KEYRING_JSON: JSON.stringify({
        activeKeyId: '2',
        keys: { '1': key1Hex, '2': key2Hex },
      }),
    });

    const rotatedEnvelope = rotateTenantSecret(loaded.encrypted_credentials_jsonb, {
      shopId: shopAId,
      entityId: vendorAId,
      keyring: rotationKeyring,
      targetKeyId: '2',
    });

    await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      await client.query(
        `UPDATE vendors
         SET encrypted_credentials_jsonb = $1::jsonb,
             encryption_key_id = $2
         WHERE id = $3`,
        [JSON.stringify(rotatedEnvelope), Number(rotatedEnvelope.encryption_key_id), vendorAId],
      );
    });

    const retiredKey1Ring = parseEncryptionKeyringFromEnv({
      ENCRYPTION_KEYRING_JSON: JSON.stringify({
        activeKeyId: '2',
        keys: { '2': key2Hex },
      }),
    });

    const reloaded = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      const res = await client.query<{
        encrypted_credentials_jsonb: EncryptedSecretEnvelope;
        encryption_key_id: number;
      }>('SELECT encrypted_credentials_jsonb, encryption_key_id FROM vendors WHERE id = $1', [vendorAId]);
      return res.rows[0]!;
    });

    expect(reloaded.encryption_key_id).toBe(2);
    expect(
      decryptTenantSecret(reloaded.encrypted_credentials_jsonb, {
        shopId: shopAId,
        entityId: vendorAId,
        keyring: retiredKey1Ring,
      }),
    ).toBe(plaintextSecret);
  });

  it('enforces resolve_fleet_portal_token(bytea) active, revoked, expired, unknown, and fleet-only checks under om_portal', async () => {
    const { shopAId, customerAId } = pg.seed;
    const fleetDemo = await seedV120FleetDemo(pg.adminPool, pg.seed);

    // 1. Active token resolves cleanly via om_portal
    const activeHash = createHash('sha256').update(fleetDemo.demoPortalToken).digest();
    const activeRes = await pg.portalPool.query<{
      token_id: string;
      shop_id: string;
      customer_id: string;
      can_approve_estimates: boolean;
      can_view_statements: boolean;
      can_view_dot_compliance: boolean;
      expires_at: Date;
    }>('SELECT * FROM public.resolve_fleet_portal_token($1)', [activeHash]);

    expect(activeRes.rows).toHaveLength(1);
    expect(activeRes.rows[0]).toMatchObject({
      shop_id: shopAId,
      customer_id: fleetDemo.customerId,
      can_approve_estimates: true,
      can_view_statements: true,
      can_view_dot_compliance: true,
    });
    expect(activeRes.rows[0]!.token_id).toBeTruthy();

    // 2. Unknown token hash returns 0 rows
    const unknownHash = createHash('sha256').update('unknown-fleet-token-value').digest();
    const unknownRes = await pg.portalPool.query('SELECT * FROM public.resolve_fleet_portal_token($1)', [
      unknownHash,
    ]);
    expect(unknownRes.rows).toHaveLength(0);

    // 3. Expired token returns 0 rows
    const expiredHash = createHash('sha256').update('expired-fleet-token-secdef').digest();
    await pg.adminPool.query(
      `INSERT INTO fleet_portal_tokens (shop_id, customer_id, token_hash, label, expires_at)
       VALUES ($1, $2, $3, 'Expired Fleet Token', now() - interval '1 minute')`,
      [shopAId, fleetDemo.customerId, expiredHash],
    );
    const expiredRes = await pg.portalPool.query('SELECT * FROM public.resolve_fleet_portal_token($1)', [
      expiredHash,
    ]);
    expect(expiredRes.rows).toHaveLength(0);

    // 4. Revoked token returns 0 rows
    const revokedHash = createHash('sha256').update('revoked-fleet-token-secdef').digest();
    await pg.adminPool.query(
      `INSERT INTO fleet_portal_tokens (shop_id, customer_id, token_hash, label, expires_at, revoked_at)
       VALUES ($1, $2, $3, 'Revoked Fleet Token', now() + interval '30 days', now() - interval '1 second')`,
      [shopAId, fleetDemo.customerId, revokedHash],
    );
    const revokedRes = await pg.portalPool.query('SELECT * FROM public.resolve_fleet_portal_token($1)', [
      revokedHash,
    ]);
    expect(revokedRes.rows).toHaveLength(0);

    // 5. Token attached to a RETAIL (non-fleet) customer returns 0 rows
    const retailHash = createHash('sha256').update('retail-customer-fleet-token').digest();
    await pg.adminPool.query(
      `INSERT INTO fleet_portal_tokens (shop_id, customer_id, token_hash, label, expires_at)
       VALUES ($1, $2, $3, 'Retail Non-Fleet Token', now() + interval '30 days')`,
      [shopAId, customerAId, retailHash],
    );
    const retailRes = await pg.portalPool.query('SELECT * FROM public.resolve_fleet_portal_token($1)', [
      retailHash,
    ]);
    expect(retailRes.rows).toHaveLength(0);
  });

  it('verifies V1.23 get_user_org_authorized_shops & get_org_shop_rollup_metrics SECURITY DEFINER hardening, org isolation, and RBAC enforcement', async () => {
    const { orgAId, orgBId, shopAId, shopBId, advisorAId, techAId, multiShopOwnerId } = pg.seed;
    const v123 = await seedV123MultiShopDemo(pg.adminPool, pg.seed);

    // 1. Metadata & privilege hardening check on both V1.23 SECURITY DEFINER functions
    const fnRes = await pg.adminPool.query<{
      proname: string;
      prosecdef: boolean;
      proconfig: string[] | null;
      public_exec: boolean;
      app_exec: boolean;
      portal_exec: boolean;
    }>(
      `SELECT
         p.proname,
         p.prosecdef,
         p.proconfig,
         has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec,
         has_function_privilege('om_app', p.oid, 'EXECUTE') AS app_exec,
         has_function_privilege('om_portal', p.oid, 'EXECUTE') AS portal_exec
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public'
         AND p.proname IN ('get_user_org_authorized_shops', 'get_org_shop_rollup_metrics')
       ORDER BY p.proname`,
    );

    expect(fnRes.rows).toHaveLength(2);
    for (const fn of fnRes.rows) {
      expect(fn.prosecdef, `${fn.proname} must be SECURITY DEFINER`).toBe(true);
      expect(fn.proconfig ?? [], `${fn.proname} must pin search_path`).toContain(
        'search_path=pg_catalog, public',
      );
      expect(fn.public_exec, `PUBLIC must not execute ${fn.proname}`).toBe(false);
      expect(fn.portal_exec, `om_portal must not execute ${fn.proname}`).toBe(false);
      expect(fn.app_exec, `om_app must be able to execute ${fn.proname}`).toBe(true);
    }

    // 2. om_portal fails with 42501 when calling either V1.23 function
    await expect(
      pg.portalPool.query('SELECT * FROM public.get_user_org_authorized_shops($1, $2)', [
        multiShopOwnerId,
        orgAId,
      ]),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      pg.portalPool.query(
        `SELECT * FROM public.get_org_shop_rollup_metrics($1, $2, now() - interval '30 days', now() + interval '1 day')`,
        [multiShopOwnerId, orgAId],
      ),
    ).rejects.toMatchObject({ code: '42501' });

    // 3. multiShopOwner on orgAId sees ONLY Shop A & Petaluma Branch (zero Org B / Shop B leak)
    const ownerShopsRes = await pg.appPool.query<{
      shop_id: string;
      organization_id: string;
      shop_name: string;
      role_code: string;
    }>('SELECT * FROM public.get_user_org_authorized_shops($1, $2)', [multiShopOwnerId, orgAId]);

    expect(ownerShopsRes.rows.map((r) => r.shop_id).sort()).toEqual(
      [shopAId, v123.shopA2Id].sort(),
    );
    expect(ownerShopsRes.rows.every((r) => r.organization_id === orgAId)).toBe(true);
    expect(ownerShopsRes.rows.some((r) => r.shop_id === shopBId)).toBe(false);
    expect(ownerShopsRes.rows.map((r) => r.shop_name)).toContain('Petaluma Branch');

    const ownerRollupRes = await pg.appPool.query<{
      shop_id: string;
      shop_name: string;
      invoiced_total_cents: string;
      closed_invoice_count: string;
    }>(
      `SELECT shop_id, shop_name, invoiced_total_cents::text, closed_invoice_count::text
       FROM public.get_org_shop_rollup_metrics($1, $2, now() - interval '30 days', now() + interval '1 day')`,
      [multiShopOwnerId, orgAId],
    );

    expect(ownerRollupRes.rows.map((r) => r.shop_id).sort()).toEqual(
      [shopAId, v123.shopA2Id].sort(),
    );
    expect(ownerRollupRes.rows.some((r) => r.shop_id === shopBId)).toBe(false);
    const petalumaRollup = ownerRollupRes.rows.find((r) => r.shop_id === v123.shopA2Id)!;
    expect(Number(petalumaRollup.closed_invoice_count)).toBeGreaterThanOrEqual(1);
    expect(Number(petalumaRollup.invoiced_total_cents)).toBeGreaterThanOrEqual(48950);

    // 4. techA gets 0 rows from get_org_shop_rollup_metrics
    const techRollupRes = await pg.appPool.query(
      `SELECT * FROM public.get_org_shop_rollup_metrics($1, $2, now() - interval '30 days', now() + interval '1 day')`,
      [techAId, orgAId],
    );
    expect(techRollupRes.rows).toHaveLength(0);

    // 5. advisorA on orgBId gets 0 rows from both RPCs (and advisorA on orgAId gets 0 rollup rows)
    const advisorOrgBShops = await pg.appPool.query(
      'SELECT * FROM public.get_user_org_authorized_shops($1, $2)',
      [advisorAId, orgBId],
    );
    expect(advisorOrgBShops.rows).toHaveLength(0);

    const advisorOrgBRollup = await pg.appPool.query(
      `SELECT * FROM public.get_org_shop_rollup_metrics($1, $2, now() - interval '30 days', now() + interval '1 day')`,
      [advisorAId, orgBId],
    );
    expect(advisorOrgBRollup.rows).toHaveLength(0);

    const advisorOrgARollup = await pg.appPool.query(
      `SELECT * FROM public.get_org_shop_rollup_metrics($1, $2, now() - interval '30 days', now() + interval '1 day')`,
      [advisorAId, orgAId],
    );
    expect(advisorOrgARollup.rows).toHaveLength(0);
  });

  it('verifies V1.27 0027 SECURITY DEFINER hardening, om_portal 42501 denial, PIN lookup email uniqueness, and cross-org find_org_user_by_email isolation', async () => {
    const { orgAId, orgBId, shopAId, shopBId, techAId, advisorBId, multiShopOwnerId } = pg.seed;
    await seedV127TeamDemo(pg.adminPool, pg.seed);

    const v127Fns = [
      'authenticate_user_lookup_v2',
      'list_user_shops',
      'verify_user_session_state',
      'authenticate_pin_lookup',
      'record_pin_attempt',
      'record_password_login_success',
      'resolve_staff_invite_token',
      'find_org_user_by_email',
      'count_active_user_memberships',
      'get_shop_organization_id',
      'is_shop_owner_actor',
    ] as const;

    const fnRes = await pg.adminPool.query<{
      proname: string;
      prosecdef: boolean;
      proconfig: string[] | null;
      public_exec: boolean;
      app_exec: boolean;
      portal_exec: boolean;
    }>(
      `SELECT
         p.proname,
         p.prosecdef,
         p.proconfig,
         has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec,
         has_function_privilege('om_app', p.oid, 'EXECUTE') AS app_exec,
         has_function_privilege('om_portal', p.oid, 'EXECUTE') AS portal_exec
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public'
         AND p.proname = ANY($1::text[])
       ORDER BY p.proname`,
      [v127Fns],
    );

    expect(fnRes.rows).toHaveLength(v127Fns.length);
    for (const fn of fnRes.rows) {
      expect(fn.prosecdef, `${fn.proname} must be SECURITY DEFINER`).toBe(true);
      expect(fn.proconfig ?? [], `${fn.proname} must pin search_path`).toContain(
        'search_path=pg_catalog, public',
      );
      expect(fn.public_exec, `PUBLIC must not execute ${fn.proname}`).toBe(false);
      expect(fn.portal_exec, `om_portal must NOT execute ${fn.proname}`).toBe(false);
      expect(fn.app_exec, `om_app must be able to execute ${fn.proname}`).toBe(true);
    }

    // om_portal is denied executing all V1.27 SECURITY DEFINER helpers
    await expect(
      pg.portalPool.query('SELECT * FROM public.authenticate_user_lookup_v2($1)', ['tech@shopa.local']),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      pg.portalPool.query('SELECT * FROM public.verify_user_session_state($1, $2)', [techAId, shopAId]),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      pg.portalPool.query('SELECT * FROM public.authenticate_pin_lookup($1, $2, $3)', ['tech@shopa.local', null, null]),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      pg.portalPool.query('SELECT * FROM public.resolve_staff_invite_token($1)', [Buffer.from('abc')]),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      pg.portalPool.query('SELECT * FROM public.find_org_user_by_email($1, $2)', [orgAId, 'advisor@shopb.local']),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      pg.portalPool.query('SELECT public.count_active_user_memberships($1)', [techAId]),
    ).rejects.toMatchObject({ code: '42501' });

    // Exercise verify_user_session_state & authenticate_pin_lookup
    const sessionState = await pg.appPool.query<{
      user_id: string;
      is_active: boolean;
      membership_active: boolean;
      has_pin: boolean;
      role_code: string;
    }>('SELECT user_id, is_active, membership_active, has_pin, role_code FROM public.verify_user_session_state($1, $2)', [
      techAId,
      shopAId,
    ]);
    expect(sessionState.rows[0]).toMatchObject({
      user_id: techAId,
      is_active: true,
      membership_active: true,
      has_pin: true,
      role_code: 'TECH',
    });

    const pinLookup = await pg.appPool.query<{ user_id: string; role_code: string }>(
      'SELECT user_id, role_code FROM public.authenticate_pin_lookup($1, $2, $3)',
      ['  TECH@SHOPA.LOCAL  ', shopAId, null],
    );
    expect(pinLookup.rows[0]).toMatchObject({ user_id: techAId, role_code: 'TECH' });

    // find_org_user_by_email never leaks cross-org PII (advisor@shopb.local is in Org B)
    const crossOrgCheck = await pg.appPool.query<{
      user_id: string | null;
      same_org: boolean;
      is_active: boolean;
      full_name: string | null;
    }>('SELECT * FROM public.find_org_user_by_email($1, $2)', [orgAId, 'advisor@shopb.local']);
    expect(crossOrgCheck.rows).toHaveLength(1);
    expect(crossOrgCheck.rows[0]).toEqual({
      user_id: null,
      same_org: false,
      is_active: false,
      full_name: null,
    });

    const sameOrgCheck = await pg.appPool.query<{
      user_id: string | null;
      same_org: boolean;
      is_active: boolean;
      full_name: string | null;
    }>('SELECT * FROM public.find_org_user_by_email($1, $2)', [orgBId, 'advisor@shopb.local']);
    expect(sameOrgCheck.rows[0]).toMatchObject({
      user_id: advisorBId,
      same_org: true,
      is_active: true,
    });

    // count_active_user_memberships reflects multi-shop owner memberships
    const membershipCount = await pg.appPool.query<{ cnt: string }>(
      'SELECT public.count_active_user_memberships($1)::text AS cnt',
      [multiShopOwnerId],
    );
    expect(Number(membershipCount.rows[0]!.cnt)).toBeGreaterThanOrEqual(2);

    // resolve_staff_invite_token resolves active token hash and omits unknown token hashes
    const rawInvite = 'secdef-v127-test-invite-token';
    const inviteHash = createHash('sha256').update(rawInvite, 'utf8').digest();
    await pg.adminPool.query(
      `INSERT INTO public.staff_invite_tokens (shop_id, user_id, token_hash, expires_at)
       VALUES ($1, $2, $3, now() + interval '72 hours')`,
      [shopAId, techAId, inviteHash],
    );
    const resolved = await pg.appPool.query<{ shop_id: string; user_id: string; role_code: string }>(
      'SELECT shop_id, user_id, role_code FROM public.resolve_staff_invite_token($1)',
      [inviteHash],
    );
    expect(resolved.rows[0]).toMatchObject({
      shop_id: shopAId,
      user_id: techAId,
      role_code: 'TECH',
    });
    expect(
      (await pg.appPool.query('SELECT * FROM public.resolve_staff_invite_token($1)', [createHash('sha256').update('missing').digest()])).rows,
    ).toHaveLength(0);
    expect(shopBId).toBeTruthy();
  });
});
