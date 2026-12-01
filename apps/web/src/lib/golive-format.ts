import type {
  BackupDrillStatus,
  CsvDryRunDataset,
  GoLiveCheckStatus,
  GoLiveOverallStatus,
  IntegrationPreflightStatus,
  PrintCalibrationFormat,
} from '@/lib/api-client';

export const OVERALL_STATUS_META: Record<
  GoLiveOverallStatus,
  { label: string; variant: 'pass' | 'monitor' | 'urgent' }
> = {
  READY: { label: 'Production Ready', variant: 'pass' },
  WARNINGS: { label: 'Warnings Review', variant: 'monitor' },
  BLOCKED: { label: 'Blocked — Action Needed', variant: 'urgent' },
};

export const CHECK_STATUS_META: Record<
  GoLiveCheckStatus,
  { label: string; variant: 'pass' | 'monitor' | 'urgent' }
> = {
  PASS: { label: 'Pass', variant: 'pass' },
  WARN: { label: 'Warn', variant: 'monitor' },
  FAIL: { label: 'Fail', variant: 'urgent' },
};

export const DRILL_STATUS_META: Record<
  BackupDrillStatus,
  { label: string; variant: 'pass' | 'urgent' }
> = {
  PASSED: { label: 'PASSED (Verified)', variant: 'pass' },
  FAILED: { label: 'FAILED (Tamper / Error)', variant: 'urgent' },
};

export const INTEGRATION_STATUS_META: Record<
  IntegrationPreflightStatus,
  { label: string; variant: 'pass' | 'monitor' | 'neutral' }
> = {
  CONFIGURED: { label: 'Configured', variant: 'pass' },
  INACTIVE: { label: 'Inactive', variant: 'monitor' },
  UNCONFIGURED: { label: 'Not Configured', variant: 'neutral' },
};

export const CALIBRATION_FORMAT_OPTIONS: readonly {
  format: PrintCalibrationFormat;
  label: string;
  shortLabel: string;
}[] = [
  {
    format: 'thermal_80mm',
    label: '80mm Thermal Receipt',
    shortLabel: '80mm Receipt',
  },
  {
    format: 'oil_sticker',
    label: '2"x2" Oil Sticker',
    shortLabel: 'Oil Sticker',
  },
  {
    format: 'key_tag',
    label: 'Key Tag Label',
    shortLabel: 'Key Tag',
  },
];

export const CSV_DATASET_SAMPLES: Record<CsvDryRunDataset, string> = {
  CUSTOMERS: [
    'first_name,last_name,phone,email',
    'Maya,Lin,415-555-0192,maya.lin@example.com',
    'Alex,Rivera,+14155550101,alex@example.com',
    'Maya,Lin,415-555-0192,maya.lin@example.com',
    'Bad,Email,415-555-0199,not-an-email',
  ].join('\n'),
  VEHICLES: [
    'year,make,model,vin,license_plate,plate_state',
    '2022,Honda,Civic,1HGCM82633A004352,8CIV202,CA',
    '2021,Toyota,Rav4,1HGCM82633A004359,8BAD999,CA',
    '2022,Honda,Civic,1HGCM82633A004352,8CIV202,CA',
  ].join('\n'),
  PARTS: [
    'sku,brand,description,bin_location,qty_on_hand,unit_cost,default_retail',
    'DRY-PAD-01,Akebono,Ceramic Rear Pad Set,B-14,6,$38.50,$89.95',
    'DRY-PAD-01,Akebono,Ceramic Rear Pad Set,B-14,4,$38.50,$89.95',
    'DRY-LOW-02,Bosch,Cabin Air Filter,C-02,2,$18.00,$12.00',
  ].join('\n'),
};

export function formatIsoShort(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}
