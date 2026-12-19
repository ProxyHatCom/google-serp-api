import { Exit } from "./browser.js";
import { geoFor } from "./geo.js";
import { exitProxy, forgetApiSubUsers, newSessionId, resolveProxySource, type ProxySource } from "./proxy.js";

const SOURCE_TTL_MS = 10 * 60_000;

export interface PoolOptions {
  /** Most browsers open at once (each is a Chrome process, ~200–400 MB). Default 3. */
  maxBrowsers?: number;
  /** Served exits kept warm per country. Default 2. */
  maxWarmPerCountry?: number;
  /** Close an exit after this long unused. Default 10 minutes (the sticky IP lives 30). */
  idleMs?: number;
  /** Retire an exit after this many result pages, before Google starts to doubt it. Default 40. */
  maxUsesPerExit?: number;
  headless?: boolean;
  env?: NodeJS.ProcessEnv;
}

/** Browsers grouped by exit country, reused while Google keeps serving them. */
export class ExitPool {
  private exits: Exit[] = [];
  private opening = 0;
  private waiters: (() => void)[] = [];
  private source: Promise<ProxySource | null> | undefined;
  private sourceAt = 0;
  private timer: NodeJS.Timeout;
  private closed = false;
  readonly opts: Required<Omit<PoolOptions, "env">> & { env: NodeJS.ProcessEnv };

  constructor(opts: PoolOptions = {}) {
    this.opts = {
      maxBrowsers: opts.maxBrowsers ?? 3,
      maxWarmPerCountry: opts.maxWarmPerCountry ?? 2,
      idleMs: opts.idleMs ?? 10 * 60_000,
      maxUsesPerExit: opts.maxUsesPerExit ?? 40,
      headless: opts.headless ?? false,
      env: opts.env ?? process.env,
    };
    this.timer = setInterval(() => void this.reap(), 30_000);
    this.timer.unref();
  }

  /**
   * The configured proxy. Re-resolved every 10 minutes, so a sub-user picked by API key that ran
   * out of traffic or was suspended gives way to a usable one without a restart.
   */
  proxySource(): Promise<ProxySource | null> {
    if (!this.source || Date.now() - this.sourceAt > SOURCE_TTL_MS) {
      forgetApiSubUsers();
      this.sourceAt = Date.now();
      const pending = resolveProxySource(this.opts.env);
      pending.catch(() => {
        if (this.source === pending) this.source = undefined;
      });
      this.source = pending;
    }
    return this.source;
  }

  /** Drop the resolved proxy: the gateway refused its credentials. */
  forgetProxySource(): void {
    this.source = undefined;
  }

  /**
   * A browser exiting in `country`: a warm one Google already served, or a new one.
   * Waits for a free slot until `deadline` (epoch ms), then throws.
   */
  async acquire(country: string, deadline = Infinity): Promise<Exit> {
    const source = await this.proxySource();
    for (;;) {
      if (this.closed) throw new Error("ExitPool is closed.");
      const warm = this.exits.find((e) => !e.busy && !e.isClosed && e.country === country && e.served);
      if (warm) {
        warm.busy = true;
        return warm;
      }
      if (this.exits.length + this.opening >= this.opts.maxBrowsers) {
        // Make room by closing an idle browser of another country (or an unproven one).
        const idle = this.exits.find((e) => !e.busy && (e.country !== country || !e.served));
        if (idle) await this.drop(idle);
        else await this.waitForSlot(deadline);
        continue;
      }
      this.opening++;
      try {
        const exit = await Exit.open(country, {
          proxy: exitProxy(source, country, newSessionId(), this.opts.env),
          geo: geoFor(country),
          headless: this.opts.headless,
        });
        exit.busy = true;
        if (this.closed) {
          await exit.close();
          throw new Error("ExitPool is closed.");
        }
        this.exits.push(exit);
        return exit;
      } catch (err) {
        // The slot this launch held is free again: let a waiting search use it.
        this.wake();
        throw err;
      } finally {
        this.opening--;
      }
    }
  }

  /** Give an exit back. `served: false` means Google refused it: it is closed, never reused. */
  async release(exit: Exit, served: boolean): Promise<void> {
    exit.busy = false;
    if (served) exit.served = true;
    const warmHere = this.exits.filter((e) => e.country === exit.country && e.served && !e.busy);
    if (!served || exit.uses >= this.opts.maxUsesPerExit || warmHere.length > this.opts.maxWarmPerCountry) {
      await this.drop(exit);
    } else {
      this.wake();
    }
  }

  private async drop(exit: Exit): Promise<void> {
    this.exits = this.exits.filter((e) => e !== exit);
    await exit.close();
    this.wake();
  }

  private waitForSlot(deadline: number): Promise<void> {
    const ms = deadline - Date.now();
    if (ms <= 0) return Promise.reject(new Error("No browser slot became free before the deadline."));
    return new Promise<void>((resolve, reject) => {
      const done = (): void => {
        clearTimeout(timer);
        resolve();
      };
      const timer = Number.isFinite(ms)
        ? setTimeout(() => {
            this.waiters = this.waiters.filter((w) => w !== done);
            reject(new Error("No browser slot became free before the deadline."));
          }, ms)
        : undefined;
      this.waiters.push(done);
    });
  }

  private wake(): void {
    const w = this.waiters.shift();
    w?.();
  }

  private async reap(): Promise<void> {
    const now = Date.now();
    for (const e of this.exits.filter((x) => !x.busy && now - x.lastUsed > this.opts.idleMs)) {
      // A search may have taken this exit while an earlier one was closing.
      if (!e.busy && this.exits.includes(e)) await this.drop(e);
    }
  }

  get size(): number {
    return this.exits.length;
  }

  /** Close every browser. Call before exit in scripts. */
  async close(): Promise<void> {
    this.closed = true;
    clearInterval(this.timer);
    const all = this.exits;
    this.exits = [];
    await Promise.all(all.map((e) => e.close()));
    for (const w of this.waiters.splice(0)) w();
  }
}
