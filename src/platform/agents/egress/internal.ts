import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { BlockList, isIP, type LookupFunction } from 'node:net';

// The addresses that aren't the Internet: this machine, its networks and
// what a cloud answers its machines on. An agent that is held to its list
// doesn't get to them through the proxy, whatever name points there.

const INTERNAL = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['224.0.0.0', 3],
] as const)
  INTERNAL.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [
  ['::', 127],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const)
  INTERNAL.addSubnet(net, bits, 'ipv6');

export function isInternal(address: string): boolean {
  const version = isIP(address);
  if (!version) return false;
  // An IPv4 written as an IPv6: no site is published like that.
  if (/^::ffff:/i.test(address)) return true;

  return INTERNAL.check(address, version === 4 ? 'ipv4' : 'ipv6');
}

export class InternalAddress extends Error {}

// The lookup of a connection, on the very addresses it will use: asked
// apart, the name could answer something else the second time.
export const publicLookup: LookupFunction = (host, options, done) => {
  dnsLookup(host, options, (error, address: string | LookupAddress[], family) => {
    if (error) return done(error, address as string, family);

    const found = typeof address === 'string' ? [address] : address.map((a) => a.address);
    if (found.some(isInternal)) return done(new InternalAddress(host), '', 0);

    done(null, address as string, family);
  });
};
