import { z } from 'zod';
import { ComplianceProfile, ComplianceProfileSchema } from './enums.js';
import { IsoDateTimeSchema, NonNegativeCentsSchema, UuidSchema } from './entities.js';
import { classifySaeJ2012Dtc } from './job-intel.js';
import { DtcSystemSchema } from './portal.js';

export const SafetyTriageLevelValues = ['ROUTINE', 'SERVICE_SOON', 'DO_NOT_DRIVE'] as const;
export const SafetyTriageLevelSchema = z.enum(SafetyTriageLevelValues);
export type SafetyTriageLevel = z.infer<typeof SafetyTriageLevelSchema>;

export const SymptomCategoryIdValues = [
  'BRAKES',
  'CHECK_ENGINE',
  'COOLING_AC',
  'BATTERY_ELECTRICAL',
  'STEERING_SUSPENSION',
  'MAINTENANCE_TIRES',
] as const;
export const SymptomCategoryIdSchema = z.enum(SymptomCategoryIdValues);
export type SymptomCategoryId = z.infer<typeof SymptomCategoryIdSchema>;

export const TriageCodeValues = [
  'BRAKE_NOISE',
  'BRAKE_VIBRATION',
  'CHECK_ENGINE',
  'NO_START_BATTERY',
  'OVERHEATING',
  'AC_WARM',
  'SUSPENSION_NOISE',
  'FLUID_LEAK',
  'TRANSMISSION',
  'OIL_MAINTENANCE',
  'TIRE_ALIGNMENT',
  'ELECTRICAL_OTHER',
] as const;
export type TriageCode = (typeof TriageCodeValues)[number];

export interface SymptomFollowupQuestion {
  key: string;
  label: string;
  escalate_to?: SafetyTriageLevel;
}

export interface DriverSymptomRule {
  id: string;
  triage_code: TriageCode;
  category: SymptomCategoryId;
  label: string;
  plain_description: string;
  base_safety_level: SafetyTriageLevel;
  safety_headline: string;
  safety_guidance: string;
  possible_systems: readonly string[];
  likely_causes: readonly string[];
  recommended_inspection: string;
  typical_hours_min: number;
  typical_hours_max: number;
  base_parts_cost_min_cents: number;
  base_parts_cost_max_cents: number;
  is_diagnostic_labor?: boolean;
  expected_part_keywords: readonly string[];
  followups: readonly SymptomFollowupQuestion[];
}

export const DRIVER_SYMPTOM_RULES: readonly DriverSymptomRule[] = [
  {
    id: 'brakes-grinding',
    triage_code: 'BRAKE_NOISE',
    category: 'BRAKES',
    label: 'Grinding metal-on-metal when braking',
    plain_description: 'Harsh grinding sound or scraping feel through the brake pedal.',
    base_safety_level: 'DO_NOT_DRIVE',
    safety_headline: 'Do Not Drive — Arrange Tow or Immediate Safety Inspection',
    safety_guidance:
      'Metal-on-metal grinding indicates friction material may be completely worn through, risking rotor fracture or sudden stopping distance loss.',
    possible_systems: ['Friction Pads & Rotors', 'Brake Calipers', 'Hydraulic Brake Lines'],
    likely_causes: [
      'Friction pad material worn down to steel backing plate',
      'Seized caliper piston or slide pin dragging against rotor',
      'Scored or heat-cracked brake rotor surface',
    ],
    recommended_inspection:
      'Wheels-off brake lining thickness measurement (mm), rotor runout & minimum thickness gauge check, and caliper slide/piston inspection.',
    typical_hours_min: 1.2,
    typical_hours_max: 2.5,
    base_parts_cost_min_cents: 8500,
    base_parts_cost_max_cents: 21000,
    expected_part_keywords: ['Brake Pad Set', 'Coated Brake Rotors', 'Hardware Kit'],
    followups: [
      { key: 'pedal_soft', label: 'Does the brake pedal feel soft or sink toward the floor?', escalate_to: 'DO_NOT_DRIVE' },
      { key: 'pulls_braking', label: 'Does the vehicle pull hard left or right when stopping?' },
    ],
  },
  {
    id: 'brakes-soft-pedal',
    triage_code: 'BRAKE_NOISE',
    category: 'BRAKES',
    label: 'Soft, sinking, or spongy brake pedal',
    plain_description: 'Pedal travels further down than normal or feels mushy when holding at a stop.',
    base_safety_level: 'DO_NOT_DRIVE',
    safety_headline: 'Do Not Drive — Possible Hydraulic Pressure Loss',
    safety_guidance:
      'A sinking or spongy brake pedal can signal a hydraulic brake fluid leak or failing master cylinder. Do not drive in traffic.',
    possible_systems: ['Brake Hydraulics & Master Cylinder', 'Calipers & Wheel Cylinders', 'Brake Hoses'],
    likely_causes: [
      'External brake fluid leak at flexible hose, caliper seal, or steel line',
      'Internal master cylinder seal bypass',
      'Air trapped in hydraulic ABS/brake circuit',
    ],
    recommended_inspection:
      'Hydraulic pressure & leak check across all four wheel corners, master cylinder bench/pedal hold test, and brake fluid moisture test.',
    typical_hours_min: 1.0,
    typical_hours_max: 2.2,
    base_parts_cost_min_cents: 7000,
    base_parts_cost_max_cents: 19000,
    expected_part_keywords: ['Brake Fluid Flush', 'Hydraulic Hose / Caliper', 'Master Cylinder'],
    followups: [
      { key: 'brake_warning_light', label: 'Is the red BRAKE warning light illuminated on the dash?', escalate_to: 'DO_NOT_DRIVE' },
    ],
  },
  {
    id: 'brakes-squealing',
    triage_code: 'BRAKE_NOISE',
    category: 'BRAKES',
    label: 'High-pitched squeak when stopping',
    plain_description: 'Consistent squealing or chirping during light to moderate braking.',
    base_safety_level: 'SERVICE_SOON',
    safety_headline: 'Service Soon — Brake Wear Indicator Alert',
    safety_guidance:
      'Usually caused by pad wear tabs contacting the rotor or glazed hardware. Safe for cautious local driving unless pedal feels soft or grinding begins.',
    possible_systems: ['Front/Rear Brake Pads', 'Rotors & Abutment Hardware'],
    likely_causes: [
      'Brake pad wear sensor tab reaching service threshold (~3 mm)',
      'Dry caliper abutment clips or missing anti-squeal shims',
      'Surface glazing on pads or light rotor rust lip',
    ],
    recommended_inspection:
      'Four-wheel brake pad thickness measurement in millimeters, rotor surface inspection, and hardware lubrication check.',
    typical_hours_min: 1.2,
    typical_hours_max: 1.8,
    base_parts_cost_min_cents: 6500,
    base_parts_cost_max_cents: 15500,
    expected_part_keywords: ['Ceramic Brake Pad Set', 'Brake Rotors', 'Abutment Hardware'],
    followups: [
      { key: 'pedal_soft', label: 'Does the brake pedal feel soft or sink toward the floor?', escalate_to: 'DO_NOT_DRIVE' },
      { key: 'grinding', label: 'Do you hear harsh metal-on-metal grinding?', escalate_to: 'DO_NOT_DRIVE' },
    ],
  },
  {
    id: 'brakes-pulsing',
    triage_code: 'BRAKE_VIBRATION',
    category: 'BRAKES',
    label: 'Steering wheel or pedal shakes while braking',
    plain_description: 'Shudder or rhythmic vibration during highway or downhill stops.',
    base_safety_level: 'SERVICE_SOON',
    safety_headline: 'Service Soon — Rotor Runout or Pad Transfer Inspection',
    safety_guidance:
      'Brake pulsation increases stopping distance on wet roads and accelerates suspension wear. Schedule service soon.',
    possible_systems: ['Brake Rotors & Hub Mounting', 'Caliper Slides', 'Front Suspension'],
    likely_causes: [
      'Disc thickness variation (DTV) or thermal hotspots on front rotors',
      'Rust scale between wheel hub flange and rotor hat',
      'Sticky caliper slide pin causing uneven pad clamping',
    ],
    recommended_inspection:
      'Dial-indicator lateral rotor runout test, hub flange inspection, and front suspension ball-joint/tie-rod check.',
    typical_hours_min: 1.5,
    typical_hours_max: 2.2,
    base_parts_cost_min_cents: 9500,
    base_parts_cost_max_cents: 19500,
    expected_part_keywords: ['Vented Brake Rotors', 'Ceramic Brake Pads', 'Slide Pin Boots'],
    followups: [
      { key: 'pedal_soft', label: 'Is the brake pedal sinking or unresponsive?', escalate_to: 'DO_NOT_DRIVE' },
    ],
  },
  {
    id: 'cel-flashing',
    triage_code: 'CHECK_ENGINE',
    category: 'CHECK_ENGINE',
    label: 'Flashing Check Engine light or severe misfire',
    plain_description: 'Check Engine light is blinking, engine shakes heavily, or power is severely reduced.',
    base_safety_level: 'DO_NOT_DRIVE',
    safety_headline: 'Do Not Drive — Active Misfire Risking Catalytic Damage',
    safety_guidance:
      'A flashing Check Engine light indicates unburned fuel entering the exhaust, which can rapidly overheat and damage the catalytic converter.',
    possible_systems: ['Ignition Coils & Spark Plugs', 'Fuel Delivery', 'Compression / Valvetrain'],
    likely_causes: [
      'Severe single- or multi-cylinder ignition coil/spark plug misfire',
      'Stuck-open or failed fuel injector',
      'Large vacuum leak or mechanical compression loss',
    ],
    recommended_inspection:
      'OBD-II Mode $06 misfire counter scan, secondary ignition waveform / spark plug inspection, and fuel trim analysis.',
    typical_hours_min: 1.0,
    typical_hours_max: 2.5,
    base_parts_cost_min_cents: 4500,
    base_parts_cost_max_cents: 18500,
    is_diagnostic_labor: true,
    expected_part_keywords: ['Ignition Coil', 'Iridium Spark Plugs', 'Diagnostic Pinout Test'],
    followups: [
      { key: 'stalling', label: 'Is the engine stalling or refusing to stay running?', escalate_to: 'DO_NOT_DRIVE' },
    ],
  },
  {
    id: 'cel-steady',
    triage_code: 'CHECK_ENGINE',
    category: 'CHECK_ENGINE',
    label: 'Steady Check Engine light on',
    plain_description: 'Amber Check Engine light stays lit without blinking; car drives normally or slightly rough.',
    base_safety_level: 'SERVICE_SOON',
    safety_headline: 'Service Soon — OBD-II Computer & Emissions Diagnostic',
    safety_guidance:
      'A steady Check Engine light indicates an emissions or sensor fault. Usually safe to drive locally to the shop unless flashing starts.',
    possible_systems: ['EVAP / Emissions Controls', 'O2 & Air/Fuel Sensors', 'Airflow & Fuel Metering'],
    likely_causes: [
      'Loose/worn gas cap or EVAP purge/vent valve leak',
      'Oxygen / Air-Fuel sensor aging or catalyst efficiency fault',
      'Intake air leak or mass airflow sensor contamination',
    ],
    recommended_inspection:
      'Full-module OBD-II fault scan, freeze-frame data review, smoke leak check, and sensor live-data verification.',
    typical_hours_min: 1.0,
    typical_hours_max: 1.5,
    base_parts_cost_min_cents: 3500,
    base_parts_cost_max_cents: 14500,
    is_diagnostic_labor: true,
    expected_part_keywords: ['OBD-II Diagnostic', 'EVAP / Sensor Replacement', 'Smoke Test'],
    followups: [
      { key: 'light_flashing', label: 'Has the Check Engine light started blinking or flashing?', escalate_to: 'DO_NOT_DRIVE' },
    ],
  },
  {
    id: 'cooling-overheating',
    triage_code: 'OVERHEATING',
    category: 'COOLING_AC',
    label: 'Temp gauge red, steam, or coolant warning',
    plain_description: 'Temperature needle climbing into red zone, steam from hood, or low coolant warning.',
    base_safety_level: 'DO_NOT_DRIVE',
    safety_headline: 'Do Not Drive — Pull Over Safely & Shut Engine Off',
    safety_guidance:
      'Driving an overheating engine can warp cylinder heads or blow a head gasket within minutes. Arrange a tow when safe.',
    possible_systems: ['Radiator & Cooling Fans', 'Water Pump & Thermostat', 'Coolant Hoses'],
    likely_causes: [
      'Split radiator hose, cracked plastic tank, or leaking water pump seal',
      'Thermostat stuck closed or electric cooling fan failure',
      'Low coolant level creating air pockets in cooling circuit',
    ],
    recommended_inspection:
      'Cold cooling-system pressure test, radiator fan command check, thermostat housing inspection, and combustion-gas block test.',
    typical_hours_min: 1.0,
    typical_hours_max: 2.5,
    base_parts_cost_min_cents: 6000,
    base_parts_cost_max_cents: 22000,
    expected_part_keywords: ['Thermostat & Gasket', 'Coolant Hose / Water Pump', 'OEM Coolant'],
    followups: [
      { key: 'steam_or_red_gauge', label: 'Is steam visible or is the temperature warning light solid red?', escalate_to: 'DO_NOT_DRIVE' },
    ],
  },
  {
    id: 'cooling-ac-warm',
    triage_code: 'AC_WARM',
    category: 'COOLING_AC',
    label: 'A/C blowing warm air',
    plain_description: 'Cabin vents blow ambient or warm air when A/C is switched to maximum cold.',
    base_safety_level: 'SERVICE_SOON',
    safety_headline: 'Service Soon — A/C Performance & UV Leak Inspection',
    safety_guidance:
      'Safe to drive, though running a low-charge compressor can cause internal compressor wear.',
    possible_systems: ['A/C Compressor & Clutch', 'Condenser & Evaporator', 'Refrigerant Lines'],
    likely_causes: [
      'Refrigerant leak at condenser, O-ring seal, or service Schrader valve',
      'A/C compressor clutch coil or pressure transducer fault',
      'Blocked cabin air filter or blend door actuator stuck on heat',
    ],
    recommended_inspection:
      'A/C manifold high/low pressure test, refrigerant recovery/weight verification, UV dye leak inspection, and condenser fan check.',
    typical_hours_min: 1.2,
    typical_hours_max: 2.0,
    base_parts_cost_min_cents: 4500,
    base_parts_cost_max_cents: 16500,
    expected_part_keywords: ['Refrigerant Evac & Recharge', 'UV Dye / O-Ring Seals', 'Cabin Filter'],
    followups: [
      { key: 'defrost_weak', label: 'Is windshield defogging/defrost also weak?' },
    ],
  },
  {
    id: 'battery-no-crank',
    triage_code: 'NO_START_BATTERY',
    category: 'BATTERY_ELECTRICAL',
    label: "Clicking or won't crank",
    plain_description: 'Turning key or pressing Start produces rapid clicking or silence.',
    base_safety_level: 'SERVICE_SOON',
    safety_headline: 'Service Soon — Starting & Charging System Test',
    safety_guidance:
      'Vehicle may strand you if shut off. Have battery CCA, starter draw, and alternator output tested.',
    possible_systems: ['12V Battery & Terminals', 'Starter Motor & Solenoid', 'Alternator'],
    likely_causes: [
      'Sulfated/weak 12V battery failing Cold Cranking Amps (CCA) load test',
      'Corroded or loose battery terminal clamp creating high resistance',
      'Failing starter solenoid or worn starter brushes',
    ],
    recommended_inspection:
      'Midtronics-style battery conductance/CCA test, terminal voltage-drop test, starter amp draw, and alternator ripple check.',
    typical_hours_min: 0.6,
    typical_hours_max: 1.5,
    base_parts_cost_min_cents: 8000,
    base_parts_cost_max_cents: 21000,
    expected_part_keywords: ['AGM / Flooded Battery', 'Terminal Cleaning', 'Starter / Alternator'],
    followups: [
      { key: 'battery_light_driving', label: 'Did the red battery light stay on while driving before it died?' },
    ],
  },
  {
    id: 'battery-slow-crank',
    triage_code: 'ELECTRICAL_OTHER',
    category: 'BATTERY_ELECTRICAL',
    label: 'Slow start, dimming lights, or battery warning light',
    plain_description: 'Engine cranks sluggishly in the morning or charging/electrical warnings flicker.',
    base_safety_level: 'SERVICE_SOON',
    safety_headline: 'Service Soon — Charging & Parasitic Draw Check',
    safety_guidance:
      'If the red battery light stays lit while driving, alternator charging has stopped and the car may stall once battery drains.',
    possible_systems: ['Alternator & Serpentine Belt', '12V Battery', 'Body Control / Parasitic Draw'],
    likely_causes: [
      'Aging 12V battery losing reserve capacity overnight',
      'Weak alternator diode/voltage regulator under electrical load',
      'Module failing to sleep causing parasitic battery drain',
    ],
    recommended_inspection:
      'Battery CCA load test, alternator output test under full A/C + headlight load, and sleep-mode parasitic draw check.',
    typical_hours_min: 0.6,
    typical_hours_max: 1.4,
    base_parts_cost_min_cents: 7500,
    base_parts_cost_max_cents: 18500,
    is_diagnostic_labor: true,
    expected_part_keywords: ['12V Battery', 'Electrical System Test', 'Serpentine Belt'],
    followups: [
      { key: 'battery_warning_solid', label: 'Is the battery/charging light solid while driving?', escalate_to: 'DO_NOT_DRIVE' },
    ],
  },
  {
    id: 'steering-clunk-pull',
    triage_code: 'SUSPENSION_NOISE',
    category: 'STEERING_SUSPENSION',
    label: 'Clunk over bumps or pulling to one side',
    plain_description: 'Knock/rattle from front end over driveways or steering wheel sits off-center.',
    base_safety_level: 'SERVICE_SOON',
    safety_headline: 'Service Soon — Suspension & Steering Safety Check',
    safety_guidance:
      'Worn ball joints or tie rods affect steering stability and wear tires rapidly. Avoid high speeds if steering feels loose.',
    possible_systems: ['Control Arms & Ball Joints', 'Tie-Rod Ends', 'Struts & Sway Bar Links'],
    likely_causes: [
      'Worn stabilizer sway-bar end links or control arm bushings',
      'Loose outer/inner tie-rod end or worn lower ball joint',
      'Alignment out of spec after pothole or curb impact',
    ],
    recommended_inspection:
      'Dry-park steering play check, unloaded ball-joint/wheel-bearing shake test, bushing visual inspection, and alignment check.',
    typical_hours_min: 1.0,
    typical_hours_max: 2.2,
    base_parts_cost_min_cents: 5500,
    base_parts_cost_max_cents: 17500,
    expected_part_keywords: ['Sway Bar Link / Control Arm', 'Tie-Rod End', 'Wheel Alignment'],
    followups: [
      { key: 'severe_wheel_wobble', label: 'Does the steering wheel jerk or wobble violently?', escalate_to: 'DO_NOT_DRIVE' },
    ],
  },
  {
    id: 'steering-vibration',
    triage_code: 'TIRE_ALIGNMENT',
    category: 'STEERING_SUSPENSION',
    label: 'Vibration at highway speed or uneven tire wear',
    plain_description: 'Steady hum, seat/steering vibration above 50 mph, or feathered tire shoulders.',
    base_safety_level: 'SERVICE_SOON',
    safety_headline: 'Service Soon — Tire, Wheel Balance & Bearing Check',
    safety_guidance:
      'Check tire pressures and look for sidewall bulges before highway trips.',
    possible_systems: ['Tires & Wheel Balance', 'Wheel Hub Bearings', 'Four-Wheel Alignment'],
    likely_causes: [
      'Lost wheel balance weight or tire tread separation / cupping',
      'Worn front or rear wheel hub bearing roaring with speed',
      'Toe/camber alignment drift',
    ],
    recommended_inspection:
      'Tire tread depth & DOT date inspection, road-force wheel balance check, and wheel bearing play/stethoscope test.',
    typical_hours_min: 0.8,
    typical_hours_max: 1.5,
    base_parts_cost_min_cents: 3500,
    base_parts_cost_max_cents: 14000,
    expected_part_keywords: ['Tire Balance & Rotation', '4-Wheel Alignment', 'Wheel Bearing Hub'],
    followups: [
      { key: 'tire_bulge', label: 'Can you see a bulge, cord, or flat tire?', escalate_to: 'DO_NOT_DRIVE' },
    ],
  },
  {
    id: 'maint-fluid-leak',
    triage_code: 'FLUID_LEAK',
    category: 'COOLING_AC',
    label: 'Active fuel smell or heavy fluid puddle under car',
    plain_description: 'Strong raw gasoline odor or fresh dripping oil, coolant, or transmission fluid.',
    base_safety_level: 'DO_NOT_DRIVE',
    safety_headline: 'Do Not Drive — Inspect Active Fluid or Fuel Leak First',
    safety_guidance:
      'Raw fuel smells or heavy fluid drips onto hot exhaust pose fire or sudden mechanical failure risks.',
    possible_systems: ['Fuel Lines & Rails', 'Engine Oil Gaskets & Cooler Lines', 'Cooling / Transmission Lines'],
    likely_causes: [
      'Weeping fuel rail/line seal or cracked EVAP vapor hose',
      'Oil filter housing gasket, valve cover, or oil cooler line leak',
      'Coolant tee or transmission cooler line seepage',
    ],
    recommended_inspection:
      'Underbody & engine bay UV-dye leak trace, fuel-line pressure check, and fluid level/condition verification.',
    typical_hours_min: 0.8,
    typical_hours_max: 2.0,
    base_parts_cost_min_cents: 4000,
    base_parts_cost_max_cents: 16000,
    expected_part_keywords: ['Gasket / Seal Kit', 'Cooler Line / Hose', 'UV Leak Inspection'],
    followups: [
      { key: 'fuel_smell', label: 'Do you smell raw gasoline inside or around the car?', escalate_to: 'DO_NOT_DRIVE' },
    ],
  },
  {
    id: 'transmission-slipping',
    triage_code: 'TRANSMISSION',
    category: 'MAINTENANCE_TIRES',
    label: 'Transmission slipping, harsh shifting, or delayed engagement',
    plain_description: 'RPM flares between gears, shudder on acceleration, or hesitation going into Drive/Reverse.',
    base_safety_level: 'SERVICE_SOON',
    safety_headline: 'Service Soon — Transmission Fluid & TCM Scan Recommended',
    safety_guidance:
      'Continued driving while slipping generates excess heat and clutch wear. Schedule diagnostic inspection soon.',
    possible_systems: ['Automatic / CVT Transmission', 'Shift Solenoids & TCM', 'Transmission Fluid & Pan'],
    likely_causes: [
      'Low or thermally degraded transmission fluid',
      'Shift solenoid or line-pressure sensor fault',
      'Torque converter clutch shudder or internal clutch wear',
    ],
    recommended_inspection:
      'TCM fault/clutch-adaption scan, transmission fluid level & burnt-odor check, and road-test shift pressure log.',
    typical_hours_min: 1.0,
    typical_hours_max: 2.0,
    base_parts_cost_min_cents: 6500,
    base_parts_cost_max_cents: 18500,
    is_diagnostic_labor: true,
    expected_part_keywords: ['OEM Transmission Fluid', 'Pan Filter & Gasket', 'TCM Diagnostic'],
    followups: [
      { key: 'no_forward_gear', label: 'Will the vehicle not move forward or backward in gear?', escalate_to: 'DO_NOT_DRIVE' },
    ],
  },
  {
    id: 'maint-oil-service',
    triage_code: 'OIL_MAINTENANCE',
    category: 'MAINTENANCE_TIRES',
    label: 'Scheduled synthetic oil service & safety inspection',
    plain_description: 'Routine oil & filter maintenance interval with multi-point Digital Vehicle Inspection.',
    base_safety_level: 'ROUTINE',
    safety_headline: 'Routine Maintenance — Book at Your Convenience',
    safety_guidance:
      'Includes full synthetic oil/filter replacement, fluid top-off, tire tread/PSI check, and 27-point safety inspection with photos.',
    possible_systems: ['Engine Oil & Filter', 'Tires & Brakes Safety Check', 'Underhood Fluids & Battery'],
    likely_causes: [
      'Scheduled OEM mileage or time maintenance interval reached',
    ],
    recommended_inspection:
      '27-point Digital Vehicle Inspection (DVI) with tire tread/brake measurements, battery CCA test, and photo report.',
    typical_hours_min: 0.6,
    typical_hours_max: 1.0,
    base_parts_cost_min_cents: 3200,
    base_parts_cost_max_cents: 6500,
    expected_part_keywords: ['Full Synthetic Motor Oil', 'OEM Oil Filter', '27-Pt Safety DVI'],
    followups: [],
  },
];

export function findDriverSymptomRule(idOrCode: string): DriverSymptomRule | null {
  const normalized = idOrCode.trim();
  const byId = DRIVER_SYMPTOM_RULES.find((r) => r.id === normalized);
  if (byId) return byId;
  const upper = normalized.toUpperCase();
  return DRIVER_SYMPTOM_RULES.find((r) => r.triage_code === upper) ?? null;
}

const TRIAGE_RANK: Record<SafetyTriageLevel, number> = {
  ROUTINE: 0,
  SERVICE_SOON: 1,
  DO_NOT_DRIVE: 2,
};

export function maxSafetyTriageLevel(
  a: SafetyTriageLevel,
  b: SafetyTriageLevel,
): SafetyTriageLevel {
  return TRIAGE_RANK[a] >= TRIAGE_RANK[b] ? a : b;
}

export interface EvaluatedDriverDtc {
  code: string;
  system: z.infer<typeof DtcSystemSchema>;
  is_generic: boolean;
  subsystem_hint: string;
  consumer_summary: string;
}

export function classifyDriverDtc(rawCode: string): EvaluatedDriverDtc | null {
  const parsed = classifySaeJ2012Dtc(rawCode);
  if (!parsed) return null;
  return {
    code: parsed.code,
    system: parsed.system,
    is_generic: parsed.is_generic,
    subsystem_hint: parsed.subsystem_hint,
    consumer_summary: parsed.is_generic
      ? `SAE Generic ${parsed.code}: ${parsed.subsystem_hint}. Requires hands-on scan & circuit testing.`
      : 'Manufacturer-specific subsystem fault requiring hands-on shop scan verification.',
  };
}

export interface EvaluateTriageInput {
  rule: DriverSymptomRule;
  followupAnswers?: Record<string, boolean>;
  dtcCode?: string | null;
  nhtsaRecalls?: ReadonlyArray<{ parkIt?: boolean; parkOutside?: boolean }>;
}

export function evaluateVirtualSymptomTriage(input: EvaluateTriageInput): {
  safety_level: SafetyTriageLevel;
  safety_headline: string;
  safety_guidance: string;
  dtc_classification: EvaluatedDriverDtc | null;
  escalated_by_recall: boolean;
  escalated_by_followup: boolean;
} {
  let safetyLevel: SafetyTriageLevel = input.rule.base_safety_level;
  let escalatedByFollowup = false;
  let escalatedByRecall = false;

  const answers = input.followupAnswers ?? {};
  for (const fq of input.rule.followups) {
    if (answers[fq.key] === true && fq.escalate_to) {
      const next = maxSafetyTriageLevel(safetyLevel, fq.escalate_to);
      if (next !== safetyLevel) {
        safetyLevel = next;
        escalatedByFollowup = true;
      }
    }
  }

  for (const recall of input.nhtsaRecalls ?? []) {
    if (recall.parkIt === true || recall.parkOutside === true) {
      safetyLevel = 'DO_NOT_DRIVE';
      escalatedByRecall = true;
      break;
    }
  }

  const dtcClassification = input.dtcCode ? classifyDriverDtc(input.dtcCode) : null;

  let safetyHeadline = input.rule.safety_headline;
  let safetyGuidance = input.rule.safety_guidance;

  if (escalatedByRecall) {
    safetyHeadline = 'Do Not Drive — Active NHTSA "Park It / Park Outside" Safety Recall';
    safetyGuidance =
      'An open NHTSA safety recall on this vehicle carries a Do Not Drive / Park Outside warning. Contact the shop or dealership immediately for tow-in recall guidance.';
  } else if (escalatedByFollowup && safetyLevel === 'DO_NOT_DRIVE') {
    safetyHeadline = 'Do Not Drive — Safety Escalation Triggered';
    safetyGuidance =
      'Based on your follow-up answers (such as soft pedal, grinding, flashing warning light, fuel smell, or wheel wobble), arrange a tow rather than driving.';
  }

  return {
    safety_level: safetyLevel,
    safety_headline: safetyHeadline,
    safety_guidance: safetyGuidance,
    dtc_classification: dtcClassification,
    escalated_by_recall: escalatedByRecall,
    escalated_by_followup: escalatedByFollowup,
  };
}

export function buildVirtualDiagnosisDisclaimer(
  complianceProfile: ComplianceProfile = 'CA_BAR',
): {
  version: string;
  compliance_profile: ComplianceProfile;
  binding: false;
  text: string;
} {
  return {
    version: '2026-V1',
    compliance_profile: complianceProfile,
    binding: false,
    text:
      'Non-Binding Preliminary Virtual Assessment (CA BAR 16 CCR § 3353 & B&P Code § 9884.9): ' +
      'These ballpark ranges are informational only and do not constitute an offer, repair authorization, or binding written estimate. ' +
      'Final diagnosis and exact pricing require a hands-on physical vehicle inspection at the shop, itemized written estimate approval before work begins, ' +
      'and separate written teardown authorization under 16 CCR § 3353(c) if disassembly is required.',
  };
}

export const PublicVirtualDiagnosisPartTierSchema = z
  .object({
    option_tier: z.enum(['GOOD', 'BETTER', 'BEST']),
    brand_tier: z.enum(['ECONOMY', 'OE_EQUIVALENT', 'OEM']),
    label: z.string().min(1),
    part_condition_label: z.string().min(1),
    warranty_label: z.string().min(1),
    labor_hours_min: z.number().nonnegative(),
    labor_hours_max: z.number().nonnegative(),
    parts_min_cents: NonNegativeCentsSchema,
    parts_max_cents: NonNegativeCentsSchema,
    labor_min_cents: NonNegativeCentsSchema,
    labor_max_cents: NonNegativeCentsSchema,
    tax_min_cents: NonNegativeCentsSchema,
    tax_max_cents: NonNegativeCentsSchema,
    total_min_cents: NonNegativeCentsSchema,
    total_max_cents: NonNegativeCentsSchema,
  })
  .strict();
export type PublicVirtualDiagnosisPartTier = z.infer<typeof PublicVirtualDiagnosisPartTierSchema>;

export const PublicVirtualDiagnosisDTOSchema = z
  .object({
    diagnosis_id: UuidSchema,
    shop_slug: z.string().nullable(),
    symptom_id: z.string().min(1),
    symptom_label: z.string().min(1),
    category: SymptomCategoryIdSchema,
    safety_level: SafetyTriageLevelSchema,
    safety_headline: z.string().min(1),
    safety_guidance: z.string().min(1),
    followup_answers: z.record(z.string(), z.boolean()),
    vehicle: z
      .object({
        year: z.number().int().nullable(),
        make: z.string().nullable(),
        model: z.string().nullable(),
        trim: z.string().nullable(),
        engine: z.string().nullable(),
        vin_provided: z.boolean(),
      })
      .strict(),
    dtc_classification: z
      .object({
        code: z.string().min(1),
        system: DtcSystemSchema,
        is_generic: z.boolean(),
        subsystem_hint: z.string().min(1),
        consumer_summary: z.string().min(1),
      })
      .strict()
      .nullable(),
    nhtsa_recalls: z.array(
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
    possible_systems: z.array(z.string().min(1)),
    likely_causes: z.array(z.string().min(1)).optional(),
    expected_part_keywords: z.array(z.string().min(1)).optional(),
    recommended_inspection: z.string().min(1),
    part_tiers: z.array(PublicVirtualDiagnosisPartTierSchema).length(3),
    legal_disclaimer: z
      .object({
        version: z.string().min(1),
        compliance_profile: ComplianceProfileSchema,
        binding: z.literal(false),
        text: z.string().min(1),
      })
      .strict(),
    generated_at: IsoDateTimeSchema,
  })
  .strict();
export type PublicVirtualDiagnosisDTO = z.infer<typeof PublicVirtualDiagnosisDTOSchema>;

export const FORBIDDEN_PUBLIC_KEYS: ReadonlySet<string> = new Set([
  'unit_cost_cents',
  'core_cost_cents',
  'avg_cost_cents',
  'vendor_id',
  'vendor_name',
  'gp_bps',
  'gp_pct',
  'min_gp_floor_bps',
  'markup_multiplier',
  'multiplierBps',
  'multiplier_bps',
  'tiers_jsonb',
  'marketplace_commission_bps',
  'estimated_marketplace_fee_cents',
  'flagged_hours',
  'password_hash',
  'pin_hash',
  'phone_e164',
  'email',
  'tech_note',
  'rawPayload',
  'raw_payload',
  'encrypted_provider_secrets_jsonb',
  'encrypted_credentials_jsonb',
  'token_hash',
]);

export function assertNoForbiddenPublicKeys(value: unknown, path = 'root'): void {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      assertNoForbiddenPublicKeys(value[i], `${path}[${i}]`);
    }
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (FORBIDDEN_PUBLIC_KEYS.has(key)) {
        throw new Error(`Forbidden wholesale or PII key "${key}" detected at ${path}.${key}`);
      }
      assertNoForbiddenPublicKeys(child, `${path}.${key}`);
    }
  }
}

export function toPublicVirtualDiagnosisDTO(raw: Record<string, unknown>): PublicVirtualDiagnosisDTO {
  assertNoForbiddenPublicKeys(raw, 'raw');

  const vehicleRaw = (raw.vehicle ?? {}) as Record<string, unknown>;
  const dtcRaw = raw.dtc_classification as Record<string, unknown> | null | undefined;
  const disclaimerRaw = (raw.legal_disclaimer ?? {}) as Record<string, unknown>;
  const recallsRaw = Array.isArray(raw.nhtsa_recalls)
    ? (raw.nhtsa_recalls as Array<Record<string, unknown>>)
    : [];
  const tiersRaw = Array.isArray(raw.part_tiers)
    ? (raw.part_tiers as Array<Record<string, unknown>>)
    : [];

  const projected = {
    diagnosis_id: raw.diagnosis_id,
    shop_slug: raw.shop_slug ?? null,
    symptom_id: raw.symptom_id,
    symptom_label: raw.symptom_label,
    category: raw.category,
    safety_level: raw.safety_level,
    safety_headline: raw.safety_headline,
    safety_guidance: raw.safety_guidance,
    followup_answers: raw.followup_answers ?? {},
    vehicle: {
      year: vehicleRaw.year ?? null,
      make: vehicleRaw.make ?? null,
      model: vehicleRaw.model ?? null,
      trim: vehicleRaw.trim ?? null,
      engine: vehicleRaw.engine ?? null,
      vin_provided: Boolean(vehicleRaw.vin_provided),
    },
    dtc_classification: dtcRaw
      ? {
          code: dtcRaw.code,
          system: dtcRaw.system,
          is_generic: Boolean(dtcRaw.is_generic),
          subsystem_hint: dtcRaw.subsystem_hint,
          consumer_summary: dtcRaw.consumer_summary,
        }
      : null,
    nhtsa_recalls: recallsRaw.map((r) => ({
      campaign_number: String(r.campaign_number ?? ''),
      component: String(r.component ?? ''),
      summary: String(r.summary ?? ''),
      remedy: (r.remedy as string | null | undefined) ?? null,
      park_it: Boolean(r.park_it),
      park_outside: Boolean(r.park_outside),
    })),
    possible_systems: Array.isArray(raw.possible_systems) ? raw.possible_systems : [],
    ...(Array.isArray(raw.likely_causes) ? { likely_causes: raw.likely_causes } : {}),
    ...(Array.isArray(raw.expected_part_keywords)
      ? { expected_part_keywords: raw.expected_part_keywords }
      : {}),
    recommended_inspection: raw.recommended_inspection,
    part_tiers: tiersRaw.map((t) => ({
      option_tier: t.option_tier,
      brand_tier: t.brand_tier,
      label: t.label,
      part_condition_label: t.part_condition_label,
      warranty_label: t.warranty_label,
      labor_hours_min: t.labor_hours_min,
      labor_hours_max: t.labor_hours_max,
      parts_min_cents: t.parts_min_cents,
      parts_max_cents: t.parts_max_cents,
      labor_min_cents: t.labor_min_cents,
      labor_max_cents: t.labor_max_cents,
      tax_min_cents: t.tax_min_cents,
      tax_max_cents: t.tax_max_cents,
      total_min_cents: t.total_min_cents,
      total_max_cents: t.total_max_cents,
    })),
    legal_disclaimer: {
      version: disclaimerRaw.version,
      compliance_profile: disclaimerRaw.compliance_profile,
      binding: disclaimerRaw.binding,
      text: disclaimerRaw.text,
    },
    generated_at: raw.generated_at,
  };

  assertNoForbiddenPublicKeys(projected, 'projected');
  return PublicVirtualDiagnosisDTOSchema.parse(projected);
}
