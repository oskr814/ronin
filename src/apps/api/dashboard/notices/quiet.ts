import { wallClock } from '@platform/config/timezone.js';

// The hours without notices (#1197), in the team's time zone. What's urgent
// comes anyway, and so does what the person asks for within them: they're there.

export interface Quiet {
  on: boolean;
  // HH:MM. `from` after `to` goes through midnight.
  from: string;
  to: string;
  weekend: boolean;
}

const minutesOf = (at: string) => Number(at.slice(0, 2)) * 60 + Number(at.slice(3));

const isWeekend = (day: string) => [0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());

export function quietAt({ on, from, to, weekend }: Quiet, at: number, timezone: string): boolean {
  const { day, minutes } = wallClock(new Date(at), timezone);
  const [start, end] = [minutesOf(from), minutesOf(to)];
  const within = start <= end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
  if (on && within) return true;

  return weekend && isWeekend(day);
}
