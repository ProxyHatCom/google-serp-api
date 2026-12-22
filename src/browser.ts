import { chromium, type BrowserContext, type Page } from "patchright";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserProxy } from "./proxy.js";
import type { Geo } from "./geo.js";
import { OVERVIEW_FOOTER, OVERVIEW_ROOT, readOverviewState, waitForOverview, type OverviewState } from "./overview.js";

/** "Reject all" on Google's consent page, in the languages of the countries that show it. */
const CONSENT_REJECT =
  /reject all|alle ablehnen|tout refuser|rechazar todo|rifiuta tutto|alles afwijzen|odrzuć wszystko|rejeitar tudo|recusar tudo|avvisa alla|afvis alle|avvis alle|hylkää kaikki|odmítnout vše|elutasítás|respinge tot|отклонить все|απόρριψη όλων|tümünü reddet/i;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Images, video and fonts cost proxy traffic and nothing we read needs them. Images are switched off
 * in Blink (`--blink-settings=imagesEnabled=false`); fonts, video and audio are blocked over CDP
 * (`Network.setBlockedURLs`) on every tab. Neither goes through Playwright's `route()`, which turns
 * Chrome's HTTP cache off: with it every page view downloaded Google's scripts again.
 *
 * The patterns are URLPatterns, so an extension is matched against the path only: a search for
 * "convert avi to .mp4" still loads Google's own requests that carry the query. A cross-site iframe
 * that Chrome runs as its own target keeps its fonts and video (images stay off everywhere); none
 * got through on Google results or Maps in our measurements.
 */
const BLOCKED_EXTENSIONS = ["woff2", "woff", "ttf", "otf", "eot", "mp4", "webm", "m4s", "m3u8", "mpd", "mp3", "m4a", "ogg", "aac", "wav"];
const BLOCKED_PATTERNS = [
  "*://fonts.gstatic.com/*",
  // YouTube streams carry no file extension.
  "*://*.googlevideo.com/*",
  ...BLOCKED_EXTENSIONS.map((ext) => `*://*:*/*.${ext}`),
];
/**
 * Chrome without `urlPatterns` has only the older `urls` form, which matches anywhere in the URL,
 * query included: there we block by host alone.
 */
const BLOCKED_URLS_LEGACY = ["*://fonts.gstatic.com/*", "*.googlevideo.com/*"];

const blocking = new WeakMap<Page, Promise<void>>();

/** Block fonts and media in one tab; safe to call more than once. */
function blockHeavy(page: Page): Promise<void> {
  let done = blocking.get(page);
  if (!done) {
    done = (async () => {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Network.enable");
      await cdp
        .send("Network.setBlockedURLs", { urlPatterns: BLOCKED_PATTERNS.map((urlPattern) => ({ urlPattern, block: true })) })
        .catch(() => cdp.send("Network.setBlockedURLs", { urls: BLOCKED_URLS_LEGACY }));
    })();
    blocking.set(page, done);
  }
  return done;
}

/** Most time one results page may spend waiting for its AI Overview. */
const OVERVIEW_BUDGET_MS = 12_000;

const GOOGLE_HOST = /(^|\.)google\.[a-z.]+$/;

let xvfb: ChildProcess | undefined;

const IN_CONTAINER = existsSync("/.dockerenv") || existsSync("/run/.containerenv");

/** GOOGLE_SERP_DEBUG_DIR=dir saves every page we parse, for reporting parser bugs. */
function saveDebug(url: string, html: string): void {
  const dir = process.env.GOOGLE_SERP_DEBUG_DIR;
  if (!dir) return;
  try {
    mkdirSync(dir, { recursive: true });
    const name = `${new Date().toISOString().replace(/[:.]/g, "-")}-${Math.random().toString(36).slice(2, 6)}.html`;
    writeFileSync(join(dir, name), `<!-- ${url.replace(/--/g, "%2D%2D")} -->\n${html}`);
  } catch {
    // debugging aid only
  }
}

/**
 * Google refuses headless Chrome, so browsers run headed. On a Linux box without a display we
 * start a private Xvfb (when it is installed) and point DISPLAY at it.
 */
export async function ensureDisplay(): Promise<void> {
  if (process.platform !== "linux" || process.env.DISPLAY || xvfb) return;
  const bin = ["/usr/bin/Xvfb", "/usr/local/bin/Xvfb"].find((p) => existsSync(p));
  if (!bin) {
    throw new Error(
      "No display. Google refuses headless browsers, so google-serp runs Chrome headed: install Xvfb " +
        "(apt install xvfb), run under xvfb-run, or use the Docker image.",
    );
  }
  const display = `:${100 + Math.floor(Math.random() * 800)}`;
  const proc = spawn(bin, [display, "-screen", "0", "1920x1080x24", "-nolisten", "tcp"], { stdio: "ignore" });
  proc.unref();
  let failed = false;
  proc.once("exit", () => {
    failed = true;
    if (xvfb === proc) xvfb = undefined;
  });
  await sleep(600);
  if (failed) throw new Error(`Could not start Xvfb on ${display}.`);
  xvfb = proc;
  process.env.DISPLAY = display;
  const stop = () => proc.kill();
  process.once("exit", stop);
}

/** `chrome` when Google Chrome is installed (looks most like a real visitor), else bundled Chromium. */
let channel: "chrome" | undefined | null = null;

export interface ExitOptions {
  proxy?: BrowserProxy;
  geo: Geo;
  /** Run without a window. Google refuses nearly all headless sessions; for debugging only. */
  headless?: boolean;
}

/** One browser with one sticky proxy IP. Google either serves an exit or refuses it, so we keep good ones warm. */
export class Exit {
  served = false;
  busy = false;
  uses = 0;
  lastUsed = Date.now();
  private closed = false;

  private constructor(
    readonly country: string,
    private readonly ctx: BrowserContext,
    /**
     * The exit's tab. For scrapers built on this engine (Maps, Shopping …) that need to scroll or
     * click; open it with `open()` so consent pages are handled the same way as for search.
     */
    readonly page: Page,
    private readonly dir: string,
  ) {}

  static async open(country: string, opts: ExitOptions): Promise<Exit> {
    if (!opts.headless) await ensureDisplay();
    const dir = mkdtempSync(join(tmpdir(), "google-serp-"));
    const launch = (ch: "chrome" | undefined) =>
      chromium.launchPersistentContext(dir, {
        headless: Boolean(opts.headless),
        channel: ch,
        viewport: null,
        // Result links are resolved in parallel background tabs; without these Chrome throttles
        // their timers and Google's redirect pages advance one tab at a time.
        args: [
          "--disable-background-timer-throttling",
          "--disable-renderer-backgrounding",
          "--disable-backgrounding-occluded-windows",
          "--blink-settings=imagesEnabled=false",
          // Docker gives /dev/shm 64 MB by default, which crashes Chrome tabs.
          ...(IN_CONTAINER ? ["--disable-dev-shm-usage"] : []),
        ],
        locale: opts.geo.locale,
        timezoneId: opts.geo.timezoneId,
        proxy: opts.proxy,
      });
    let ctx: BrowserContext;
    try {
      if (channel === null) {
        try {
          ctx = await launch("chrome");
          channel = "chrome";
        } catch (err) {
          if (!/executable|channel|not found|ENOENT|install/i.test(String(err))) throw err;
          ctx = await launch(undefined);
          channel = undefined;
        }
      } else {
        ctx = await launch(channel);
      }
    } catch (err) {
      rmSync(dir, { recursive: true, force: true });
      throw err;
    }
    // Tabs that pages or scrapers open later get the same blocking.
    ctx.on("page", (p) => void blockHeavy(p).catch(() => {}));
    let page: Page;
    try {
      page = ctx.pages()[0] ?? (await ctx.newPage());
      await blockHeavy(page);
    } catch (err) {
      await ctx.close().catch(() => {});
      rmSync(dir, { recursive: true, force: true });
      throw err;
    }
    return new Exit(country, ctx, page, dir);
  }

  /** Load a results page and return its final URL and HTML. */
  async load(url: string, timeoutMs = 30_000): Promise<{ url: string; html: string }> {
    const mustEnd = Date.now() + timeoutMs;
    await this.navigate(url, timeoutMs);
    await this.page
      .waitForSelector("#search a h3, #botstuff, #captcha-form, form[action*='consent']", { timeout: 8_000 })
      .catch(() => {});
    if (/consent\.google\./.test(this.page.url())) await this.acceptConsent(/\/search/, "#search a h3, #botstuff");
    if (this.page.url().includes("/search")) {
      const hardStop = Math.min(mustEnd, Date.now() + OVERVIEW_BUDGET_MS);
      await this.settleOverview(hardStop, 5_000);
      await this.expand();
      // Opening it and scrolling can add the hidden part and more source cards.
      await this.settleOverview(hardStop, 2_500);
    }
    const html = await this.page.content();
    saveDebug(this.page.url(), html);
    return { url: this.page.url(), html };
  }

  /**
   * Open any Google page (Maps, Shopping …) in this exit's tab: navigate, get past the EU cookie
   * consent page, then wait up to 8 s for `waitFor` (a CSS selector), if given. Returns the
   * final URL; read or drive the page through `page`. Counts as one use of the exit.
   */
  async open(url: string, opts: { waitFor?: string; timeoutMs?: number } = {}): Promise<string> {
    await this.navigate(url, opts.timeoutMs ?? 30_000);
    // Without `waitFor` there is nothing to wait for on a normal page: wait only on the consent page.
    if (opts.waitFor || /consent\.google\./.test(this.page.url())) {
      const want = opts.waitFor ? `${opts.waitFor}, ` : "";
      await this.page.waitForSelector(`${want}#captcha-form, form[action*='consent']`, { timeout: 8_000 }).catch(() => {});
    }
    if (/consent\.google\./.test(this.page.url())) {
      await this.acceptConsent((u) => !/consent\.google\./.test(u.hostname), opts.waitFor);
    }
    return this.page.url();
  }

  private async navigate(url: string, timeoutMs: number): Promise<void> {
    this.uses++;
    this.lastUsed = Date.now();
    try {
      await this.page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
    } catch (err) {
      // Chrome aborts in-flight loads when the host's network interfaces change (VPN, Docker); retry once.
      if (!/ERR_NETWORK_CHANGED/.test(String(err))) throw err;
      await sleep(500);
      await this.page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
    }
  }

  /** EU visitors get a cookie consent page first; reject optional cookies and go on. */
  private async acceptConsent(next: RegExp | ((url: URL) => boolean), ready?: string): Promise<void> {
    const buttons = this.page.locator("form[action*='consent'] button");
    // Exits use the country's language, so match "Reject all" in the common ones, then any button.
    const labelled = buttons.filter({ hasText: CONSENT_REJECT });
    const button = (await labelled.count()) > 0 ? labelled : buttons;
    if ((await button.count()) === 0) return;
    await Promise.all([
      this.page.waitForURL(next, { timeout: 15_000 }).catch(() => {}),
      button.first().click({ timeout: 5_000 }).catch(() => {}),
    ]);
    if (ready) await this.page.waitForSelector(ready, { timeout: 8_000 }).catch(() => {});
  }

  /** Wait for Google to finish writing the AI Overview; returns at once when the page has none. */
  private async settleOverview(hardStop: number, stalledMs: number): Promise<void> {
    const sel = { root: OVERVIEW_ROOT, footer: OVERVIEW_FOOTER };
    let last: OverviewState = { present: false, complete: false, missing: 0, size: "" };
    // A failed read (the page is busy) counts as "nothing changed", not as "no overview".
    const read = async () => (last = await this.page.evaluate(readOverviewState, sel).catch(() => last));
    await waitForOverview(read, { timeoutMs: Math.max(0, hardStop - Date.now()), stalledMs });
  }

  /** Open a collapsed AI Overview and scroll down so lazy blocks (related searches) render. */
  private async expand(): Promise<void> {
    await this.page
      .evaluate((root) => {
        const aio = document.querySelector(root);
        const more = aio
          ? Array.from(aio.querySelectorAll<HTMLElement>('[role="button"], button')).find((b) =>
              /^(show more|show all)$/i.test((b.innerText || b.getAttribute("aria-label") || "").trim()),
            )
          : undefined;
        more?.click();
        window.scrollTo(0, document.body.scrollHeight);
      }, OVERVIEW_ROOT)
      .catch(() => {});
    await sleep(900);
  }

  /**
   * Follow Google's opaque result redirects (`/goto?url=…`) in parallel tabs of this browser and
   * record the first navigation that leaves Google. Plain HTTP requests get a JavaScript
   * challenge here, so a real tab is the only reliable way. Unresolved links map to undefined.
   */
  async resolveLinks(hrefs: string[], budgetMs = 15_000, concurrency = 10): Promise<(string | undefined)[]> {
    const deadline = Date.now() + budgetMs;
    const out: (string | undefined)[] = new Array(hrefs.length).fill(undefined);
    let next = 0;
    const worker = async () => {
      while (next < hrefs.length && Date.now() < deadline) {
        const i = next++;
        out[i] = await this.resolveOne(hrefs[i]!, deadline);
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, hrefs.length) }, worker));
    this.lastUsed = Date.now();
    return out;
  }

  private async resolveOne(href: string, deadline: number): Promise<string | undefined> {
    const url = new URL(href, "https://www.google.com").toString();
    if (!GOOGLE_HOST.test(new URL(url).hostname)) return url;
    let found: string | undefined;
    let page: Page | undefined;
    try {
      page = await this.ctx.newPage();
      await blockHeavy(page);
      page.on("request", (rq) => {
        if (found || !rq.isNavigationRequest() || rq.frame() !== page!.mainFrame()) return;
        const u = rq.url();
        try {
          const host = new URL(u).hostname;
          if (/^https?:/.test(u) && !GOOGLE_HOST.test(host)) found = u;
        } catch {
          /* ignore */
        }
      });
      page.goto(url, { waitUntil: "commit", timeout: Math.max(1_000, deadline - Date.now()) }).catch(() => {});
      while (!found && Date.now() < deadline) await sleep(250);
      return found;
    } catch {
      return found;
    } finally {
      await page?.close().catch(() => {});
    }
  }

  get isClosed(): boolean {
    return this.closed;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.ctx.close().catch(() => {});
    rmSync(this.dir, { recursive: true, force: true });
  }
}
