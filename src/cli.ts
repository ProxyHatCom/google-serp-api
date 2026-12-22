#!/usr/bin/env node
import { parseArgs } from "node:util";
import { closeBrowsers, googleSearch } from "./search.js";
import type { SearchResult } from "./types.js";
import { VERSION } from "./version.js";

const HELP = `google-serp ${VERSION} — Google search results as JSON, from a real Chrome.

Usage:
  google-serp "<query>" [options]       search and print the results
  google-serp serve [--port 3000]       HTTP API: GET /search?q=...
  google-serp mcp                       MCP server on stdio (tool: google_search)

Options:
  --gl <cc>        country of the results (us, de, gb ...)      default us
  --hl <lang>      interface language                           default: the country's
  --num <n>        organic results, 1-100                       default 10
  --start <n>      result offset (10 = page 2)
  --tbs <filter>   time filter, e.g. qdr:w (past week)
  --no-resolve     keep Google's redirect links (faster)
  --resolve-sources  resolve the AI Overview's sources first, skip results whose site is shown
  --json           print SerpApi-style JSON
  --port, --host   for serve (default 3000, 127.0.0.1)

Proxy (needed in practice: Google refuses most datacenter IPs):
  PROXYHAT_USERNAME + PROXYHAT_PASSWORD   or   PROXYHAT_API_KEY
  PROXY_URL=http://user:pass@host:port    any other HTTP proxy
Get residential IPs in 150+ countries: https://proxyhat.com/?ref=google-serp-api
`;

function clip(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

function hostOf(link: string): string | undefined {
  try {
    return new URL(link).hostname.replace(/^www\./, "");
  } catch {
    return undefined;
  }
}

function printHuman(r: SearchResult): void {
  const out: string[] = [];
  const m = r.search_metadata;
  const width = Math.max(60, (process.stdout.columns || 100) - 4);
  out.push(`Google ${r.search_parameters.gl.toUpperCase()} · "${r.search_parameters.q}" · ${m.status} · ${m.total_time_taken}s` +
    (m.location ? ` · ${m.location}` : ""));
  if (r.error) out.push(`\nError: ${r.error}`);
  if (r.ai_overview) {
    out.push("\nAI Overview");
    const lines = r.ai_overview.text.split("\n");
    out.push(lines.slice(0, 8).map((l) => `  ${clip(l, width)}`).join("\n"));
    if (lines.length > 8) out.push(`  … ${lines.length - 8} more lines in --json`);
    const refs = r.ai_overview.references;
    for (const ref of refs.slice(0, 4)) {
      const host = ref.link ? hostOf(ref.link) : undefined;
      out.push(`  ↳ ${clip(ref.title, width - 4 - (host ? host.length + 3 : 0))}${host ? ` — ${host}` : ""}`);
    }
    if (refs.length > 4) out.push(`  ↳ … ${refs.length - 4} more sources in --json`);
  }
  if (r.organic_results.length) out.push("");
  for (const o of r.organic_results) {
    out.push(`${String(o.position).padStart(2)}. ${o.title}`);
    const viaGoogle = /^https:\/\/www\.google\.[a-z.]+\/(goto|url)\?/.test(o.link);
    out.push(
      viaGoogle
        ? `    ${o.displayed_link ?? o.source ?? ""}  (Google redirect, not resolved in time — full link in --json)`
        : `    ${o.link}${o.link_resolved ? "" : "  (origin only)"}`,
    );
    if (o.snippet) out.push(`    ${clip(`${o.date ? `${o.date} — ` : ""}${o.snippet}`, width - 2)}`);
  }
  if (r.related_questions.length) {
    out.push("\nPeople also ask");
    for (const q of r.related_questions) out.push(`  ? ${q.question}`);
  }
  if (r.related_searches.length) out.push(`\nRelated: ${r.related_searches.map((s) => s.query).join(" · ")}`);
  console.log(out.join("\n"));
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      gl: { type: "string" },
      hl: { type: "string" },
      num: { type: "string" },
      start: { type: "string" },
      tbs: { type: "string" },
      json: { type: "boolean" },
      "no-resolve": { type: "boolean" },
      "resolve-sources": { type: "boolean" },
      port: { type: "string" },
      host: { type: "string" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });
  if (values.version) return console.log(VERSION), 0;
  if (values.help || positionals.length === 0) return console.log(HELP), positionals.length ? 0 : values.help ? 0 : 1;

  const [cmd, ...rest] = positionals;
  if (cmd === "serve" && rest.length === 0) {
    const { serve } = await import("./server.js");
    const server = await serve({ port: values.port ? Number(values.port) : undefined, host: values.host });
    const a = server.address();
    const where = typeof a === "object" && a ? `http://${a.address}:${a.port}` : String(a);
    console.error(`google-serp-api listening on ${where}  —  try ${where}/search?q=coffee&gl=us`);
    const local = typeof a === "object" && a && /^(127\.|::1$|::ffff:127\.)/.test(a.address);
    if (!local && !process.env.SERP_API_KEY) {
      console.error("Warning: SERP_ALLOW_OPEN=1 and no SERP_API_KEY — the API is open to anyone who can reach this port.");
    }
    return new Promise<number>(() => {});
  }
  if (cmd === "mcp" && rest.length === 0) {
    const { runMcp } = await import("./mcp.js");
    await runMcp();
    return new Promise<number>(() => {});
  }
  const q = (cmd === "search" ? rest : positionals).join(" ");
  const num = (v?: string) => (v === undefined ? undefined : Number(v));
  const tty = process.stderr.isTTY;
  try {
    const result = await googleSearch(
      { q, gl: values.gl, hl: values.hl, num: num(values.num), start: num(values.start), tbs: values.tbs,
        resolve_links: values["no-resolve"] ? false : values["resolve-sources"] ? "sources" : true },
      { onProgress: (m) => tty && !values.json && console.error(`· ${m}`) },
    );
    if (values.json) console.log(JSON.stringify(result, null, 2));
    else printHuman(result);
    const s = result.search_metadata.status;
    return s === "ok" || s === "empty" ? 0 : s === "blocked" ? 2 : 1;
  } finally {
    await closeBrowsers();
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
