import { describe, expect, it } from 'vitest';
import { clientGroup, type TrustProxy } from '../src/net.js';
import { testApp } from './helpers.js';

describe('clientGroup', () => {
  it.each([
    ['203.0.113.7', '203.0.113.7'],
    ['::ffff:203.0.113.7', '203.0.113.7'],
    ['::FFFF:cb00:7107', '203.0.113.7'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::/64'],
    ['2001:0DB8:0001:0002::1', '2001:db8:1:2::/64'],
    ['2001:db8::1', '2001:db8:0:0::/64'],
    ['2001:db8:1:3::1', '2001:db8:1:3::/64'],
    ['fe80::1%eth0', 'fe80:0:0:0::/64'],
    ['::1', '0:0:0:0::/64'],
    ['::', '0:0:0:0::/64'],
    ['not an address', 'unknown'],
    ['', 'unknown'],
    [undefined, 'unknown'],
  ])('maps %j to %s', (ip, expected) => {
    expect(clientGroup(ip)).toBe(expected);
  });
});

describe('IP rate limit', () => {
  /** Sends one request per entry and returns the status codes, with a limit of 1. */
  async function statuses(trustProxy: TrustProxy, requests: [peer: string, forwarded?: string][]) {
    const { server } = await testApp({ config: { rateLimitIpPerMin: 1, trustProxy } });
    const codes: number[] = [];
    for (const [remoteAddress, forwarded] of requests) {
      const headers = forwarded ? { 'x-forwarded-for': forwarded } : {};
      codes.push((await server.inject({ url: '/v1/deals', remoteAddress, headers })).statusCode);
    }
    return codes;
  }

  it('shares a counter within an IPv6 /64 only', async () => {
    expect(
      await statuses(false, [['2001:db8::1'], ['2001:db8::ffff'], ['2001:db8:0:1::1']]),
    ).toEqual([401, 429, 401]);
  });

  it('ignores X-Forwarded-For by default', async () => {
    expect(await statuses(false, [['10.0.0.1', '1.1.1.1'], ['10.0.0.1', '2.2.2.2']])).toEqual([
      401, 429,
    ]);
  });

  it.each<[string, TrustProxy]>([['a hop count', 1], ['an address list', ['10.0.0.1']]])(
    'uses the address reported by the proxy with %s',
    async (_name, trustProxy) => {
      expect(
        await statuses(trustProxy, [
          ['10.0.0.1', '1.1.1.1'],
          ['10.0.0.1', '2.2.2.2'],
          // Only the last entry comes from the proxy, the client wrote the first.
          ['10.0.0.1', '9.9.9.9, 1.1.1.1'],
        ]),
      ).toEqual([401, 401, 429]);
    },
  );

  it('ignores the header from peers outside the address list', async () => {
    expect(
      await statuses(['10.0.0.1'], [['10.0.0.9', '1.1.1.1'], ['10.0.0.9', '2.2.2.2']]),
    ).toEqual([401, 429]);
  });
});
