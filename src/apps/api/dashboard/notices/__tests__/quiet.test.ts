import { describe, expect, it } from 'vitest';
import { instantAt } from '@platform/config/timezone.js';
import { quietAt, type Quiet } from '../quiet.js';

// The hours without notices (#1197).

const ZONE = 'America/Bogota';
const NIGHT: Quiet = { on: true, from: '20:00', to: '08:00', weekend: true };
const at = (day: string, hour: number, minute = 0) => instantAt(day, hour * 60 + minute, ZONE).getTime();

describe('quietAt', () => {
  it.each([
    ['a working morning', '2027-01-06', 10, false],
    ['as it starts', '2027-01-06', 20, true],
    ['past midnight', '2027-01-07', 3, true],
    ['as it ends', '2027-01-07', 8, false],
    ['a Saturday at noon', '2027-01-09', 12, true],
    ['a Monday as it ends', '2027-01-11', 8, false],
  ])('%s', (_, day, hour, quiet) => {
    expect(quietAt(NIGHT, at(day, hour), ZONE)).toBe(quiet);
  });

  it('takes hours within a day, and each part on its own', () => {
    const noon = { ...NIGHT, from: '12:00', to: '14:00' };

    expect(quietAt(noon, at('2027-01-06', 13), ZONE)).toBe(true);
    expect(quietAt(noon, at('2027-01-06', 21), ZONE)).toBe(false);
    expect(quietAt({ ...NIGHT, on: false }, at('2027-01-06', 21), ZONE)).toBe(false);
    expect(quietAt({ ...NIGHT, weekend: false }, at('2027-01-09', 12), ZONE)).toBe(false);
  });
});
