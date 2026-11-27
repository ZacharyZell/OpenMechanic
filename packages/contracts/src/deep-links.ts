import { z } from 'zod';

export const DeepLinkTargetProviderValues = [
  'ALLDATA',
  'PRO_DEMAND',
  'IDENTIFIX',
] as const;
export const DeepLinkTargetProviderSchema = z.enum(DeepLinkTargetProviderValues);
export type DeepLinkTargetProvider = z.infer<typeof DeepLinkTargetProviderSchema>;

export const DeepLinkVehicleInputSchema = z.object({
  vin: z.string().trim().min(1).max(17).optional(),
  year: z.number().int().min(1900).max(2100).optional(),
  make: z.string().trim().min(1).max(80).optional(),
  model: z.string().trim().min(1).max(80).optional(),
  engine: z.string().trim().min(1).max(100).optional(),
});
export type DeepLinkVehicleInput = z.infer<typeof DeepLinkVehicleInputSchema>;

export const ExternalRepairLinkSchema = z.object({
  provider: DeepLinkTargetProviderSchema,
  label: z.string().min(1),
  url: z.string().url(),
  requiresShopSubscription: z.literal(true),
  isScrapingOrProxy: z.literal(false),
});
export type ExternalRepairLink = z.infer<typeof ExternalRepairLinkSchema>;

const PROVIDER_BASE_URLS: Record<
  DeepLinkTargetProvider,
  { label: string; baseUrl: string }
> = {
  ALLDATA: {
    label: 'ALLDATA Repair (BYO Subscription)',
    baseUrl: 'https://my.alldata.com/repair/#/search',
  },
  PRO_DEMAND: {
    label: 'Mitchell 1 ProDemand (BYO Subscription)',
    baseUrl: 'https://www2.prodemand.com/Main/Index',
  },
  IDENTIFIX: {
    label: 'Identifix Direct-Hit (BYO Subscription)',
    baseUrl: 'https://www.identifix.com/DirectHit/Search',
  },
};

function sanitizeDtc(dtc?: string): string | undefined {
  if (!dtc) return undefined;
  const cleaned = dtc.trim().toUpperCase();
  if (!/^[PBCU][0-9A-F]{4}$/.test(cleaned) && !/^[A-Z0-9-]{2,16}$/.test(cleaned)) {
    throw new Error(`Invalid DTC format for deep link: "${dtc}"`);
  }
  return cleaned;
}

/**
 * Pure URL builder for shop-authenticated external repair manuals.
 * Generates launch URLs only — performs zero scraping, proxying, or credential handling.
 */
export class ExternalDeepLinkLauncher {
  buildLink(
    provider: DeepLinkTargetProvider,
    vehicle: DeepLinkVehicleInput,
    dtc?: string,
  ): ExternalRepairLink {
    const parsedVehicle = DeepLinkVehicleInputSchema.parse(vehicle);
    const cleanedDtc = sanitizeDtc(dtc);
    const meta = PROVIDER_BASE_URLS[provider];

    const url = new URL(meta.baseUrl);
    if (url.protocol !== 'https:') {
      throw new Error('Deep link URLs must strictly use https:');
    }

    const params = new URLSearchParams();
    if (parsedVehicle.vin) params.set('vin', parsedVehicle.vin.toUpperCase());
    if (parsedVehicle.year !== undefined) params.set('year', String(parsedVehicle.year));
    if (parsedVehicle.make) params.set('make', parsedVehicle.make);
    if (parsedVehicle.model) params.set('model', parsedVehicle.model);
    if (parsedVehicle.engine) params.set('engine', parsedVehicle.engine);
    if (cleanedDtc) params.set('dtc', cleanedDtc);

    const qs = params.toString();
    if (provider === 'ALLDATA') {
      // Hash-routed SPA query string
      url.hash = qs ? `#/search?${qs}` : '#/search';
    } else {
      url.search = qs;
    }

    return {
      provider,
      label: meta.label,
      url: url.toString(),
      requiresShopSubscription: true,
      isScrapingOrProxy: false,
    };
  }

  buildAllLinks(
    vehicle: DeepLinkVehicleInput,
    dtc?: string,
    enabledProviders: readonly DeepLinkTargetProvider[] = DeepLinkTargetProviderValues,
  ): ExternalRepairLink[] {
    return enabledProviders.map((provider) => this.buildLink(provider, vehicle, dtc));
  }
}
