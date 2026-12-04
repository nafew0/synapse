import { isPrivateTarget } from './address';

describe('isPrivateTarget', () => {
  it.each([
    'http://localhost:3080/health',
    'http://api.localhost/',
    'http://metadata.google.internal/',
    'http://127.0.0.1/',
    'http://10.1.2.3/',
    'http://172.16.0.1/',
    'http://172.31.255.255/',
    'http://192.168.1.1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://100.64.0.1/',
    'http://0.0.0.0/',
    'http://[::1]/',
    'http://[fd00::1]/',
    'http://[fe80::1]/',
    'http://[::ffff:127.0.0.1]/',
  ])('refuses %s', (url) => {
    expect(isPrivateTarget(new URL(url))).toBe(true);
  });

  it.each([
    'https://www.bdren.net.bd/news',
    'https://8.8.8.8/',
    'http://172.32.0.1/',
    'http://203.96.189.220/',
    'https://[2606:4700::1111]/',
    'https://localhost.example.com/',
  ])('allows %s', (url) => {
    expect(isPrivateTarget(new URL(url))).toBe(false);
  });
});
