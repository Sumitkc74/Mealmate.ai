import {
  fetchStatusSafely,
  isPrivateOrReservedIp,
  validatePublicHttpUrl,
} from '../utils/ssrfGuard';

// Hostname resolution is mocked: private.example resolves into private
// space, mixed.example returns one public and one metadata address,
// everything else is public.
jest.mock('node:dns/promises', () => ({
  lookup: jest.fn(async (hostname: string) => {
    if (hostname === 'private.example') return [{ address: '10.0.0.5', family: 4 }];
    if (hostname === 'mixed.example') {
      return [
        { address: '93.184.216.34', family: 4 },
        { address: '169.254.169.254', family: 4 },
      ];
    }
    if (hostname === 'unresolvable.example') throw new Error('ENOTFOUND');
    return [{ address: '93.184.216.34', family: 4 }];
  }),
}));

describe('isPrivateOrReservedIp', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '198.18.0.1',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    '::',
    'fe80::1',
    'fd00::1',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:169.254.169.254',
    '2001:db8::1',
  ])('blocks %s', (ip) => {
    expect(isPrivateOrReservedIp(ip)).toBe(true);
  });

  it.each(['93.184.216.34', '8.8.8.8', '172.32.0.1', '2606:4700:4700::1111'])(
    'allows public %s',
    (ip) => {
      expect(isPrivateOrReservedIp(ip)).toBe(false);
    }
  );
});

describe('validatePublicHttpUrl', () => {
  it('blocks private/metadata IP literals, including encoded forms', async () => {
    expect(await validatePublicHttpUrl('http://169.254.169.254/latest/meta-data')).toBeNull();
    expect(await validatePublicHttpUrl('http://127.0.0.1:5000/api')).toBeNull();
    expect(await validatePublicHttpUrl('http://[::1]/')).toBeNull();
    // URL parsing normalises integer/hex IPv4 forms to dotted quad.
    expect(await validatePublicHttpUrl('http://2130706433/')).toBeNull();
    expect(await validatePublicHttpUrl('http://0x7f000001/')).toBeNull();
  });

  it('blocks localhost and internal hostnames', async () => {
    expect(await validatePublicHttpUrl('http://localhost:5000/')).toBeNull();
    expect(await validatePublicHttpUrl('http://foo.localhost/')).toBeNull();
    expect(await validatePublicHttpUrl('http://metadata.google.internal/')).toBeNull();
    expect(await validatePublicHttpUrl('http://service.internal/')).toBeNull();
  });

  it('blocks hostnames resolving privately or mixed, and unresolvable hosts', async () => {
    expect(await validatePublicHttpUrl('https://private.example/img.jpg')).toBeNull();
    expect(await validatePublicHttpUrl('https://mixed.example/img.jpg')).toBeNull();
    expect(await validatePublicHttpUrl('https://unresolvable.example/img.jpg')).toBeNull();
  });

  it('blocks non-http schemes and embedded credentials', async () => {
    expect(await validatePublicHttpUrl('file:///etc/passwd')).toBeNull();
    expect(await validatePublicHttpUrl('gopher://example.com/')).toBeNull();
    expect(await validatePublicHttpUrl('https://user:pass@example.com/')).toBeNull();
  });

  it('allows a public https URL', async () => {
    const url = await validatePublicHttpUrl('https://example.com/img.jpg');
    expect(url?.hostname).toBe('example.com');
  });

  it('allowPrivateInitial permits the operator-configured dev frontend only', async () => {
    expect(
      await validatePublicHttpUrl('http://localhost:3000/', { allowPrivateInitial: true })
    ).not.toBeNull();
  });
});

describe('fetchStatusSafely redirects', () => {
  afterEach(() => jest.restoreAllMocks());

  function mockFetch(handler: (url: string) => { status: number; location?: string }) {
    return jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const { status, location } = handler(String(input));
      return {
        ok: status >= 200 && status < 300,
        status,
        headers: { get: (name: string) => (name === 'location' ? (location ?? null) : null) },
        body: { cancel: async () => undefined },
      } as unknown as Response;
    });
  }

  it('revalidates redirect hops: public -> metadata IP is blocked', async () => {
    const spy = mockFetch((url) =>
      url.includes('example.com')
        ? { status: 302, location: 'http://169.254.169.254/latest/meta-data' }
        : { status: 200 }
    );
    const result = await fetchStatusSafely('https://example.com/img.jpg', 1000);
    expect(result).toEqual({ ok: false, status: 'error' });
    // The metadata URL was never fetched.
    expect(spy.mock.calls.map((c) => String(c[0]))).toEqual(['https://example.com/img.jpg']);
  });

  it('revalidates redirect hops: public -> private-resolving host is blocked', async () => {
    mockFetch(() => ({ status: 301, location: 'https://private.example/secret' }));
    const result = await fetchStatusSafely('https://example.com/img.jpg', 1000);
    expect(result).toEqual({ ok: false, status: 'error' });
  });

  it('follows public redirects to a final status', async () => {
    mockFetch((url) =>
      url.endsWith('/old.jpg')
        ? { status: 302, location: '/new.jpg' }
        : { status: 200 }
    );
    const result = await fetchStatusSafely('https://example.com/old.jpg', 1000);
    expect(result).toEqual({ ok: true, status: 200 });
  });

  it('gives up after too many redirects', async () => {
    mockFetch(() => ({ status: 302, location: 'https://example.com/loop.jpg' }));
    const result = await fetchStatusSafely('https://example.com/loop.jpg', 1000);
    expect(result).toEqual({ ok: false, status: 'error' });
  });

  it('never fetches a blocked initial URL', async () => {
    const spy = mockFetch(() => ({ status: 200 }));
    const result = await fetchStatusSafely('http://127.0.0.1:5000/api/admin/backup', 1000);
    expect(result).toEqual({ ok: false, status: 'error' });
    expect(spy).not.toHaveBeenCalled();
  });
});
