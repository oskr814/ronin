import { expect, it } from 'vitest';
import { InternalAddress, isInternal, publicLookup } from './internal.js';

it.each([
  '127.0.0.1',
  '10.1.2.3',
  '172.31.0.1',
  '192.168.1.1',
  '169.254.169.254',
  '100.100.0.1',
  '0.0.0.0',
  '::1',
  '::',
  'fd00::1',
  'fe80::1',
  '::ffff:8.8.8.8',
])('takes %s for an internal address', (address) => expect(isInternal(address)).toBe(true));

it.each(['203.0.113.4', '8.8.8.8', '172.32.0.1', '100.128.0.1', '2606:4700::1111', 'docs.example.com'])("doesn't take %s for one", (address) =>
  expect(isInternal(address)).toBe(false),
);

it.each([true, false])('turns down a name that points inside (all: %s)', async (all) => {
  const error = await new Promise((done) => publicLookup('localhost', { all }, (failed) => done(failed)));

  expect(error).toBeInstanceOf(InternalAddress);
});
