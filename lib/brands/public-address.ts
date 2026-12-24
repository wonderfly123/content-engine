/**
 * Which addresses the server may connect to when it fetches a URL a person typed (lib/brands/site-colors.ts):
 * public internet only, never the machine itself, a private network or a cloud metadata service.
 */
import { BlockList, isIP } from "node:net";

const v4 = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT (and Alibaba's metadata address)
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // 6to4 relay
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved and broadcast
] as const) v4.addSubnet(network, prefix, "ipv4");
v4.addAddress("168.63.129.16", "ipv4"); // Azure's platform address

/** IPv6 is allow-listed: global unicast, less the ranges inside it that tunnel or are not real hosts. */
const v6Global = new BlockList();
v6Global.addSubnet("2000::", 3, "ipv6");
const v6Special = new BlockList();
v6Special.addSubnet("2001::", 23, "ipv6"); // protocol assignments, Teredo
v6Special.addSubnet("2001:db8::", 32, "ipv6"); // documentation
v6Special.addSubnet("2002::", 16, "ipv6"); // 6to4 (wraps any IPv4 address)
v6Special.addSubnet("3fff::", 20, "ipv6"); // documentation

const mapped = new BlockList();
mapped.addSubnet("::ffff:0:0", 96, "ipv6");

/** Whether an IP address (v4 or v6) is a public one. Anything that is not an IP address is refused. */
export function isPublicAddress(ip: string): boolean {
  if (ip.includes("%")) return false; // a zone id only ever names a local link
  const family = isIP(ip);
  if (family === 4) return !v4.check(ip, "ipv4");
  if (family !== 6) return false;
  // An IPv4 address written as IPv6 is judged as that IPv4 address (BlockList matches the v4 rules on it).
  if (mapped.check(ip, "ipv6")) return !v4.check(ip, "ipv6");
  return v6Global.check(ip, "ipv6") && !v6Special.check(ip, "ipv6");
}

/** The URL if the server may try it (http or https, default port, no sign-in in it, not a private bare IP), else null. */
export function allowedUrl(raw: string, base?: URL): URL | null {
  let url: URL;
  try {
    url = new URL(raw, base);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password || url.port) return null;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!host || (isIP(host) && !isPublicAddress(host))) return null;
  return url;
}
