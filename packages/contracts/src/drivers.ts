import { z } from 'zod';
import { PublicShopSpecialDTOSchema } from './campaigns.js';
import { IsoDateTimeSchema, UuidSchema } from './entities.js';
import { ComplianceProfileSchema, ScheduleExceptionTypeSchema, StateRegLabelSchema } from './enums.js';
import { IsoDateOnlySchema } from './scheduler.js';

export const AseCertificationCodeValues = [
  'A1',
  'A2',
  'A3',
  'A4',
  'A5',
  'A6',
  'A7',
  'A8',
  'A9',
  'L1',
  'L3',
  'G1',
  'C1',
  'MASTER_A1_A8',
] as const;
export const AseCertificationCodeSchema = z.enum(AseCertificationCodeValues);
export type AseCertificationCode = z.infer<typeof AseCertificationCodeSchema>;

export const ASE_CERT_LABELS: Record<AseCertificationCode, string> = {
  A1: 'ASE A1 · Engine Repair',
  A2: 'ASE A2 · Automatic Transmission',
  A3: 'ASE A3 · Manual Drive Train & Axles',
  A4: 'ASE A4 · Suspension & Steering',
  A5: 'ASE A5 · Brakes Certified',
  A6: 'ASE A6 · Electrical / Electronic Systems',
  A7: 'ASE A7 · Heating & Air Conditioning',
  A8: 'ASE A8 · Engine Performance',
  A9: 'ASE A9 · Light Vehicle Diesel Engines',
  L1: 'ASE L1 · Advanced Engine Performance Specialist',
  L3: 'ASE L3 · Light Duty Hybrid / Electric Specialist',
  G1: 'ASE G1 · Auto Maintenance & Light Repair',
  C1: 'ASE C1 · Automobile Service Consultant',
  MASTER_A1_A8: 'ASE Master Automobile Technician (A1–A8)',
};

export const ShopAmenityValues = [
  'WIFI',
  'WAITER_LOUNGE',
  'SHUTTLE',
  'LOANER_CARS',
  'AFTER_HOURS_DROP',
  'EV_CHARGING',
  'ADA_ACCESSIBLE',
] as const;
export const ShopAmenitySchema = z.enum(ShopAmenityValues);
export type ShopAmenity = z.infer<typeof ShopAmenitySchema>;

export const SHOP_AMENITY_LABELS: Record<ShopAmenity, string> = {
  WIFI: 'Free Customer Wi-Fi',
  WAITER_LOUNGE: 'Comfortable Waiting Lounge',
  SHUTTLE: 'Local Courtesy Shuttle',
  LOANER_CARS: 'Loaner Vehicles Available',
  AFTER_HOURS_DROP: '24/7 Key Drop Box',
  EV_CHARGING: 'EV Charging On-Site',
  ADA_ACCESSIBLE: 'ADA Accessible Facility',
};

export const BusinessHoursMapSchema = z
  .object({
    mon: z.string().nullable().optional(),
    tue: z.string().nullable().optional(),
    wed: z.string().nullable().optional(),
    thu: z.string().nullable().optional(),
    fri: z.string().nullable().optional(),
    sat: z.string().nullable().optional(),
    sun: z.string().nullable().optional(),
  })
  .strict();
export type BusinessHoursMap = z.infer<typeof BusinessHoursMapSchema>;

export const MechanicRatingSummarySchema = z
  .object({
    avg_overall: z.number().min(1).max(5).nullable(),
    avg_communication: z.number().min(1).max(5).nullable(),
    avg_transparency: z.number().min(1).max(5).nullable(),
    avg_workmanship: z.number().min(1).max(5).nullable(),
    avg_timeliness: z.number().min(1).max(5).nullable(),
    review_count: z.number().int().nonnegative(),
  })
  .strict();
export type MechanicRatingSummary = z.infer<typeof MechanicRatingSummarySchema>;

export const PublicMechanicProfileDTOSchema = z
  .object({
    user_id: UuidSchema,
    display_name: z.string().min(1),
    title: z.string().min(1),
    bio: z.string().nullable(),
    years_experience: z.number().int().min(0).max(80),
    ase_certifications: z.array(AseCertificationCodeSchema),
    specialties: z.array(z.string().min(1)),
    avatar_color: z.string().min(1),
    accepting_requests: z.boolean(),
    rating_summary: MechanicRatingSummarySchema,
  })
  .strict();
export type PublicMechanicProfileDTO = z.infer<typeof PublicMechanicProfileDTOSchema>;

export const UpsertMechanicProfileBodySchema = z
  .object({
    display_name: z.string().trim().min(1).max(80),
    title: z.string().trim().min(1).max(120),
    bio: z.string().trim().max(400).nullable().optional(),
    years_experience: z.number().int().min(0).max(80),
    ase_certifications: z.array(AseCertificationCodeSchema).max(14),
    specialties: z.array(z.string().trim().min(1).max(60)).max(10),
    avatar_color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
    is_public: z.boolean().optional().default(false),
    accepting_requests: z.boolean().optional().default(false),
  })
  .strict();
export type UpsertMechanicProfileBody = z.infer<typeof UpsertMechanicProfileBodySchema>;

export const TechAssignmentPolicySchema = z.literal('SHOP_DISCRETION');
export type TechAssignmentPolicy = z.infer<typeof TechAssignmentPolicySchema>;

export const PublicCustomerReviewDTOSchema = z
  .object({
    id: UuidSchema,
    tech_user_id: UuidSchema.nullable(),
    tech_display_name: z.string().nullable(),
    overall_rating: z.number().int().min(1).max(5),
    communication_rating: z.number().int().min(1).max(5),
    transparency_rating: z.number().int().min(1).max(5),
    workmanship_rating: z.number().int().min(1).max(5),
    timeliness_rating: z.number().int().min(1).max(5),
    reviewer_display_name: z.string().min(1),
    vehicle_summary: z.string().min(1),
    service_summary: z.string().nullable(),
    comment: z.string().nullable(),
    shop_response_text: z.string().nullable(),
    shop_responded_at: IsoDateTimeSchema.nullable(),
    is_verified_ro: z.literal(true),
    created_at: IsoDateTimeSchema,
  })
  .strict();
export type PublicCustomerReviewDTO = z.infer<typeof PublicCustomerReviewDTOSchema>;

export const CreatePortalReviewBodySchema = z
  .object({
    overall_rating: z.number().int().min(1).max(5),
    communication_rating: z.number().int().min(1).max(5),
    transparency_rating: z.number().int().min(1).max(5),
    workmanship_rating: z.number().int().min(1).max(5),
    timeliness_rating: z.number().int().min(1).max(5),
    service_summary: z.string().trim().max(160).nullable().optional(),
    comment: z.string().trim().max(1500).nullable().optional(),
  })
  .strict();
export type CreatePortalReviewBody = z.infer<typeof CreatePortalReviewBodySchema>;

export const ModerateCustomerReviewBodySchema = z
  .object({
    shop_response_text: z.string().trim().max(1000).nullable().optional(),
    is_published: z.boolean().optional(),
  })
  .strict();
export type ModerateCustomerReviewBody = z.infer<typeof ModerateCustomerReviewBodySchema>;

export const ShopReviewBreakdownSchema = z
  .object({
    overall_avg: z.number().min(1).max(5).nullable(),
    communication_avg: z.number().min(1).max(5).nullable(),
    transparency_avg: z.number().min(1).max(5).nullable(),
    workmanship_avg: z.number().min(1).max(5).nullable(),
    timeliness_avg: z.number().min(1).max(5).nullable(),
    total_reviews: z.number().int().nonnegative(),
  })
  .strict();
export type ShopReviewBreakdown = z.infer<typeof ShopReviewBreakdownSchema>;

export const PublicShopDirectoryItemDTOSchema = z
  .object({
    shop_id: UuidSchema,
    public_slug: z.string().min(1),
    name: z.string().min(1),
    phone: z.string().nullable(),
    address: z.string().nullable(),
    state_code: z.string().min(1),
    compliance_profile: ComplianceProfileSchema,
    state_reg_label: StateRegLabelSchema.nullable(),
    state_reg_number: z.string().nullable(),
    warranty_terms_text: z.string().nullable(),
    timezone: z.string().min(1),
    bay_count: z.number().int().positive(),
    amenities: z.array(ShopAmenitySchema),
    business_hours: z.record(z.string(), z.string().nullable()),
    logo_url: z.string().nullable(),
    distance_miles: z.number().nonnegative().nullable(),
    mechanic_count: z.number().int().nonnegative(),
    shop_certifications: z.array(AseCertificationCodeSchema).optional().default([]),
    shop_specialties: z.array(z.string().min(1)).optional().default([]),
    tech_assignment_policy: TechAssignmentPolicySchema.optional().default('SHOP_DISCRETION'),
    avg_overall_rating: z.number().min(1).max(5).nullable(),
    verified_review_count: z.number().int().nonnegative(),
  })
  .strict();
export type PublicShopDirectoryItemDTO = z.infer<typeof PublicShopDirectoryItemDTOSchema>;

export const PublicDriverSlotSchema = z
  .object({
    start_iso: IsoDateTimeSchema,
    end_iso: IsoDateTimeSchema,
    start: IsoDateTimeSchema,
    end: IsoDateTimeSchema,
    label: z.string().min(1),
    day_label: z.string().min(1),
    available_bays: z.number().int().nonnegative(),
    available: z.boolean(),
    available_tech_user_ids: z.array(UuidSchema),
  })
  .strict();
export type PublicDriverSlot = z.infer<typeof PublicDriverSlotSchema>;

export const PublicUpcomingClosureSchema = z
  .object({
    exception_date: IsoDateOnlySchema,
    exception_type: ScheduleExceptionTypeSchema,
    label: z.string(),
    open_time: z.string().nullable(),
    close_time: z.string().nullable(),
  })
  .strict();
export type PublicUpcomingClosure = z.infer<typeof PublicUpcomingClosureSchema>;

export const PublicShopDetailDTOSchema = z
  .object({
    shop: PublicShopDirectoryItemDTOSchema,
    mechanics: z.array(PublicMechanicProfileDTOSchema),
    review_breakdown: ShopReviewBreakdownSchema,
    reviews: z.array(PublicCustomerReviewDTOSchema),
    slots: z.array(PublicDriverSlotSchema),
    specials: z.array(PublicShopSpecialDTOSchema).optional().default([]),
    upcoming_closures: z.array(PublicUpcomingClosureSchema).optional().default([]),
  })
  .strict();
export type PublicShopDetailDTO = z.infer<typeof PublicShopDetailDTOSchema>;

export const PublicVinDecodeResponseDTOSchema = z
  .object({
    vin: z.string().min(1),
    vin_check_digit_valid: z.boolean(),
    decoded: z.boolean(),
    year: z.number().int().nullable(),
    make: z.string().nullable(),
    model: z.string().nullable(),
    trim: z.string().nullable(),
    engine: z.string().nullable(),
    transmission: z.string().nullable(),
    drivetrain: z.string().nullable(),
    recalls: z.array(
      z
        .object({
          campaign_number: z.string(),
          component: z.string(),
          summary: z.string(),
          remedy: z.string().nullable(),
          park_it: z.boolean(),
          park_outside: z.boolean(),
        })
        .strict(),
    ),
    fallback_reason: z.string().nullable(),
  })
  .strict();
export type PublicVinDecodeResponseDTO = z.infer<typeof PublicVinDecodeResponseDTOSchema>;
