import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseHTML } from "linkedom";
import { blockText, classifyPage, findLocation, originFromBreadcrumb, parseSerp, splitDate } from "../src/parse.js";

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), "utf8");
const URL_ = "https://www.google.com/search?q=x&hl=en&gl=us";

describe("parseSerp on saved Google pages", () => {
  it("kubernetes: organic, AI Overview and People Also Ask", () => {
    const r = parseSerp(fx("kubernetes"), URL_);
    expect(r.kind).toBe("serp");
    expect(r.organic.length).toBe(10);
    for (const o of r.organic) {
      expect(o.title.length).toBeGreaterThan(3);
      expect(o.href).toMatch(/^(\/|https?:)/);
    }
    expect(r.organic.filter((o) => /^https?:\/\//.test(o.displayed_link ?? "")).length).toBeGreaterThanOrEqual(8);
    expect(r.aiOverview?.text).not.toMatch(/Good response|Copy|mistakes/);
    expect(r.relatedQuestions).toHaveLength(4);
    expect(r.aiOverview?.text).toMatch(/Kubernetes/);
    expect(r.aiOverview?.text).not.toMatch(/AI Overview|Show more|\[Highlight/);
    expect(r.aiOverview?.references.length).toBe(3);
  });

  it("bypass-cloudflare: related searches and a collapsed overview", () => {
    const r = parseSerp(fx("bypass-cloudflare"), URL_);
    expect(r.organic.length).toBe(8);
    expect(r.relatedSearches).toHaveLength(8);
    expect(r.relatedSearches.every((s) => s.length > 2 && !/^\d+$/.test(s))).toBe(true);
    expect(r.aiOverview?.references.length).toBe(3);
  });

  it("no citation chips or social counters leak into fields", () => {
    for (const name of ["kubernetes", "bypass-cloudflare", "scraping-library", "weather-london", "aio-citations"]) {
      const r = parseSerp(fx(name), URL_);
      expect(r.aiOverview?.text ?? "").not.toMatch(/\+\d+\s*$/m);
      for (const o of r.organic) {
        if (o.displayed_link) expect(o.displayed_link).toMatch(/^[a-z0-9.-]+\.[a-z]{2,}|^https?:\/\//i);
        expect(o.title).not.toMatch(/\n/);
      }
    }
  });

  it("finds Google's idea of the location", () => {
    expect(findLocation(fx("scraping-library"))).toBe("Springfield, Illinois");
    expect(parseSerp(fx("scraping-library"), URL_).relatedQuestions).toHaveLength(4);
  });

  it("finds the location in any language, also inside a JS string", () => {
    const de =
      '<script>x("\\x3cdiv class=\\"GNm3Qb\\"\\x3e\\x3cspan class=\\"msLurc unknown_loc\\"\\x3e\\x3c/span\\x3e' +
      '\\x3cspan class=\\"AhYzQb\\"\\x3eKirchen (Sieg)\\x3c/span\\x3e\\x3c/div\\x3e' +
      '\\x3cspan\\x3eLaut deiner IP-Adresse\\x3c/span\\x3e")</script>';
    expect(findLocation(de)).toBe("Kirchen (Sieg)");
    expect(findLocation("<p>nothing here</p>")).toBeUndefined();
  });

  it("snippets do not end with the Read more link", () => {
    for (const name of ["kubernetes", "scraping-library", "bypass-cloudflare"]) {
      const snippets = parseSerp(fx(name), URL_).organic.map((o) => o.snippet ?? "");
      expect(snippets.some((s) => s.length > 20)).toBe(true);
      for (const s of snippets) expect(s).not.toMatch(/Read more$/);
    }
  });

  it("answer bullets with a citation link stay in the overview text", () => {
    const o = parseSerp(fx("aio-citations"), URL_).aiOverview;
    expect(o?.text).toMatch(/^- Choose Scrapy for large-scale crawling\./m);
    expect(o?.text).toMatch(/^- Swap in lxml/m);
    expect(o?.text).not.toMatch(/Good response|Bad response|Failed to copy|^\./m);
    expect(o?.references.map((r) => r.title)).toEqual([
      "What is the best library for website scraping? : r/Python - Reddit",
      "Scrapy — open source web scraping framework for Python",
      "Web Scraping with Python",
      "Top 7 Python Web Scraping Libraries - Bright Data",
    ]);
  });

  it("weather: overview without organic noise", () => {
    const r = parseSerp(fx("weather-london"), URL_);
    expect(r.aiOverview?.references.length).toBeGreaterThanOrEqual(1);
  });

  it("tells a refusal from results", () => {
    expect(classifyPage("https://www.google.com/sorry/index?continue=x", fx("sorry"))).toBe("sorry");
    expect(parseSerp(fx("sorry"), "https://www.google.com/sorry/index").kind).toBe("sorry");
    expect(parseSerp(fx("held"), URL_).organic).toHaveLength(0);
  });

  it("results win over /sorry wording and an inline consent form", () => {
    const serp = '<div id="search"><div id="rso"><h3>unusual traffic from your computer network</h3></div></div>';
    expect(classifyPage(URL_, serp)).toBe("serp");
    const eu = '<form action="https://consent.google.com/save"><button>Reject all</button></form>' + serp;
    expect(classifyPage(URL_, eu)).toBe("serp");
    expect(classifyPage(URL_, '<form action="https://consent.google.com/save"></form>')).toBe("consent");
    expect(classifyPage(URL_, "<p>Our systems have detected unusual traffic from your computer network.</p>")).toBe("sorry");
  });
});

describe("helpers", () => {
  it("blockText keeps table cells apart", () => {
    const { document } = parseHTML(
      "<div><table><tr><th>Symptom</th><th>Fix</th></tr><tr><td>403</td><td>Use a <b>residential</b> proxy</td></tr></table></div>",
    );
    expect(blockText(document.querySelector("div")!)).toBe("Symptom | Fix\n403 | Use a residential proxy");
  });

  it("splitDate", () => {
    expect(splitDate("Mar 17, 2024 — Some text")).toEqual({ date: "Mar 17, 2024", snippet: "Some text" });
    expect(splitDate("No date here")).toEqual({ snippet: "No date here" });
  });
  it("originFromBreadcrumb", () => {
    expect(originFromBreadcrumb("https://kubernetes.io › docs › concepts")).toBe("https://kubernetes.io");
    expect(originFromBreadcrumb("en.wikipedia.org › wiki › Kubernetes")).toBe("https://en.wikipedia.org");
    expect(originFromBreadcrumb(undefined)).toBeUndefined();
    expect(originFromBreadcrumb("1 like · 2 years ago")).toBeUndefined();
  });
});
