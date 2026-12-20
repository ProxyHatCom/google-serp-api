export { googleSearch, closeBrowsers, defaultPool, normalizeParams, type SearchOptions } from "./search.js";
export { ExitPool, type PoolOptions } from "./pool.js";
export { parseSerp, classifyPage, type ParsedSerp } from "./parse.js";
export { resolveProxySource, exitProxy, newSessionId, probeProxy, type ProxySource, type BrowserProxy } from "./proxy.js";
export { Exit, ensureDisplay } from "./browser.js";
export { geoFor, buildGoogleUrl } from "./geo.js";
export type * from "./types.js";
