import { strings } from '../constants/strings';
import { addDays, localDateString } from './localDate';

export function formatTime(time: string): string {
  const [hours, minutes] = time.split(':').map(Number);
  const period = hours >= 12 ? 'PM' : 'AM';
  const displayHours = hours % 12 || 12;
  return `${displayHours}:${minutes.toString().padStart(2, '0')} ${period}`;
}

export function formatPickupWindow(start: string, end: string): string {
  return `${formatTime(start)} - ${formatTime(end)}`;
}

export function isToday(dateStr: string): boolean {
  return dateStr === localDateString();
}

export function isTomorrow(dateStr: string): boolean {
  return dateStr === localDateString(addDays(new Date(), 1));
}

export function getPickupLabel(dateStr: string): string {
  if (isToday(dateStr)) return strings.bagDetail.today;
  if (isTomorrow(dateStr)) return strings.bagDetail.tomorrow;
  return dateStr;
}
