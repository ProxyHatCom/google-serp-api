import { describe, expect, it } from "vitest";
import { buildGoogleUrl, geoFor } from "../src/geo.js";
import { decodeRedirect, normalizeParams, resolveOrder } from "../src/search.js";
import { paramsFromQuery, serve } from "../src/server.js";
import { _clearProxyCache, exitProxy, probeProxy, resolveProxySource } from "../src/proxy.js";
import { createServer } from "node:http";

describe("normalizeParams", () => {
  it("fills defaults from the country", () => {
    expect(normalizeParams({ q: " coffee " })).toMatchObject({ q: "coffee", gl: "us", hl: "en", num: 10, start: 0, resolve_links: true });
    expect(normalizeParams({ q: "kaffee", gl: "DE" })).toMatchObject({ gl: "de", hl: "de" });
  });
  it("rejects bad input", () => {
    expect(() => normalizeParams({ q: "" })).toThrow(/q is required/);
    expect(() => normalizeParams({ q: "x", gl: "usa" })).toThrow(/gl/);
    expect(() => normalizeParams({ q: "x", num: 0 })).toThrow(/num/);
    expect(() => normalizeParams({ q: "x", num: 2.5 })).toThrow(/num/);
    expect(() => normalizeParams({ q: "x", hl: "en<script>" })).toThrow(/hl/);
    expect(() => normalizeParams({ q: "x", safe: "maybe" as "off" })).toThrow(/safe/);
  });
});

describe("google url and geo", () => {
  it("builds the results URL", () => {
    const u = new URL(buildGoogleUrl({ q: "a b&c", gl: "gb", hl: "en", start: 10, tbs: "qdr:w" }));
    expect(u.hostname).toBe("www.google.com");
    expect(u.searchParams.get("q")).toBe("a b&c");
    expect(u.searchParams.get("start")).toBe("10");
    expect(u.searchParams.get("tbs")).toBe("qdr:w");
    expect(new URL(buildGoogleUrl({ q: "x", gl: "us", hl: "en", start: 0 })).searchParams.has("start")).toBe(false);
  });
  it("knows locales and time zones", () => {
    expect(geoFor("jp")).toMatchObject({ hl: "ja", timezoneId: "Asia/Tokyo" });
    expect(geoFor("zz")).toEqual({ hl: "en", locale: "en-US", timezoneId: "UTC" });
  });
});

describe("decodeRedirect", () => {
  it("reads targets that are in the URL, leaves /goto alone", () => {
    expect(decodeRedirect("/url?q=https://example.com/a&sa=U")).toBe("https://example.com/a");
    expect(decodeRedirect("https://example.com/direct")).toBe("https://example.com/direct");
    expect(decodeRedirect("/goto?url=CAESabc")).toBeUndefined();
  });
});

describe("HTTP query params", () => {
  it("parses numbers and flags", () => {
    const p = paramsFromQuery(new URLSearchParams("q=pizza&gl=it&num=20&resolve_links=false"));
    expect(p).toMatchObject({ q: "pizza", gl: "it", num: 20, resolve_links: false });
    expect(() => paramsFromQuery(new URLSearchParams("q=x&num=ten"))).toThrow(/num/);
  });
});

describe("proxy source", () => {
  it("prefers ProxyHat credentials, then PROXY_URL", async () => {
    _clearProxyCache();
    expect(await resolveProxySource({})).toBeNull();
    const ph = await resolveProxySource({ PROXYHAT_USERNAME: "u1", PROXYHAT_PASSWORD: "p1", PROXY_URL: "http://a:b@h:1" });
    expect(ph).toMatchObject({ kind: "proxyhat", username: "u1" });
    const g = await resolveProxySource({ PROXY_URL: "http://us%40er:p%3Ass@proxy.example:3128" });
    expect(g).toMatchObject({ kind: "generic", server: "http://proxy.example:3128", username: "us@er", password: "p:ss" });
    await expect(resolveProxySource({ PROXY_URL: "not a url" })).rejects.toThrow(/PROXY_URL/);
  });
  it("gives each exit its own sticky session in the search country", () => {
    const src = { kind: "proxyhat" as const, username: "user", password: "pw", label: "x" };
    const a = exitProxy(src, "de", "aaaaaaaa", {});
    expect(a?.server).toMatch(/^http:\/\/gate\.proxyhat\.com:8080$/);
    expect(a?.username).toMatch(/country-de/);
    expect(a?.username).toMatch(/sid-aaaaaaaa/);
    // city targeting only for its own country
    const env = { PROXYHAT_COUNTRY: "us", PROXYHAT_REGION: "california" };
    expect(exitProxy(src, "us", "bbbbbbbb", env)?.username).toMatch(/california/);
    expect(exitProxy(src, "de", "bbbbbbbb", env)?.username).not.toMatch(/california/);
    expect(exitProxy(null, "us", "bbbbbbbb")).toBeUndefined();
    // quality filter: "high" unless overridden
    expect(a?.username).toMatch(/filter-high/);
    expect(exitProxy(src, "de", "cccccccc", { PROXYHAT_FILTER: "medium" })?.username).toMatch(/filter-medium/);
    expect(exitProxy(src, "de", "cccccccc", { PROXYHAT_FILTER: "none" })?.username).not.toMatch(/filter-/);
  });
});

describe("serve", () => {
  it("refuses a non-loopback address without SERP_API_KEY", async () => {
    const saved = { key: process.env.SERP_API_KEY, open: process.env.SERP_ALLOW_OPEN };
    delete process.env.SERP_API_KEY;
    delete process.env.SERP_ALLOW_OPEN;
    try {
      await expect(serve({ host: "0.0.0.0", port: 0 })).rejects.toThrow(/SERP_API_KEY/);
      const server = await serve({ host: "0.0.0.0", port: 0, apiKey: "k" });
      await new Promise<void>((r) => server.close(() => r()));
    } finally {
      if (saved.key !== undefined) process.env.SERP_API_KEY = saved.key;
      if (saved.open !== undefined) process.env.SERP_ALLOW_OPEN = saved.open;
    }
  });
});

describe("probeProxy", () => {
  it("returns the status the proxy gave a refused CONNECT", async () => {
    let auth: string | undefined;
    const proxy = createServer();
    proxy.on("connect", (req, socket) => {
      auth = req.headers["proxy-authorization"];
      socket.end("HTTP/1.1 402 user reached limit\r\nConnection: close\r\n\r\n");
    });
    await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
    const port = (proxy.address() as { port: number }).port;
    try {
      expect(await probeProxy({ server: `http://127.0.0.1:${port}`, username: "u", password: "p" })).toBe(402);
      expect(auth).toBe("Basic " + Buffer.from("u:p").toString("base64"));
    } finally {
      proxy.close();
    }
  });

  it("is undefined when nothing listens", async () => {
    expect(await probeProxy({ server: "http://127.0.0.1:1" }, 2_000)).toBeUndefined();
  });
});

describe("resolveOrder", () => {
  const organic = [
    { href: "/goto?url=a", displayed_link: "https://a.com › x" },
    { href: "/goto?url=b", displayed_link: undefined },
  ];
  const refs = [{ href: "/goto?url=c", origin: "https://c.com" }, { href: undefined }, { href: "/goto?url=d" }];

  it("goes down the page by default", () => {
    expect(resolveOrder(organic, refs, true)).toEqual([0, 1, 2, 4]);
    expect(resolveOrder(organic, refs, false)).toEqual([]);
  });

  it('"sources": unknown sources, then known ones, then results without a visible site', () => {
    expect(resolveOrder(organic, refs, "sources")).toEqual([4, 2, 1]);
  });

  it("only accepts the documented values", () => {
    expect(normalizeParams({ q: "x", resolve_links: "sources" }).resolve_links).toBe("sources");
    expect(() => normalizeParams({ q: "x", resolve_links: "all" as never })).toThrow(/resolve_links/);
  });
});
