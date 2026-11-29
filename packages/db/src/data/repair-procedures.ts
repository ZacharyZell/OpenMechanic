import type {
  ProcedureCaution,
  ProcedureStep,
  ProcedureSystemCategory,
  ProcedureTorqueSpec,
} from '@openmechanic/contracts';

export interface BuiltInRepairProcedureSeed {
  title: string;
  systemCategory: ProcedureSystemCategory;
  make: string | null;
  model: string | null;
  yearFrom: number | null;
  yearTo: number | null;
  engine: string | null;
  estimatedHours: number;
  specialTools: string[];
  torqueSpecs: ProcedureTorqueSpec[];
  cautions: ProcedureCaution[];
  steps: ProcedureStep[];
}

/**
 * 12 generic automotive SOP templates (17 U.S.C. § 102(b) standard service principles).
 */
export const BUILT_IN_REPAIR_PROCEDURES: readonly BuiltInRepairProcedureSeed[] = [
  {
    title: 'Disc Brake Pad & Rotor Replacement (Front/Rear)',
    systemCategory: 'BRAKES',
    make: null,
    model: null,
    yearFrom: 2005,
    yearTo: 2026,
    engine: null,
    estimatedHours: 1.5,
    specialTools: ['Caliper Piston Compressor', 'Dial Indicator', 'Calibrated Torque Wrench', 'Wire Hub Brush'],
    torqueSpecs: [
      { fastener: 'Caliper Anchor Bracket Bolts', spec_ft_lb: 85, spec_nm: 115, sequence_note: 'Apply medium threadlocker if specified', step_number: 4 },
      { fastener: 'Caliper Slide Pin Bolts', spec_ft_lb: 26, spec_nm: 35, sequence_note: 'Hold slide pin flat while torquing', step_number: 5 },
      { fastener: 'Wheel Lug Nuts', spec_ft_lb: 100, spec_nm: 135, sequence_note: 'Star crisscross pattern on ground', step_number: 6 },
    ],
    cautions: [
      { severity: 'WARNING', text: 'Support vehicle with rated jack stands before removing wheel assemblies. Never rely on a hydraulic jack alone.' },
      { severity: 'CAUTION', text: 'Monitor master cylinder reservoir level before retracting caliper pistons to prevent brake fluid overflow onto painted surfaces.' },
    ],
    steps: [
      { step_number: 1, title: 'Lift, Wheel Removal & Initial Check', instruction: 'Verify lug nut socket fitment, raise vehicle safely, remove road wheels, and inspect flexible brake hoses for cracking or seepage.', tool_hint: '2-post lift / jack stands' },
      { step_number: 2, title: 'Remove Caliper & Anchor Bracket', instruction: 'Unbolt slide pins, hang caliper securely with S-hook so hose is never strained, and remove anchor bracket bolts and worn rotor.', tool_hint: 'S-hook hanger' },
      { step_number: 3, title: 'Hub Face Prep & Lateral Runout Check', instruction: 'Clean wheel hub flange rust thoroughly with a wire brush, install new rotor cleanly, and confirm hub/rotor runout is within 0.002 in (0.05 mm).', tool_hint: 'Dial Indicator' },
      { step_number: 4, title: 'Reinstall Anchor Bracket & Hardware', instruction: 'Clean bracket abutment channels, install new stainless abutment clips, and torque anchor bracket bolts to specification.', torque_key: 'Caliper Anchor Bracket Bolts', tool_hint: 'Torque Wrench' },
      { step_number: 5, title: 'Compress Piston, Install Pads & Caliper', instruction: 'Retract piston smoothly (rotate-in if rear EPB/ratchet type), install new pads, lubricate slide pins with silicone grease, and torque slide pin bolts.', torque_key: 'Caliper Slide Pin Bolts', tool_hint: 'Caliper Piston Compressor' },
      { step_number: 6, title: 'Torque Wheels & Pump Pedal Before Shift', instruction: 'Install wheel nuts hand-tight, lower vehicle, torque lugs in star pattern, and pump brake pedal slowly until firm before road test.', torque_key: 'Wheel Lug Nuts', verification_note: 'Verify firm pedal and perform burnish stops per customer safety notes.' },
    ],
  },
  {
    title: 'Brake Caliper Slide Pin & Bracket Hardware Service',
    systemCategory: 'BRAKES',
    make: null,
    model: null,
    yearFrom: 2005,
    yearTo: 2026,
    engine: null,
    estimatedHours: 0.7,
    specialTools: ['Silicone High-Temp Pin Grease', 'Small Bore File / Wire Brush', 'Torque Wrench'],
    torqueSpecs: [
      { fastener: 'Caliper Guide Pin Bolts', spec_ft_lb: 26, spec_nm: 35, sequence_note: null, step_number: 3 },
      { fastener: 'Wheel Lug Nuts', spec_ft_lb: 100, spec_nm: 135, sequence_note: 'Star pattern', step_number: 4 },
    ],
    cautions: [
      { severity: 'CAUTION', text: 'Use silicone dielectric/brake pin lubricant only; petroleum grease swells EPDM rubber pin boots and causes seizure.' },
    ],
    steps: [
      { step_number: 1, title: 'Extract & Inspect Slide Pins', instruction: 'Remove guide pins, wipe old degraded grease, and inspect pins for pitting or corrosion.', tool_hint: 'Shop towels' },
      { step_number: 2, title: 'Clean Bores & Resurface Abutments', instruction: 'Clean bracket pin bores, inspect rubber boots for tears, remove rust scale beneath pad abutment clips, and coat clips lightly.', tool_hint: 'Bore brush' },
      { step_number: 3, title: 'Lubricate Pins & Reassemble Caliper', instruction: 'Apply thin even film of silicone pin grease, bleed trapped air out of pin boots, and torque guide pin bolts.', torque_key: 'Caliper Guide Pin Bolts' },
      { step_number: 4, title: 'Verify Pad Float & Wheel Torque', instruction: 'Confirm pads slide freely without binding, reinstall wheels, and torque lugs in star sequence.', torque_key: 'Wheel Lug Nuts' },
    ],
  },
  {
    title: 'Serpentine Drive Belt & Tensioner Replacement',
    systemCategory: 'ENGINE',
    make: null,
    model: null,
    yearFrom: 2005,
    yearTo: 2026,
    engine: null,
    estimatedHours: 1.0,
    specialTools: ['Serpentine Belt Tensioner Bar', 'Torque Wrench', 'Inspection Mirror'],
    torqueSpecs: [
      { fastener: 'Belt Tensioner Mounting Bolt', spec_ft_lb: 32, spec_nm: 43, sequence_note: null, step_number: 3 },
      { fastener: 'Idler Pulley Center Bolt', spec_ft_lb: 35, spec_nm: 47, sequence_note: null, step_number: 3 },
    ],
    cautions: [
      { severity: 'WARNING', text: 'Disconnect negative battery terminal when working adjacent to high-current alternator B+ posts or electric fans.' },
    ],
    steps: [
      { step_number: 1, title: 'Document Routing & Release Tension', instruction: 'Verify routing decal (or sketch layout), rotate tensioner arm smoothly against spring stop, and remove old belt.', tool_hint: 'Serpentine Belt Bar' },
      { step_number: 2, title: 'Inspect All Pulley Bearings', instruction: 'Spin idler, alternator, water pump, and A/C clutch pulleys by hand checking for roughness, axial play, or wobble.' },
      { step_number: 3, title: 'Replace Tensioner & Idler Hardware', instruction: 'Remove worn tensioner/idler assembly, align locating dowel pin cleanly, and torque mounting fasteners.', torque_key: 'Belt Tensioner Mounting Bolt' },
      { step_number: 4, title: 'Install New Belt & Verify Rib Alignment', instruction: 'Route belt cleanly around crank and accessories, confirm ribs seat fully inside every groove, and inspect alignment while idling.' },
    ],
  },
  {
    title: 'Cooling System Drain, Vacuum Fill & Air Bleed',
    systemCategory: 'COOLING',
    make: null,
    model: null,
    yearFrom: 2005,
    yearTo: 2026,
    engine: null,
    estimatedHours: 1.2,
    specialTools: ['Pneumatic Cooling Vacuum Filler', 'Pressure Tester', 'Infrared Thermometer'],
    torqueSpecs: [
      { fastener: 'Radiator Drain Petcock / Bleed Screw', spec_in_lb: 35, spec_nm: 4, sequence_note: 'Snug gently to avoid O-ring shear', step_number: 4 },
    ],
    cautions: [
      { severity: 'WARNING', text: 'Never remove radiator or surge tank cap while coolant temperature exceeds 120F or system remains pressurized.' },
    ],
    steps: [
      { step_number: 1, title: 'Drain Old Coolant & Check Freeze Point', instruction: 'Collect old coolant in sealed drain pan for recycling and inspect hoses/clamps for swelling or crusting.' },
      { step_number: 2, title: 'Pull Vacuum & Hold-Test for Leaks', instruction: 'Install vacuum fill adapter, pull -22 to -25 inHg vacuum, close valve, and monitor gauge 60 seconds to confirm zero leaks.', tool_hint: 'Pneumatic Cooling Vacuum Filler' },
      { step_number: 3, title: 'Vacuum-Draw Premixed OEM-Spec Coolant', instruction: 'Verify OEM chemistry compatibility, immerse draw hose in fresh coolant, and open fill valve cleanly without introducing air.' },
      { step_number: 4, title: 'Thermal Cycle & Fan Verification', instruction: 'Set cabin heater MAX HEAT, bring engine to operating temp, verify thermostat opens and cooling fans cycle normally.', torque_key: 'Radiator Drain Petcock / Bleed Screw', verification_note: 'Re-check cold level next morning.' },
    ],
  },
  {
    title: 'Alternator R&R & Charging System Output Verification',
    systemCategory: 'CHARGING_STARTING',
    make: null,
    model: null,
    yearFrom: 2005,
    yearTo: 2026,
    engine: null,
    estimatedHours: 1.6,
    specialTools: ['Digital Multimeter', 'DC Amp Clamp', 'Torque Wrench'],
    torqueSpecs: [
      { fastener: 'Alternator Mounting Bolts', spec_ft_lb: 36, spec_nm: 49, sequence_note: null, step_number: 3 },
      { fastener: 'Alternator B+ Output Nut', spec_in_lb: 85, spec_nm: 10, sequence_note: 'Do not over-torque insulated stud', step_number: 4 },
    ],
    cautions: [
      { severity: 'WARNING', text: 'Disconnect negative battery cable first to avoid shorting B+ cable wrench to engine block.' },
    ],
    steps: [
      { step_number: 1, title: 'Battery Isolation & Pre-Test', instruction: 'Confirm battery state of charge >= 12.4V before R&R and disconnect negative battery terminal.' },
      { step_number: 2, title: 'Remove Belt, Plugs & Mounting Hardware', instruction: 'Release belt tension, unplug regulator connector cleanly, remove B+ protective boot and nut, and extract unit.' },
      { step_number: 3, title: 'Install Replacement Alternator', instruction: 'Seat mounting bushings cleanly and torque main mounting bolts to specification.', torque_key: 'Alternator Mounting Bolts' },
      { step_number: 4, title: 'Attach B+ Lug, Belt & Load Test', instruction: 'Torque B+ nut gently without twisting stud, reinstall boot and belt, reconnect battery, and measure 13.8-14.7V loaded.', torque_key: 'Alternator B+ Output Nut', verification_note: 'Verify AC ripple < 100 mV and voltage drop < 0.3V.' },
    ],
  },
  {
    title: 'Battery Load, Cranking & Alternator Ripple Test',
    systemCategory: 'CHARGING_STARTING',
    make: null,
    model: null,
    yearFrom: 2000,
    yearTo: 2026,
    engine: null,
    estimatedHours: 0.5,
    specialTools: ['Conductance Battery Analyzer', 'True-RMS Multimeter', 'Torque Wrench'],
    torqueSpecs: [
      { fastener: 'Battery Terminal Clamp Nuts', spec_in_lb: 65, spec_nm: 7.5, sequence_note: null, step_number: 4 },
      { fastener: 'Battery Hold-Down Bracket', spec_ft_lb: 9, spec_nm: 12, sequence_note: null, step_number: 4 },
    ],
    cautions: [
      { severity: 'WARNING', text: 'Batteries emit explosive hydrogen gas; keep sparks/open flames clear and wear eye protection.' },
    ],
    steps: [
      { step_number: 1, title: 'Measure Open-Circuit Voltage & CCA', instruction: 'Remove surface charge if recently driven, test cold cranking amps directly on lead posts (not clamp bolts).' },
      { step_number: 2, title: 'Cranking Voltage & Starter Draw Test', instruction: 'Disable fuel/ignition if needed or observe cranking voltage; verify >= 10.2V during starter engagement.' },
      { step_number: 3, title: 'Loaded Charging & Diode Ripple Test', instruction: 'Switch headlights and blower HIGH at 2,000 RPM; confirm voltage stays >= 13.5V and AC ripple < 0.10 VAC.' },
      { step_number: 4, title: 'Clean Clamps & Torque Hold-Down', instruction: 'Brush terminal oxidation, apply anti-corrosion felt pads, and torque terminal clamps & hold-down.', torque_key: 'Battery Terminal Clamp Nuts' },
    ],
  },
  {
    title: 'Ignition Coils & Spark Plug Replacement',
    systemCategory: 'IGNITION',
    make: null,
    model: null,
    yearFrom: 2005,
    yearTo: 2026,
    engine: null,
    estimatedHours: 1.4,
    specialTools: ['Magnetic Spark Plug Socket', 'Compressed Air Blow Gun', 'In-Lb Torque Wrench', 'Feeler Gauge'],
    torqueSpecs: [
      { fastener: 'Spark Plugs (Aluminum Head, Taper/Gasket)', spec_ft_lb: 15, spec_nm: 20, sequence_note: 'Thread dry on plated shells unless OEM requires anti-seize', step_number: 3 },
      { fastener: 'Ignition Coil Hold-Down Bolts', spec_in_lb: 80, spec_nm: 9, sequence_note: null, step_number: 4 },
    ],
    cautions: [
      { severity: 'CAUTION', text: 'Allow aluminum cylinder heads to cool before removing or torquing spark plugs to prevent thread galling.' },
    ],
    steps: [
      { step_number: 1, title: 'Blow Out Spark Plug Wells', instruction: 'Unplug coil connectors cleanly, remove coil bolts, extract coils, and blow debris out of wells before removing plugs.' },
      { step_number: 2, title: 'Remove Old Plugs & Check Gap Carefully', instruction: 'Remove old plugs inspecting insulators for oil or carbon fouling; verify new iridium/platinum gap without prying center electrode.' },
      { step_number: 3, title: 'Hand-Start & Torque Spark Plugs', instruction: 'Start every plug carefully by hand 4+ turns before attaching ratchet, then torque to spec.', torque_key: 'Spark Plugs (Aluminum Head, Taper/Gasket)' },
      { step_number: 4, title: 'Seat Coils with Dielectric Grease & Scan', instruction: 'Apply light dielectric grease inside boot tips, seat coils, torque bolts, and clear/monitor misfire counters.', torque_key: 'Ignition Coil Hold-Down Bolts' },
    ],
  },
  {
    title: 'Automatic Transmission Drain & Fill (Thermal Level Procedure)',
    systemCategory: 'DRIVETRAIN',
    make: null,
    model: null,
    yearFrom: 2008,
    yearTo: 2026,
    engine: null,
    estimatedHours: 1.1,
    specialTools: ['OBD-II Scan Tool (TFT Live Data)', 'Fluid Transfer Pump', 'Calibrated Drain Pan', 'Torque Wrench'],
    torqueSpecs: [
      { fastener: 'Transmission Drain Plug', spec_ft_lb: 29, spec_nm: 39, sequence_note: 'Replace crush washer every service', step_number: 2 },
      { fastener: 'Transmission Level Check Plug', spec_ft_lb: 15, spec_nm: 20, sequence_note: 'Check ONLY within OEM TFT window', step_number: 4 },
    ],
    cautions: [
      { severity: 'CAUTION', text: 'Never drain transmission fluid without verifying exact fill port accessibility and fluid specification first.' },
    ],
    steps: [
      { step_number: 1, title: 'Verify Fill Access & Fluid Chemistry', instruction: 'Confirm fill plug opens freely and match OEM ATF specification (WS / DW-1 / LV / ULV).' },
      { step_number: 2, title: 'Drain & Measure Extracted Volume', instruction: 'Drain fluid into graduated container, inspect magnetic plug debris, install new crush washer, and torque drain plug.', torque_key: 'Transmission Drain Plug' },
      { step_number: 3, title: 'Refill Initial Volume & Cycle Gears', instruction: 'Pump fresh ATF equal to measured drain volume + 0.5 qt, start engine, shift P-R-N-D pausing 3 seconds per detent.' },
      { step_number: 4, title: 'Set Exact Thermal Overflow Level', instruction: 'Watch live scan TFT (typically 95F - 113F), pull check plug until stream slows to a thin drip, then install & torque check plug.', torque_key: 'Transmission Level Check Plug' },
    ],
  },
  {
    title: 'PCV Valve & Intake Vacuum Smoke Leak Test',
    systemCategory: 'EMISSIONS_EVAP',
    make: null,
    model: null,
    yearFrom: 2004,
    yearTo: 2026,
    engine: null,
    estimatedHours: 0.8,
    specialTools: ['Diagnostic Smoke Machine', 'OBD-II Fuel Trim Scanner', 'Torque Wrench'],
    torqueSpecs: [
      { fastener: 'Intake / PCV Flange Fasteners', spec_in_lb: 88, spec_nm: 10, sequence_note: 'Do not crush composite manifold bosses', step_number: 4 },
    ],
    cautions: [
      { severity: 'CAUTION', text: 'Disconnect MAF duct cleanly and regulate smoke pressure <= 1.5 PSI for intake/EVAP protection.' },
    ],
    steps: [
      { step_number: 1, title: 'Record Baseline STFT & LTFT', instruction: 'Capture short-term and long-term fuel trims at idle and 2,500 RPM before disturbing intake ducts.' },
      { step_number: 2, title: 'Introduce Low-Pressure Diagnostic Smoke', instruction: 'Seal airbox throat with intake cone and observe throttle shaft, PCV hoses, brake booster line, and manifold gaskets.', tool_hint: 'Diagnostic Smoke Machine' },
      { step_number: 3, title: 'Verify PCV Check-Ball & Diaphragm', instruction: 'Inspect PCV valve for free rattle (or torn valve-cover diaphragm vacuum pull) and replace cracked hoses.' },
      { step_number: 4, title: 'Re-Smoke & Confirm Normalized Fuel Trims', instruction: 'Torque disturbed clamps/flanges, re-smoke to verify zero leaks, reset KAM if required, and confirm trims within +/-5%.', torque_key: 'Intake / PCV Flange Fasteners' },
    ],
  },
  {
    title: 'Bolt-In Wheel Hub & Bearing Assembly R&R',
    systemCategory: 'SUSPENSION_HUB',
    make: null,
    model: null,
    yearFrom: 2005,
    yearTo: 2026,
    engine: null,
    estimatedHours: 1.8,
    specialTools: ['Hub Puller / Slide Hammer', 'Large Axle Nut Torque Wrench', 'Dial Indicator'],
    torqueSpecs: [
      { fastener: 'Hub Mounting Bolts (to Knuckle)', spec_ft_lb: 92, spec_nm: 125, sequence_note: null, step_number: 3 },
      { fastener: 'CV Axle Spindle Nut (New)', spec_ft_lb: 175, spec_nm: 237, sequence_note: 'Torque with wheel on ground or hub lock bar; never spin un-torqued bearing', step_number: 4 },
      { fastener: 'Wheel Lug Nuts', spec_ft_lb: 100, spec_nm: 135, sequence_note: 'Star pattern', step_number: 5 },
    ],
    cautions: [
      { severity: 'WARNING', text: 'Always replace single-use staked or prevailing-torque axle nuts; never re-use stretched spindle nuts.' },
    ],
    steps: [
      { step_number: 1, title: 'Unbolt Brake Assembly & ABS Sensor', instruction: 'Remove wheel, caliper, bracket, and rotor; unplug or safely unbolt wheel speed sensor before hub extraction.' },
      { step_number: 2, title: 'Push Axle Splines & Extract Hub', instruction: 'Loosen axle nut, push CV stub shaft cleanly inward, remove hub bolts, and extract corroded hub cleanly without damaging knuckle bore.' },
      { step_number: 3, title: 'Clean Knuckle Bore & Torque New Hub', instruction: 'Remove galvanic corrosion inside steering knuckle bore, apply thin anti-seize only on outer flange pilot, and torque hub bolts.', torque_key: 'Hub Mounting Bolts (to Knuckle)' },
      { step_number: 4, title: 'Install & Torque New Axle Spindle Nut', instruction: 'Install new axle nut, torque to exact spec while holding hub stationary, and stake lock collar if equipped.', torque_key: 'CV Axle Spindle Nut (New)' },
      { step_number: 5, title: 'Reinstall Brakes, Wheel & Verify ABS Signal', instruction: 'Reassemble brakes to spec, torque wheel lugs, and test drive monitoring live wheel speed sensor waveforms.', torque_key: 'Wheel Lug Nuts' },
    ],
  },
  {
    title: 'Engine Oil & Filter Service + Drain Plug Torque SOP',
    systemCategory: 'MAINTENANCE',
    make: null,
    model: null,
    yearFrom: 2005,
    yearTo: 2026,
    engine: null,
    estimatedHours: 0.5,
    specialTools: ['Oil Filter Cap Wrench', 'Calibrated Torque Wrench', 'Fluid Measure Dispenser'],
    torqueSpecs: [
      { fastener: 'Engine Oil Drain Plug', spec_ft_lb: 27, spec_nm: 37, sequence_note: 'Install fresh crush washer/O-ring', step_number: 2 },
      { fastener: 'Cartridge Oil Filter Housing', spec_ft_lb: 18, spec_nm: 25, sequence_note: 'Lubricate new O-rings with clean engine oil', step_number: 3 },
    ],
    cautions: [
      { severity: 'CAUTION', text: 'Verify old spin-on filter rubber gasket did not stick to the engine block before installing the new filter.' },
    ],
    steps: [
      { step_number: 1, title: 'Pre-Check Viscosity & Drain Oil Warm', instruction: 'Verify exact spec in Vehicle Specs Lookup, loosen fill cap, and drain old oil cleanly into waste oil tank.' },
      { step_number: 2, title: 'Replace Gasket & Torque Drain Plug', instruction: 'Clean pan mating boss, install new drain gasket/crush washer, and torque plug to exact spec.', torque_key: 'Engine Oil Drain Plug' },
      { step_number: 3, title: 'Install New Filter & O-Rings', instruction: 'Clean filter pad, verify old gasket is removed, lube new O-rings, and torque cartridge housing or tighten spin-on 3/4 turn past seat.', torque_key: 'Cartridge Oil Filter Housing' },
      { step_number: 4, title: 'Fill Spec Quantity, Leak-Check & Reset Monitor', instruction: 'Fill exact specified quarts, idle 30 seconds until oil pressure light clears, check level after 2 minutes settle, and reset OLM.' },
    ],
  },
  {
    title: 'Oxygen (O2 / A/F) Sensor Replacement & Circuit Check',
    systemCategory: 'EMISSIONS_EVAP',
    make: null,
    model: null,
    yearFrom: 2005,
    yearTo: 2026,
    engine: null,
    estimatedHours: 0.9,
    specialTools: ['Slotted O2 Sensor Socket', 'Multimeter', 'Thread Chaser', 'Torque Wrench'],
    torqueSpecs: [
      { fastener: 'O2 / Air-Fuel Ratio Sensor Bung', spec_ft_lb: 30, spec_nm: 41, sequence_note: 'Use high-temp sensor-safe nickel anti-seize sparingly on threads only', step_number: 3 },
    ],
    cautions: [
      { severity: 'CAUTION', text: 'Keep silicone sealants, brake cleaner, and excess anti-seize strictly away from the sensor vent slits and sensing tip.' },
    ],
    steps: [
      { step_number: 1, title: 'Verify Heater Resistance & Connector Voltage', instruction: 'Measure heater coil continuity (typically 2 - 14 ohms cold) and verify 12V heater feed / ECM pulse ground before replacing.' },
      { step_number: 2, title: 'Remove Old Sensor & Chase Bung Threads', instruction: 'Apply penetrating oil if warm, extract old sensor with slotted socket, and clean exhaust bung threads gently.' },
      { step_number: 3, title: 'Install & Torque Replacement Sensor', instruction: 'Hand-thread new sensor smoothly, route harness cleanly away from manifold heat, clip grommets, and torque sensor.', torque_key: 'O2 / Air-Fuel Ratio Sensor Bung' },
      { step_number: 4, title: 'Verify Live Equivalence Ratio / Switching', instruction: 'Clear DTCs, idle to closed loop, and verify smooth downstream voltage (<0.75V steady) or upstream lambda ~1.00 response.' },
    ],
  },
];
