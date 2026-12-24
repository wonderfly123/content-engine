import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { allowedUrl, isPublicAddress } from "@/lib/brands/public-address";
import { findSiteColors, type SiteDeps } from "@/lib/brands/site-colors";

describe("isPublicAddress", () => {
  it("refuses private, loopback, link-local, CGNAT, multicast and metadata IPv4", () => {
    for (const ip of ["0.0.0.0", "10.1.2.3", "100.64.0.1", "100.100.100.200", "127.0.0.1", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.168.1.1", "198.18.0.1", "224.0.0.1", "255.255.255.255", "168.63.129.16"])
      expect(isPublicAddress(ip), ip).toBe(false);
    for (const ip of ["8.8.8.8", "93.184.216.34", "172.32.0.1", "100.128.0.1"]) expect(isPublicAddress(ip), ip).toBe(true);
  });

  it("refuses non-public IPv6, mapped and tunnelled forms included", () => {
    for (const ip of ["::", "::1", "fe80::1", "fe80::1%en0", "fc00::1", "fd00:ec2::254", "ff02::1", "fec0::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:a9fe:a9fe", "::ffff:10.0.0.1", "64:ff9b::7f00:1", "2002:7f00:1::", "2001::1", "2001:db8::1", "::127.0.0.1"])
      expect(isPublicAddress(ip), ip).toBe(false);
    for (const ip of ["2606:4700:4700::1111", "2a00:1450:4001:81b::200e", "::ffff:8.8.8.8"]) expect(isPublicAddress(ip), ip).toBe(true);
  });

  it("refuses anything that is not an address", () => {
    for (const bad of ["", "localhost", "example.com", "999.1.1.1"]) expect(isPublicAddress(bad), bad).toBe(false);
  });
});

describe("allowedUrl", () => {
  it("allows only plain http and https", () => {
    expect(allowedUrl("https://example.com/a")?.href).toBe("https://example.com/a");
    for (const bad of [
      "file:///etc/passwd", "ftp://example.com", "gopher://x", "data:text/html,x", "javascript:alert(1)", "http://user:pw@example.com",
      "http://example.com:8080", "http://127.0.0.1", "http://[::1]/", "http://[::ffff:127.0.0.1]/", "http://2130706433/", "http://0x7f.1/", "http://169.254.169.254/latest", "not a url",
    ])
      expect(allowedUrl(bad), bad).toBeNull();
  });
});

type Page = { status?: number; type?: string; location?: string; body?: string | Buffer; encoding?: string };

function deps(pages: Record<string, Page>, dns: Record<string, string[]> = {}) {
  const get = vi.fn<SiteDeps["get"]>(async (url) => {
    const page = pages[url.href];
    if (!page) throw new Error("no such page");
    return {
      status: page.status ?? 200,
      headers: { "content-type": page.type ?? "text/html; charset=utf-8", location: page.location, "content-encoding": page.encoding },
      body: Readable.from([Buffer.from(page.body ?? "")]),
    };
  });
  const resolve: SiteDeps["resolve"] = async (host) => (dns[host] ?? ["93.184.216.34"]).map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  return { get, resolve };
}

const HOME = `<meta name="theme-color" content="#c2185b"><link rel="stylesheet" href="/site.css">`;

describe("findSiteColors", () => {
  it("reads the page and its stylesheet, connecting to the checked address", async () => {
    const d = deps({ "https://shop.test/": { body: HOME }, "https://shop.test/site.css": { type: "text/css", body: ":root{--brand:#1a4fd6}" } });
    expect(await findSiteColors("shop.test", d)).toEqual(["#c2185b", "#1a4fd6"]);
    expect(d.get.mock.calls[0]![1]).toEqual({ address: "93.184.216.34", family: 4 });
  });

  it("unzips a compressed reply", async () => {
    const d = deps({ "https://shop.test/": { body: gzipSync(`<meta name="theme-color" content="#c2185b">`), encoding: "gzip" } });
    expect(await findSiteColors("https://shop.test", d)).toEqual(["#c2185b"]);
  });

  it("asks for at most three stylesheets", async () => {
    const links = [1, 2, 3, 4, 5].map((n) => `<link rel="stylesheet" href="/${n}.css">`).join("");
    const d = deps({ "https://shop.test/": { body: links } });
    await findSiteColors("https://shop.test", d);
    expect(d.get).toHaveBeenCalledTimes(4);
  });

  it("never connects when any address of the name is private", async () => {
    for (const addresses of [["127.0.0.1"], ["93.184.216.34", "10.0.0.1"], ["::1"], ["::ffff:169.254.169.254"], []]) {
      const d = deps({ "https://bad.test/": { body: HOME } }, { "bad.test": addresses });
      expect(await findSiteColors("https://bad.test", d)).toEqual([]);
      expect(d.get).not.toHaveBeenCalled();
    }
  });

  it("refuses a redirect to a private place, by address or by name", async () => {
    for (const location of ["http://127.0.0.1/", "http://inside.test/", "file:///etc/passwd"]) {
      const d = deps({ "https://shop.test/": { status: 302, location }, "http://inside.test/": { body: HOME }, "http://127.0.0.1/": { body: HOME } }, { "inside.test": ["192.168.0.10"] });
      expect(await findSiteColors("https://shop.test", d), location).toEqual([]);
      expect(d.get).toHaveBeenCalledTimes(1);
    }
  });

  it("follows up to three redirects and no more", async () => {
    const hops = (n: number) => {
      const pages: Record<string, Page> = {};
      for (let i = 0; i < n; i++) pages[`https://shop.test/${i || ""}`] = { status: 301, location: `/${i + 1}` };
      pages[`https://shop.test/${n}`] = { body: `<meta name="theme-color" content="#c2185b">` };
      return deps(pages);
    };
    expect(await findSiteColors("https://shop.test", hops(3))).toEqual(["#c2185b"]);
    expect(await findSiteColors("https://shop.test", hops(4))).toEqual([]);
  });

  it("reads only the right content type and stops at the size limit", async () => {
    expect(await findSiteColors("https://shop.test", deps({ "https://shop.test/": { type: "application/json", body: HOME } }))).toEqual([]);
    const late = "x".repeat(1_500_000) + `<meta name="theme-color" content="#c2185b">`;
    expect(await findSiteColors("https://shop.test", deps({ "https://shop.test/": { body: late } }))).toEqual([]);
  });

  it("gives [] for any failure", async () => {
    expect(await findSiteColors("https://gone.test", deps({}))).toEqual([]);
    expect(await findSiteColors("", deps({}))).toEqual([]);
    expect(await findSiteColors("https://shop.test", { get: deps({}).get, resolve: async () => { throw new Error("ENOTFOUND"); } })).toEqual([]);
  });
});
