import { describe, expect, it } from 'vitest';
import type { NhtsaVehicleProvider } from '@openmechanic/contracts';
import {
  PLATE_VENDOR_ALLOWLIST,
  PartnerCredentialsRequiredError,
  PlateAdapterError,
  PlateToVinProvider,
  assertSafePlateApiUrl,
  isBlockedIpAddress,
  normalizeLicensePlate,
  normalizeStateCode,
  resolveValidatedPlateEndpoint,
} from '../src/index.js';

describe('V1.19 SSRF-Hardened Plate-to-VIN Adapter', () => {
  it('normalizes license plates and US state codes and rejects malformed inputs', () => {
    expect(normalizeLicensePlate(' 7abc-123 ')).toBe('7ABC123');
    expect(normalizeStateCode(' ca ')).toBe('CA');
    expect(() => normalizeLicensePlate('A')).toThrow(PlateAdapterError);
    expect(() => normalizeLicensePlate('ABCDEFGHIJK')).toThrow(PlateAdapterError);
    expect(() => normalizeStateCode('CAL')).toThrow(PlateAdapterError);
  });

  it('blocks all private, loopback, CGNAT, link-local, ULA, and IPv4-mapped IPv6 addresses', () => {
    for (const badIp of [
      '127.0.0.1',
      '10.0.0.1',
      '172.16.0.1',
      '172.31.255.254',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '::1',
      '::',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
    ]) {
      expect(isBlockedIpAddress(badIp)).toBe(true);
    }

    for (const okIp of ['8.8.8.8', '1.1.1.1', '104.16.132.229', '2606:4700:4700::1111']) {
      expect(isBlockedIpAddress(okIp)).toBe(false);
    }
  });

  it('enforces HTTPS allowlists, rejects non-HTTPS/IP-literals/private DNS/overrides, and pins custom_https', async () => {
    const publicDns = async () => [{ address: '104.16.132.229', family: 4 }];
    const privateDns = async () => [{ address: '127.0.0.1', family: 4 }];
    const ipv6MappedDns = async () => [{ address: '::ffff:169.254.169.254', family: 6 }];

    await expect(
      assertSafePlateApiUrl('http://api.carfax.com', ['api.carfax.com'], publicDns),
    ).rejects.toMatchObject({ code: 'PLATE_SSRF_BLOCKED', statusCode: 403 });

    await expect(
      assertSafePlateApiUrl('https://127.0.0.1/lookup', ['127.0.0.1'], publicDns),
    ).rejects.toMatchObject({ code: 'PLATE_SSRF_BLOCKED', statusCode: 403 });

    await expect(
      assertSafePlateApiUrl('https://api.carfax.com:8443', ['api.carfax.com'], publicDns),
    ).rejects.toMatchObject({ code: 'PLATE_SSRF_BLOCKED', statusCode: 403 });

    await expect(
      assertSafePlateApiUrl('https://user:pass@api.carfax.com', ['api.carfax.com'], publicDns),
    ).rejects.toMatchObject({ code: 'PLATE_SSRF_BLOCKED', statusCode: 403 });

    await expect(
      assertSafePlateApiUrl('https://api.carfax.com', ['api.carfax.com'], privateDns),
    ).rejects.toMatchObject({ code: 'PLATE_SSRF_BLOCKED', statusCode: 403 });

    await expect(
      assertSafePlateApiUrl('https://api.carfax.com', ['api.carfax.com'], ipv6MappedDns),
    ).rejects.toMatchObject({ code: 'PLATE_SSRF_BLOCKED', statusCode: 403 });

    // Built-in driver must reject non-allowlisted base_url host (Part XXXV Guardrail #2)
    await expect(
      resolveValidatedPlateEndpoint('carfax', 'https://evil.attacker.com/steal', publicDns),
    ).rejects.toMatchObject({ code: 'PLATE_SSRF_BLOCKED', statusCode: 403 });

    expect(PLATE_VENDOR_ALLOWLIST.carfax.allowedHosts).toEqual(['api.carfax.com']);

    // custom_https pins hostname and resolves public DNS cleanly
    const custom = await resolveValidatedPlateEndpoint(
      'custom_https',
      'https://plates.trusted-partner.example/v2/vin',
      publicDns,
    );
    expect(custom.hostname).toBe('plates.trusted-partner.example');
  });

  it('supports SANDBOX deterministic lookup w/ NHTSA chaining, 428 LIVE check, redirect blocking, and timeout', async () => {
    const mockNhtsa = {
      decodeVin: async (vin: string) => ({
        providerId: 'nhtsa_vpic',
        vin,
        vinCheckDigitValid: true,
        decoded: true,
        year: 2018,
        make: 'Honda',
        model: 'Accord',
        trim: 'EX-L',
        engine: '1.5L I4',
        transmission: 'CVT',
        drivetrain: 'FWD',
        gvwr: null,
        rawPayload: {},
      }),
      getSafetyAlerts: async () => ({
        providerId: 'nhtsa_recalls',
        recalls: [
          {
            campaignNumber: '23V123000',
            component: 'FUEL PUMP',
            summary: 'Fuel pump impeller recall',
            consequence: null,
            remedy: null,
            reportReceivedDate: null,
            parkIt: false,
            parkOutside: false,
          },
        ],
        tsbs: [],
        parkIt: false,
        parkOutside: false,
      }),
    } as unknown as NhtsaVehicleProvider;

    const sandboxProvider = new PlateToVinProvider({ nhtsaProvider: mockNhtsa });
    const sb = await sandboxProvider.lookupPlate({
      plate: '7ABC-123',
      stateCode: 'ca',
      mode: 'SANDBOX',
    });
    expect(sb.source).toBe('SANDBOX');
    expect(sb.isSandbox).toBe(true);
    expect(sb.vin).toBe('1HGCV1F37JA000001');
    expect(sb.vinCheckDigitValid).toBe(true);
    expect(sb.year).toBe(2018);
    expect(sb.safetyAlerts?.recalls).toHaveLength(1);

    // LIVE without creds throws 428 PartnerCredentialsRequiredError
    await expect(
      sandboxProvider.lookupPlate({ plate: '7ABC123', stateCode: 'CA', mode: 'LIVE' }),
    ).rejects.toBeInstanceOf(PartnerCredentialsRequiredError);

    // Redirect 302 must fail closed
    const redirectProvider = new PlateToVinProvider({
      nhtsaProvider: mockNhtsa,
      dnsLookupFn: async () => [{ address: '104.16.132.229', family: 4 }],
      fetchFn: async () => new Response(null, { status: 302, headers: { Location: 'http://127.0.0.1' } }),
    });
    await expect(
      redirectProvider.lookupPlate({
        plate: '7ABC123',
        stateCode: 'CA',
        mode: 'LIVE',
        shopCreds: {
          shopId: 'shop-1',
          encryptedSecrets: null,
          plaintextSecrets: { api_key: 'live_key', vendor_driver: 'carfax' },
        },
      }),
    ).rejects.toMatchObject({ code: 'UPSTREAM_REDIRECT_BLOCKED', statusCode: 502 });

    // Timeout aborts cleanly
    const timeoutProvider = new PlateToVinProvider({
      nhtsaProvider: mockNhtsa,
      dnsLookupFn: async () => [{ address: '104.16.132.229', family: 4 }],
      timeoutMs: 15,
      fetchFn: async (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          });
        }),
    });
    await expect(
      timeoutProvider.lookupPlate({
        plate: '7ABC123',
        stateCode: 'CA',
        mode: 'LIVE',
        shopCreds: {
          shopId: 'shop-1',
          encryptedSecrets: null,
          plaintextSecrets: { api_key: 'live_key', vendor_driver: 'carfax' },
        },
      }),
    ).rejects.toMatchObject({ code: 'PLATE_UPSTREAM_TIMEOUT', statusCode: 504 });
  });
});
