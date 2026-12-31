import { isIP, isIPv4, isIPv6 } from 'node:net';

/** False trusts nobody, a number trusts that many hops, a list trusts those addresses. */
export type TrustProxy = false | number | string[];

const MAX_HOPS = 10;

/** Throws on anything else, "true" included: trusting every peer is never allowed. */
export function parseTrustProxy(value: string): TrustProxy {
  const text = value.trim();
  if (text === '') return false;
  if (/^\d+$/.test(text)) {
    const hops = Number(text);
    if (hops > MAX_HOPS) throw new Error(`The hop count must be at most ${MAX_HOPS}`);
    return hops === 0 ? false : hops;
  }
  const addresses = text.split(',').map((address) => address.trim());
  if (!addresses.every((address) => isIP(address) !== 0)) {
    throw new Error('Must be empty, a hop count or comma separated IP addresses');
  }
  return addresses;
}

/**
 * Fastify ignores a plain number, because a hop count cannot tell the proxy from
 * a client that connects directly. It is only safe when the API is reachable
 * through the proxy alone, so it is opt in and an address list is preferred.
 */
export function toTrustProxy(
  trust: TrustProxy,
): false | string[] | ((address: string, hop: number) => boolean) {
  return typeof trust === 'number' ? (_address, hop) => hop < trust : trust;
}

/** The eight hexadecimal groups of a valid IPv6 address. */
function ipv6Groups(address: string): string[] {
  // The URL parser yields the canonical form, embedded IPv4 included.
  const canonical = new URL(`http://[${address}]`).hostname.slice(1, -1);
  const [head = '', tail = ''] = canonical.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  return [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right];
}

/**
 * Identity of a client for rate limiting. One IPv6 subscriber usually controls a
 * whole /64, so its addresses share a counter. IPv4 mapped addresses count as
 * IPv4, and values that are not addresses share a single counter.
 */
export function clientGroup(ip: string | undefined): string {
  const address = ip?.split('%')[0] ?? '';
  if (isIPv4(address)) return address;
  if (!isIPv6(address)) return 'unknown';

  const groups = ipv6Groups(address);
  if (groups.slice(0, 5).every((group) => group === '0') && groups[5] === 'ffff') {
    return groups
      .slice(6)
      .map((group) => Number.parseInt(group, 16))
      .flatMap((value) => [value >> 8, value & 255])
      .join('.');
  }
  return `${groups.slice(0, 4).join(':')}::/64`;
}
