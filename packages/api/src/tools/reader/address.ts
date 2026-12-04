import { isIP } from 'net';

type Ipv4Range = readonly [base: number, bits: number];

const toIpv4Number = (address: string): number =>
  address.split('.').reduce((value, octet) => value * 256 + Number(octet), 0);

const range = (cidr: string): Ipv4Range => {
  const [base, bits] = cidr.split('/');
  return [toIpv4Number(base), Number(bits)];
};

const PRIVATE_IPV4: readonly Ipv4Range[] = [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '224.0.0.0/4',
  '240.0.0.0/4',
].map(range);

const inRange = (value: number, [base, bits]: Ipv4Range): boolean => {
  const size = 2 ** (32 - bits);
  return value >= base && value < base + size;
};

const isPrivateIpv4 = (address: string): boolean => {
  const value = toIpv4Number(address);
  return PRIVATE_IPV4.some((r) => inRange(value, r));
};

const isPrivateIpv6 = (address: string): boolean => {
  const lower = address.toLowerCase();
  if (lower === '::' || lower === '::1') {
    return true;
  }
  const dotted = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    return isPrivateIpv4(dotted[1]);
  }
  const hex = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const high = Number.parseInt(hex[1], 16);
    const low = Number.parseInt(hex[2], 16);
    return isPrivateIpv4([high >> 8, high & 255, low >> 8, low & 255].join('.'));
  }
  return /^(?:f[cd]|fe[89ab]|ff)/.test(lower);
};

/**
 * Whether a URL points at this machine, a private network or link-local space by its literal
 * host. Names that only resolve to such addresses are refused later by the reader's egress proxy.
 */
export function isPrivateTarget(url: URL): boolean {
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal')) {
    return true;
  }
  const family = isIP(host);
  if (family === 4) {
    return isPrivateIpv4(host);
  }
  if (family === 6) {
    return isPrivateIpv6(host);
  }
  return false;
}
