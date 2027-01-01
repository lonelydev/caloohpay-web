// These tests pin what the caloohpay payment engine returns for fixed shifts, through our
// `@/lib/caloohpay` re-export, with the rates this app uses. No suite mocks caloohpay, but
// the existing ones only check that compensation is above zero or use hand-written
// amounts, so a caloohpay release that changed how much someone is paid would pass them.
//
// The expected values are known totals, not a copy of the rule: if one of these fails after
// a caloohpay bump, the engine's behaviour changed and a human has to decide about it.
import { OnCallPaymentsCalculator, OnCallPeriod, OnCallUser } from '@/lib/caloohpay';
import { PAYMENT_RATES } from '@/lib/constants';
import { DateTime } from 'luxon';

const LONDON = 'Europe/London';

/** A shift given as local wall-clock times in `zone`, the way PagerDuty schedules read. */
function shift(since: string, until: string, zone = LONDON): OnCallPeriod {
  return new OnCallPeriod(
    DateTime.fromISO(since, { zone }).toJSDate(),
    DateTime.fromISO(until, { zone }).toJSDate(),
    zone
  );
}

function payFor(periods: OnCallPeriod[], weekdayRate?: number, weekendRate?: number): number {
  const calculator = new OnCallPaymentsCalculator(
    weekdayRate ?? PAYMENT_RATES.WEEKDAY,
    weekendRate ?? PAYMENT_RATES.WEEKEND
  );
  return calculator.calculateOnCallPayment(new OnCallUser('PUSER1', 'Test User', periods));
}

describe('caloohpay payment engine', () => {
  describe('given the default rates', () => {
    it('should use £50 for a weekday and £75 for a weekend day', () => {
      // Arrange / Act: nothing to do, these are the app's defaults
      // Assert
      expect(PAYMENT_RATES.WEEKDAY).toBe(50);
      expect(PAYMENT_RATES.WEEKEND).toBe(75);
    });
  });

  describe('given a single overnight shift', () => {
    it('should pay one weekday for a Monday night', () => {
      // Arrange
      const period = shift('2026-03-02T09:00', '2026-03-03T09:00'); // Mon → Tue

      // Act / Assert
      expect(period.numberOfOohWeekDays).toBe(1);
      expect(period.numberOfOohWeekends).toBe(0);
      expect(payFor([period])).toBe(50);
    });

    it('should pay a Friday night at the weekend rate', () => {
      // Arrange: Friday is a weekend day for compensation (Friday–Sunday)
      const period = shift('2026-03-06T09:00', '2026-03-07T09:00'); // Fri → Sat

      // Act / Assert
      expect(period.numberOfOohWeekDays).toBe(0);
      expect(period.numberOfOohWeekends).toBe(1);
      expect(payFor([period])).toBe(75);
    });
  });

  describe('given shifts that are not out of hours', () => {
    it('should pay nothing for a shift inside working hours', () => {
      // Arrange
      const period = shift('2026-03-02T09:00', '2026-03-02T17:00'); // Mon daytime

      // Act / Assert
      expect(payFor([period])).toBe(0);
    });

    it('should pay nothing for an evening shift shorter than six hours', () => {
      // Arrange
      const period = shift('2026-03-02T18:00', '2026-03-02T23:00'); // Mon, 5 hours

      // Act / Assert
      expect(payFor([period])).toBe(0);
    });
  });

  describe('given a full week on call', () => {
    it('should pay four weekdays and three weekend days', () => {
      // Arrange
      const period = shift('2026-03-02T09:00', '2026-03-09T09:00'); // Mon → next Mon

      // Act / Assert
      expect(period.numberOfOohWeekDays).toBe(4); // Mon–Thu
      expect(period.numberOfOohWeekends).toBe(3); // Fri–Sun
      expect(payFor([period])).toBe(425);
    });

    it('should apply custom rates from settings', () => {
      // Arrange
      const period = shift('2026-03-02T09:00', '2026-03-09T09:00');

      // Act / Assert
      expect(payFor([period], 60, 90)).toBe(510); // 4 × 60 + 3 × 90
    });
  });

  describe('given shifts across a boundary', () => {
    it('should count each night once across a month end', () => {
      // Arrange
      const period = shift('2026-04-30T09:00', '2026-05-03T09:00'); // Thu 30 Apr → Sun 3 May

      // Act / Assert
      expect(period.numberOfOohWeekDays).toBe(1); // Thu
      expect(period.numberOfOohWeekends).toBe(2); // Fri, Sat
      expect(payFor([period])).toBe(200);
    });

    it('should count each night once across the spring DST change', () => {
      // Arrange: UK clocks go forward at 01:00 on Sunday 29 March 2026
      const period = shift('2026-03-28T09:00', '2026-03-30T09:00'); // Sat → Mon

      // Act / Assert
      expect(period.numberOfOohWeekDays).toBe(0);
      expect(period.numberOfOohWeekends).toBe(2); // Sat, Sun
      expect(payFor([period])).toBe(150);
    });

    it("should count days in the schedule's own time zone", () => {
      // Arrange: the same instants are a Thursday night in New York but a Friday night in Tokyo
      const since = new Date('2026-03-06T00:00:00Z'); // Thu 19:00 New York, Fri 09:00 Tokyo
      const until = new Date('2026-03-06T23:00:00Z'); // Fri 18:00 New York, Sat 08:00 Tokyo
      const newYork = new OnCallPeriod(since, until, 'America/New_York');
      const tokyo = new OnCallPeriod(since, until, 'Asia/Tokyo');

      // Act / Assert
      expect(newYork.numberOfOohWeekDays).toBe(1);
      expect(newYork.numberOfOohWeekends).toBe(0);
      expect(payFor([newYork])).toBe(50); // a weekday night
      expect(tokyo.numberOfOohWeekDays).toBe(0);
      expect(tokyo.numberOfOohWeekends).toBe(1);
      expect(payFor([tokyo])).toBe(75); // a weekend night
    });
  });

  describe('given one person with several shifts', () => {
    it('should add up every shift and report the day counts used in CSV export', () => {
      // Arrange
      const periods = [
        shift('2026-03-02T09:00', '2026-03-03T09:00'), // Mon night
        shift('2026-03-06T09:00', '2026-03-08T09:00'), // Fri, Sat nights
      ];
      const user = new OnCallUser('PUSER1', 'Test User', periods);

      // Act / Assert
      expect(user.getTotalOohWeekDays()).toBe(1);
      expect(user.getTotalOohWeekendDays()).toBe(2);
      expect(payFor(periods)).toBe(200); // 50 + 2 × 75
    });
  });
});
