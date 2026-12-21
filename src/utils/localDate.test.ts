import { describe, it, expect, vi, afterEach } from 'vitest';

// Panama is UTC-5 year-round; from 19:00 local the UTC date is already tomorrow.
process.env.TZ = 'America/Panama';

const { localDateString, addDays } = await import('./localDate');
const { isToday, isTomorrow, getPickupLabel } = await import('./formatTime');
const { strings } = await import('../constants/strings');

afterEach(() => vi.useRealTimers());

describe('localDateString', () => {
  it('uses the local calendar date, not the UTC one', () => {
    // 2026-12-21T01:00Z is 20:00 on Dec 20 in Panama.
    expect(localDateString(new Date('2026-12-21T01:00:00Z'))).toBe('2026-12-20');
  });

  it('pads month and day', () => {
    expect(localDateString(new Date(2026, 0, 5, 12))).toBe('2026-01-05');
  });

  it('adds days across a month boundary', () => {
    expect(localDateString(addDays(new Date(2026, 0, 31, 12), 1))).toBe('2026-02-01');
  });
});

describe('pickup labels at 20:00 in Panama', () => {
  it('still calls today "Hoy" and tomorrow "Mañana" in the evening', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-21T01:00:00Z'));

    expect(isToday('2026-12-20')).toBe(true);
    expect(isTomorrow('2026-12-21')).toBe(true);
    expect(getPickupLabel('2026-12-20')).toBe(strings.bagDetail.today);
    expect(getPickupLabel('2026-12-21')).toBe(strings.bagDetail.tomorrow);
  });
});
