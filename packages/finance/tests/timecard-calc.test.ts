import { describe, expect, it } from 'vitest';
import {
  calculateTimecardDay,
  calculateTimecardWeek,
  formatMinutesDecimalHours,
  formatMinutesHm,
  formatMinutesTo12Hour,
  formatMinutesToHhMm,
  parseHhMmToMinutes,
  roundMinutesOfDay,
  type TimecardDayInput,
} from '../src/index.js';

const FIVE_DAY_FIXTURE: TimecardDayInput[] = [
  {
    date: '2026-11-30',
    day_label: 'Mon 11/30',
    am_in: '08:02',
    lunch_out: '12:01',
    lunch_in: '12:31',
    pm_out: '17:00',
  },
  {
    date: '2026-12-01',
    day_label: 'Tue 12/01',
    am_in: '07:58',
    lunch_out: '12:00',
    lunch_in: '12:30',
    pm_out: '16:30',
  },
  {
    date: '2026-12-02',
    day_label: 'Wed 12/02',
    am_in: '08:00',
    lunch_out: '12:05',
    lunch_in: '12:35',
    pm_out: '17:05',
  },
  {
    date: '2026-12-03',
    day_label: 'Thu 12/03',
    am_in: '08:10',
    lunch_out: '12:00',
    lunch_in: '12:30',
    pm_out: '16:15',
  },
  {
    date: '2026-12-04',
    day_label: 'Fri 12/04',
    am_in: '08:00',
    lunch_out: '12:00',
    lunch_in: '12:30',
    pm_out: '15:00',
  },
];

describe('V1.31 Timecard Calculator (Rounding, CA Daily OT/DT, Weekly 40h & Meal Compliance)', () => {
  it('computes exact 5-day totals (39h 10m / 39.17) and handles 5m, 6m, and 15m rounding boundaries', () => {
    const exactCa = calculateTimecardWeek(FIVE_DAY_FIXTURE, 'none', 'ca_daily_8h');
    expect(exactCa.hasValidationErrors).toBe(false);
    expect(exactCa.totalNetMinutes).toBe(2350);
    expect(exactCa.totalLunchMinutes).toBe(150);
    expect(exactCa.formattedTotalHm).toBe('39h 10m');
    expect(exactCa.formattedTotalDecimal).toBe('39.17');
    expect(exactCa.mealWarningCount).toBe(0);

    // Mon=508 (480+28), Tue=482 (480+2), Wed=515 (480+35), Thu=455, Fri=390
    expect(exactCa.totalRegularMinutes).toBe(480 + 480 + 480 + 455 + 390);
    expect(exactCa.totalOvertimeMinutes).toBe(28 + 2 + 35);
    expect(exactCa.totalDoubleTimeMinutes).toBe(0);

    // 15m rounding snaps Mon 08:02->08:00, 12:01->12:00, 12:31->12:30 (510), Tue 07:58->08:00 (480),
    // Wed 12:05->12:00, 12:35->12:30, 17:05->17:00 (510), Thu 08:10->08:15 (450), Fri 390 => 2340 = 39h 00m / 39.00
    const rounded15 = calculateTimecardWeek(FIVE_DAY_FIXTURE, '15m', 'ca_daily_8h');
    expect(rounded15.totalNetMinutes).toBe(2340);
    expect(rounded15.formattedTotalHm).toBe('39h 00m');
    expect(rounded15.formattedTotalDecimal).toBe('39.00');

    expect(roundMinutesOfDay(parseHhMmToMinutes('08:02')!, '5m')).toBe(480);
    expect(roundMinutesOfDay(parseHhMmToMinutes('08:03')!, '5m')).toBe(485);
    expect(roundMinutesOfDay(parseHhMmToMinutes('08:03')!, '6m')).toBe(486);
    expect(roundMinutesOfDay(parseHhMmToMinutes('08:02')!, '6m')).toBe(480);
    expect(formatMinutesToHhMm(1500)).toBe('23:59');
    expect(formatMinutesTo12Hour('00:05')).toBe('12:05 AM');
    expect(formatMinutesTo12Hour('13:30')).toBe('1:30 PM');
    expect(formatMinutesHm(0)).toBe('0h 00m');
    expect(formatMinutesDecimalHours(0)).toBe('0.00');
  });

  it('computes CA daily OT (>8h) & DT (>12h), 40h weekly regular cap across 6 days, and standard_weekly_40h', () => {
    const longDay = calculateTimecardDay(
      {
        date: '2026-12-01',
        am_in: '06:00',
        lunch_out: '12:00',
        lunch_in: '12:30',
        pm_out: '20:00', // 14h gross - 0.5h lunch = 13.5h = 810m
      },
      'none',
      'ca_daily_8h',
    );
    expect(longDay.netWorkedMinutes).toBe(810);
    expect(longDay.regularMinutes).toBe(480);
    expect(longDay.overtimeMinutes).toBe(240);
    expect(longDay.doubleTimeMinutes).toBe(90);

    const sixEightHourDays: TimecardDayInput[] = [1, 2, 3, 4, 5, 6].map((idx) => ({
      date: `2026-12-0${idx}`,
      am_in: '08:00',
      lunch_out: '12:00',
      lunch_in: '12:30',
      pm_out: '16:30', // 8h = 480m/day -> 2880m/wk
    }));
    const caSixDay = calculateTimecardWeek(sixEightHourDays, 'none', 'ca_daily_8h');
    expect(caSixDay.totalRegularMinutes).toBe(2400);
    expect(caSixDay.totalOvertimeMinutes).toBe(480);
    expect(caSixDay.totalDoubleTimeMinutes).toBe(0);

    const weekly44 = calculateTimecardWeek(
      [
        {
          date: '2026-12-01',
          am_in: '08:00',
          lunch_out: '12:00',
          lunch_in: '12:30',
          pm_out: '19:30', // 11h
        },
        ...sixEightHourDays.slice(0, 4).map((d, i) => ({
          ...d,
          date: `2026-12-0${i + 2}`,
          pm_out: i === 0 ? '17:30' : '16:30', // 9h + 3*8h = 33h => total 44h = 2640m
        })),
      ],
      'none',
      'standard_weekly_40h',
    );
    expect(weekly44.totalNetMinutes).toBe(2640);
    expect(weekly44.totalRegularMinutes).toBe(2400);
    expect(weekly44.totalOvertimeMinutes).toBe(240);
    expect(weekly44.totalDoubleTimeMinutes).toBe(0);
  });

  it('enforces CA >5h meal break compliance warning and chronological punch validation', () => {
    const exactFiveHours = calculateTimecardDay(
      { date: '2026-12-01', am_in: '08:00', lunch_out: null, lunch_in: null, pm_out: '13:00' },
      'none',
      'ca_daily_8h',
    );
    expect(exactFiveHours.grossSpanMinutes).toBe(300);
    expect(exactFiveHours.mealBreakWarning).toBe(false);

    const overFiveNoMeal = calculateTimecardDay(
      { date: '2026-12-01', am_in: '08:00', lunch_out: null, lunch_in: null, pm_out: '13:01' },
      'none',
      'ca_daily_8h',
    );
    expect(overFiveNoMeal.mealBreakWarning).toBe(true);
    expect(overFiveNoMeal.mealBreakWarningMessage).toContain('without a meal break');

    const shortMeal = calculateTimecardDay(
      { date: '2026-12-01', am_in: '08:00', lunch_out: '12:00', lunch_in: '12:29', pm_out: '13:30' },
      'none',
      'ca_daily_8h',
    );
    expect(shortMeal.lunchMinutes).toBe(29);
    expect(shortMeal.mealBreakWarning).toBe(true);
    expect(shortMeal.mealBreakWarningMessage).toContain('under 30m');

    const validThirtyMinMeal = calculateTimecardDay(
      { date: '2026-12-01', am_in: '08:00', lunch_out: '12:00', lunch_in: '12:30', pm_out: '13:30' },
      'none',
      'ca_daily_8h',
    );
    expect(validThirtyMinMeal.lunchMinutes).toBe(30);
    expect(validThirtyMinMeal.mealBreakWarning).toBe(false);

    const partialLunchErr = calculateTimecardDay(
      { date: '2026-12-01', am_in: '08:00', lunch_out: '12:00', lunch_in: null, pm_out: '17:00' },
      'none',
      'ca_daily_8h',
    );
    expect(partialLunchErr.validationError).toContain('Both Lunch Out and Lunch In');

    const outOfOrderErr = calculateTimecardDay(
      { date: '2026-12-01', am_in: '08:00', lunch_out: '13:00', lunch_in: '12:30', pm_out: '17:00' },
      'none',
      'ca_daily_8h',
    );
    expect(outOfOrderErr.validationError).toContain('chronological order');
  });
});
