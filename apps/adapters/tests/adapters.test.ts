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
  SmsUriFallbackNotifier,
  SquarePaymentProvider,
  StripePaymentProvider,
  WorldpacAdapter,
  assertOfficialLaborApiOnly,
  buildAdaptersServer,
  buildBalancedJournalPayload,
  buildHelcimCheckoutPayload,
  buildSquareCheckoutPayload,
  buildStripeCheckoutPayload,
  buildTwilioSmsRequest,
  parseVendorPriceSheetCsv,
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
});
