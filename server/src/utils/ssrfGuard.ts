import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/**
 * SSRF guard for server-side fetches of URLs the server did not choose
 * (recipe image URLs are user-supplied; attribution/external links can
 * redirect anywhere).
 *
 * A URL is fetchable only when:
 * - it is http(s) with no embedded credentials,
 * - its host is not localhost / *.localhost / *.local / *.internal,
 * - an IP-literal host is a public address, and
 * - a hostname resolves (ALL A/AAAA answers) to public addresses only —
 *   one private answer among public ones blocks the fetch, so a
 *   rebinding-style mixed answer cannot slip through.
 *
 * Redirects are followed manually (max 5) and every hop is revalidated
 * the same way, so a public URL cannot 302 the server into
 * 169.254.169.254 or an internal service.
 *
 * Residual risk (accepted, documented): DNS is checked, then fetch
 * resolves again — a TTL-0 rebinding attacker could in theory swap the
 * answer between the check and the connect (TOCTOU). Closing that
 * needs connection pinning to the validated address with SNI/Host
 * preserved, which global fetch does not expose. The check still
 * blocks the practical attacks: literal private/metadata IPs,
 * hostnames that resolve privately, and redirects into private space.
 */

const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** True for loopback/private/link-local/reserved/multicast addresses. */
export function isPrivateOrReservedIp(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) return isPrivateIpv4(ip);
  if (version === 6) return isPrivateIpv6(ip.toLowerCase());
  return true; // not an IP at all: fail closed
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  const [a, b] = [parts[0] ?? 0, parts[1] ?? 0];
  if (a === 0) return true; // 0.0.0.0/8 "this host"
  if (a === 10) return true; // private
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local incl. cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // private
  if (a === 192 && b === 0) return true; // 192.0.0/24 + TEST-NET-1 192.0.2/24
  if (a === 192 && b === 88) return true; // 6to4 relay anycast (deprecated)
  if (a === 192 && b === 168) return true; // private
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51) return true; // TEST-NET-2
  if (a === 203 && b === 0) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

function isPrivateIpv6(ip: string): boolean {
  // IPv4-mapped / compatible forms: judge the embedded IPv4 address.
  const mapped = ip.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/) ?? ip.match(/^::(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped?.[1]) return isPrivateIpv4(mapped[1]);
  if (ip === '::' || ip === '::1') return true; // unspecified / loopback
  const firstHextet = parseInt(ip.split(':')[0] || '0', 16);
  // Global unicast is 2000::/3. Everything outside it — loopback,
  // link-local fe80::/10, unique-local fc00::/7, multicast ff00::/8,
  // NAT64 64:ff9b::/96, discard 100::/64 — is not a public target.
  if ((firstHextet & 0xe000) !== 0x2000) return true;
  if (ip.startsWith('2001:db8:') || ip === '2001:db8::') return true; // documentation
  return false;
}

function isBlockedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  );
}

export interface SsrfCheckOptions {
  /**
   * Allow a private/loopback INITIAL url (operator-configured targets
   * only, e.g. the link check's own frontend pages in local dev).
   * Redirects away from that origin are still fully validated;
   * same-origin redirects keep the allowance.
   */
  allowPrivateInitial?: boolean;
}

/**
 * Validate one URL (no redirect following). Returns the parsed URL when
 * fetchable, null when blocked/unparseable/unresolvable.
 */
export async function validatePublicHttpUrl(
  rawUrl: string,
  options: SsrfCheckOptions = {}
): Promise<URL | null> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;

  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname) && !options.allowPrivateInitial) return null;
    return url;
  }
  if (isBlockedHostname(hostname)) {
    return options.allowPrivateInitial ? url : null;
  }
  if (options.allowPrivateInitial) {
    // Operator-configured host: no DNS gate (it may legitimately be a
    // private dev host). Redirect hops get the full check below.
    return url;
  }
  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookup(hostname, { all: true, verbatim: true });
  } catch {
    return null;
  }
  if (addresses.length === 0) return null;
  if (addresses.some(({ address }) => isPrivateOrReservedIp(address))) return null;
  return url;
}

export interface SafeFetchStatus {
  ok: boolean;
  status: number | 'error';
}

/**
 * GET a URL, following redirects manually with SSRF revalidation on
 * every hop. The body is cancelled once the status is known — callers
 * only need reachability, never the bytes. Blocked, unresolvable, or
 * over-redirecting URLs report { ok: false, status: 'error' }, the
 * same shape as a network failure, so callers treat them as broken.
 */
export async function fetchStatusSafely(
  rawUrl: string,
  timeoutMs: number,
  options: SsrfCheckOptions = {}
): Promise<SafeFetchStatus> {
  let current = rawUrl;
  let initialOrigin: string | null = null;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const sameAsInitial =
      initialOrigin !== null &&
      (() => {
        try {
          return new URL(current).origin === initialOrigin;
        } catch {
          return false;
        }
      })();
    const validated = await validatePublicHttpUrl(current, {
      allowPrivateInitial: options.allowPrivateInitial === true && (hop === 0 || sameAsInitial),
    });
    if (!validated) return { ok: false, status: 'error' };
    if (hop === 0) initialOrigin = validated.origin;

    let resp: Response;
    try {
      resp = await fetch(validated.toString(), {
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      return { ok: false, status: 'error' };
    }
    const status = resp.status;
    const location =
      typeof resp.headers?.get === 'function' ? resp.headers.get('location') : null;
    await resp.body?.cancel().catch(() => undefined);

    if (REDIRECT_STATUSES.has(status) && location) {
      if (hop === MAX_REDIRECTS) return { ok: false, status: 'error' };
      try {
        current = new URL(location, validated).toString();
      } catch {
        return { ok: false, status: 'error' };
      }
      continue;
    }
    return { ok: resp.ok, status };
  }
  return { ok: false, status: 'error' };
}
