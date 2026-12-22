import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { closeBrowsers, googleSearch } from "./search.js";
import type { SearchParams } from "./types.js";
import { VERSION } from "./version.js";

export interface ServeOptions {
  port?: number;
  host?: string;
  /** Require this key as `?api_key=` or `Authorization: Bearer`. Default: env SERP_API_KEY. Without one the server only listens on loopback (or with SERP_ALLOW_OPEN=1). */
  apiKey?: string;
  /** Searches running at once; more get HTTP 429. Default 6. */
  maxConcurrent?: number;
}

function send(res: ServerResponse, code: number, body: unknown): void {
  const text = JSON.stringify(body, null, 2);
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(text);
}

function keyMatches(given: string | undefined, want: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

function intParam(v: string | null, name: string): number | undefined {
  if (v === null || v === "") return undefined;
  if (!/^\d+$/.test(v)) throw new TypeError(`${name} must be a whole number.`);
  return Number(v);
}

export function paramsFromQuery(sp: URLSearchParams): SearchParams {
  const safe = sp.get("safe") ?? undefined;
  const resolve = sp.get("resolve_links");
  return {
    q: sp.get("q") ?? "",
    gl: sp.get("gl") ?? undefined,
    hl: sp.get("hl") ?? undefined,
    num: intParam(sp.get("num"), "num"),
    start: intParam(sp.get("start"), "start"),
    tbs: sp.get("tbs") ?? undefined,
    safe: safe as SearchParams["safe"],
    resolve_links: resolve === null ? undefined : /^sources$/i.test(resolve) ? "sources" : !/^(0|false|no)$/i.test(resolve),
  };
}

function isLoopback(host: string): boolean {
  return /^(127\.|localhost$|::1$|::ffff:127\.)/i.test(host);
}

/** Start the HTTP API: `GET /search?q=…` and `GET /health`. */
export function serve(opts: ServeOptions = {}): Promise<Server> {
  const port = opts.port ?? Number(process.env.PORT || 3000);
  const host = opts.host ?? process.env.HOST ?? "127.0.0.1";
  const apiKey = opts.apiKey ?? (process.env.SERP_API_KEY || undefined);
  const maxConcurrent = opts.maxConcurrent ?? 6;
  let running = 0;
  if (!apiKey && !isLoopback(host) && process.env.SERP_ALLOW_OPEN !== "1") {
    return Promise.reject(
      new Error(
        `Refusing to listen on ${host} without SERP_API_KEY: anyone who finds the port could spend your proxy traffic. ` +
          "Set SERP_API_KEY, listen on 127.0.0.1, or set SERP_ALLOW_OPEN=1 if something in front already checks access.",
      ),
    );
  }

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, { error: "Use GET." });
    if (url.pathname === "/health") return send(res, 200, { status: "ok", version: VERSION, running });
    if (url.pathname !== "/search") {
      return send(res, 404, { error: "Not found. Try GET /search?q=your+query&gl=us" });
    }
    if (apiKey) {
      const auth = req.headers.authorization;
      const bearer = auth?.startsWith("Bearer ") ? auth.slice(7) : undefined;
      if (!keyMatches(url.searchParams.get("api_key") ?? bearer, apiKey)) {
        return send(res, 401, { error: "Missing or wrong api_key." });
      }
    }
    let params: SearchParams;
    try {
      params = paramsFromQuery(url.searchParams);
    } catch (err) {
      return send(res, 400, { error: (err as Error).message });
    }
    if (running >= maxConcurrent) return send(res, 429, { error: "Too many searches at once, retry shortly." });
    running++;
    try {
      const result = await googleSearch(params);
      const s = result.search_metadata.status;
      send(res, s === "ok" || s === "empty" ? 200 : s === "blocked" ? 503 : 502, result);
    } catch (err) {
      send(res, err instanceof TypeError ? 400 : 500, { error: (err as Error).message });
    } finally {
      running--;
    }
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (!res.headersSent) send(res, 500, { error: String(err) });
    });
  });
  server.requestTimeout = 180_000;
  const stop = () => {
    server.close();
    void closeBrowsers().finally(() => process.exit(0));
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve(server));
  });
}
