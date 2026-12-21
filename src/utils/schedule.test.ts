import { describe, it, expect } from 'vitest';
import { scheduleToEntries, buildScheduleState } from './schedule';
import type { BagPickupSchedule } from '../types';

function emptySchedule() {
  const keys = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  return Object.fromEntries(keys.map((k) => [k, { active: false, startTime: '17:00', endTime: '18:00' }]));
}

describe('schedule day encoding (0 = Sunday, like Date.getDay and the dashboard)', () => {
  it('saves Wednesday and Friday as 3 and 5, not as their position in the active list', () => {
    const schedule = emptySchedule();
    schedule.wed.active = true;
    schedule.fri.active = true;

    expect(scheduleToEntries(schedule).map((e) => e.dayOfWeek)).toEqual([3, 5]);
  });

  it('saves Sunday as 0', () => {
    const schedule = emptySchedule();
    schedule.sun.active = true;

    expect(scheduleToEntries(schedule)[0].dayOfWeek).toBe(0);
  });

  it('round-trips through the database rows', () => {
    const schedule = emptySchedule();
    schedule.mon = { active: true, startTime: '12:00', endTime: '13:00' };
    schedule.sun = { active: true, startTime: '09:00', endTime: '10:00' };
    const rows = scheduleToEntries(schedule).map((e) => ({
      day_of_week: e.dayOfWeek,
      start_time: `${e.startTime}:00`,
      end_time: `${e.endTime}:00`,
      is_active: e.isActive,
    })) as BagPickupSchedule[];

    expect(buildScheduleState(rows)).toEqual(schedule);
  });
});
