#!/usr/bin/env node
// Benchmark: run a fixed set of live searches one after another and report how many came back
// with results, how long they took, and how many proxy exits each needed.
//
//   npm run build && PROXYHAT_API_KEY=... node bench/run.mjs [--no-resolve] [--out bench/results.json]
//
// --no-resolve skips following Google's redirect links to the real URLs (resolve_links: false).
//
// Searches run sequentially so the times are single-search latency, not throughput.
import { writeFileSync } from "node:fs";
import { googleSearch, closeBrowsers } from "../dist/index.js";

const QUERIES = [
  ["best proxy for web scraping", "us"],
  ["how to bypass cloudflare python", "us"],
  ["mcp server list", "us"],
  ["weather tomorrow", "gb"],
  ["cheap flights to lisbon", "gb"],
  ["playwright vs puppeteer", "us"],
  ["meilleur vpn 2026", "fr"],
  ["pizza berlin mitte", "de"],
  ["iphone 17 price", "in"],
  ["how many calories in an egg", "us"],
  ["javascript array flat", "us"],
  ["seo agency sydney", "au"],
  ["que es un proxy residencial", "es"],
  ["melhor notebook para programar", "br"],
  ["toronto raptors schedule", "ca"],
  ["python requests timeout", "us"],
  ["recette crêpes", "fr"],
  ["best running shoes 2026", "us"],
  ["kubernetes ingress nginx", "de"],
  ["what is retrieval augmented generation", "us"],
];

const outArg = process.argv.indexOf("--out");
const resolve_links = !process.argv.includes("--no-resolve");
const out = outArg > 0 ? process.argv[outArg + 1] : undefined;

const rows = [];
for (const [q, gl] of QUERIES) {
  const t0 = Date.now();
  let r;
  try {
    r = await googleSearch({ q, gl, resolve_links });
  } catch (e) {
    r = { search_metadata: { status: "error", exits_tried: 0 }, error: String(e?.message ?? e) };
  }
  const m = r.search_metadata ?? {};
  const row = {
    q,
    gl,
    status: m.status,
    seconds: Math.round((Date.now() - t0) / 100) / 10,
    exits_tried: m.exits_tried ?? 0,
    organic: r.organic_results?.length ?? 0,
    ai_overview: Boolean(r.ai_overview),
    people_also_ask: r.related_questions?.length ?? 0,
    links_resolved: m.links_resolved,
    error: r.error,
  };
  rows.push(row);
  console.log(
    `${row.status === "ok" ? "ok  " : "FAIL"} ${String(row.seconds).padStart(5)}s exits=${row.exits_tried} organic=${row.organic} aio=${row.ai_overview ? "y" : "n"}  [${gl}] ${q}${row.error ? "  — " + row.error : ""}`,
  );
}
await closeBrowsers();

const ok = rows.filter((r) => r.status === "ok" && r.organic > 0);
const secs = ok.map((r) => r.seconds).sort((a, b) => a - b);
const pct = (p) => secs[Math.min(secs.length - 1, Math.floor(p * secs.length))];
const mid = secs.length >> 1;
const median = secs.length % 2 ? secs[mid] : Math.round(((secs[mid - 1] + secs[mid]) / 2) * 10) / 10;
const summary = {
  date: new Date().toISOString(),
  searches: rows.length,
  with_results: ok.length,
  success_rate: Math.round((ok.length / rows.length) * 1000) / 10,
  median_seconds: secs.length ? median : null,
  p90_seconds: secs.length ? pct(0.9) : null,
  mean_exits: Math.round((rows.reduce((s, r) => s + r.exits_tried, 0) / rows.length) * 10) / 10,
  with_ai_overview: rows.filter((r) => r.ai_overview).length,
  filter: process.env.PROXYHAT_FILTER ?? "high",
  resolve_links,
};
console.log("\n" + JSON.stringify(summary, null, 2));
if (out) writeFileSync(out, JSON.stringify({ summary, rows }, null, 2) + "\n");
