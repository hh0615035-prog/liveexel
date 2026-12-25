import { describe, expect, it } from 'vitest';
import { isBlockedAddress } from './address-guard.js';
import { checkProxyUrl } from './url-guard.js';

describe('isBlockedAddress', () => {
  it.each([
    // IPv4
    ['0.0.0.0'],
    ['0.1.2.3'],
    ['10.0.0.1'],
    ['10.255.255.255'],
    ['100.64.0.1'], // carrier-grade NAT
    ['100.127.255.254'],
    ['127.0.0.1'],
    ['127.1.2.3'],
    ['169.254.169.254'], // AWS, GCP, Azure metadata
    ['169.254.170.2'], // ECS task metadata
    ['172.16.0.1'],
    ['172.31.255.255'],
    ['192.0.0.192'], // Oracle cloud metadata
    ['192.0.2.1'],
    ['192.168.1.1'],
    ['198.18.0.1'],
    ['198.51.100.7'],
    ['203.0.113.9'],
    ['224.0.0.1'], // multicast
    ['239.255.255.250'],
    ['240.0.0.1'],
    ['255.255.255.255'],
    ['168.63.129.16'], // Azure platform address
    // IPv6
    ['::'],
    ['::1'],
    ['0:0:0:0:0:0:0:1'],
    ['::7f00:1'], // IPv4-compatible loopback
    ['fe80::1'],
    ['fe80::1%eth0'],
    ['febf:ffff::1'],
    ['fec0::1'],
    ['fc00::1'],
    ['fd00:ec2::254'], // AWS metadata over IPv6
    ['ff02::1'],
    ['2001:db8::1'],
    ['2001:0:4136:e378::1'], // Teredo
    ['2002:7f00:1::'], // 6to4 of 127.0.0.1
    ['64:ff9b::a9fe:a9fe'], // NAT64 of 169.254.169.254
    ['64:ff9b::808:808'], // NAT64 even to a public address
    ['100::1'],
    // IPv4-mapped IPv6, in every spelling
    ['::ffff:127.0.0.1'],
    ['::FFFF:127.0.0.1'],
    ['::ffff:7f00:1'],
    ['0:0:0:0:0:ffff:7f00:1'],
    ['0000:0000:0000:0000:0000:ffff:a9fe:a9fe'],
    ['::ffff:169.254.169.254'],
    ['::ffff:10.0.0.1'],
    ['::ffff:192.168.0.1'],
    ['::ffff:100.64.0.1'],
    ['::ffff:0:7f00:1'], // IPv4-translated
    // not an address at all
    ['localhost'],
    ['example.com'],
    [''],
    ['1.2.3'],
    ['256.1.1.1'],
  ])('blocks %s', (address) => {
    expect(isBlockedAddress(address)).toBe(true);
  });

  it.each([
    ['8.8.8.8'],
    ['1.1.1.1'],
    ['93.184.215.14'],
    ['100.63.255.255'], // just below carrier-grade NAT
    ['100.128.0.0'], // just above it
    ['172.15.255.255'],
    ['172.32.0.0'],
    ['169.253.255.255'],
    ['223.255.255.255'],
    ['2606:4700:4700::1111'],
    ['2a00:1450:4001:80b::200e'],
    ['::ffff:8.8.8.8'],
    ['::ffff:808:808'],
  ])('allows %s', (address) => {
    expect(isBlockedAddress(address)).toBe(false);
  });
});

describe('checkProxyUrl', () => {
  it('accepts an https URL on an allowed port and drops the fragment', () => {
    const checked = checkProxyUrl('https://API.Example.com:443/v1/rates?base=EUR#top');
    expect(checked).toMatchObject({ ok: true });
    expect(checked.ok && checked.url.href).toBe('https://api.example.com/v1/rates?base=EUR');
    expect(checkProxyUrl('https://api.example.com:8443/x').ok).toBe(true);
  });

  it.each([
    ['not a url', 'INVALID_URL'],
    ['/relative/path', 'INVALID_URL'],
    [`https://example.com/${'a'.repeat(3000)}`, 'INVALID_URL'],
    ['http://example.com/', 'HTTPS_REQUIRED'],
    ['ftp://example.com/', 'HTTPS_REQUIRED'],
    ['file:///etc/passwd', 'HTTPS_REQUIRED'],
    ['gopher://127.0.0.1:6379/_x', 'HTTPS_REQUIRED'],
    ['https://user:pass@example.com/', 'CREDENTIALS_IN_URL'], // secret-scan:allow fake credentials under test
    ['https://user@example.com/', 'CREDENTIALS_IN_URL'],
    ['https://example.com:22/', 'PORT_NOT_ALLOWED'],
    ['https://example.com:6379/', 'PORT_NOT_ALLOWED'],
    ['https://example.com:80/', 'PORT_NOT_ALLOWED'],
  ])('refuses %s with %s', (url, error) => {
    expect(checkProxyUrl(url)).toMatchObject({ ok: false, error });
  });

  it('normalizes odd IPv4 spellings, so the address check sees the real address', () => {
    for (const url of ['https://2130706433/', 'https://0x7f.1/', 'https://0177.0.0.1/']) {
      const checked = checkProxyUrl(url);
      expect(checked.ok && checked.url.hostname).toBe('127.0.0.1');
    }
  });

  it('resolves a redirect target against the current URL', () => {
    const checked = checkProxyUrl('/next?page=2', new URL('https://api.example.com/v1/list'));
    expect(checked.ok && checked.url.href).toBe('https://api.example.com/next?page=2');
  });
});
