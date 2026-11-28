import type {
  AseCertificationCode,
  SafetyTriageLevel,
  ShopAmenity,
  SymptomCategoryId,
} from '@openmechanic/contracts';

export const ASE_CERT_CODES: readonly AseCertificationCode[] = [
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
];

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

export const SHOP_AMENITY_VALUES: readonly ShopAmenity[] = [
  'WIFI',
  'WAITER_LOUNGE',
  'SHUTTLE',
  'LOANER_CARS',
  'AFTER_HOURS_DROP',
  'EV_CHARGING',
  'ADA_ACCESSIBLE',
];

export const SHOP_AMENITY_LABELS: Record<ShopAmenity, string> = {
  WIFI: 'Free Customer Wi-Fi',
  WAITER_LOUNGE: 'Comfortable Waiting Lounge',
  SHUTTLE: 'Local Courtesy Shuttle',
  LOANER_CARS: 'Loaner Vehicles Available',
  AFTER_HOURS_DROP: '24/7 Key Drop Box',
  EV_CHARGING: 'EV Charging On-Site',
  ADA_ACCESSIBLE: 'ADA Accessible Facility',
};

export const SYMPTOM_CATEGORY_IDS: readonly SymptomCategoryId[] = [
  'BRAKES',
  'CHECK_ENGINE',
  'COOLING_AC',
  'BATTERY_ELECTRICAL',
  'STEERING_SUSPENSION',
  'MAINTENANCE_TIRES',
];

export interface ClientSymptomFollowup {
  key: string;
  label: string;
  escalate_to?: SafetyTriageLevel;
}

export interface ClientDriverSymptomRule {
  id: string;
  category: SymptomCategoryId;
  label: string;
  plain_description: string;
  base_safety_level: SafetyTriageLevel;
  followups: readonly ClientSymptomFollowup[];
}

export const DRIVER_SYMPTOM_RULES_LIST: readonly ClientDriverSymptomRule[] = [
  {
    id: 'brakes-grinding',
    category: 'BRAKES',
    label: 'Grinding metal-on-metal when braking',
    plain_description:
      'Harsh grinding sound or scraping feel through the brake pedal.',
    base_safety_level: 'DO_NOT_DRIVE',
    followups: [
      {
        key: 'pedal_soft',
        label: 'Does the brake pedal feel soft or sink toward the floor?',
        escalate_to: 'DO_NOT_DRIVE',
      },
      {
        key: 'pulls_braking',
        label: 'Does the vehicle pull hard left or right when stopping?',
      },
    ],
  },
  {
    id: 'brakes-soft-pedal',
    category: 'BRAKES',
    label: 'Soft, sinking, or spongy brake pedal',
    plain_description:
      'Pedal travels further down than normal or feels mushy when holding at a stop.',
    base_safety_level: 'DO_NOT_DRIVE',
    followups: [
      {
        key: 'brake_warning_light',
        label: 'Is the red BRAKE warning light illuminated on the dash?',
        escalate_to: 'DO_NOT_DRIVE',
      },
    ],
  },
  {
    id: 'brakes-squealing',
    category: 'BRAKES',
    label: 'High-pitched squeak when stopping',
    plain_description:
      'Consistent squealing or chirping during light to moderate braking.',
    base_safety_level: 'SERVICE_SOON',
    followups: [
      {
        key: 'pedal_soft',
        label: 'Does the brake pedal feel soft or sink toward the floor?',
        escalate_to: 'DO_NOT_DRIVE',
      },
      {
        key: 'grinding',
        label: 'Do you hear harsh metal-on-metal grinding?',
        escalate_to: 'DO_NOT_DRIVE',
      },
    ],
  },
  {
    id: 'brakes-pulsing',
    category: 'BRAKES',
    label: 'Steering wheel or pedal shakes while braking',
    plain_description:
      'Shudder or rhythmic vibration during highway or downhill stops.',
    base_safety_level: 'SERVICE_SOON',
    followups: [
      {
        key: 'pedal_soft',
        label: 'Is the brake pedal sinking or unresponsive?',
        escalate_to: 'DO_NOT_DRIVE',
      },
    ],
  },
  {
    id: 'cel-flashing',
    category: 'CHECK_ENGINE',
    label: 'Flashing Check Engine light or severe misfire',
    plain_description:
      'Check Engine light is blinking, engine shakes heavily, or power is severely reduced.',
    base_safety_level: 'DO_NOT_DRIVE',
    followups: [
      {
        key: 'stalling',
        label: 'Is the engine stalling or refusing to stay running?',
        escalate_to: 'DO_NOT_DRIVE',
      },
    ],
  },
  {
    id: 'cel-steady',
    category: 'CHECK_ENGINE',
    label: 'Steady Check Engine light on',
    plain_description:
      'Amber Check Engine light stays lit without blinking; car drives normally or slightly rough.',
    base_safety_level: 'SERVICE_SOON',
    followups: [
      {
        key: 'light_flashing',
        label: 'Has the Check Engine light started blinking or flashing?',
        escalate_to: 'DO_NOT_DRIVE',
      },
    ],
  },
  {
    id: 'cooling-overheating',
    category: 'COOLING_AC',
    label: 'Temp gauge red, steam, or coolant warning',
    plain_description:
      'Temperature needle climbing into red zone, steam from hood, or low coolant warning.',
    base_safety_level: 'DO_NOT_DRIVE',
    followups: [
      {
        key: 'steam_or_red_gauge',
        label:
          'Is steam visible or is the temperature warning light solid red?',
        escalate_to: 'DO_NOT_DRIVE',
      },
    ],
  },
  {
    id: 'cooling-ac-warm',
    category: 'COOLING_AC',
    label: 'A/C blowing warm air',
    plain_description:
      'Cabin vents blow ambient or warm air when A/C is switched to maximum cold.',
    base_safety_level: 'SERVICE_SOON',
    followups: [
      {
        key: 'defrost_weak',
        label: 'Is windshield defogging/defrost also weak?',
      },
    ],
  },
  {
    id: 'maint-fluid-leak',
    category: 'COOLING_AC',
    label: 'Active fuel smell or heavy fluid puddle under car',
    plain_description:
      'Strong raw gasoline odor or fresh dripping oil, coolant, or transmission fluid.',
    base_safety_level: 'DO_NOT_DRIVE',
    followups: [
      {
        key: 'fuel_smell',
        label: 'Do you smell raw gasoline inside or around the car?',
        escalate_to: 'DO_NOT_DRIVE',
      },
    ],
  },
  {
    id: 'battery-no-crank',
    category: 'BATTERY_ELECTRICAL',
    label: "Clicking or won't crank",
    plain_description:
      'Turning key or pressing Start produces rapid clicking or silence.',
    base_safety_level: 'SERVICE_SOON',
    followups: [
      {
        key: 'battery_light_driving',
        label: 'Did the red battery light stay on while driving before it died?',
      },
    ],
  },
  {
    id: 'battery-slow-crank',
    category: 'BATTERY_ELECTRICAL',
    label: 'Slow start, dimming lights, or battery warning light',
    plain_description:
      'Engine cranks sluggishly in the morning or charging/electrical warnings flicker.',
    base_safety_level: 'SERVICE_SOON',
    followups: [
      {
        key: 'battery_warning_solid',
        label: 'Is the battery/charging light solid while driving?',
        escalate_to: 'DO_NOT_DRIVE',
      },
    ],
  },
  {
    id: 'steering-clunk-pull',
    category: 'STEERING_SUSPENSION',
    label: 'Clunk over bumps or pulling to one side',
    plain_description:
      'Knock/rattle from front end over driveways or steering wheel sits off-center.',
    base_safety_level: 'SERVICE_SOON',
    followups: [
      {
        key: 'severe_wheel_wobble',
        label: 'Does the steering wheel jerk or wobble violently?',
        escalate_to: 'DO_NOT_DRIVE',
      },
    ],
  },
  {
    id: 'steering-vibration',
    category: 'STEERING_SUSPENSION',
    label: 'Vibration at highway speed or uneven tire wear',
    plain_description:
      'Steady hum, seat/steering vibration above 50 mph, or feathered tire shoulders.',
    base_safety_level: 'SERVICE_SOON',
    followups: [
      {
        key: 'tire_bulge',
        label: 'Can you see a bulge, cord, or flat tire?',
        escalate_to: 'DO_NOT_DRIVE',
      },
    ],
  },
  {
    id: 'transmission-slipping',
    category: 'MAINTENANCE_TIRES',
    label: 'Transmission slipping, harsh shifting, or delayed engagement',
    plain_description:
      'RPM flares between gears, shudder on acceleration, or hesitation going into Drive/Reverse.',
    base_safety_level: 'SERVICE_SOON',
    followups: [
      {
        key: 'no_forward_gear',
        label: 'Will the vehicle not move forward or backward in gear?',
        escalate_to: 'DO_NOT_DRIVE',
      },
    ],
  },
  {
    id: 'maint-oil-service',
    category: 'MAINTENANCE_TIRES',
    label: 'Scheduled synthetic oil service & safety inspection',
    plain_description:
      'Routine oil & filter maintenance interval with multi-point Digital Vehicle Inspection.',
    base_safety_level: 'ROUTINE',
    followups: [],
  },
];
