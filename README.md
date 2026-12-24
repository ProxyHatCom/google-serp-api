<h1 align="center">google-serp-api</h1>

<p align="center">
  <b>Live Google search results as JSON — from a real Chrome, self-hosted, free.</b><br>
  Organic results, AI Overview, People also ask, related searches. CLI, HTTP API, MCP server and Node library.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/google-serp-api"><img src="https://img.shields.io/npm/v/google-serp-api?color=cb3837" alt="npm"></a>
  <a href="https://github.com/ProxyHatCom/google-serp-api/actions/workflows/ci.yml"><img src="https://github.com/ProxyHatCom/google-serp-api/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/ProxyHatCom/google-serp-api/pkgs/container/google-serp-api"><img src="https://img.shields.io/badge/docker-ghcr.io-2496ed" alt="Docker"></a>
  <a href="LICENSE"><img src="https://img.shields.io/npm/l/google-serp-api" alt="MIT"></a>
</p>

<p align="center"><img src="docs/demo.gif" alt="google-serp searching Google from the terminal" width="760"><br><sub>Recorded live; waits are sped up.</sub></p>

Google stopped serving results to plain HTTP clients: `requests`, `curl` and headless browsers get a consent wall, a JavaScript challenge or the `/sorry` captcha. Paid SERP APIs fix that and bill per search. This one runs on your machine: it drives a real, headed Chrome ([Patchright](https://github.com/Kaliiiiiiiiii-Vinyzu/patchright)), reads the page like a person would, and returns the same JSON shape as SerpApi — so existing code mostly just works.

```console
$ npx google-serp-api "best python library for web scraping" --num 3 --json
{
  "search_metadata": { "status": "ok", "total_time_taken": 12.4, "exits_tried": 1,
                       "location": "Butler, New Jersey", "links_resolved": "7/7", ... },
  "ai_overview": {
    "text": "For most projects, Playwright is the best modern choice for dynamic, JavaScript-heavy sites, while Beautiful Soup paired with Requests or HTTPX is best for quick, simple static pages. ...",
    "references": [
      { "title": "What is the best library for website scraping? : r/Python - Reddit",
        "source": "Reddit·r/Python",
        "link": "https://www.reddit.com/r/Python/comments/vncw6d/what_is_the_best_library_for_website_scraping/" }, ...
    ]
  },
  "organic_results": [
    { "position": 1, "title": "Top 10 Powerful Web Scraping Libraries to Use in 2026",
      "link": "https://thunderbit.com/blog/best-web-scraping-libraries", "source": "Thunderbit",
      "date": "Aug 17, 2026", "snippet": "Thunderbit for no-code, AI-powered web scraping in your browser; ..." }, ...
  ],
  "related_questions": [ { "question": "Is web scraping still relevant in 2026?" }, ... ]
}
```
<sub>Real output from 19 Dec 2026, trimmed with <code>...</code>.</sub>

## Why it works when others get blocked

| | `requests` / headless | **google-serp-api** |
|---|---|---|
| Browser | none / headless (detected) | real headed Chrome, no automation flags |
| Exit IP | your server's (datacenter — refused) | a residential IP in the country you search |
| Timezone, language | mismatched | follow the country (`gl`) |
| Refused by Google | you get a captcha | switches to a fresh IP and retries |
| Google's redirect links | `/url?q=` noise | resolved to the real URLs |

## Quick start

You need Node 20+ and Google Chrome (or run `npx patchright install chrome`). On a server without a screen install Xvfb (`apt install xvfb`) — or just use Docker.

**1. Get a proxy.** Google refuses almost every datacenter IP, so from a VPS or cloud you need residential ones. Any HTTP proxy works (`PROXY_URL`); with [ProxyHat](https://proxyhat.com/?utm_source=github&utm_medium=referral&utm_campaign=google-serp-api) you get residential IPs in 150+ countries, and the tool switches exits and targets countries for you:

```bash
export PROXYHAT_API_KEY=...            # or PROXYHAT_USERNAME + PROXYHAT_PASSWORD
```

From a home connection you can try without a proxy first — it works until Google starts asking for captchas.

**2. Search.**

```bash
npx google-serp-api "coffee near me" --gl de           # human-readable
npx google-serp-api "coffee near me" --gl de --json    # SerpApi-style JSON
npx google-serp-api "site:github.com mcp server" --num 30 --tbs qdr:m
```

| Option | Meaning | Default |
|---|---|---|
| `--gl` | country of the results; also the exit IP's country | `us` |
| `--hl` | interface language | the country's |
| `--num` | organic results, 1–100 (Google serves 10 a page) | `10` |
| `--start` | offset, `10` = page 2 | `0` |
| `--tbs` | time filter: `qdr:d`, `qdr:w`, `qdr:m`, `qdr:y` | — |
| `--no-resolve` | keep Google's redirect links (faster, see below) | off |
| `--resolve-sources` | resolve the AI Overview's sources first and skip results whose site Google shows | off |

Exit code is `0` for results (or a genuinely empty page), `2` when Google refused every exit, `1` for other errors.

## HTTP API (Docker)

```bash
docker run --rm -p 3000:3000 -e PROXYHAT_API_KEY -e SERP_API_KEY=change-me \
  ghcr.io/proxyhatcom/google-serp-api

curl 'localhost:3000/search?q=coffee&gl=us&api_key=change-me'
```

`GET /search` takes `q`, `gl`, `hl`, `num`, `start`, `tbs`, `safe` (`active`/`off`) and `resolve_links` (`false` to skip, `sources` for the AI Overview's sources first). The key goes as `?api_key=` or `Authorization: Bearer`. Answers: `200` results, `503` Google refused every exit, `502` other failure, `429` more than 6 searches running at once. `GET /health` for probes.

Without Docker: `npx google-serp-api serve --port 3000` (listens on 127.0.0.1 unless you pass `--host`). On any other address the server refuses to start without `SERP_API_KEY`, so nobody who finds the port spends your proxy traffic; `SERP_ALLOW_OPEN=1` lifts that when a reverse proxy in front already checks access.

## MCP server — Google search for AI agents

Gives Claude, Cursor, Windsurf or any MCP client a `google_search` tool with live results, AI Overview included.

```json
{
  "mcpServers": {
    "google-search": {
      "command": "npx",
      "args": ["-y", "google-serp-api", "mcp"],
      "env": { "PROXYHAT_API_KEY": "..." }
    }
  }
}
```

Claude Code: `claude mcp add google-search -e PROXYHAT_API_KEY=... -- npx -y google-serp-api mcp`

On a desktop the searches open a Chrome window — that real window is the reason Google answers.

## Node library

```ts
import { googleSearch, closeBrowsers } from "google-serp-api";

const r = await googleSearch({ q: "best crm for startups", gl: "gb", num: 20 });
if (r.search_metadata.status === "ok") {
  for (const o of r.organic_results) console.log(o.position, o.title, o.link);
}
await closeBrowsers();
```

`googleSearch` never throws for Google-side failures — check `search_metadata.status` (`ok`, `empty`, `blocked`, `error`) and `error`. Browsers stay warm between calls (a served exit is reused for the same country), so the second search is faster than the first.

## Configuration

| Variable | What |
|---|---|
| `PROXYHAT_API_KEY` | ProxyHat API key; picks an active sub-user with traffic left |
| `PROXYHAT_USERNAME`, `PROXYHAT_PASSWORD` | or the gateway login of a sub-user |
| `PROXYHAT_SUBUSER` | pin a sub-user by name or UUID (with the API key) |
| `PROXYHAT_COUNTRY`, `PROXYHAT_REGION`, `PROXYHAT_CITY` | city-level exits, e.g. `us` / `california` / `los_angeles`; used for searches with that `gl` |
| `PROXYHAT_FILTER` | IP quality tier: `high` (default — Google refuses far fewer of these), `high-speed-fast`, `medium`, `medium-speed-fast`, `none` |
| `PROXY_URL` | any other HTTP proxy, `http://user:pass@host:port` (no IP rotation) |
| `SERP_API_KEY` | key the HTTP API requires |
| `SERP_ALLOW_OPEN` | `1` lets the HTTP API listen beyond 127.0.0.1 without a key |
| `PORT`, `HOST` | HTTP API address |
| `GOOGLE_SERP_DEBUG_DIR` | save the HTML and a screenshot of every page Google returned |

## Good to know

- **Speed.** A search takes 15–60 s: Chrome starts, Google loads, and the result links are resolved. Google now hides most result URLs behind `/goto` redirects that it answers slowly on purpose; the tool opens them in background tabs for up to 15 s. Pass `--no-resolve` / `resolve_links=false` when you only need titles and snippets: you get Google's redirect link, plus the site's origin as `link` with `link_resolved: false`.
- **Sources of the AI Overview.** The more redirects are opened, the longer Google holds each next one, so by default (results first, then sources) an overview with many sources rarely gets all of them resolved: usually the first six or so. Pass `resolve_links: "sources"` when the sources matter more: they go first, and results whose site is already shown are not opened. Even then the last ones may miss the budget; raise `resolveBudgetMs` (library) to 45 s to get most of them. A source left unresolved has `link_resolved: false` and its site's origin as `link` when the card shows the site (icon or a YouTube/Reddit label), otherwise Google's redirect.
- **Measured.** 19 Dec 2026, 20 searches one after another in 9 countries from the published Docker image ([`bench/run.mjs`](bench/run.mjs), raw numbers in [`bench/results.json`](bench/results.json)): 18 came back with 10 results each, 2 met a captcha on all 8 IPs; median 22 s with links resolved, 90% within 79 s; 2.5 IPs per search on average; 14 had an AI Overview.
- **AI Overview.** Google writes it in steps, so the tool waits (up to 12 s) until the answer is finished. If Google does not finish in time, `ai_overview.incomplete` is `true`: the text and sources may be cut short. The first three source cards come with the page and the others a few seconds later; if some never load, `ai_overview.missing_references` says how many. Ads placed inside the overview are left out of the text and the sources.
- **Refusals.** Google refuses some residential IPs too. The tool notices (`/sorry` captcha, consent wall) and moves to a fresh IP, up to 8 per search, within 2 minutes. `search_metadata.exits_tried` tells you how many it took.
- **Scale.** Each parallel search runs its own Chrome, so RAM sets the ceiling. The HTTP API runs 6 at once by default.
- **Fair use.** You are responsible for how you use the results and for respecting Google's terms where they apply to you. This tool does not solve captchas — it avoids them by looking like an ordinary visitor.

## Running at scale

From one IP Google lets you do a handful of searches. Rank tracking, AI Overview monitoring or an agent that searches all day needs a pool of residential IPs that rotate per search and can be placed in any country, region or city. That is what [ProxyHat](https://proxyhat.com/?utm_source=github&utm_medium=referral&utm_campaign=google-serp-api) sells: residential proxies in 150+ countries, paid per GB. Set `PROXYHAT_API_KEY` and the tool handles exits, sticky sessions and country targeting itself.

## License

MIT © [ProxyHat](https://proxyhat.com/?utm_source=github&utm_medium=referral&utm_campaign=google-serp-api). Not affiliated with Google.
