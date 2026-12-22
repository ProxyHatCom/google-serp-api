import { readFileSync } from "node:fs";
import { parseHTML } from "linkedom";
import { describe, expect, it } from "vitest";
import { OVERVIEW_FOOTER, OVERVIEW_ROOT, readOverviewState, waitForOverview, type OverviewState } from "../src/overview.js";
import { parseSerp } from "../src/parse.js";

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), "utf8");
const URL_ = "https://www.google.com/search?q=x&hl=en&gl=us";
const state = (name: string): OverviewState =>
  readOverviewState({ root: OVERVIEW_ROOT, footer: OVERVIEW_FOOTER }, parseHTML(fx(name)).document as unknown as Document);

// aio-partial, aio-ads and aio-ads-feedback are one live page load, read 2.5, 3.4 and 5.2 s after the start.
describe("waiting for the AI Overview", () => {
  it("tells a half-written overview from a finished one", () => {
    for (const n of ["aio-partial", "scraping-library", "bypass-cloudflare"]) {
      expect(state(n), n).toMatchObject({ present: true, complete: false });
      expect(parseSerp(fx(n), URL_).aiOverview?.complete, n).toBe(false);
    }
    for (const n of ["aio-ads", "aio-ads-feedback", "kubernetes", "aio-citations", "weather-london"]) {
      expect(state(n), n).toMatchObject({ present: true, complete: true });
      expect(parseSerp(fx(n), URL_).aiOverview?.complete, n).toBe(true);
    }
  });

  it("does not stop at the half-written page, even though it already has sources", async () => {
    expect(parseSerp(fx("aio-partial"), URL_).aiOverview?.references.length).toBe(3);
    const pages = ["aio-partial", "aio-ads", "aio-ads-feedback"];
    const states = pages.map(state);
    const t0 = Date.now();
    let read = "";
    const end = await waitForOverview(
      async () => {
        const i = Math.min(2, Math.floor((Date.now() - t0) / 60));
        read = pages[i]!;
        return states[i]!;
      },
      { settleMs: 100, stalledMs: 500, pollMs: 5 },
    );
    expect(end.complete).toBe(true);
    expect(read).toBe("aio-ads-feedback");
    expect(parseSerp(fx(read), URL_).aiOverview?.text).toMatch(/Quick checklist|share your|narrow/i);
  });

  it("gives up on an overview that never finishes, and does not wait without one", async () => {
    const stuck = state("aio-partial");
    expect(await waitForOverview(async () => stuck, { stalledMs: 40, pollMs: 5 })).toMatchObject({ complete: false });
    let n = 0;
    const growing = async () => ({ present: true, complete: false, missing: 0, size: String(n++) });
    const t0 = Date.now();
    await waitForOverview(growing, { timeoutMs: 60, pollMs: 5 });
    expect(Date.now() - t0).toBeLessThan(1_000);
    let reads = 0;
    await waitForOverview(async () => (reads++, { present: false, complete: false, missing: 0, size: "" }));
    expect(reads).toBe(1);
  });
});

describe("ads inside the AI Overview", () => {
  it("are not part of the text or the sources", () => {
    for (const n of ["aio-ads", "aio-ads-feedback"]) {
      expect(fx(n)).toMatch(/Sponsored/);
      const o = parseSerp(fx(n), URL_).aiOverview!;
      expect(o.text, n).not.toMatch(/Sponsored|You might consider these options|top10\.com|ActiveCampaign|Our Best Choice|Free CRM for Small Business - HubSpot/);
      expect(o.references.map((r) => r.source).join()).not.toMatch(/top10|ActiveCampaign/);
      // The answer around the ad is untouched.
      expect(o.text.length, n).toBeGreaterThan(1_800);
      expect(o.text).toMatch(/Zoho CRM/);
    }
  });

  it("the finished answer reads the same before and after late sources arrive", () => {
    const a = parseSerp(fx("aio-ads"), URL_).aiOverview!;
    const b = parseSerp(fx("aio-ads-feedback"), URL_).aiOverview!;
    expect(b.text).toBe(a.text);
    expect(b.text).not.toMatch(/Thanks for letting us know|copy of this chat|legal removal/);
    expect(b.references.length).toBeGreaterThan(a.references.length);
  });

  it("an ad in a translated page goes, a short answer next to it stays", () => {
    const page = (inner: string) =>
      `<div id="search"><div id="rso"></div></div><div data-dvz-sf="aio"><div>${inner}</div></div>`;
    const ad = '<div><span>Gesponsert</span><div><a data-aavs="x" href="/aclk?sa=L"></a><div>AdBrand CRM</div></div></div>';
    const t = (h: string) => parseSerp(page(h), URL_).aiOverview?.text;
    expect(t(`<div id="sdh_1"><div>Acme ist gut.</div></div><div id="sdh_2">${ad}</div>`)).toBe("Acme ist gut.");
    expect(t(`<ul><li>Acme ist gut.</li></ul>${ad}`)).toBe("- Acme ist gut.");
  });
});

describe("video card inside the AI Overview", () => {
  const o = parseSerp(fx("aio-video-card"), URL_).aiOverview!;

  it("its caption is not part of the text", () => {
    expect(fx("aio-video-card")).toMatch(/The Knowledge Academy/);
    expect(o.text).not.toMatch(/Knowledge Academy|Under 2 Min|views/);
    // The sentence that introduces the card and the answer around it stay.
    expect(o.text).toMatch(/Here's a quick visual walkthrough/);
    expect(o.text).toMatch(/VPN \(Virtual Private Network\)/);
    expect(o.text.length).toBeGreaterThan(1_500);
  });

  it("the sites of the sources are read from the cards", () => {
    const by = Object.fromEntries(o.references.map((r) => [r.source, r.origin]));
    expect(by).toMatchObject({
      NordVPN: "https://nordvpn.com",
      "Palo Alto Networks": "https://www.paloaltonetworks.com",
      "YouTube·Cybernews": "https://www.youtube.com",
    });
    expect(by["Fortinet"]).toBeUndefined(); // its icon is inlined and says nothing
    expect(o.references).toHaveLength(10);
  });
});

describe("source cards that arrive late", () => {
  const page = (cards: number, total: number) =>
    `<div id="search"><div id="rso"></div></div><div data-dvz-sf="aio"><p>Acme is good.</p><div data-xid="Gd7Hsc"></div><div><ul>${Array.from(
      { length: cards },
      (_, i) => `<li><a href="/goto?url=${i}" aria-label="T${i}">T${i}</a></li>`,
    ).join("")}</ul><!--TgQPHd|||kB0Yic|[[${total},0,[null,1],null,3,null,null,1]]--></div><!--TgQPHd|||kB0Yic|[[0,0]]--></div>`;
  const read = (html: string) =>
    readOverviewState({ root: OVERVIEW_ROOT, footer: OVERVIEW_FOOTER }, parseHTML(html).document as unknown as Document);

  it("are counted from the number Google states", () => {
    expect(read(page(3, 10))).toMatchObject({ complete: true, missing: 7 });
    expect(read(page(10, 10)).missing).toBe(0);
    expect(parseSerp(page(3, 10), URL_).aiOverview).toMatchObject({ complete: true, missing: 7 });
  });

  it("are waited for, but not forever", async () => {
    let n = 0;
    const got = await waitForOverview(async () => read(page(++n > 8 ? 10 : 3, 10)), { pollMs: 5, settleMs: 1, stalledMs: 2_000 });
    expect(got.missing).toBe(0);
    const never = await waitForOverview(async () => read(page(3, 10)), { pollMs: 5, settleMs: 1, stalledMs: 40 });
    expect(never.missing).toBe(7);
  });
});
