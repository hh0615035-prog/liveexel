// Which IP addresses the proxy never connects to (SSRF protection): loopback, private ranges,
// link-local, carrier-grade NAT, multicast, reserved and documentation ranges, and cloud metadata
// addresses, in IPv4, IPv6 and IPv4-mapped IPv6 form. Checked against every address a host
// resolves to, on the first request and on every redirect.
import { BlockList, isIP } from 'node:net';

type Family = 'ipv4' | 'ipv6';

/** [network, prefix length, family] */
const BLOCKED_RANGES: ReadonlyArray<readonly [string, number, Family]> = [
  // IPv4
  ['0.0.0.0', 8, 'ipv4'], // 'this network'
  ['10.0.0.0', 8, 'ipv4'], // private
  ['100.64.0.0', 10, 'ipv4'], // carrier-grade NAT
  ['127.0.0.0', 8, 'ipv4'], // loopback
  ['169.254.0.0', 16, 'ipv4'], // link-local, incl. the 169.254.169.254 metadata service
  ['172.16.0.0', 12, 'ipv4'], // private
  ['192.0.0.0', 24, 'ipv4'], // IETF protocol assignments (incl. 192.0.0.192 Oracle metadata)
  ['192.0.2.0', 24, 'ipv4'], // documentation
  ['192.88.99.0', 24, 'ipv4'], // 6to4 relay anycast
  ['192.168.0.0', 16, 'ipv4'], // private
  ['198.18.0.0', 15, 'ipv4'], // benchmarking
  ['198.51.100.0', 24, 'ipv4'], // documentation
  ['203.0.113.0', 24, 'ipv4'], // documentation
  ['224.0.0.0', 4, 'ipv4'], // multicast
  ['240.0.0.0', 4, 'ipv4'], // reserved, incl. 255.255.255.255 broadcast
  ['168.63.129.16', 32, 'ipv4'], // Azure platform (metadata) address
  // IPv6
  ['::', 128, 'ipv6'], // unspecified
  ['::1', 128, 'ipv6'], // loopback
  ['::', 96, 'ipv6'], // IPv4-compatible (deprecated)
  ['::ffff:0:0:0', 96, 'ipv6'], // IPv4-translated (SIIT)
  ['64:ff9b::', 96, 'ipv6'], // NAT64 (reaches IPv4 addresses through a translator)
  ['64:ff9b:1::', 48, 'ipv6'], // local-use NAT64
  ['100::', 64, 'ipv6'], // discard-only
  ['2001::', 32, 'ipv6'], // Teredo
  ['2001:db8::', 32, 'ipv6'], // documentation
  ['2002::', 16, 'ipv6'], // 6to4 (embeds an IPv4 address)
  ['fc00::', 7, 'ipv6'], // unique local, incl. fd00:ec2::254 (AWS metadata over IPv6)
  ['fe80::', 10, 'ipv6'], // link-local
  ['fec0::', 10, 'ipv6'], // site-local (deprecated)
  ['ff00::', 8, 'ipv6'], // multicast
];

const blockList = new BlockList();
for (const [network, prefix, family] of BLOCKED_RANGES) {
  blockList.addSubnet(network, prefix, family);
}

/** The eight 16-bit groups of a valid IPv6 address (one with an embedded IPv4 part too). */
const ipv6Groups = (address: string): number[] => {
  let text = address.toLowerCase();
  const dotted = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (dotted !== null) {
    const [a, b, c, d] = dotted.slice(1).map(Number);
    const high = ((a ?? 0) << 8) | (b ?? 0);
    const low = ((c ?? 0) << 8) | (d ?? 0);
    text = `${text.slice(0, dotted.index)}${high.toString(16)}:${low.toString(16)}`;
  }
  const [head = '', tail] = text.split('::');
  const parse = (part: string): number[] =>
    part === '' ? [] : part.split(':').map((group) => Number.parseInt(group, 16));
  const first = parse(head);
  const last = tail === undefined ? [] : parse(tail);
  return [...first, ...Array<number>(8 - first.length - last.length).fill(0), ...last];
};

/** The IPv4 address inside an IPv4-mapped (::ffff:a.b.c.d) IPv6 address, or null. */
const mappedIpv4 = (address: string): string | null => {
  const groups = ipv6Groups(address);
  const prefixIsMapped = groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff;
  if (!prefixIsMapped) return null;
  const high = groups[6] ?? 0;
  const low = groups[7] ?? 0;
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');
};

/**
 * True when the proxy must not connect to this address. Anything that is not a plain IPv4 or
 * IPv6 address (a host name, a malformed literal) counts as blocked.
 */
export const isBlockedAddress = (address: string): boolean => {
  // A zone index ('fe80::1%eth0') only says which interface; the address decides.
  const bare = address.split('%')[0] ?? '';
  const version = isIP(bare);
  if (version === 4) return blockList.check(bare, 'ipv4');
  if (version !== 6) return true;
  const embedded = mappedIpv4(bare);
  if (embedded !== null) return blockList.check(embedded, 'ipv4');
  return blockList.check(bare, 'ipv6');
};
