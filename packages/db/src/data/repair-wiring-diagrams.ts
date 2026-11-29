import type {
  WiringPinoutEntry,
  WiringSystemCategory,
  WiringWireLegendEntry,
} from '@openmechanic/contracts';

export interface BuiltInWiringDiagramSeed {
  title: string;
  systemCategory: WiringSystemCategory;
  make: string | null;
  model: string | null;
  yearFrom: number | null;
  yearTo: number | null;
  engine: string | null;
  svgContent: string;
  pinouts: WiringPinoutEntry[];
  wireLegend: WiringWireLegendEntry[];
}

/**
 * Five original Apache-2.0 generic automotive electrical schematics (17 U.S.C. § 102(b)).
 * All interactive wire segments carry `[data-wire-id="..."]` attributes matching `pinouts` & `wireLegend`.
 */
export const BUILT_IN_WIRING_DIAGRAMS: readonly BuiltInWiringDiagramSeed[] = [
  {
    title: 'OBD-II J1962 16-Pin DLC Pinout & Bus Topology',
    systemCategory: 'OBD_DLC',
    make: null,
    model: null,
    yearFrom: 1996,
    yearTo: 2026,
    engine: null,
    svgContent: `<svg viewBox="0 0 760 400" xmlns="http://www.w3.org/2000/svg">
  <title>OBD-II J1962 16-Pin DLC Pinout and Bus Topology</title>
  <rect x="24" y="24" width="220" height="352" rx="10" fill="none" stroke="currentColor" stroke-width="2"/>
  <text x="134" y="52" text-anchor="middle" font-family="monospace" font-size="14" font-weight="bold" fill="currentColor">SAE J1962 DLC</text>
  <rect x="44" y="72" width="180" height="118" rx="6" fill="none" stroke="currentColor" stroke-width="1.5"/>
  <text x="134" y="94" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">1  2  3  4  5  6  7  8</text>
  <text x="134" y="138" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">9 10 11 12 13 14 15 16</text>
  <circle cx="80" cy="112" r="5" fill="#0f172a" data-pin-id="PIN-4"/>
  <circle cx="102" cy="112" r="5" fill="#475569" data-pin-id="PIN-5"/>
  <circle cx="124" cy="112" r="5" fill="#2563eb" data-pin-id="PIN-6"/>
  <circle cx="146" cy="112" r="5" fill="#d97706" data-pin-id="PIN-7"/>
  <circle cx="124" cy="156" r="5" fill="#16a34a" data-pin-id="PIN-14"/>
  <circle cx="188" cy="156" r="5" fill="#dc2626" data-pin-id="PIN-16"/>
  <rect x="520" y="34" width="210" height="64" rx="8" fill="none" stroke="currentColor" stroke-width="2"/>
  <text x="625" y="64" text-anchor="middle" font-family="monospace" font-size="13" font-weight="bold" fill="currentColor">BATT+ / DLC FUSE 10A</text>
  <text x="625" y="84" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">Constant 12.6V Hot All Times</text>
  <rect x="520" y="122" width="210" height="84" rx="8" fill="none" stroke="currentColor" stroke-width="2"/>
  <text x="625" y="156" text-anchor="middle" font-family="monospace" font-size="13" font-weight="bold" fill="currentColor">ECM / GATEWAY CAN</text>
  <text x="625" y="178" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">ISO 15765-4 High Speed Bus</text>
  <rect x="520" y="232" width="210" height="58" rx="8" fill="none" stroke="currentColor" stroke-width="2"/>
  <text x="625" y="264" text-anchor="middle" font-family="monospace" font-size="12" font-weight="bold" fill="currentColor">K-LINE / LEGACY ISO 9141</text>
  <rect x="520" y="310" width="210" height="64" rx="8" fill="none" stroke="currentColor" stroke-width="2"/>
  <text x="625" y="340" text-anchor="middle" font-family="monospace" font-size="13" font-weight="bold" fill="currentColor">G100 CHASSIS &amp; SIGNAL GND</text>
  <path d="M 244 72 L 520 72" stroke="#dc2626" stroke-width="4" fill="none" stroke-linecap="round" data-wire-id="W_DLC_BATT" data-color="RED"/>
  <text x="380" y="64" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">Pin 16: B+ 12V (RED 18 AWG)</text>
  <path d="M 244 146 L 520 146" stroke="#2563eb" stroke-width="4" fill="none" stroke-linecap="round" data-wire-id="W_CAN_HIGH" data-color="BLU"/>
  <text x="380" y="138" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">Pin 6: CAN High (BLU 20 AWG ~2.6V)</text>
  <path d="M 244 186 L 520 186" stroke="#16a34a" stroke-width="4" fill="none" stroke-linecap="round" data-wire-id="W_CAN_LOW" data-color="GRN"/>
  <text x="380" y="178" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">Pin 14: CAN Low (GRN 20 AWG ~2.4V)</text>
  <path d="M 244 260 L 520 260" stroke="#d97706" stroke-width="3.5" fill="none" stroke-dasharray="8 4" stroke-linecap="round" data-wire-id="W_KLINE" data-color="YEL"/>
  <text x="380" y="252" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">Pin 7: K-Line / ISO 9141 (YEL 20 AWG)</text>
  <path d="M 244 326 L 520 326" stroke="#0f172a" stroke-width="4" fill="none" stroke-linecap="round" data-wire-id="W_CHASSIS_GND" data-color="BLK"/>
  <text x="380" y="318" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">Pin 4: Chassis Ground (BLK 18 AWG)</text>
  <path d="M 244 358 L 520 358" stroke="#64748b" stroke-width="3.5" fill="none" stroke-linecap="round" data-wire-id="W_SIGNAL_GND" data-color="BLK/WHT"/>
  <text x="380" y="350" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">Pin 5: Signal Ground (BLK/WHT 20 AWG)</text>
</svg>`,
    pinouts: [
      { connector_id: 'C_DLC_J1962', connector_name: 'OBD-II 16-Pin DLC', pin_number: '16', wire_id: 'W_DLC_BATT', wire_color: 'RED', circuit_name: 'Battery Positive (DLC Fuse 10A)', signal_type: 'POWER_12V', expected_voltage: '12.2V - 12.8V KOEO', expected_ohms: null, notes: 'Check fuse first if scan tool fails to power up.' },
      { connector_id: 'C_DLC_J1962', connector_name: 'OBD-II 16-Pin DLC', pin_number: '6', wire_id: 'W_CAN_HIGH', wire_color: 'BLU', circuit_name: 'HS-CAN High (+)', signal_type: 'DATA_BUS', expected_voltage: '2.5V - 3.5V active', expected_ohms: '60 ohms to Pin 14 (key off)', notes: 'Verify 60 ohms across pins 6 and 14 with battery disconnected.' },
      { connector_id: 'C_DLC_J1962', connector_name: 'OBD-II 16-Pin DLC', pin_number: '14', wire_id: 'W_CAN_LOW', wire_color: 'GRN', circuit_name: 'HS-CAN Low (-)', signal_type: 'DATA_BUS', expected_voltage: '1.5V - 2.5V active', expected_ohms: '60 ohms to Pin 6 (key off)', notes: '120 ohms indicates one open terminating resistor or broken bus branch.' },
      { connector_id: 'C_DLC_J1962', connector_name: 'OBD-II 16-Pin DLC', pin_number: '7', wire_id: 'W_KLINE', wire_color: 'YEL', circuit_name: 'ISO 9141 / KWP2000 K-Line', signal_type: 'SERIAL_DIAG', expected_voltage: '9V - 12V idle', expected_ohms: null, notes: 'Present on pre-2008 and select auxiliary modules.' },
      { connector_id: 'C_DLC_J1962', connector_name: 'OBD-II 16-Pin DLC', pin_number: '4', wire_id: 'W_CHASSIS_GND', wire_color: 'BLK', circuit_name: 'Chassis Ground G100', signal_type: 'GROUND', expected_voltage: '< 0.1V drop to B-', expected_ohms: '< 0.5 ohms to B-', notes: 'Primary power ground return.' },
      { connector_id: 'C_DLC_J1962', connector_name: 'OBD-II 16-Pin DLC', pin_number: '5', wire_id: 'W_SIGNAL_GND', wire_color: 'BLK/WHT', circuit_name: 'Signal Logic Ground', signal_type: 'GROUND_REF', expected_voltage: '< 0.05V drop to B-', expected_ohms: '< 0.5 ohms to Pin 4', notes: 'Clean reference ground for serial data transceivers.' },
    ],
    wireLegend: [
      { wire_id: 'W_DLC_BATT', color_code: 'RED', color_hex: '#dc2626', gauge_awg: '18 AWG', circuit_label: 'Constant 12V B+ Feed', fuse_rating: '10A' },
      { wire_id: 'W_CAN_HIGH', color_code: 'BLU', color_hex: '#2563eb', gauge_awg: '20 AWG', circuit_label: 'HS-CAN High (+)', fuse_rating: null },
      { wire_id: 'W_CAN_LOW', color_code: 'GRN', color_hex: '#16a34a', gauge_awg: '20 AWG', circuit_label: 'HS-CAN Low (-)', fuse_rating: null },
      { wire_id: 'W_KLINE', color_code: 'YEL', color_hex: '#d97706', gauge_awg: '20 AWG', circuit_label: 'ISO 9141 K-Line', fuse_rating: null },
      { wire_id: 'W_CHASSIS_GND', color_code: 'BLK', color_hex: '#0f172a', gauge_awg: '18 AWG', circuit_label: 'Chassis Ground', fuse_rating: null },
      { wire_id: 'W_SIGNAL_GND', color_code: 'BLK/WHT', color_hex: '#64748b', gauge_awg: '20 AWG', circuit_label: 'Signal Reference Ground', fuse_rating: null },
    ],
  },
  {
    title: 'Generic 12V Starter & Alternator Charging Circuit',
    systemCategory: 'CHARGING_STARTING',
    make: null,
    model: null,
    yearFrom: 2000,
    yearTo: 2026,
    engine: null,
    svgContent: `<svg viewBox="0 0 760 400" xmlns="http://www.w3.org/2000/svg">
  <title>Generic 12V Starter and Alternator Charging Circuit</title>
  <rect x="28" y="42" width="170" height="100" rx="8" fill="none" stroke="currentColor" stroke-width="2"/>
  <text x="113" y="84" text-anchor="middle" font-family="monospace" font-size="14" font-weight="bold" fill="currentColor">12V BATTERY</text>
  <text x="113" y="106" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">12.6V Resting / 14.2V Charge</text>
  <rect x="28" y="232" width="170" height="110" rx="8" fill="none" stroke="currentColor" stroke-width="2"/>
  <text x="113" y="276" text-anchor="middle" font-family="monospace" font-size="13" font-weight="bold" fill="currentColor">IGNITION &amp; ECM</text>
  <text x="113" y="298" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">Starter Relay + Alt Control</text>
  <rect x="520" y="38" width="210" height="120" rx="8" fill="none" stroke="currentColor" stroke-width="2"/>
  <text x="625" y="76" text-anchor="middle" font-family="monospace" font-size="14" font-weight="bold" fill="currentColor">ALTERNATOR (GEN)</text>
  <text x="625" y="98" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">B+ Stud / Sense / LIN Field</text>
  <rect x="520" y="228" width="210" height="124" rx="8" fill="none" stroke="currentColor" stroke-width="2"/>
  <text x="625" y="268" text-anchor="middle" font-family="monospace" font-size="14" font-weight="bold" fill="currentColor">STARTER MOTOR</text>
  <text x="625" y="290" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">B+ Lug + S-Terminal Solenoid</text>
  <path d="M 198 68 L 520 68" stroke="#dc2626" stroke-width="5" fill="none" stroke-linecap="round" data-wire-id="W_ALT_BPLUS" data-color="RED"/>
  <text x="360" y="58" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">Alt B+ Charge Cable (RED 4 AWG, Fusible Link 140A)</text>
  <path d="M 198 118 L 360 118 L 360 250 L 520 250" stroke="#b91c1c" stroke-width="5" fill="none" stroke-linecap="round" data-wire-id="W_STARTER_BATT" data-color="RED/BLK"/>
  <text x="360" y="240" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">Starter Main Feed (RED/BLK 2 AWG)</text>
  <path d="M 198 286 L 520 286" stroke="#d97706" stroke-width="3.5" fill="none" stroke-linecap="round" data-wire-id="W_START_SOLENOID" data-color="YEL"/>
  <text x="360" y="278" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">S-Terminal Crank Trigger (YEL 12 AWG, 30A Relay)</text>
  <path d="M 198 256 L 410 256 L 410 114 L 520 114" stroke="#2563eb" stroke-width="3.5" fill="none" stroke-linecap="round" data-wire-id="W_ALT_FIELD_CTRL" data-color="BLU"/>
  <text x="410" y="104" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">ECM Field PWM / LIN (BLU 20 AWG)</text>
  <path d="M 113 142 L 113 196 L 625 196 L 625 228" stroke="#0f172a" stroke-width="4" fill="none" stroke-linecap="round" data-wire-id="W_ENGINE_GROUND" data-color="BLK"/>
  <text x="360" y="188" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">Block-to-Chassis Ground Strap (BLK 4 AWG &lt;0.2V Drop)</text>
</svg>`,
    pinouts: [
      { connector_id: 'C_ALT_MAIN', connector_name: 'Alternator B+ & Regulator', pin_number: 'B+', wire_id: 'W_ALT_BPLUS', wire_color: 'RED', circuit_name: 'Alternator Output to Battery', signal_type: 'HIGH_CURRENT', expected_voltage: '13.8V - 14.7V running', expected_ohms: null, notes: 'Measure loaded voltage drop < 0.3V from B+ stud to battery + post.' },
      { connector_id: 'C_ALT_REG', connector_name: 'Alternator Regulator Plug', pin_number: '1', wire_id: 'W_ALT_FIELD_CTRL', wire_color: 'BLU', circuit_name: 'ECM Alternator Field Command', signal_type: 'PWM_LIN', expected_voltage: '5V / 12V PWM duty', expected_ohms: null, notes: 'Verify command signal before condemning alternator.' },
      { connector_id: 'C_START_SOL', connector_name: 'Starter Solenoid', pin_number: 'BATT', wire_id: 'W_STARTER_BATT', wire_color: 'RED/BLK', circuit_name: 'Starter Main Battery Cable', signal_type: 'HIGH_CURRENT', expected_voltage: '12.6V static / >= 10.5V cranking', expected_ohms: null, notes: 'Voltage drop during crank must be < 0.5V.' },
      { connector_id: 'C_START_SOL', connector_name: 'Starter Solenoid', pin_number: 'S', wire_id: 'W_START_SOLENOID', wire_color: 'YEL', circuit_name: 'Starter Relay Crank Trigger', signal_type: 'SWITCHED_12V', expected_voltage: '>= 11.0V in START', expected_ohms: null, notes: 'Powered via Starter Relay and Park/Neutral or Clutch switch.' },
      { connector_id: 'G_BLOCK', connector_name: 'Engine Block Ground', pin_number: 'G1', wire_id: 'W_ENGINE_GROUND', wire_color: 'BLK', circuit_name: 'Negative Return Strap', signal_type: 'GROUND', expected_voltage: '< 0.2V drop cranking', expected_ohms: '< 0.2 ohms', notes: 'Clean mating surfaces and torque mounting bolt cleanly.' },
    ],
    wireLegend: [
      { wire_id: 'W_ALT_BPLUS', color_code: 'RED', color_hex: '#dc2626', gauge_awg: '4 AWG', circuit_label: 'Alternator B+ Charge Feed', fuse_rating: '140A' },
      { wire_id: 'W_STARTER_BATT', color_code: 'RED/BLK', color_hex: '#b91c1c', gauge_awg: '2 AWG', circuit_label: 'Starter Main Cable', fuse_rating: null },
      { wire_id: 'W_START_SOLENOID', color_code: 'YEL', color_hex: '#d97706', gauge_awg: '12 AWG', circuit_label: 'Starter Solenoid S-Term', fuse_rating: '30A' },
      { wire_id: 'W_ALT_FIELD_CTRL', color_code: 'BLU', color_hex: '#2563eb', gauge_awg: '20 AWG', circuit_label: 'Regulator PWM/LIN', fuse_rating: null },
      { wire_id: 'W_ENGINE_GROUND', color_code: 'BLK', color_hex: '#0f172a', gauge_awg: '4 AWG', circuit_label: 'Engine Block Ground Strap', fuse_rating: null },
    ],
  },
  {
    title: 'CAN-Bus High/Low 60-Ohm Dual-Termination Network',
    systemCategory: 'NETWORK_CAN',
    make: null,
    model: null,
    yearFrom: 2006,
    yearTo: 2026,
    engine: null,
    svgContent: `<svg viewBox="0 0 760 400" xmlns="http://www.w3.org/2000/svg">
  <title>CAN-Bus Dual Termination Network</title>
  <rect x="28" y="88" width="150" height="210" rx="8" fill="none" stroke="currentColor" stroke-width="2"/>
  <text x="103" y="130" text-anchor="middle" font-family="monospace" font-size="13" font-weight="bold" fill="currentColor">ECM (TERM 1)</text>
  <text x="103" y="156" text-anchor="middle" font-family="monospace" font-size="12" fill="currentColor">120 Ohm</text>
  <rect x="305" y="34" width="150" height="72" rx="8" fill="none" stroke="currentColor" stroke-width="2"/>
  <text x="380" y="66" text-anchor="middle" font-family="monospace" font-size="12" font-weight="bold" fill="currentColor">TCM MODULE</text>
  <text x="380" y="86" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">Un-terminated Drop</text>
  <rect x="305" y="294" width="150" height="72" rx="8" fill="none" stroke="currentColor" stroke-width="2"/>
  <text x="380" y="326" text-anchor="middle" font-family="monospace" font-size="12" font-weight="bold" fill="currentColor">ABS / EBCM</text>
  <text x="380" y="346" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">Un-terminated Drop</text>
  <rect x="582" y="88" width="150" height="210" rx="8" fill="none" stroke="currentColor" stroke-width="2"/>
  <text x="657" y="130" text-anchor="middle" font-family="monospace" font-size="13" font-weight="bold" fill="currentColor">GATEWAY (TERM 2)</text>
  <text x="657" y="156" text-anchor="middle" font-family="monospace" font-size="12" fill="currentColor">120 Ohm</text>
  <path d="M 178 168 L 582 168" stroke="#2563eb" stroke-width="4" fill="none" stroke-linecap="round" data-wire-id="W_CAN_H_TRUNK" data-color="BLU"/>
  <path d="M 356 168 L 356 106" stroke="#2563eb" stroke-width="3" fill="none" data-wire-id="W_CAN_H_TRUNK" data-color="BLU"/>
  <path d="M 356 168 L 356 294" stroke="#2563eb" stroke-width="3" fill="none" data-wire-id="W_CAN_H_TRUNK" data-color="BLU"/>
  <text x="260" y="156" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">CAN-H Backbone (~2.5V-3.5V)</text>
  <path d="M 178 216 L 582 216" stroke="#16a34a" stroke-width="4" fill="none" stroke-linecap="round" data-wire-id="W_CAN_L_TRUNK" data-color="GRN"/>
  <path d="M 404 216 L 404 106" stroke="#16a34a" stroke-width="3" fill="none" data-wire-id="W_CAN_L_TRUNK" data-color="GRN"/>
  <path d="M 404 216 L 404 294" stroke="#16a34a" stroke-width="3" fill="none" data-wire-id="W_CAN_L_TRUNK" data-color="GRN"/>
  <text x="260" y="236" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">CAN-L Backbone (~1.5V-2.5V)</text>
  <path d="M 103 256 L 103 360 L 657 360 L 657 256" stroke="#7c3aed" stroke-width="3" fill="none" stroke-dasharray="6 4" data-wire-id="W_CAN_WAKEUP" data-color="VIO"/>
  <text x="530" y="378" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">Module Wake-Up / Ign Sense (VIO)</text>
</svg>`,
    pinouts: [
      { connector_id: 'C_CAN_BUS', connector_name: 'CAN Junction / Splice Pack', pin_number: '1', wire_id: 'W_CAN_H_TRUNK', wire_color: 'BLU', circuit_name: 'HS-CAN High Twisted Pair', signal_type: 'DIFF_HIGH', expected_voltage: '2.5V recessive / 3.5V dominant', expected_ohms: '60 ohms parallel to CAN-L', notes: 'Voltage > 4V indicates short to power; 0V indicates short to ground.' },
      { connector_id: 'C_CAN_BUS', connector_name: 'CAN Junction / Splice Pack', pin_number: '2', wire_id: 'W_CAN_L_TRUNK', wire_color: 'GRN', circuit_name: 'HS-CAN Low Twisted Pair', signal_type: 'DIFF_LOW', expected_voltage: '2.5V recessive / 1.5V dominant', expected_ohms: '60 ohms parallel to CAN-H', notes: '120 ohms reading indicates one open terminating module or broken trunk wire.' },
      { connector_id: 'C_CAN_BUS', connector_name: 'Gateway Ignition Wakeup', pin_number: '3', wire_id: 'W_CAN_WAKEUP', wire_color: 'VIO', circuit_name: 'Network Wake-Up Signal', signal_type: 'SWITCHED_12V', expected_voltage: '12V active / 0V sleep', expected_ohms: null, notes: 'Check before condemning U-code module communication faults.' },
    ],
    wireLegend: [
      { wire_id: 'W_CAN_H_TRUNK', color_code: 'BLU', color_hex: '#2563eb', gauge_awg: '20 AWG', circuit_label: 'HS-CAN High Twisted Pair', fuse_rating: null },
      { wire_id: 'W_CAN_L_TRUNK', color_code: 'GRN', color_hex: '#16a34a', gauge_awg: '20 AWG', circuit_label: 'HS-CAN Low Twisted Pair', fuse_rating: null },
      { wire_id: 'W_CAN_WAKEUP', color_code: 'VIO', color_hex: '#7c3aed', gauge_awg: '20 AWG', circuit_label: 'Module Wake-Up Sense', fuse_rating: '5A' },
    ],
  },
  {
    title: 'Dual Cooling Fan 3-Relay Series/Parallel Control Circuit',
    systemCategory: 'COOLING',
    make: null,
    model: null,
    yearFrom: 2002,
    yearTo: 2024,
    engine: null,
    svgContent: `<svg viewBox="0 0 760 400" xmlns="http://www.w3.org/2000/svg">
  <title>Dual Cooling Fan 3-Relay Control Circuit</title>
  <rect x="24" y="40" width="160" height="84" rx="8" fill="none" stroke="currentColor" stroke-width="2"/>
  <text x="104" y="78" text-anchor="middle" font-family="monospace" font-size="13" font-weight="bold" fill="currentColor">UNDERHOOD PDC</text>
  <text x="104" y="98" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">FAN1 30A / FAN2 30A</text>
  <rect x="24" y="230" width="160" height="106" rx="8" fill="none" stroke="currentColor" stroke-width="2"/>
  <text x="104" y="274" text-anchor="middle" font-family="monospace" font-size="13" font-weight="bold" fill="currentColor">ECM FAN DRIVERS</text>
  <text x="104" y="296" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">Low Speed / High Speed</text>
  <rect x="300" y="54" width="150" height="270" rx="8" fill="none" stroke="currentColor" stroke-width="2"/>
  <text x="375" y="88" text-anchor="middle" font-family="monospace" font-size="13" font-weight="bold" fill="currentColor">FAN RELAYS 1-3</text>
  <text x="375" y="136" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">K1: Primary Feed</text>
  <text x="375" y="200" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">K2: Series/Parallel</text>
  <text x="375" y="264" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">K3: Secondary Ground</text>
  <rect x="546" y="48" width="186" height="118" rx="8" fill="none" stroke="currentColor" stroke-width="2"/>
  <text x="639" y="102" text-anchor="middle" font-family="monospace" font-size="13" font-weight="bold" fill="currentColor">COOLING FAN #1</text>
  <text x="639" y="124" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">Main Radiator Fan</text>
  <rect x="546" y="220" width="186" height="118" rx="8" fill="none" stroke="currentColor" stroke-width="2"/>
  <text x="639" y="274" text-anchor="middle" font-family="monospace" font-size="13" font-weight="bold" fill="currentColor">COOLING FAN #2</text>
  <text x="639" y="296" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">A/C Condenser Fan</text>
  <path d="M 184 82 L 300 82" stroke="#dc2626" stroke-width="4" fill="none" data-wire-id="W_FAN_BATT" data-color="RED"/>
  <path d="M 450 96 L 546 96" stroke="#ea580c" stroke-width="4" fill="none" data-wire-id="W_FAN1_PWR" data-color="ORG"/>
  <path d="M 450 248 L 546 248" stroke="#2563eb" stroke-width="4" fill="none" data-wire-id="W_FAN2_PWR" data-color="BLU"/>
  <path d="M 184 264 L 300 264" stroke="#16a34a" stroke-width="3.5" fill="none" data-wire-id="W_ECM_FAN_LOW" data-color="GRN"/>
  <path d="M 184 304 L 300 304" stroke="#7c3aed" stroke-width="3.5" fill="none" data-wire-id="W_ECM_FAN_HIGH" data-color="VIO"/>
  <path d="M 639 166 L 639 194 L 732 194 L 732 372 L 375 372 L 375 324" stroke="#0f172a" stroke-width="4" fill="none" data-wire-id="W_FAN_GND" data-color="BLK"/>
  <text x="540" y="364" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">Dual Fan Ground Return</text>
</svg>`,
    pinouts: [
      { connector_id: 'C_FAN_PDC', connector_name: 'Cooling Fan Relay Box', pin_number: '30', wire_id: 'W_FAN_BATT', wire_color: 'RED', circuit_name: 'Fused Fan Main B+ Feed', signal_type: 'POWER_12V', expected_voltage: '12.6V constant', expected_ohms: null, notes: 'Twin 30A J-case fuses feed K1 and K3 contacts.' },
      { connector_id: 'C_FAN1', connector_name: 'Left/Main Fan Motor', pin_number: '1', wire_id: 'W_FAN1_PWR', wire_color: 'ORG', circuit_name: 'Fan #1 Positive Supply', signal_type: 'POWER_SWITCHED', expected_voltage: '~6V series low / 12V high', expected_ohms: null, notes: 'Low speed runs Fan 1 and Fan 2 in series (~6V each).' },
      { connector_id: 'C_FAN2', connector_name: 'Right/Condenser Fan Motor', pin_number: '1', wire_id: 'W_FAN2_PWR', wire_color: 'BLU', circuit_name: 'Fan #2 Positive Supply', signal_type: 'POWER_SWITCHED', expected_voltage: '12V in high speed', expected_ohms: null, notes: 'High speed switches K2/K3 to full parallel 12V operation.' },
      { connector_id: 'C_ECM_FAN', connector_name: 'ECM Relay Control', pin_number: 'A1', wire_id: 'W_ECM_FAN_LOW', wire_color: 'GRN', circuit_name: 'Low-Speed Relay Coil Ground', signal_type: 'LOW_SIDE_DRV', expected_voltage: '12V off / <0.5V commanded on', expected_ohms: null, notes: 'ECM pulls relay coil to ground at ~208F or A/C request.' },
      { connector_id: 'C_ECM_FAN', connector_name: 'ECM Relay Control', pin_number: 'A2', wire_id: 'W_ECM_FAN_HIGH', wire_color: 'VIO', circuit_name: 'High-Speed Relay Coil Ground', signal_type: 'LOW_SIDE_DRV', expected_voltage: '12V off / <0.5V commanded on', expected_ohms: null, notes: 'Active above ~221F ECT or high A/C head pressure.' },
    ],
    wireLegend: [
      { wire_id: 'W_FAN_BATT', color_code: 'RED', color_hex: '#dc2626', gauge_awg: '10 AWG', circuit_label: 'Fused 12V Fan Bus', fuse_rating: '30A' },
      { wire_id: 'W_FAN1_PWR', color_code: 'ORG', color_hex: '#ea580c', gauge_awg: '12 AWG', circuit_label: 'Fan #1 Motor Feed', fuse_rating: null },
      { wire_id: 'W_FAN2_PWR', color_code: 'BLU', color_hex: '#2563eb', gauge_awg: '12 AWG', circuit_label: 'Fan #2 Motor Feed', fuse_rating: null },
      { wire_id: 'W_ECM_FAN_LOW', color_code: 'GRN', color_hex: '#16a34a', gauge_awg: '20 AWG', circuit_label: 'ECM Low Speed Trigger', fuse_rating: null },
      { wire_id: 'W_ECM_FAN_HIGH', color_code: 'VIO', color_hex: '#7c3aed', gauge_awg: '20 AWG', circuit_label: 'ECM High Speed Trigger', fuse_rating: null },
      { wire_id: 'W_FAN_GND', color_code: 'BLK', color_hex: '#0f172a', gauge_awg: '10 AWG', circuit_label: 'Fan Chassis Ground', fuse_rating: null },
    ],
  },
  {
    title: 'Fuel Pump Relay & Inertia Cutoff Circuit',
    systemCategory: 'FUEL_SYSTEM',
    make: null,
    model: null,
    yearFrom: 1998,
    yearTo: 2026,
    engine: null,
    svgContent: `<svg viewBox="0 0 760 400" xmlns="http://www.w3.org/2000/svg">
  <title>Fuel Pump Relay and Inertia Cutoff Circuit</title>
  <rect x="28" y="48" width="160" height="90" rx="8" fill="none" stroke="currentColor" stroke-width="2"/>
  <text x="108" y="88" text-anchor="middle" font-family="monospace" font-size="13" font-weight="bold" fill="currentColor">FUEL PUMP FUSE</text>
  <text x="108" y="108" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">20A Constant B+</text>
  <rect x="28" y="236" width="160" height="90" rx="8" fill="none" stroke="currentColor" stroke-width="2"/>
  <text x="108" y="276" text-anchor="middle" font-family="monospace" font-size="13" font-weight="bold" fill="currentColor">ECM / PCM</text>
  <text x="108" y="296" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">2s Prime &amp; Run Driver</text>
  <rect x="268" y="104" width="144" height="140" rx="8" fill="none" stroke="currentColor" stroke-width="2"/>
  <text x="340" y="144" text-anchor="middle" font-family="monospace" font-size="13" font-weight="bold" fill="currentColor">FP RELAY</text>
  <text x="340" y="168" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">Pins 30 / 87</text>
  <text x="340" y="190" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">Pins 85 / 86</text>
  <rect x="460" y="114" width="108" height="72" rx="8" fill="none" stroke="currentColor" stroke-width="2"/>
  <text x="514" y="146" text-anchor="middle" font-family="monospace" font-size="12" font-weight="bold" fill="currentColor">INERTIA</text>
  <text x="514" y="166" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">CUTOFF SW</text>
  <rect x="614" y="104" width="120" height="160" rx="8" fill="none" stroke="currentColor" stroke-width="2"/>
  <text x="674" y="148" text-anchor="middle" font-family="monospace" font-size="13" font-weight="bold" fill="currentColor">IN-TANK</text>
  <text x="674" y="168" text-anchor="middle" font-family="monospace" font-size="13" font-weight="bold" fill="currentColor">FUEL PUMP</text>
  <text x="674" y="194" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">M / Sender</text>
  <path d="M 188 92 L 268 134" stroke="#dc2626" stroke-width="4" fill="none" data-wire-id="W_FP_FUSED_BATT" data-color="RED"/>
  <path d="M 412 150 L 460 150" stroke="#16a34a" stroke-width="4" fill="none" data-wire-id="W_FP_RELAY_OUT" data-color="GRN"/>
  <path d="M 568 150 L 614 150" stroke="#ea580c" stroke-width="4" fill="none" data-wire-id="W_FP_MOTOR_FEED" data-color="ORG"/>
  <path d="M 188 280 L 340 280 L 340 244" stroke="#2563eb" stroke-width="3.5" fill="none" data-wire-id="W_FP_ECM_CTRL" data-color="BLU"/>
  <path d="M 674 264 L 674 340 L 520 340" stroke="#0f172a" stroke-width="4" fill="none" data-wire-id="W_FP_GROUND" data-color="BLK"/>
  <text x="600" y="358" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">Rear Frame Ground G400</text>
</svg>`,
    pinouts: [
      { connector_id: 'C_FP_RELAY', connector_name: 'Fuel Pump Relay Socket', pin_number: '30', wire_id: 'W_FP_FUSED_BATT', wire_color: 'RED', circuit_name: 'Fused Battery Input', signal_type: 'POWER_12V', expected_voltage: '12.6V constant', expected_ohms: null, notes: 'Load-test with incandescent test light to verify high current capacity.' },
      { connector_id: 'C_FP_RELAY', connector_name: 'Fuel Pump Relay Socket', pin_number: '85', wire_id: 'W_FP_ECM_CTRL', wire_color: 'BLU', circuit_name: 'ECM Fuel Pump Control', signal_type: 'ECM_TRIGGER', expected_voltage: '12V for 2s key-on prime & crank', expected_ohms: null, notes: 'Monitor crank RPM signal if prime works but crank power drops.' },
      { connector_id: 'C_INERTIA', connector_name: 'Inertia Cutoff Switch', pin_number: '1', wire_id: 'W_FP_RELAY_OUT', wire_color: 'GRN', circuit_name: 'Switched Feed from Relay Pin 87', signal_type: 'POWER_SWITCHED', expected_voltage: '12.4V primed', expected_ohms: '< 0.2 ohms across switch', notes: 'Check impact reset button if tripped.' },
      { connector_id: 'C_TANK', connector_name: 'Fuel Tank Module Connector', pin_number: 'A', wire_id: 'W_FP_MOTOR_FEED', wire_color: 'ORG', circuit_name: 'Pump Positive Supply', signal_type: 'POWER_SWITCHED', expected_voltage: '>= 11.8V under load', expected_ohms: '1.0 - 3.5 ohms motor winding', notes: 'Inspect terminal cavities for heat discoloration.' },
      { connector_id: 'C_TANK', connector_name: 'Fuel Tank Module Connector', pin_number: 'B', wire_id: 'W_FP_GROUND', wire_color: 'BLK', circuit_name: 'Pump Ground G400', signal_type: 'GROUND', expected_voltage: '< 0.2V drop under load', expected_ohms: '< 0.5 ohms', notes: 'Common failure point on salt-belt frame grounds.' },
    ],
    wireLegend: [
      { wire_id: 'W_FP_FUSED_BATT', color_code: 'RED', color_hex: '#dc2626', gauge_awg: '12 AWG', circuit_label: 'Fused B+ Feed', fuse_rating: '20A' },
      { wire_id: 'W_FP_RELAY_OUT', color_code: 'GRN', color_hex: '#16a34a', gauge_awg: '14 AWG', circuit_label: 'Relay 87 to Cutoff', fuse_rating: null },
      { wire_id: 'W_FP_MOTOR_FEED', color_code: 'ORG', color_hex: '#ea580c', gauge_awg: '14 AWG', circuit_label: 'Cutoff to Fuel Pump', fuse_rating: null },
      { wire_id: 'W_FP_ECM_CTRL', color_code: 'BLU', color_hex: '#2563eb', gauge_awg: '20 AWG', circuit_label: 'ECM Prime/Run Driver', fuse_rating: null },
      { wire_id: 'W_FP_GROUND', color_code: 'BLK', color_hex: '#0f172a', gauge_awg: '14 AWG', circuit_label: 'Rear Ground G400', fuse_rating: null },
    ],
  },
];
