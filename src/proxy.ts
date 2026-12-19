import { ProxyHat, buildProxyUsername, PROXYHAT_GATEWAY, PROXYHAT_PORT_HTTP } from "proxyhat";
import { randomBytes } from "node:crypto";
import { request as httpRequest } from "node:http";

/** Where browsers connect. Resolved once from the environment; each exit gets its own session id. */
export type ProxySource =
  | { kind: "proxyhat"; username: string; password: string; label: string }
  | { kind: "generic"; server: string; username: string; password: string; label: string };

/** Proxy settings for one browser (Patchright `proxy` option). */
export interface BrowserProxy {
  server: string;
  username?: string;
  password?: string;
}

interface SubUserLike {
  suspended_at?: string | null;
  lifecycle_status?: string;
  provisioning?: boolean;
  is_traffic_limited?: boolean;
  traffic_limit: number;
  used_traffic: number;
}

/**
 * A sub-user can carry traffic when it is active, provisioned and has headroom
 * (`is_traffic_limited: false` = no cap; `traffic_limit: 0` on a capped one = no traffic).
 */
export function isUsableSubUser(s: SubUserLike): boolean {
  if (s.suspended_at) return false;
  if (s.lifecycle_status !== "active") return false;
  if (s.provisioning) return false;
  if (s.is_traffic_limited === false) return true;
  return s.used_traffic < s.traffic_limit;
}

const apiCache = new Map<string, Promise<{ username: string; password: string }>>();

async function subUserFromApi(apiKey: string, want?: string): Promise<{ username: string; password: string }> {
  let list;
  try {
    list = await new ProxyHat({ apiKey }).sub_users.list();
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`ProxyHat API lookup failed (${reason}). Check PROXYHAT_API_KEY.`);
  }
  const chosen = want ? list.find((s) => s.uuid === want || s.name === want) : list.filter(isUsableSubUser)[0];
  if (!chosen?.proxy_username || !chosen.proxy_password) {
    throw new Error(
      want
        ? `No ProxyHat sub-user matched PROXYHAT_SUBUSER="${want}".`
        : "No usable ProxyHat sub-user (all suspended, provisioning or out of traffic). Top one up or set PROXYHAT_SUBUSER.",
    );
  }
  return { username: chosen.proxy_username, password: chosen.proxy_password };
}

/**
 * Proxy source from the environment, first match wins:
 *   1. PROXYHAT_USERNAME + PROXYHAT_PASSWORD — ProxyHat residential gateway.
 *   2. PROXYHAT_API_KEY — the first usable sub-user of the account (or PROXYHAT_SUBUSER).
 *   3. PROXY_URL — any HTTP proxy, e.g. http://user:pass@host:port.
 *   4. nothing — the browser connects directly from this machine's IP.
 */
export async function resolveProxySource(env: NodeJS.ProcessEnv = process.env): Promise<ProxySource | null> {
  const user = env.PROXYHAT_USERNAME?.trim();
  const pass = env.PROXYHAT_PASSWORD?.trim();
  if (user && pass) return { kind: "proxyhat", username: user, password: pass, label: "ProxyHat residential" };

  const apiKey = env.PROXYHAT_API_KEY?.trim();
  if (apiKey) {
    const want = env.PROXYHAT_SUBUSER?.trim() || undefined;
    const key = `${apiKey}\u0000${want ?? ""}`;
    let pending = apiCache.get(key);
    if (!pending) {
      pending = subUserFromApi(apiKey, want);
      pending.catch(() => apiCache.delete(key));
      apiCache.set(key, pending);
    }
    const creds = await pending;
    return { kind: "proxyhat", ...creds, label: "ProxyHat residential (API key)" };
  }

  const url = env.PROXY_URL?.trim();
  if (url) {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      throw new Error("PROXY_URL is not a valid URL (expected http://user:pass@host:port).");
    }
    return {
      kind: "generic",
      server: `${u.protocol}//${u.host}`,
      username: decodeURIComponent(u.username),
      password: decodeURIComponent(u.password),
      label: `proxy ${u.host}`,
    };
  }
  return null;
}

/** A fresh 16-hex-char session id: one sticky residential IP per browser. */
export function newSessionId(): string {
  return randomBytes(8).toString("hex");
}

/**
 * Proxy for one browser exit. With ProxyHat every exit is a separate sticky residential IP in
 * `country` (30-minute session); with a generic proxy every exit uses the same settings.
 */
/** IP quality tier used when PROXYHAT_FILTER is unset. */
export const DEFAULT_FILTER = "high";

export function exitProxy(
  source: ProxySource | null,
  country: string,
  sid: string,
  env: NodeJS.ProcessEnv = process.env,
): BrowserProxy | undefined {
  if (!source) return undefined;
  if (source.kind === "generic") {
    return { server: source.server, username: source.username || undefined, password: source.password || undefined };
  }
  // Region / city targeting from the environment applies only to its own country.
  const envCountry = env.PROXYHAT_COUNTRY?.trim().toLowerCase();
  const sameCountry = envCountry === country.toLowerCase();
  const region = sameCountry ? env.PROXYHAT_REGION?.trim() || undefined : undefined;
  const city = region ? env.PROXYHAT_CITY?.trim() || undefined : undefined;
  const username = buildProxyUsername(source.username, {
    country: country.toLowerCase(),
    region,
    city,
    sid,
    ttl: "30m",
    // Google refuses most unfiltered exits; the "high" tier passes far more often (measured 12.2026).
    // PROXYHAT_FILTER=none falls back to the gateway default.
    filter: env.PROXYHAT_FILTER?.trim() || DEFAULT_FILTER,
  });
  return { server: `http://${PROXYHAT_GATEWAY}:${PROXYHAT_PORT_HTTP}`, username, password: source.password };
}

/** Forget sub-users looked up by API key, so the next resolve asks the API again. */
export function forgetApiSubUsers(): void {
  apiCache.clear();
}

/** Test-only. */
export const _clearProxyCache = forgetApiSubUsers;

/**
 * Ask the proxy for a tunnel the way Chrome does and return its HTTP status. Chrome reports any
 * refused CONNECT as ERR_TUNNEL_CONNECTION_FAILED and hides the reason (402 out of traffic,
 * 407 wrong password); this recovers it. Undefined when the proxy could not be reached.
 */
export function probeProxy(proxy: BrowserProxy, timeoutMs = 8_000): Promise<number | undefined> {
  return new Promise((resolve) => {
    let url: URL;
    try {
      url = new URL(proxy.server);
    } catch {
      return resolve(undefined);
    }
    if (url.protocol !== "http:") return resolve(undefined);
    const headers: Record<string, string> = { Host: "www.google.com:443" };
    if (proxy.username) {
      headers["Proxy-Authorization"] =
        "Basic " + Buffer.from(`${proxy.username}:${proxy.password ?? ""}`).toString("base64");
    }
    const req = httpRequest({
      host: url.hostname,
      port: Number(url.port) || 80,
      method: "CONNECT",
      path: "www.google.com:443",
      headers,
      timeout: timeoutMs,
    });
    req.on("connect", (res, socket) => {
      socket.destroy();
      resolve(res.statusCode);
    });
    req.on("response", (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(undefined));
    req.end();
  });
}
