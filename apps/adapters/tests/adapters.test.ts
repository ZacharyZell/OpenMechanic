import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  AccountingAdapterError,
  AutodataAdapter,
  ByoTwilioSmsNotifier,
  HaynesProAdapter,
  HelcimPaymentProvider,
  MotorDaasAdapter,
  NexpartAdapter,
  PartnerCredentialsRequiredError,
  PartsAdapterError,
  PartsTechAdapter,
  PaymentAdapterError,
  QuickBooksAdapter,
  SmsUriFallbackNotifier,
  SquarePaymentProvider,
  StripePaymentProvider,
  StripeTerminalAdapter,
  WorldpacAdapter,
  assertAllowedIntuitUrl,
  assertOfficialLaborApiOnly,
  buildAdaptersServer,
  buildBalancedJournalPayload,
  buildHelcimCheckoutPayload,
  buildQboAuthorizeUrl,
  buildSquareCheckoutPayload,
  buildStripeCheckoutPayload,
  buildTwilioSmsRequest,
  exchangeAuthorizationCode,
  fetchAccounts,
  fetchCompanyInfo,
  intuitFetch,
  parseVendorPriceSheetCsv,
  refreshOAuthTokens,
  revokeOAuthToken,
  suggestCoaMapping,
  validateCoaMapping,
} from '../src/index.js';

describe('OpenMechanic @openmechanic/adapters (Apache-2.0 out-of-process runtime)', () => {
  describe('Accounting (QBO & Xero COA validation + balanced double-entry journals)', () => {
    it('validates clearing-account COA mapping and rejects identical clearing/AR accounts', () => {
      const validReport = validateCoaMapping(
        'shop-1',
        {
          partsSalesAccount: 'Parts Revenue',
          laborSalesAccount: 'Labor Revenue',
          subletSalesAccount: 'Sublet Revenue',
          feesAccount: 'Shop Supplies',
          salesTaxPayableAccount: 'Sales Tax Payable',
          coreLiabilityAccount: 'Core Liability',
          discountsAccount: 'Discounts',
          clearingAccount: 'Merchant Clearing',
          accountsReceivableAccount: 'Accounts Receivable',
        },
        [
          { name: 'Merchant Clearing', accountType: 'OTHER_CURRENT_ASSET' },
          { name: 'Sales Tax Payable', accountType: 'LIABILITY' },
        ],
      );
      expect(validReport.valid).toBe(true);
      expect(validReport.missingAccounts).toHaveLength(0);

      const badReport = validateCoaMapping('shop-1', {
        partsSalesAccount: 'Parts',
        laborSalesAccount: 'Labor',
        subletSalesAccount: 'Sublet',
        feesAccount: 'Fees',
        salesTaxPayableAccount: 'Tax',
        coreLiabilityAccount: 'Cores',
        discountsAccount: 'Discounts',
        clearingAccount: 'Accounts Receivable',
        accountsReceivableAccount: 'Accounts Receivable',
      });
      expect(badReport.valid).toBe(false);
    });

    it('builds balanced QBO and Xero journals with BigInt and rejects unbalanced entries', () => {
      const qbo = buildBalancedJournalPayload({
        provider: 'qbo',
        shopId: 'shop-1',
        docNum: 'INV-1001',
        txnDateIso: '2026-11-26T12:00:00Z',
        lines: [
          { account: 'Accounts Receivable', postingType: 'DEBIT', amountCents: 10925n },
          { account: 'Parts Sales', postingType: 'CREDIT', amountCents: 10000n },
          { account: 'Sales Tax Payable', postingType: 'CREDIT', amountCents: 925n },
        ],
      });
      expect(qbo.provider).toBe('qbo');
      expect(qbo.totalDebitsCents).toBe('10925');
      expect(qbo.totalCreditsCents).toBe('10925');

      const xero = buildBalancedJournalPayload({
        provider: 'xero',
        shopId: 'shop-1',
        docNum: 'PMT-1001',
        txnDateIso: '2026-11-26T12:00:00Z',
        lines: [
          { account: 'Merchant Clearing', postingType: 'DEBIT', amountCents: 10925n },
          { account: 'Accounts Receivable', postingType: 'CREDIT', amountCents: 10925n },
        ],
      });
      expect(xero.provider).toBe('xero');
      if (xero.provider === 'xero') {
        expect(xero.JournalLines[0]?.LineAmountDecimal).toBe('109.25');
        expect(xero.JournalLines[1]?.LineAmountDecimal).toBe('-109.25');
      }

      expect(() =>
        buildBalancedJournalPayload({
          provider: 'qbo',
          shopId: 'shop-1',
          docNum: 'INV-BAD',
          txnDateIso: '2026-11-26T12:00:00Z',
          lines: [
            { account: 'AR', postingType: 'DEBIT', amountCents: 1000n },
            { account: 'Sales', postingType: 'CREDIT', amountCents: 999n },
          ],
        }),
      ).toThrow(AccountingAdapterError);
    });
  });

  describe('Payments (Stripe, Square, Helcim SAQ A hosted checkout + constant-time HMAC)', () => {
    it('builds SAQ A hosted checkout payloads and rejects raw PAN/CVV fields', () => {
      const stripePayload = buildStripeCheckoutPayload({
        shopId: 'shop-1',
        invoiceId: 'inv-1',
        amountCents: 25450,
        idempotencyKey: 'idem-1',
        returnUrl: 'https://shop.local/approve/tok',
        shopCreds: {
          shopId: 'shop-1',
          encryptedSecrets: null,
          plaintextSecrets: { secretKey: 'sk_test_123' },
        },
      });
      expect(stripePayload.saqACompliant).toBe(true);
      expect(stripePayload.body.unit_amount).toBe(25450);

      const squarePayload = buildSquareCheckoutPayload({
        shopId: 'shop-1',
        invoiceId: 'inv-1',
        amountCents: 25450,
        idempotencyKey: 'idem-2',
        returnUrl: 'https://shop.local/approve/tok',
        shopCreds: {
          shopId: 'shop-1',
          encryptedSecrets: null,
          plaintextSecrets: { accessToken: 'sq-tok', locationId: 'loc-1' },
        },
      });
      expect(squarePayload.saqACompliant).toBe(true);

      const helcimPayload = buildHelcimCheckoutPayload({
        shopId: 'shop-1',
        invoiceId: 'inv-1',
        amountCents: 25450,
        idempotencyKey: 'idem-3',
        returnUrl: 'https://shop.local/approve/tok',
        shopCreds: {
          shopId: 'shop-1',
          encryptedSecrets: null,
          plaintextSecrets: { apiToken: 'helcim-tok' },
        },
      });
      expect(helcimPayload.body.amount).toBe(254.5);

      expect(() =>
        buildStripeCheckoutPayload({
          shopId: 'shop-1',
          invoiceId: 'inv-1',
          amountCents: 1000,
          idempotencyKey: 'idem-bad',
          returnUrl: 'https://shop.local/approve/tok',
          description: 'test',
          shopCreds: {
            shopId: 'shop-1',
            encryptedSecrets: null,
            plaintextSecrets: { secretKey: 'sk_test_123', cvv: '999' },
          },
        }),
      ).toThrow(PaymentAdapterError);
    });

    it('verifies Stripe, Square, and Helcim webhooks with timingSafeEqual and rejects tampering', async () => {
      // Stripe
      const stripeProvider = new StripePaymentProvider({ toleranceSec: 300 });
      const stripeSecret = 'whsec_test_stripe';
      const nowTs = Math.floor(Date.now() / 1000);
      const stripeBody = Buffer.from(
        JSON.stringify({
          id: 'evt_stripe_1',
          type: 'checkout.session.completed',
          created: nowTs,
          data: {
            object: {
              id: 'cs_1',
              payment_intent: 'pi_1',
              amount_total: 42500,
              metadata: { shop_id: 'shop-1', invoice_id: 'inv-1' },
            },
          },
        }),
      );
      const stripeSig = createHmac('sha256', stripeSecret)
        .update(`${nowTs}.${stripeBody.toString('utf8')}`)
        .digest('hex');

      const parsedStripe = await stripeProvider.verifyAndParseWebhook(
        stripeBody,
        { 'stripe-signature': `t=${nowTs},v1=${stripeSig}` },
        stripeSecret,
      );
      expect(parsedStripe.provider).toBe('STRIPE');
      expect(parsedStripe.amountCents).toBe(42500);

      await expect(
        stripeProvider.verifyAndParseWebhook(
          stripeBody,
          { 'stripe-signature': `t=${nowTs},v1=deadbeef` },
          stripeSecret,
        ),
      ).rejects.toThrow(PaymentAdapterError);

      // Square
      const notificationUrl = 'https://api.shop.local/v1/webhooks/square/shop-1';
      const squareProvider = new SquarePaymentProvider({ notificationUrl });
      const squareSecret = 'sq_wh_secret';
      const squareBody = Buffer.from(
        JSON.stringify({
          event_id: 'evt_sq_1',
          type: 'payment.completed',
          data: {
            object: {
              payment: {
                id: 'sq_pay_1',
                amount_money: { amount: 15000 },
                tip_money: { amount: 500 },
                status: 'COMPLETED',
                card_details: { card: { last_4: '4242' } },
              },
            },
          },
        }),
      );
      const squareSig = createHmac('sha256', squareSecret)
        .update(`${notificationUrl}${squareBody.toString('utf8')}`)
        .digest('base64');

      const parsedSquare = await squareProvider.verifyAndParseWebhook(
        squareBody,
        { 'x-square-hmacsha256-signature': squareSig },
        squareSecret,
      );
      expect(parsedSquare.provider).toBe('SQUARE');
      expect(parsedSquare.cardLast4).toBe('4242');
      expect(parsedSquare.tipCents).toBe(500);

      await expect(
        squareProvider.verifyAndParseWebhook(
          Buffer.from('{"tampered":true}'),
          { 'x-square-hmacsha256-signature': squareSig },
          squareSecret,
        ),
      ).rejects.toThrow(PaymentAdapterError);

      // Helcim
      const helcimProvider = new HelcimPaymentProvider();
      const helcimSecret = 'helcim_wh_secret';
      const helcimBody = Buffer.from(
        JSON.stringify({
          id: 'evt_hel_1',
          type: 'cardTransaction',
          transactionId: 987654,
          amountCents: 31200,
          status: 'APPROVED',
          cardNumber: '4111********1111',
          approvalCode: 'AP123',
        }),
      );
      const helcimSig = createHmac('sha256', helcimSecret)
        .update(`wh_1.1700000000.${helcimBody.toString('utf8')}`)
        .digest('base64');

      const parsedHelcim = await helcimProvider.verifyAndParseWebhook(
        helcimBody,
        {
          'webhook-id': 'wh_1',
          'webhook-timestamp': '1700000000',
          'webhook-signature': `v1,${helcimSig}`,
        },
        helcimSecret,
      );
      expect(parsedHelcim.provider).toBe('HELCIM');
      expect(parsedHelcim.amountCents).toBe(31200);
      expect(parsedHelcim.cardLast4).toBe('1111');
    });
  });

  describe('SMS (BYO Twilio REST dispatcher + sms: URI fallback)', () => {
    it('builds Twilio REST payload and zero-config sms: URI fallback cleanly', async () => {
      const msgInput = {
        toPhoneE164: '+14155550199',
        shopName: 'Genuine Motors',
        roNumber: 1042,
        vehicleLabel: '2021 Toyota Camry',
        approvalUrl: 'https://shop.local/approve/abc123',
        totalFormatted: '$621.81',
      };

      const fallback = new SmsUriFallbackNotifier();
      const uriResult = await fallback.sendApprovalLink(msgInput);
      expect(uriResult.mode).toBe('SMS_URI');
      expect(uriResult.smsUri).toContain('sms:+14155550199');
      expect(uriResult.copyMessageText).toContain('RO #1042');

      const testSid = 'AC' + '01234567'.repeat(4);
      const twilioReq = buildTwilioSmsRequest(msgInput, {
        accountSid: testSid,
        authToken: 'twilio-secret-token-1234',
        fromPhoneE164: '+14153820368',
      });
      expect(twilioReq.endpointUrl).toContain(`${testSid}/Messages.json`);
      expect(twilioReq.headers.Authorization).toMatch(/^Basic /);
      expect(twilioReq.formParams.From).toBe('+14153820368');

      const twilioNotifier = new ByoTwilioSmsNotifier({
        fetchFn: async () =>
          new Response(JSON.stringify({ sid: 'SM123456' }), { status: 201 }),
      });
      const sent = await twilioNotifier.sendApprovalLink(msgInput, {
        shopId: 'shop-1',
        encryptedSecrets: null,
        plaintextSecrets: {
          accountSid: testSid,
          authToken: 'twilio-secret-token-1234',
          fromPhoneE164: '+14153820368',
        },
      });
      expect(sent.deliveredByProvider).toBe(true);
      expect(sent.providerMessageSid).toBe('SM123456');
    });
  });

  describe('Parts (PartsTech, WHI Nexpart, Worldpac credential gating + Vendor CSV)', () => {
    it('returns PARTNER_CREDENTIALS_REQUIRED when partner keys are absent and succeeds with shop creds', async () => {
      const partsTech = new PartsTechAdapter();
      const nexpart = new NexpartAdapter();
      const worldpac = new WorldpacAdapter();

      await expect(
        partsTech.createPunchoutSession({
          shopId: 'shop-1',
          roId: 'ro-1',
          vin: '4T1B11HKXJU000001',
          ymm: { year: 2018, make: 'Toyota', model: 'Camry' },
          callbackUrl: 'https://shop.local/cb',
          vendorCreds: { shopId: 'shop-1', vendorId: 'v-pt', encryptedCredentials: null },
        }),
      ).rejects.toThrow(PartnerCredentialsRequiredError);

      await expect(
        nexpart.submitOrder({
          poId: 'po-1',
          idempotencyKey: 'idem-1',
          vendorId: 'v-nx',
          lines: [],
          shopCreds: { shopId: 'shop-1', vendorId: 'v-nx', encryptedCredentials: null },
        }),
      ).rejects.toThrow(PartnerCredentialsRequiredError);

      await expect(
        worldpac.searchCatalog({
          sku: 'W0133-12345',
          shopCreds: { shopId: 'shop-1', vendorId: 'v-wp', encryptedCredentials: null },
        }),
      ).rejects.toThrow(PartnerCredentialsRequiredError);

      // Guardrail #5: Reject unauthorized scraping targets
      expect(() => new PartsTechAdapter({ baseUrl: 'https://www.rockauto.com' })).toThrow(
        PartsAdapterError,
      );

      // With credentials configured, calls official API endpoint cleanly
      const authedWorldpac = new WorldpacAdapter({
        fetchFn: async () =>
          new Response(
            JSON.stringify({
              offers: [
                {
                  vendorId: 'v-wp',
                  vendorName: 'Worldpac',
                  sku: 'W0133-12345',
                  brand: 'Akebono',
                  description: 'Front Ceramic Pad Set',
                  partCondition: 'NEW',
                  unitCostCents: 4850,
                  coreCostCents: 0,
                  listPriceCents: 9200,
                  qtyAvailable: 6,
                  etaIso: null,
                },
              ],
            }),
            { status: 200 },
          ),
      });
      const offers = await authedWorldpac.searchCatalog({
        sku: 'W0133-12345',
        shopCreds: {
          shopId: 'shop-1',
          vendorId: 'v-wp',
          encryptedCredentials: null,
          plaintextCredentials: { apiToken: 'wp-tok', accountNumber: '12345' },
        },
      });
      expect(offers).toHaveLength(1);
      expect(offers[0]?.unitCostCents).toBe(4850);
    });

    it('parses Vendor CSV price sheets with exact integer cents and quoted fields', () => {
      const csv = [
        'sku,brand,description,cost,core_cost,list_price,qty_available,condition',
        'ACT-123,Akebono,"ProACT Ceramic Pads, Front",$48.55,$0.00,$94.99,8,NEW',
        'ALT-900,Denso,"Alternator, 130A Reman",145.00,45.00,260.00,2,REMAN',
        'BAD-ROW,Unknown,,not-a-price,,,,',
      ].join('\n');

      const parsed = parseVendorPriceSheetCsv(csv, {
        vendorId: 'v-local',
        vendorName: 'Local Parts Warehouse',
      });

      expect(parsed.rowsProcessed).toBe(3);
      expect(parsed.offers).toHaveLength(2);
      expect(parsed.warnings).toHaveLength(1);
      expect(parsed.offers[0]).toMatchObject({
        sku: 'ACT-123',
        description: 'ProACT Ceramic Pads, Front',
        unitCostCents: 4855,
        coreCostCents: 0,
        listPriceCents: 9499,
        partCondition: 'NEW',
      });
      expect(parsed.offers[1]).toMatchObject({
        sku: 'ALT-900',
        unitCostCents: 14500,
        coreCostCents: 4500,
        partCondition: 'REBUILT',
      });
    });
  });

  describe('Fastify 5 out-of-process HTTP runtime (/health, bearer auth, routes)', () => {
    it('enforces ADAPTER_SHARED_SECRET on /v1/adapters/* and serves all adapter endpoints', async () => {
      const app = await buildAdaptersServer({ sharedSecret: 'super-secret-token' });

      const healthRes = await app.inject({ method: 'GET', url: '/health' });
      expect(healthRes.statusCode).toBe(200);
      expect(healthRes.json()).toMatchObject({ ok: true, license: 'Apache-2.0' });

      const unauthRes = await app.inject({
        method: 'POST',
        url: '/v1/adapters/sms/send',
        payload: {
          mode: 'SMS_URI',
          toPhoneE164: '+14155550100',
          shopName: 'Genuine Motors',
          roNumber: 1,
          vehicleLabel: '2020 Honda Accord',
          approvalUrl: 'https://shop.local/approve/x',
        },
      });
      expect(unauthRes.statusCode).toBe(401);

      const authHeaders = { authorization: 'Bearer super-secret-token' };

      const smsRes = await app.inject({
        method: 'POST',
        url: '/v1/adapters/sms/send',
        headers: authHeaders,
        payload: {
          mode: 'SMS_URI',
          toPhoneE164: '+14155550100',
          shopName: 'Genuine Motors',
          roNumber: 1,
          vehicleLabel: '2020 Honda Accord',
          approvalUrl: 'https://shop.local/approve/x',
        },
      });
      expect(smsRes.statusCode).toBe(200);
      expect(smsRes.json().mode).toBe('SMS_URI');

      const partsGateRes = await app.inject({
        method: 'POST',
        url: '/v1/adapters/parts/partstech/punchout',
        headers: authHeaders,
        payload: {
          shopId: 'shop-1',
          roId: 'ro-1',
          vin: '1HGCV1F30LA000001',
          ymm: { year: 2020, make: 'Honda', model: 'Accord' },
          callbackUrl: 'https://shop.local/cb',
        },
      });
      expect(partsGateRes.statusCode).toBe(428);
      expect(partsGateRes.json().code).toBe('PARTNER_CREDENTIALS_REQUIRED');

      const csvRes = await app.inject({
        method: 'POST',
        url: '/v1/adapters/parts/csv/parse',
        headers: authHeaders,
        payload: {
          vendorId: 'v-1',
          vendorName: 'Bay Area Auto Parts',
          csvText: 'sku,description,cost\nPAD-1,Front Brake Pads,39.95',
        },
      });
      expect(csvRes.statusCode).toBe(200);
      expect(csvRes.json().offers[0].unitCostCents).toBe(3995);

      const laborGateRes = await app.inject({
        method: 'POST',
        url: '/v1/adapters/labor/motor_daas/search',
        headers: authHeaders,
        payload: {
          shopId: 'shop-1',
          ymm: { year: 2019, make: 'Honda', model: 'Accord' },
          keyword: 'brake',
        },
      });
      expect(laborGateRes.statusCode).toBe(428);
      expect(laborGateRes.json().code).toBe('PARTNER_CREDENTIALS_REQUIRED');

      await app.close();
    });
  });

  describe('V1.12 Normalized Wholesaler Credentials & Commercial Labor Adapters', () => {
    it('accepts snake_case credential aliases on PartsTech, Nexpart, and Worldpac', async () => {
      const mockFetch = async (url: string | URL) => {
        const u = url.toString();
        if (u.includes('partstech.com')) {
          return new Response(
            JSON.stringify({ redirectUrl: 'https://app.partstech.com/s/1', sessionId: 'pt-1' }),
            { status: 200 },
          );
        }
        if (u.includes('nexpart.com')) {
          return new Response(
            JSON.stringify({ launchUrl: 'https://nexlink.nexpart.com/s/2', token: 'nx-2' }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ offers: [] }), { status: 200 });
      };

      const pt = new PartsTechAdapter({ fetchFn: mockFetch as typeof fetch });
      const ptSession = await pt.createPunchoutSession({
        shopId: 'shop-1',
        roId: 'ro-1',
        vin: '1HGCV1F30KA000001',
        ymm: { year: 2019, make: 'Honda', model: 'Accord' },
        callbackUrl: 'https://shop.local/cb',
        vendorCreds: {
          shopId: 'shop-1',
          vendorId: 'v-pt',
          encryptedCredentials: null,
          plaintextCredentials: { api_key: 'k-1', partner_key: 'pk-1' },
        },
      });
      expect(ptSession.sessionToken).toBe('pt-1');

      const nx = new NexpartAdapter({ fetchFn: mockFetch as typeof fetch });
      const nxSession = await nx.createPunchoutSession({
        shopId: 'shop-1',
        roId: 'ro-1',
        vin: '1HGCV1F30KA000001',
        ymm: { year: 2019, make: 'Honda', model: 'Accord' },
        callbackUrl: 'https://shop.local/cb',
        vendorCreds: {
          shopId: 'shop-1',
          vendorId: 'v-nx',
          encryptedCredentials: null,
          plaintextCredentials: { seller_id: 's-1', username: 'u-1', password: 'p-1' },
        },
      });
      expect(nxSession.sessionToken).toBe('nx-2');

      const wp = new WorldpacAdapter({ fetchFn: mockFetch as typeof fetch });
      await expect(
        wp.searchCatalog({
          sku: 'BRK-1',
          shopCreds: {
            shopId: 'shop-1',
            vendorId: 'v-wp',
            encryptedCredentials: null,
            plaintextCredentials: { api_token: 'wp-tok', account_number: 'acct-9' },
          },
        }),
      ).resolves.toEqual([]);
    });

    it('gates MotorDaasAdapter, AutodataAdapter, and HaynesProAdapter behind 428 credentials and forbids scraping', async () => {
      expect(() => assertOfficialLaborApiOnly('https://my.alldata.com/scrape')).toThrow(
        PartsAdapterError,
      );

      const mockFetch = async (url: string | URL) => {
        const u = url.toString();
        if (u.includes('api.motor.com')) {
          return new Response(
            JSON.stringify({
              operations: [
                { operationCode: 'M-BRK-1', title: 'Front Brake Pads & Rotors', laborHours: 1.4 },
              ],
            }),
            { status: 200 },
          );
        }
        if (u.includes('autodata-group.com')) {
          return new Response(
            JSON.stringify({
              items: [{ operation_code: 'AD-10', description: 'Brake Fluid Flush', labor_hours: 0.7 }],
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            operations: [{ operationCode: 'HP-9', title: 'Front Pad Set', estimatedHours: 1.3 }],
          }),
          { status: 200 },
        );
      };

      const motor = new MotorDaasAdapter({ fetchFn: mockFetch as typeof fetch });
      const autodata = new AutodataAdapter({ fetchFn: mockFetch as typeof fetch });
      const haynes = new HaynesProAdapter({ fetchFn: mockFetch as typeof fetch });

      await expect(
        motor.searchLaborTimes(
          { ymm: { year: 2019, make: 'Honda', model: 'Accord' }, keyword: 'brake' },
          { shopId: 's-1', userId: 'u-1' },
        ),
      ).rejects.toThrow(PartnerCredentialsRequiredError);

      await expect(
        autodata.searchLaborTimes(
          { ymm: { year: 2019, make: 'Honda', model: 'Accord' }, keyword: 'brake' },
          { shopId: 's-1', userId: 'u-1' },
        ),
      ).rejects.toThrow(PartnerCredentialsRequiredError);

      await expect(
        haynes.searchLaborTimes(
          { ymm: { year: 2019, make: 'Honda', model: 'Accord' }, keyword: 'brake' },
          { shopId: 's-1', userId: 'u-1' },
        ),
      ).rejects.toThrow(PartnerCredentialsRequiredError);

      const motorEntries = await motor.searchLaborTimes(
        { ymm: { year: 2019, make: 'Honda', model: 'Accord' }, keyword: 'brake' },
        {
          shopId: 's-1',
          userId: 'u-1',
          plaintextCredentials: { api_key: 'm-key', partner_id: 'm-partner' },
        },
      );
      expect(motorEntries[0]).toMatchObject({ source: 'MOTOR_DAAS', laborHours: 1.4 });

      const autodataEntries = await autodata.searchLaborTimes(
        { ymm: { year: 2019, make: 'Honda', model: 'Accord' }, keyword: 'brake' },
        {
          shopId: 's-1',
          userId: 'u-1',
          plaintextCredentials: { client_id: 'cid', client_secret: 'csec' },
        },
      );
      expect(autodataEntries[0]).toMatchObject({ source: 'AUTODATA', laborHours: 0.7 });

      const haynesEntries = await haynes.searchLaborTimes(
        { ymm: { year: 2019, make: 'Honda', model: 'Accord' }, keyword: 'brake' },
        {
          shopId: 's-1',
          userId: 'u-1',
          plaintextCredentials: { api_key: 'hp-key', distributor_id: 'dist-1' },
        },
      );
      expect(haynesEntries[0]).toMatchObject({ source: 'HAYNESPRO', laborHours: 1.3 });
    });
  });

  describe('V1.13 QuickBooks Online Two-Way Sync & Stripe Terminal SAQ A Adapters', () => {
    it('builds exact decimal QBO Invoice, Payment, and Bill payloads and enforces 428 creds', async () => {
      const seenUrls: string[] = [];
      const qbo = new QuickBooksAdapter({
        fetchFn: async (input: string | URL | Request) => {
          const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          seenUrls.push(u);
          if (u.includes('/query')) {
            return new Response(
              JSON.stringify({
                QueryResponse: {
                  Payment: [
                    {
                      Id: 'qbo-pay-7',
                      SyncToken: '1',
                      TotalAmt: 245.5,
                      TxnDate: '2026-11-28',
                      PaymentRefNum: 'CHK-101',
                      PaymentMethodRef: { name: 'Check' },
                      Line: [{ LinkedTxn: [{ TxnId: 'qbo-inv-9', TxnType: 'Invoice' }] }],
                    },
                  ],
                  Invoice: [],
                },
              }),
              { status: 200 },
            );
          }
          return new Response(JSON.stringify({ Invoice: { Id: 'qbo-inv-9', SyncToken: '0' } }), {
            status: 200,
          });
        },
      });

      await expect(
        qbo.syncInvoice({
          invoice: { id: 'inv-1', invoice_number: 1001, tax_cents: 1200, grand_total_cents: 15200 },
          lines: [{ line_type: 'PART', description: 'Brake Pad', qty: 1, line_subtotal_cents: 14000 }],
          customer: { id: 'cust-1', first_name: 'Elena', last_name: 'Vance' },
          creds: { accessToken: '', realmId: '' },
        }),
      ).rejects.toThrow(AccountingAdapterError);

      const syncRes = await qbo.syncInvoice({
        invoice: { id: 'inv-1', invoice_number: 1001, tax_cents: 1200, discount_cents: 0, grand_total_cents: 15200 },
        lines: [{ line_type: 'PART', description: 'Brake Pad', qty: 1, line_subtotal_cents: 14000 }],
        customer: { id: 'cust-1', first_name: 'Elena', last_name: 'Vance' },
        creds: { accessToken: 'tok', realmId: 'realm-1', sandbox: true },
      });
      expect(syncRes).toMatchObject({ externalId: 'qbo-inv-9', entityType: 'INVOICE' });
      expect(seenUrls[0]).toContain('https://sandbox-quickbooks.api.intuit.com/v3/company/realm-1/invoice');

      const pulled = await qbo.pullUpdates({
        sinceIso: '2026-11-01T00:00:00Z',
        creds: { accessToken: 'tok', realmId: 'realm-1', sandbox: true },
      });
      expect(pulled.payments[0]).toMatchObject({
        externalPaymentId: 'qbo-pay-7',
        qboInvoiceId: 'qbo-inv-9',
        amountCents: 24550,
      });
    });

    it('enforces 428 creds and SAQ A PAN blocking on StripeTerminalAdapter', async () => {
      const terminal = new StripeTerminalAdapter({
        fetchFn: async (input: string | URL | Request) => {
          const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          if (u.includes('connection_tokens')) {
            return new Response(JSON.stringify({ secret: 'pst_live_mock' }), { status: 200 });
          }
          if (u.includes('payment_intents/pi_term_1')) {
            return new Response(
              JSON.stringify({
                id: 'pi_term_1',
                status: 'succeeded',
                amount_received: 12500,
                latest_charge: {
                  payment_method_details: {
                    card_present: { last4: '4242', authorization_code: 'AUTH99' },
                  },
                },
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              id: 'pi_term_1',
              client_secret: 'pi_term_1_secret_x',
              amount: 12500,
              status: 'requires_payment_method',
            }),
            { status: 200 },
          );
        },
      });

      await expect(
        terminal.createConnectionToken({ shopCreds: { shopId: 's-1', encryptedSecrets: null } }),
      ).rejects.toThrow(PaymentAdapterError);

      await expect(
        terminal.createTerminalPaymentIntent({
          shopId: 's-1',
          invoiceId: 'inv-1',
          roId: 'ro-1',
          amountCents: 12500,
          idempotencyKey: 'term-1',
          shopCreds: { shopId: 's-1', encryptedSecrets: null, plaintextSecrets: { pan: '4111', secretKey: 'sk_mock' } },
        } as never),
      ).rejects.toThrow(/SAQ A/);

      const conn = await terminal.createConnectionToken({
        shopCreds: { shopId: 's-1', encryptedSecrets: null, plaintextSecrets: { secretKey: 'sk_mock' } },
        locationId: 'tml_1',
      });
      expect(conn.secret).toBe('pst_live_mock');

      const pi = await terminal.createTerminalPaymentIntent({
        shopId: 's-1',
        invoiceId: 'inv-1',
        roId: 'ro-1',
        amountCents: 12000,
        tipCents: 500,
        idempotencyKey: 'term-1',
        shopCreds: { shopId: 's-1', encryptedSecrets: null, plaintextSecrets: { secretKey: 'sk_mock' } },
      });
      expect(pi).toMatchObject({ paymentIntentId: 'pi_term_1', amountCents: 12500 });

      const settled = await terminal.retrievePaymentIntent({
        paymentIntentId: 'pi_term_1',
        shopCreds: { shopId: 's-1', encryptedSecrets: null, plaintextSecrets: { secretKey: 'sk_mock' } },
      });
      expect(settled).toMatchObject({ status: 'succeeded', cardLast4: '4242', authCode: 'AUTH99' });
    });
  });

  describe('V1.14 Commercial Repair Info Adapter Hydration & SVG Firewall', () => {
    it('enforces 428 PARTNER_CREDENTIALS_REQUIRED in LIVE, explicit SANDBOX badge, and 422 UNSAFE_SVG_CONTENT on malicious partner SVG', async () => {
      const mockFetch = async (input: string | URL | Request) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes('/v1/procedures')) {
          return new Response(
            JSON.stringify({
              procedures: [
                {
                  title: 'Live Caliper Torque Procedure',
                  system_category: 'BRAKES',
                  estimated_hours: 1.5,
                  steps: [{ step_number: 1, title: 'Torque', instruction: 'Tighten to 85 ft-lb.' }],
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes('/v1/wiring-diagrams')) {
          return new Response(
            JSON.stringify({
              diagrams: [
                {
                  title: 'Malicious Partner SVG',
                  system_category: 'GENERAL',
                  svg_content: '<svg viewBox="0 0 100 100"><script>alert(1)</script></svg>',
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            locations: [
              {
                component_name: 'ECM Main Relay',
                connector_id: 'C100',
                bay_zone: 'Underhood Relay Center',
                access_notes: 'Remove relay box cover.',
              },
            ],
          }),
          { status: 200 },
        );
      };

      const motor = new MotorDaasAdapter({ fetchFn: mockFetch as typeof fetch });
      const autodata = new AutodataAdapter({ fetchFn: mockFetch as typeof fetch });
      const haynes = new HaynesProAdapter({ fetchFn: mockFetch as typeof fetch });

      await expect(
        motor.getRepairProcedure(
          { ymm: { year: 2021, make: 'Toyota', model: 'Camry' }, keyword: 'brake', mode: 'LIVE' },
          { shopId: 's-1', userId: 'u-1' },
        ),
      ).rejects.toThrow(PartnerCredentialsRequiredError);

      await expect(
        autodata.listWiringDiagrams(
          { ymm: { year: 2021, make: 'Toyota', model: 'Camry' }, system: 'OBD_DLC', mode: 'LIVE' },
          { shopId: 's-1', userId: 'u-1' },
        ),
      ).rejects.toThrow(PartnerCredentialsRequiredError);

      await expect(
        haynes.getComponentLocations(
          { ymm: { year: 2021, make: 'Toyota', model: 'Camry' }, keyword: 'relay', mode: 'LIVE' },
          { shopId: 's-1', userId: 'u-1' },
        ),
      ).rejects.toThrow(PartnerCredentialsRequiredError);

      const sandboxProcs = await motor.getRepairProcedure(
        { ymm: { year: 2021, make: 'Toyota', model: 'Camry' }, keyword: 'brake', mode: 'SANDBOX' },
        { shopId: 's-1', userId: 'u-1' },
      );
      expect(sandboxProcs[0]?.is_sandbox).toBe(true);
      expect(sandboxProcs[0]?.sandbox_warning).toContain('SANDBOX PREVIEW');

      const sandboxWiring = await autodata.listWiringDiagrams(
        { ymm: { year: 2021, make: 'Toyota', model: 'Camry' }, system: 'POWER_DISTRIBUTION', mode: 'SANDBOX' },
        { shopId: 's-1', userId: 'u-1' },
      );
      expect(sandboxWiring[0]?.is_sandbox).toBe(true);
      expect(sandboxWiring[0]?.svg_content).toContain('data-wire-id');

      const liveProcs = await motor.getRepairProcedure(
        { ymm: { year: 2021, make: 'Toyota', model: 'Camry' }, keyword: 'brake', mode: 'LIVE' },
        { shopId: 's-1', userId: 'u-1', plaintextCredentials: { api_key: 'mk', partner_id: 'mp' } },
      );
      expect(liveProcs[0]?.is_sandbox).toBe(false);
      expect(liveProcs[0]?.title).toBe('Live Caliper Torque Procedure');

      await expect(
        motor.listWiringDiagrams(
          { ymm: { year: 2021, make: 'Toyota', model: 'Camry' }, mode: 'LIVE' },
          { shopId: 's-1', userId: 'u-1', plaintextCredentials: { api_key: 'mk', partner_id: 'mp' } },
        ),
      ).rejects.toThrow(/script|UNSAFE/i);
    });
  });

  describe('V1.15 QuickBooks Online OAuth 2.0, Intuit SSRF Firewall & COA Auto-Mapper', () => {
    it('blocks non-Intuit hosts, http:// URLs, and 3xx redirects with QBO_HOST_FORBIDDEN / QBO_REDIRECT_BLOCKED', async () => {
      expect(() => assertAllowedIntuitUrl('https://quickbooks.api.intuit.com/v3/company/123/invoice')).not.toThrow();
      expect(() => assertAllowedIntuitUrl('http://quickbooks.api.intuit.com/v3')).toThrow(AccountingAdapterError);
      expect(() => assertAllowedIntuitUrl('https://169.254.169.254/latest')).toThrow(AccountingAdapterError);
      expect(() => assertAllowedIntuitUrl('https://evil.example/oauth')).toThrow(AccountingAdapterError);

      await expect(
        intuitFetch(
          async () => new Response(null, { status: 302, headers: { Location: 'https://169.254.169.254' } }),
          'https://quickbooks.api.intuit.com/v3/company/123/query',
        ),
      ).rejects.toThrow(/redirect/i);

      const authUrl = buildQboAuthorizeUrl({
        clientId: 'cid-123',
        redirectUri: 'http://localhost:3000/api/v1/accounting/qbo/oauth/callback',
        state: 'st-xyz',
      });
      expect(authUrl).toContain('https://appcenter.intuit.com/connect/oauth2?');
      expect(authUrl).toContain('scope=com.intuit.quickbooks.accounting');
    });

    it('handles OAuth code exchange, rolling refresh rotation, invalid_grant 401, and token revoke', async () => {
      const fetchExchange = async () =>
        new Response(
          JSON.stringify({
            access_token: 'tok-access-1',
            refresh_token: 'tok-refresh-1',
            expires_in: 3600,
            x_refresh_token_expires_in: 8726400,
            token_type: 'bearer',
          }),
          { status: 200 },
        );
      const ex = await exchangeAuthorizationCode({
        clientId: 'cid',
        clientSecret: 'csec',
        code: 'auth-code-1',
        redirectUri: 'http://localhost:3000/api/v1/accounting/qbo/oauth/callback',
        fetchFn: fetchExchange,
      });
      expect(ex).toMatchObject({ accessToken: 'tok-access-1', refreshToken: 'tok-refresh-1', expiresIn: 3600 });

      const refOk = await refreshOAuthTokens({
        clientId: 'cid',
        clientSecret: 'csec',
        refreshToken: 'tok-refresh-1',
        fetchFn: async () =>
          new Response(
            JSON.stringify({
              access_token: 'tok-access-2',
              refresh_token: 'tok-refresh-2',
              expires_in: 3600,
            }),
            { status: 200 },
          ),
      });
      expect(refOk).toMatchObject({ accessToken: 'tok-access-2', refreshToken: 'tok-refresh-2' });

      await expect(
        refreshOAuthTokens({
          clientId: 'cid',
          clientSecret: 'csec',
          refreshToken: 'tok-revoked',
          fetchFn: async () =>
            new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 }),
        }),
      ).rejects.toMatchObject({ code: 'QBO_INVALID_GRANT', statusCode: 401 });

      const revRes = await revokeOAuthToken({
        clientId: 'cid',
        clientSecret: 'csec',
        token: 'tok-refresh-2',
        fetchFn: async () => new Response('', { status: 200 }),
      });
      expect(revRes.revoked).toBe(true);
    });

    it('fetches QBO company info + accounts, computes deterministic 8-slot COA auto-mapping, escapes SQL quotes, and builds COA-mapped payloads', async () => {
      const sampleAccounts = [
        { Id: '10', Name: 'Parts Sales Income', FullyQualifiedName: 'Parts Sales Income', AccountType: 'Income', AccountSubType: 'SalesOfProductIncome', Active: true },
        { Id: '11', Name: 'Service & Labor Revenue', FullyQualifiedName: 'Service & Labor Revenue', AccountType: 'Income', AccountSubType: 'ServiceFeeIncome', Active: true },
        { Id: '12', Name: 'Sublet Repairs Income', FullyQualifiedName: 'Sublet Repairs Income', AccountType: 'Income', AccountSubType: 'ServiceFeeIncome', Active: true },
        { Id: '13', Name: 'Shop Supplies & EPA Fees', FullyQualifiedName: 'Shop Supplies & EPA Fees', AccountType: 'Income', AccountSubType: 'ServiceFeeIncome', Active: true },
        { Id: '20', Name: 'California Sales Tax Payable', FullyQualifiedName: 'California Sales Tax Payable', AccountType: 'Other Current Liability', AccountSubType: 'SalesTaxPayable', Active: true },
        { Id: '21', Name: 'Core Deposit Liability', FullyQualifiedName: 'Core Deposit Liability', AccountType: 'Other Current Liability', AccountSubType: 'OtherCurrentLiabilities', Active: true },
        { Id: '14', Name: 'Customer Discounts Given', FullyQualifiedName: 'Customer Discounts Given', AccountType: 'Income', AccountSubType: 'DiscountsRefundsGiven', Active: true },
        { Id: '35', Name: 'Undeposited Funds', FullyQualifiedName: 'Undeposited Funds', AccountType: 'Other Current Asset', AccountSubType: 'UndepositedFunds', Active: true },
      ];

      const info = await fetchCompanyInfo({
        creds: { accessToken: 'tok', realmId: '913035', sandbox: true },
        fetchFn: async () =>
          new Response(JSON.stringify({ CompanyInfo: { CompanyName: 'Bayshore Auto Works', Country: 'US' } }), { status: 200 }),
      });
      expect(info.companyName).toBe('Bayshore Auto Works');

      const accts = await fetchAccounts({
        creds: { accessToken: 'tok', realmId: '913035', sandbox: true },
        fetchFn: async () => new Response(JSON.stringify({ QueryResponse: { Account: sampleAccounts } }), { status: 200 }),
      });
      const mapping = suggestCoaMapping(accts);
      expect(mapping).toEqual({
        partsSalesAccount: '10',
        laborSalesAccount: '11',
        subletSalesAccount: '12',
        feesAccount: '13',
        salesTaxPayableAccount: '20',
        coreLiabilityAccount: '21',
        discountsAccount: '14',
        clearingBankAccount: '35',
      });

      const seenQueries: string[] = [];
      const qbo = new QuickBooksAdapter({
        fetchFn: async (input: string | URL | Request, init?: RequestInit) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          seenQueries.push(decodeURIComponent(url));
          if (url.includes('/query') && decodeURIComponent(url).includes('Vendor')) {
            return new Response(
              JSON.stringify({ QueryResponse: { Vendor: [{ Id: 'v-88', DisplayName: "O'Reilly Auto Parts" }] } }),
              { status: 200 },
            );
          }
          if (url.includes('/query') && decodeURIComponent(url).includes('FROM Invoice')) {
            return new Response(
              JSON.stringify({ QueryResponse: { Invoice: [{ Id: 'qbo-inv-9', DocNumber: '1001', Balance: 0, TotalAmt: 245.5, SyncToken: '2' }] } }),
              { status: 200 },
            );
          }
          if (url.includes('/query') && decodeURIComponent(url).includes('FROM Payment')) {
            return new Response(
              JSON.stringify({
                QueryResponse: {
                  Payment: [{ Id: 'qbo-pay-7', TotalAmt: 245.5, TxnDate: '2026-11-28', Line: [{ LinkedTxn: [{ TxnId: 'qbo-inv-9', TxnType: 'Invoice' }] }] }],
                },
              }),
              { status: 200 },
            );
          }
          if (init?.method === 'POST') {
            return new Response(JSON.stringify({ Invoice: { Id: 'inv-live-1', SyncToken: '0' } }), { status: 200 });
          }
          return new Response(JSON.stringify({}), { status: 200 });
        },
      });

      const vendorRef = await qbo.resolveVendorRef(
        { name: "O'Reilly Auto Parts" },
        { accessToken: 'tok', realmId: '913035', sandbox: true },
      );
      expect(vendorRef).toEqual({ value: 'v-88', name: "O'Reilly Auto Parts" });
      expect(seenQueries.some((q) => q.includes("O\\'Reilly Auto Parts"))).toBe(true);

      const invPayload = qbo.buildQboInvoicePayload(
        { id: 'inv-1', invoice_number: 1001, tax_cents: 1200, discount_cents: 500, grand_total_cents: 14700 },
        [{ line_type: 'PART', description: 'Brake Rotor', qty: 1, line_subtotal_cents: 14000 }],
        { id: 'cust-1', first_name: 'Elena', last_name: 'Vance' },
        { coaMapping: mapping, qboAccounts: accts, qboCustomerId: 'c-42' },
      ) as { CustomerRef: { value: string }; Line: Array<{ SalesItemLineDetail?: { ItemRef: { value?: string } } }> };
      expect(invPayload.CustomerRef.value).toBe('c-42');
      expect(invPayload.Line[0]?.SalesItemLineDetail?.ItemRef.value).toBe('10');

      const payPayload = qbo.buildQboPaymentPayload(
        { id: 'pay-1', amount_cents: 14700, tip_cents: 0 },
        'qbo-inv-9',
        { id: 'cust-1', first_name: 'Elena', last_name: 'Vance' },
        { coaMapping: mapping, qboAccounts: accts, qboCustomerId: 'c-42' },
      ) as { DepositToAccountRef?: { value?: string } };
      expect(payPayload.DepositToAccountRef?.value).toBe('35');

      const pulled = await qbo.pullUpdates({ creds: { accessToken: 'tok', realmId: '913035', sandbox: true } });
      expect(pulled.payments).toHaveLength(1);
      expect(pulled.invoices[0]).toMatchObject({ externalInvoiceId: 'qbo-inv-9', docNumber: '1001', balanceCents: 0 });
    });
  });
});
