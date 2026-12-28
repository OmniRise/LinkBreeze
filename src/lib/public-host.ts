import dns from "node:dns/promises";
import { isForbiddenIp } from "@/lib/private-ip";

/**
 * Resolve a hostname and refuse any address that is not publicly routable
 * (security audit CD-2). Shared by every outbound fetcher — og-fetcher
 * hands this to linkpeek as `resolveHost`, the favicon fetcher checks each
 * URL and redirect hop with it before issuing a request. Hostname STRING
 * filters are not sufficient: a DNS name pointing at 169.254.169.254 or an
 * RFC 1918 address would otherwise sail through and get fetched.
 *
 * A hostname that does not RESOLVE here is passed through: the fetch itself
 * fails on the same lookup, so there is nothing to guard. The forbidden
 * signal is a successful resolution to a private address.
 */
export async function assertPublicHost(hostname: string): Promise<string[]> {
  let addrs: { address: string; family: number }[];
  try {
    addrs = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch {
    return []; // unresolvable — fetch will fail identically on its own
  }
  if (addrs.length === 0) return [];
  for (const { address } of addrs) {
    if (isForbiddenIp(address)) throw new Error(`forbidden address ${address}`);
  }
  return addrs.map((a) => a.address);
}
