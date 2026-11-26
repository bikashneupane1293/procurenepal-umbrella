// "12 days left" for an e-GP deadline, counted in Nepal calendar days (Task 18).
import { nptDate, nptDaysBetween } from './nepal-time';

export function daysLeftNpt(iso: string | null | undefined, now = new Date()): string {
  if (!iso) return '';
  const deadline = new Date(iso);
  if (deadline.getTime() < now.getTime()) return 'closed';
  const n = nptDaysBetween(nptDate(now), nptDate(deadline));
  if (n <= 0) return 'closes today';
  return n === 1 ? '1 day left' : `${n} days left`;
}
