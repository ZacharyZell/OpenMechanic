import { z } from 'zod';
import { JobIntelSourceTypeSchema } from './enums.js';

export const CompanionPartHintSchema = z.object({
  sku: z.string().trim().nullable().optional(),
  description: z.string().trim().min(1),
  qty: z.number().finite().positive().optional().default(1),
  reason: z.string().trim().nullable().optional(),
});
export type CompanionPartHint = z.infer<typeof CompanionPartHintSchema>;

export const CreateJobIntelPlaybookBodySchema = z
  .object({
    make: z.string().trim().nullable().optional(),
    model: z.string().trim().nullable().optional(),
    year_from: z.number().int().min(1950).max(2100).nullable().optional(),
    year_to: z.number().int().min(1950).max(2100).nullable().optional(),
    engine_pattern: z.string().trim().nullable().optional(),
    dtc_code: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[PBCU][0-9A-FX]{4}$/, 'Invalid SAE J2012 DTC pattern')
      .nullable()
      .optional(),
    job_keyword: z.string().trim().min(1).max(120),
    title: z.string().trim().min(1).max(200),
    likely_causes_jsonb: z.array(z.string().trim().min(1)).optional().default([]),
    pre_bid_gotchas: z.array(z.string().trim().min(1)).optional().default([]),
    companion_parts_jsonb: z.array(CompanionPartHintSchema).optional().default([]),
    tech_steps_jsonb: z.array(z.string().trim().min(1)).optional().default([]),
    typical_hours: z.number().finite().nonnegative().nullable().optional(),
    source_type: JobIntelSourceTypeSchema.optional().default('SHOP_AUTHORED'),
    attribution_text: z.string().trim().nullable().optional(),
  })
  .superRefine((val, ctx) => {
    if (
      val.year_from !== undefined &&
      val.year_from !== null &&
      val.year_to !== undefined &&
      val.year_to !== null &&
      val.year_from > val.year_to
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['year_to'],
        message: 'year_to must be >= year_from',
      });
    }
    if (
      val.source_type === 'COMMUNITY_CC_BY_SA' &&
      (!val.attribution_text || val.attribution_text.trim().length === 0)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['attribution_text'],
        message: 'COMMUNITY_CC_BY_SA playbooks require non-empty attribution_text',
      });
    }
    if (
      val.dtc_code &&
      /^[PBCU][13]/.test(val.dtc_code) &&
      (!val.make || val.make.trim().length === 0)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['make'],
        message: 'Manufacturer-specific DTC codes (P1/P3/B1/C1/U1/etc.) require a make',
      });
    }
  });
export type CreateJobIntelPlaybookBody = z.infer<typeof CreateJobIntelPlaybookBodySchema>;

export const VerifyJobIntelPlaybookBodySchema = z.object({
  confirmed_hours: z.number().finite().nonnegative().nullable().optional(),
  add_gotcha: z.string().trim().min(1).max(500).nullable().optional(),
});
export type VerifyJobIntelPlaybookBody = z.infer<typeof VerifyJobIntelPlaybookBodySchema>;

export interface SaeJ2012Classification {
  code: string;
  system: 'POWERTRAIN' | 'BODY' | 'CHASSIS' | 'NETWORK';
  is_generic: boolean;
  subsystem_hint: string;
}

const P0_SUBSYSTEM_HINTS: Record<string, string> = {
  '0': 'Fuel & Air Metering / Auxiliary Emission Controls',
  '1': 'Fuel & Air Metering',
  '2': 'Fuel & Air Metering (Injector Circuit)',
  '3': 'Ignition System or Misfire',
  '4': 'Auxiliary Emissions Controls',
  '5': 'Vehicle Speed Control & Idle Control System',
  '6': 'Computer & Auxiliary Output Circuits',
  '7': 'Transmission',
  '8': 'Transmission',
};

/**
 * Classifies an OBD-II / SAE J2012 Diagnostic Trouble Code without proprietary OEM tables.
 */
export function classifySaeJ2012Dtc(rawCode: string): SaeJ2012Classification | null {
  const code = rawCode.trim().toUpperCase();
  if (!/^[PBCU][0-9A-F]{4}$/.test(code)) {
    return null;
  }
  const prefix = code[0]!;
  const system: SaeJ2012Classification['system'] =
    prefix === 'P'
      ? 'POWERTRAIN'
      : prefix === 'B'
        ? 'BODY'
        : prefix === 'C'
          ? 'CHASSIS'
          : 'NETWORK';
  const secondDigit = code[1]!;
  const isGeneric = secondDigit === '0' || secondDigit === '2';
  const thirdDigit = code[2]!;
  const subsystemHint =
    prefix === 'P' && isGeneric
      ? (P0_SUBSYSTEM_HINTS[thirdDigit] ?? 'Powertrain Subsystem')
      : isGeneric
        ? `SAE Generic ${system.charAt(0) + system.slice(1).toLowerCase()} Fault`
        : `Manufacturer-Specific ${system.charAt(0) + system.slice(1).toLowerCase()} Fault`;

  return {
    code,
    system,
    is_generic: isGeneric,
    subsystem_hint: subsystemHint,
  };
}
