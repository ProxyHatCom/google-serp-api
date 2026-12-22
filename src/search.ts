import { buildGoogleUrl, geoFor } from "./geo.js";
import { originFromBreadcrumb, parseSerp, type ParsedSerp, type RawOrganic } from "./parse.js";
import { ExitPool, type PoolOptions } from "./pool.js";
import { exitProxy, newSessionId, probeProxy } from "./proxy.js";
import type { Exit } from "./browser.js";
import type { OrganicResult, SearchParams, SearchResult, SearchStatus } from "./types.js";

export interface SearchOptions {
  /** Browser pool to use. Default: one shared pool per process (see `closeBrowsers`). */
  pool?: ExitPool;
  /** Fresh exits to try when Google refuses one. Default 8 with a proxy, 1 without. */
  maxExits?: number;
  /** Give up after this long. Default 120 s. */
  timeoutMs?: number;
  /** Time allowed for resolving result links. Default 15 s. */
  resolveBudgetMs?: number;
  /** Progress lines (exit refused, page loaded …), e.g. for a CLI spinner. */
  onProgress?: (message: string) => void;
}

let shared: ExitPool | undefined;

/** The process-wide pool used when `SearchOptions.pool` is not given. */
export function defaultPool(opts?: PoolOptions): ExitPool {
  shared ??= new ExitPool(opts);
  return shared;
}

/** Close the browsers of the shared pool, so a script can exit. */
export async function closeBrowsers(): Promise<void> {
  const p = shared;
  shared = undefined;
  await p?.close();
}

type Normalized = SearchResult["search_parameters"] & { resolve_links: boolean | "sources" };

export function normalizeParams(p: SearchParams): Normalized {
  const q = typeof p.q === "string" ? p.q.trim() : "";
  if (!q) throw new TypeError("q is required.");
  if (q.length > 2048) throw new TypeError("q is longer than 2048 characters.");
  const gl = (p.gl ?? "us").trim().toLowerCase();
  if (!/^[a-z]{2}$/.test(gl)) throw new TypeError(`gl must be a two-letter country code, got "${p.gl}".`);
  const hl = (p.hl ?? geoFor(gl).hl).trim();
  if (!/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,4})?$/.test(hl)) throw new TypeError(`hl is not a language code: "${p.hl}".`);
  const num = p.num ?? 10;
  if (!Number.isInteger(num) || num < 1 || num > 100) throw new TypeError("num must be an integer 1–100.");
  const start = p.start ?? 0;
  if (!Number.isInteger(start) || start < 0 || start > 500) throw new TypeError("start must be an integer 0–500.");
  if (p.safe !== undefined && p.safe !== "active" && p.safe !== "off") throw new TypeError('safe must be "active" or "off".');
  if (p.tbs !== undefined && (typeof p.tbs !== "string" || p.tbs.length > 200)) throw new TypeError("tbs is invalid.");
  if (p.resolve_links != null && typeof p.resolve_links !== "boolean" && p.resolve_links !== "sources") {
    throw new TypeError('resolve_links must be true, false or "sources".');
  }
  return { q, gl, hl, num, start, tbs: p.tbs || undefined, safe: p.safe, resolve_links: p.resolve_links ?? true };
}

/** Old-style `/url?q=https://…` redirects carry the target in the query; the newer `/goto` ones do not. */
export function decodeRedirect(href: string): string | undefined {
  try {
    const u = new URL(href, "https://www.google.com");
    if (!/(^|\.)google\.[a-z.]+$/.test(u.hostname)) return u.toString();
    for (const key of ["q", "url"]) {
      const v = u.searchParams.get(key);
      if (v && /^https?:\/\//.test(v)) return v;
    }
  } catch {
    /* fall through */
  }
  return undefined;
}

function absolute(href: string): string {
  return new URL(href, "https://www.google.com").toString();
}

/**
 * Search Google and return SerpApi-style JSON: organic results, AI Overview, People Also Ask
 * and related searches. Runs a real Chrome through your proxy; a refused exit is swapped for a
 * fresh IP automatically. Never throws for Google-side failures: check `search_metadata.status`.
 */
export async function googleSearch(params: SearchParams, opts: SearchOptions = {}): Promise<SearchResult> {
  const t0 = Date.now();
  const p = normalizeParams(params);
  const { resolve_links, ...search_parameters } = p;
  const pool = opts.pool ?? defaultPool();
  const deadline = t0 + (opts.timeoutMs ?? 120_000);
  const log = opts.onProgress ?? (() => {});
  const firstUrl = buildGoogleUrl({ ...p, start: p.start });

  const finish = (status: SearchStatus, extra: Partial<SearchResult> & { exits: number; meta?: object }): SearchResult => {
    const { exits, meta, ...rest } = extra;
    return {
      search_metadata: {
        status,
        created_at: new Date(t0).toISOString(),
        total_time_taken: Math.round((Date.now() - t0) / 100) / 10,
        google_url: firstUrl,
        exits_tried: exits,
        ...meta,
      },
      search_parameters,
      organic_results: [],
      related_questions: [],
      related_searches: [],
      ...rest,
    };
  };

  let source;
  try {
    source = await pool.proxySource();
  } catch (err) {
    return finish("error", { exits: 0, error: err instanceof Error ? err.message : String(err) });
  }
  const maxExits = opts.maxExits ?? (source ? 8 : 1);

  let exits = 0;
  let lastError = "";
  let refused = 0;
  let probed = false;
  while (exits < maxExits && Date.now() < deadline) {
    exits++;
    let exit: Exit | undefined;
    let served = false;
    try {
      exit = await pool.acquire(p.gl, deadline);
      const page = await exit.load(firstUrl, Math.min(30_000, Math.max(5_000, deadline - Date.now())));
      const first = parseSerp(page.html, page.url);
      if (first.kind !== "serp") {
        refused++;
        lastError = first.kind === "sorry" ? "Google refused this IP (/sorry captcha)." : `Unexpected page: ${page.url}`;
        log(`exit ${exits}: refused (${first.kind}), trying a fresh IP`);
        continue;
      }
      served = true;
      log(`exit ${exits}: served`);
      const organic = await morePages(exit, p, first, deadline, log);
      const result = await assemble(exit, p, first, organic, resolve_links, opts.resolveBudgetMs ?? 15_000, deadline);
      const status: SearchStatus = result.organic_results?.length || result.ai_overview ? "ok" : "empty";
      return finish(status, { ...result, exits, meta: { location: first.location, ...result.meta } });
    } catch (err) {
      lastError = err instanceof Error ? err.message.split("\n")[0]! : String(err);
      log(`exit ${exits}: ${lastError}`);
      if (/No display|Xvfb|Executable doesn't exist|browserType\.launch/i.test(lastError)) break;
      // The gateway refused the credentials (sub-user out of traffic, suspended): look it up again.
      if (/ERR_TUNNEL_CONNECTION_FAILED|ERR_INVALID_AUTH_CREDENTIALS|ERR_PROXY_AUTH|\b40[27]\b/.test(lastError)) {
        pool.forgetProxySource();
        // Chrome hides why the tunnel was refused; ask the gateway once. Out of traffic or a wrong
        // password will not change on the next IP, so say so and stop instead of burning the exits.
        // Re-resolve first: a sub-user picked by API key gives way to another one with traffic left.
        const left = deadline - Date.now();
        const fresh = source && !probed && left > 1_000 ? await pool.proxySource().catch(() => null) : null;
        if (fresh) {
          probed = true;
          const proxy = exitProxy(fresh, p.gl, newSessionId(), pool.opts.env)!;
          const code = await probeProxy(proxy, Math.min(8_000, left));
          if (code === 402 || code === 407) {
            lastError =
              code === 402
                ? "The proxy answered 402: this sub-user has no traffic left. Add traffic in the ProxyHat dashboard or use another sub-user (PROXYHAT_SUBUSER)."
                : "The proxy answered 407: the proxy username or password is wrong.";
            log(`exit ${exits}: ${lastError}`);
            break;
          }
        }
      }
    } finally {
      if (exit) await pool.release(exit, served);
    }
  }
  const status: SearchStatus = refused > 0 && refused === exits ? "blocked" : "error";
  const hint = source
    ? ""
    : " No proxy is configured, so every try comes from this machine's IP; set PROXYHAT_USERNAME/PROXYHAT_PASSWORD or PROXY_URL.";
  return finish(status, { exits, error: `${lastError || "Timed out."}${hint}` });
}

async function morePages(
  exit: Exit,
  p: Normalized,
  first: ParsedSerp,
  deadline: number,
  log: (m: string) => void,
): Promise<RawOrganic[]> {
  const organic = [...first.organic];
  let lastCount = first.organic.length;
  for (let page = 1; organic.length < p.num && lastCount > 0 && Date.now() < deadline - 15_000; page++) {
    const url = buildGoogleUrl({ ...p, start: p.start + page * 10 });
    try {
      const res = await exit.load(url);
      const parsed = parseSerp(res.html, res.url);
      if (parsed.kind !== "serp") break;
      const seen = new Set(organic.map((o) => o.href));
      const fresh = parsed.organic.filter((o) => !seen.has(o.href));
      organic.push(...fresh);
      lastCount = fresh.length;
      log(`page ${page + 1}: ${fresh.length} results`);
    } catch {
      break;
    }
  }
  return organic.slice(0, p.num);
}

/**
 * Which links to resolve, and in what order, as indexes into [...organic, ...refs]. Google answers
 * each further redirect of a page more slowly, so those at the end of the list may miss the budget.
 */
export function resolveOrder(
  organic: Pick<RawOrganic, "href" | "displayed_link">[],
  refs: { href?: string; origin?: string }[],
  mode: boolean | "sources",
): number[] {
  const org = organic.flatMap((o, i) => (o.href ? [i] : []));
  const src = refs.flatMap((r, k) => (r.href ? [organic.length + k] : []));
  if (mode === false) return [];
  if (mode === true) return [...org, ...src];
  // Sources we know nothing about go first: for the others at least the site is known.
  const known = (i: number) => (refs[i - organic.length]!.origin ? 1 : 0);
  src.sort((a, b) => known(a) - known(b));
  return [...src, ...org.filter((i) => !/^https?:\/\//.test(organic[i]!.displayed_link ?? ""))];
}

async function assemble(
  exit: Exit,
  p: Normalized,
  first: ParsedSerp,
  organic: RawOrganic[],
  resolve: boolean | "sources",
  budgetMs: number,
  deadline: number,
): Promise<Partial<SearchResult> & { meta: object }> {
  const refs = first.aiOverview?.references ?? [];
  const hrefs = [...organic.map((o) => o.href), ...refs.map((r) => r.href ?? "")];
  const decoded = hrefs.map((h, i) => organic[i]?.url ?? (h ? decodeRedirect(h) : undefined));
  const wanted = resolveOrder(organic, refs, resolve);
  const pending = wanted.filter((i) => !decoded[i]);
  if (resolve && pending.length) {
    const budget = Math.max(0, Math.min(budgetMs, deadline - Date.now()));
    // A page can be both a result and a source: open it once.
    const unique = [...new Set(pending.map((i) => hrefs[i]!))];
    const got = budget > 1_000 ? await exit.resolveLinks(unique, budget) : [];
    for (const idx of pending) decoded[idx] = got[unique.indexOf(hrefs[idx]!)];
  }
  const linkFor = (i: number, origin?: string) => {
    const href = hrefs[i]!;
    const real = decoded[i];
    const redirect = href && !GOOGLE_FREE(href) ? absolute(href) : undefined;
    return {
      link: real ?? origin ?? (href ? absolute(href) : ""),
      link_resolved: Boolean(real),
      ...(redirect && redirect !== real ? { redirect_link: redirect } : {}),
    };
  };
  const organic_results: OrganicResult[] = organic.map((o, i) => ({
    position: p.start + i + 1,
    title: o.title,
    ...linkFor(i, originFromBreadcrumb(o.displayed_link)),
    ...(o.displayed_link ? { displayed_link: o.displayed_link } : {}),
    ...(o.source ? { source: o.source } : {}),
    ...(o.snippet ? { snippet: o.snippet } : {}),
    ...(o.date ? { date: o.date } : {}),
  }));
  const ai_overview = first.aiOverview
    ? {
        text: first.aiOverview.text,
        ...(first.aiOverview.complete ? {} : { incomplete: true as const }),
        ...(first.aiOverview.missing ? { missing_references: first.aiOverview.missing } : {}),
        references: refs.map((r, k) => {
          const l = r.href ? linkFor(organic.length + k, r.origin) : { link_resolved: false };
          const link = "link" in l && l.link ? l.link : undefined;
          return {
            title: r.title,
            ...(r.source ? { source: r.source } : {}),
            ...(r.snippet ? { snippet: r.snippet } : {}),
            ...(link ? { link } : {}),
            link_resolved: l.link_resolved,
            ...("redirect_link" in l && l.redirect_link ? { redirect_link: l.redirect_link } : {}),
          };
        }),
      }
    : undefined;
  return {
    organic_results,
    ...(ai_overview ? { ai_overview } : {}),
    related_questions: first.relatedQuestions.map((question) => ({ question })),
    related_searches: first.relatedSearches.map((query) => ({ query })),
    meta: resolve ? { links_resolved: `${wanted.filter((i) => decoded[i]).length}/${wanted.length}` } : {},
  };
}

/** True for a link that already points outside Google (no redirect to report). */
function GOOGLE_FREE(href: string): boolean {
  try {
    return !/(^|\.)google\.[a-z.]+$/.test(new URL(href, "https://www.google.com").hostname);
  } catch {
    return false;
  }
}
