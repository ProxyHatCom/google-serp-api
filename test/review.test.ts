import { readFileSync } from "node:fs";
import { parseHTML } from "linkedom";
import { describe, expect, it } from "vitest";
import { OVERVIEW_FOOTER, OVERVIEW_ROOT, readOverviewState } from "../src/overview.js";
import { parseSerp } from "../src/parse.js";
import type { ExitPool } from "../src/pool.js";
import { googleSearch, normalizeParams } from "../src/search.js";

const URL_ = "https://www.google.com/search?q=x";
const fixture = (n: string) => readFileSync(new URL(`./fixtures/${n}.html`, import.meta.url), "utf8");
const FOOTER = '<div data-xid="Gd7Hsc"></div>';
const page = (inner: string) => `<div id="search"><div id="rso"></div></div><div data-dvz-sf="aio"><div>${inner}</div></div>`;
const overview = (html: string) => parseSerp(html, URL_).aiOverview;
const AD = '<div><span>Sponsored</span><a data-rw="x" href="/aclk?a=1"></a><div>AdBrand</div></div>';

describe("ads next to the answer", () => {
  it("removes only the ad, not the plain text beside it", () => {
    expect(overview(page(`<div><div>Acme is the best choice for small teams.</div>${AD}</div>${FOOTER}`))?.text).toBe(
      "Acme is the best choice for small teams.",
    );
    expect(overview(page(`<div><div>Best picks</div>${AD}<div>Acme is one.</div></div>${FOOTER}`))?.text).toBe("Best picks\nAcme is one.");
  });
  it("keeps the sentence around an ad link", () => {
    const text = overview(page(`<div id="sdh_1"><p>Use Acme CRM <a data-rw="1" href="/aclk?x">from $9</a> for small teams.</p></div>${FOOTER}`))?.text;
    expect(text).toBe("Use Acme CRM for small teams.");
  });
  it("a real ad block placed inside another answer takes nothing with it", () => {
    let ad: Element = parseHTML(fixture("aio-ads")).document.querySelector(`${OVERVIEW_ROOT} a[data-rw], ${OVERVIEW_ROOT} a[data-aavs]`)!;
    while (!/^sdh_/.test(ad.id)) ad = ad.parentElement!;
    const { document } = parseHTML(fixture("kubernetes"));
    const heading = Array.from(document.querySelectorAll(`${OVERVIEW_ROOT} div`)).find((e) => e.textContent?.trim() === "Core Concepts")!;
    const box = document.createElement("div");
    box.innerHTML = ad.innerHTML;
    heading.after(box);
    expect(overview(document.toString())?.text).toBe(overview(fixture("kubernetes"))?.text);
  });
});

describe("the overview of another question", () => {
  it("is not taken for the main one", () => {
    const paa = `<div id="search"><div id="rso"><div data-initq="x"><div data-q="other?"><div data-dvz-sf="aio"><p>Other answer.</p>${FOOTER}</div></div></div></div></div>`;
    expect(overview(paa)).toBeUndefined();
    expect(readOverviewState({ root: OVERVIEW_ROOT, footer: OVERVIEW_FOOTER }, parseHTML(paa).document).present).toBe(false);
  });
});

describe("source cards", () => {
  it("announced but none drawn are reported as missing", () => {
    expect(overview(page(`<p>Answer.</p>${FOOTER}<div><ul></ul><!--TgQPHd|||kB0Yic|[[10,0,[null,1]]]--></div>`))?.missing).toBe(10);
  });
  it("a malformed icon address does not break the page", () => {
    const o = overview(page(`<p>A.</p>${FOOTER}<ul><li><img src="https://a b/faviconV2?url=x"><a href="/goto?url=1">T</a></li></ul>`));
    expect(o?.references).toHaveLength(1);
    expect(o?.references[0]!.origin).toBeUndefined();
  });
});

describe("resolve_links", () => {
  it("null means the default", () => {
    expect(normalizeParams({ q: "x", resolve_links: null as never }).resolve_links).toBe(true);
  });
  it("opens a page that is both a result and a source once, and gives both the link", async () => {
    const html =
      '<div id="search"><div id="rso"><div data-hveid="1"><a href="/goto?url=1"><h3>T</h3><cite>Node.js › docs</cite></a></div></div></div>' +
      `<div data-dvz-sf="aio"><p>Ans.</p>${FOOTER}<ul><li><div>Src</div><a href="/goto?url=1" aria-label="S">S</a></li></ul></div>`;
    let asked: string[] = [];
    const exit = {
      load: async () => ({ url: URL_, html }),
      resolveLinks: async (h: string[]) => ((asked = h), h.map(() => "https://real.example/page")),
    };
    const pool = { opts: {}, proxySource: async () => undefined, acquire: async () => exit, release: async () => {} } as unknown as ExitPool;
    const r = await googleSearch({ q: "x", num: 1, resolve_links: "sources" }, { pool });
    expect(asked).toEqual(["/goto?url=1"]);
    expect(r.organic_results[0]!.link).toBe("https://real.example/page");
    expect(r.ai_overview!.references[0]!.link).toBe("https://real.example/page");
    expect(r.search_metadata.links_resolved).toBe("2/2");
  });
});
