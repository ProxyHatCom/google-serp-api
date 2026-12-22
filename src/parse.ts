import { parseHTML } from "linkedom";
import { OVERVIEW_FOOTER, OVERVIEW_ROOT, readOverviewState } from "./overview.js";

/** What kind of page Google returned. */
export type PageKind = "serp" | "sorry" | "consent" | "unknown";

export interface RawOrganic {
  title: string;
  /** href as found on the page: Google redirect (`/goto?…`, `/url?…`) or a direct URL. */
  href: string;
  /** The real target when the page states it (video results carry it in data-curl). */
  url?: string;
  displayed_link?: string;
  source?: string;
  snippet?: string;
  date?: string;
}

export interface RawReference {
  title: string;
  source?: string;
  snippet?: string;
  href?: string;
  /** Origin of the source's site, as far as the card itself tells (its icon or its label). */
  origin?: string;
}

export interface ParsedSerp {
  kind: PageKind;
  organic: RawOrganic[];
  /** `complete` is false when the page was read before Google finished writing the answer. */
  aiOverview?: { text: string; references: RawReference[]; complete: boolean; missing: number };
  relatedQuestions: string[];
  relatedSearches: string[];
  location?: string;
}

type El = Element;

const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "SVG", "TEMPLATE", "BUTTON"]);
const BLOCK_TAGS = new Set([
  "DIV", "P", "LI", "UL", "OL", "H1", "H2", "H3", "H4", "H5", "H6", "SECTION", "TR", "BR", "TABLE", "BLOCKQUOTE",
]);

const CELL_TAGS = new Set(["TD", "TH"]);

/** Visible-ish text of a subtree: block elements become line breaks, list items `- ` lines. */
export function blockText(root: El, skip?: (el: El) => boolean): string {
  const out: string[] = [];
  const walk = (node: Node): void => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3) {
        out.push(child.textContent ?? "");
      } else if (child.nodeType === 1) {
        const el = child as El;
        if (SKIP_TAGS.has(el.tagName.toUpperCase()) || skip?.(el)) continue;
        const isBlock = BLOCK_TAGS.has(el.tagName.toUpperCase());
        if (isBlock) out.push("\n");
        if (el.tagName.toUpperCase() === "LI") out.push("- ");
        walk(el);
        if (isBlock) out.push("\n");
        else if (CELL_TAGS.has(el.tagName.toUpperCase())) out.push(" | ");
      }
    }
  };
  walk(root);
  return out
    .join("")
    .replace(/\u00a0/g, " ")
    .replace(/[ \t\f\v]+/g, " ")
    .split("\n")
    .map((l) => l.trim().replace(/\s*\|$/, ""))
    .filter((l) => l !== "" && l !== "-")
    .join("\n");
}

/** Inline text: all whitespace collapsed to single spaces. */
export function inlineText(el: El | null | undefined): string {
  if (!el) return "";
  return blockText(el).replace(/\s*\n\s*/g, " ").trim();
}

function textWithout(el: El, exclude: El[]): string {
  return blockText(el, (e) => exclude.includes(e)).replace(/\s*\n\s*/g, " ").trim();
}

const DATE_RE =
  /^((?:[A-Z][a-z]{2,8}\.? \d{1,2}, \d{4})|(?:\d{1,2} [A-Z][a-z]{2,8}\.? \d{4})|(?:\d+ (?:seconds?|minutes?|mins?|hours?|days?|weeks?|months?|years?) ago))\s*[—–-]\s*/;

export function splitDate(snippet: string): { date?: string; snippet: string } {
  const m = DATE_RE.exec(snippet);
  if (!m) return { snippet };
  return { date: m[1], snippet: snippet.slice(m[0].length).trim() };
}

/** Classify a page by its URL and markup. */
export function classifyPage(url: string, html: string, doc?: Document): PageKind {
  if (/\/sorry\//.test(url) || /id="captcha-form"/.test(html)) return "sorry";
  if (/consent\.google\./.test(url)) return "consent";
  // Results first: a query can contain the /sorry wording, and EU pages can carry a consent form.
  const d = doc ?? parseHTML(html).document;
  if (d.querySelector("#rso") || d.querySelector("#search") || d.querySelector("#botstuff")) return "serp";
  if (/unusual traffic from your computer network/i.test(html)) return "sorry";
  if (/action="https:\/\/consent\.google\.[a-z.]+\/save"/.test(html)) return "consent";
  return "unknown";
}

function isRedirect(href: string): boolean {
  return /^(https:\/\/www\.google\.[a-z.]+)?\/(goto|url)\?/.test(href);
}

function isInternal(href: string): boolean {
  if (!href || href.startsWith("#") || href.startsWith("javascript:")) return true;
  if (isRedirect(href)) return false;
  if (href.startsWith("/")) return true; // /search?…, /preferences …
  try {
    const host = new URL(href).hostname;
    return /(^|\.)google\.[a-z.]+$/.test(host) && !/^(maps|books|scholar|support|developers|cloud)\./.test(host);
  } catch {
    return true;
  }
}

function aiOverviewRoot(doc: Document): El | null {
  const tagged = doc.querySelector(OVERVIEW_ROOT);
  if (tagged) return tagged;
  const heading = Array.from(doc.querySelectorAll('[role="heading"],h1,h2')).find(
    (h) => inlineText(h) === "AI Overview" && !h.closest("[data-initq]"),
  );
  if (!heading) return null;
  // Climb to the first ancestor that holds more than the header itself.
  let el: El | null = heading.parentElement;
  while (el && inlineText(el).length < 200) el = el.parentElement;
  return el;
}

const AIO_DISCLAIMER =
  /^(AI can make mistakes|AI responses may include mistakes|KI kann Fehler machen|Les r[ée]ponses de l'IA|L'IA peut faire des erreurs|La IA puede cometer errores|Las respuestas de la IA|L'IA pu[òo] commettere errori|A IA pode cometer erros|ИИ может ошибаться)/i;

const AIO_NOISE = new Set([
  "AI Overview",
  "AI Mode replied:",
  "Shared",
  "0 files",
  "Show more",
  "Show all",
  "Show less",
  "Dive deeper in AI Mode",
  "AI responses may include mistakes. Learn more",
  "AI responses may include mistakes.",
  "Learn more",
  "Thank you",
  "Your feedback helps Google improve. See our Privacy Policy.",
  "Share more feedback",
  "Report a problem",
  "Close",
  "Positive feedback",
  "Negative feedback",
  "Copy text",
  "Listen",
  "Copied",
  "Failed to copy",
  "Copy",
  "CopiedFailed to copyCopy",
  "Good response",
  "Bad response",
]);

const AD_LINK = 'a[data-aavs], a[data-rw], a[href*="/aclk?"], a[href*="googleadservices."], [data-text-ad]';

/**
 * Ad blocks Google puts inside the overview ("Sponsored", "You might consider these options:").
 * Found by their ad links, not by the label, which is translated. From each ad link we climb to
 * the largest box that still holds nothing but ads and their one short heading.
 */
function overviewAds(root: El): El[] {
  const onlyAds = (el: El): boolean => {
    if (el.matches(OVERVIEW_FOOTER) || el.querySelector(OVERVIEW_FOOTER)) return false;
    const ads = el.querySelectorAll(AD_LINK).length + (el.matches(AD_LINK) ? 1 : 0);
    if (inlineText(el).length > 200 + 450 * ads) return false;
    // A list item, paragraph or ordinary link without an ad in or around it belongs to the answer.
    return !Array.from(el.querySelectorAll("li, p, a[href]")).some(
      (x) => !x.matches(AD_LINK) && !x.querySelector(AD_LINK) && !x.closest("[data-text-ad]") && !isGoogleHelp(x),
    );
  };
  const texts = (nodes: Node[]) =>
    nodes.filter((n) => (n.nodeType === 1 ? inlineText(n as El) : n.nodeType === 3 ? (n.textContent ?? "").trim() : ""));
  const blocks: El[] = [];
  for (const ad of Array.from(root.querySelectorAll(AD_LINK))) {
    if (blocks.some((b) => b.contains(ad))) continue;
    let box: El = ad;
    // Each streamed part of the answer sits in its own `sdh_…` box: an ad never reaches past its own.
    let heading = false;
    while (!/^sdh_/.test(box.id) && box.parentElement && box.parentElement !== root && onlyAds(box.parentElement)) {
      const parent: El = box.parentElement;
      const kids = Array.from(parent.childNodes);
      const at = kids.indexOf(box);
      const plain = (n: Node) => n.nodeType !== 1 || !((n as El).matches(AD_LINK) || (n as El).querySelector(AD_LINK));
      const before = texts(kids.slice(0, at)).filter(plain);
      const after = texts(kids.slice(at + 1)).filter(plain);
      // The link itself is often an empty overlay: the text next to it is the ad. Once the box has
      // text, the only other text that still belongs to the ad is one short heading above it.
      if (inlineText(box)) {
        const isHeading =
          !heading && before.length === 1 && before[0]!.nodeType === 1 && !/^(P|LI)$/i.test(parent.tagName) &&
          inlineText(before[0] as El).length <= 100 && !/[.!?。]$/.test(inlineText(before[0] as El));
        if (after.length || (before.length && !isHeading)) break;
      }
      if (before.length) heading = true;
      box = parent;
    }
    blocks.push(box);
  }
  return blocks;
}

/** "Why this ad" and similar links inside an ad. */
function isGoogleHelp(el: El): boolean {
  return el.tagName.toUpperCase() === "A" && isInternal(el.getAttribute("href") ?? "");
}

function parseAiOverview(root: El): ParsedSerp["aiOverview"] {
  // An overview found by its heading alone has unknown markup: nothing says it is unfinished.
  const complete = !root.matches(OVERVIEW_ROOT) || Boolean(root.querySelector(OVERVIEW_FOOTER));
  const ads = overviewAds(root);
  const inAd = (el: El): boolean => ads.some((b) => b.contains(el));
  // Answer bullets that carry a citation link are part of the copyable answer (data-sfc-cp on the
  // item or its list); only the remaining linked items are source cards.
  const isAnswerItem = (li: El): boolean =>
    li.hasAttribute("data-sfc-cp") || !!li.parentElement?.hasAttribute("data-sfc-cp");
  const refItems = Array.from(root.querySelectorAll("li")).filter(
    (li) => li.querySelector("a[href]") && !isAnswerItem(li) && !inAd(li),
  );
  const references: RawReference[] = [];
  const seen = new Set<string>();
  for (const li of refItems) {
    const a = li.querySelector("a[href]")!;
    const href = a.getAttribute("href") ?? "";
    if (isInternal(href) && !isRedirect(href)) continue;
    const lines = blockText(li).split("\n");
    const label = a.getAttribute("aria-label")?.trim();
    let source: string | undefined;
    let title: string;
    let rest: string[];
    if (lines.length >= 2) {
      source = lines[0];
      title = label || lines[1]!;
      rest = lines.slice(2);
    } else {
      title = label || lines[0] || "";
      rest = [];
    }
    if (!title || seen.has(href)) continue;
    seen.add(href);
    references.push({ title, source, snippet: rest.join(" ").trim() || undefined, href: href || undefined, origin: cardOrigin(li, source) });
  }
  const refSet = new Set<Element>(refItems);
  const lines = blockText(
    root,
    // Whatever Google keeps out of the copied answer carries data-ignore-copy, with or without a
    // value: citation chips, video cards, toasts, the source panel. Reference cards are listed separately.
    // The footer holds the disclaimer, copy buttons and the hidden feedback form.
    (el) => refSet.has(el) || ads.includes(el) || el.matches(OVERVIEW_FOOTER) || el.getAttribute("role") === "dialog" || el.hasAttribute("data-ignore-copy") ||
      isOverviewChrome(el),
  )
    .replace(/\s*\[Highlight (start|end)\]\s*/g, " ")
    .replace(/(Show all)?Show less$/gm, "")
    .split("\n")
    .map((l) => l.replace(/ {2,}/g, " ").replace(/ ([.,;:!?])/g, "$1").trim())
    .filter((l) => l && !AIO_NOISE.has(l) && !/^(You said:|AI Mode reply for )/.test(l) && !/^\d+ sites?$/.test(l))
    // A dropped inline chip can leave the sentence's closing punctuation on a line of its own.
    .reduce<string[]>((acc, l) => {
      if (acc.length && /^[.,;:!?)]/.test(l)) acc[acc.length - 1] += l;
      else acc.push(l);
      return acc;
    }, []);
  // Everything from the disclaimer on is feedback/copy UI, not the answer.
  const end = lines.findIndex((l) => AIO_DISCLAIMER.test(l));
  const text = (end >= 0 ? lines.slice(0, end) : lines).join("\n");
  if (!text && references.length === 0) return undefined;
  const { missing } = readOverviewState({ root: OVERVIEW_ROOT, footer: OVERVIEW_FOOTER }, root.ownerDocument);
  return { text, references, complete, missing };
}

/**
 * The site behind a source card without opening its redirect. Google loads most site icons by the
 * site's address (`faviconV2?url=https://example.com`); video and forum cards name the platform.
 */
function cardOrigin(card: El, label?: string): string | undefined {
  for (const img of Array.from(card.querySelectorAll("img"))) {
    for (const attr of ["src", "data-src"]) {
      const v = img.getAttribute(attr) ?? "";
      if (!/^https:\/\/[^/]+\/(faviconV2|s2\/favicons)\?/.test(v)) continue;
      let params: URLSearchParams;
      try {
        params = new URL(v).searchParams;
      } catch {
        continue;
      }
      const site = originFromBreadcrumb(params.get("url") ?? params.get("domain_url") ?? params.get("domain") ?? undefined);
      if (site) return site;
    }
  }
  if (/^YouTube\s*·\s*\S/.test(label ?? "")) return "https://www.youtube.com";
  if (/^Reddit\s*·\s*(r|u)\//.test(label ?? "")) return "https://www.reddit.com";
  return undefined;
}

function originFromBreadcrumb(displayed?: string): string | undefined {
  if (!displayed) return undefined;
  const head = displayed.split("›")[0]!.trim();
  try {
    const u = new URL(/^https?:\/\//.test(head) ? head : `https://${head}`);
    if (!u.hostname.includes(".")) return undefined;
    return u.origin;
  } catch {
    return undefined;
  }
}

/** The site origin Google shows for a result, when the real link is unknown. */
export { originFromBreadcrumb };

const LOCATION_SOURCES = ["From your IP address", "Based on your past activity", "From your device", "Based on your places"];

/** "Springfield, Illinois - From your IP address" in the page footer → "Springfield, Illinois". */
export function findLocation(html: string): string | undefined {
  for (const marker of LOCATION_SOURCES) {
    const i = html.indexOf(`>${marker}<`);
    if (i < 0) continue;
    const before = html
      .slice(Math.max(0, i - 800), i + 1)
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<[^>]*>/g, "\n")
      .replace(/&nbsp;|\u00a0/g, " ")
      .replace(/&amp;/g, "&")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && l !== "-" && l !== "·");
    const loc = before[before.length - 1];
    if (loc && loc.length < 100 && !/[<>{}]/.test(loc)) return loc;
  }
  // Any language: the footer marks the place with an "unknown_loc" icon, sometimes inside a JS string.
  const m = /unknown_loc[^>]*>\s*<\/span>\s*<span[^>]*>([^<]{1,100})<\/span>/.exec(
    html.replace(/\\x3c/g, "<").replace(/\\x3e/g, ">").replace(/\\"/g, '"'),
  );
  const loc = m?.[1]?.replace(/&nbsp;|\u00a0/g, " ").replace(/&amp;/g, "&").trim();
  return loc && !/[{}]/.test(loc) ? loc : undefined;
}

/** Parse a Google results page (HTML as rendered by a browser). */
export function parseSerp(html: string, url = ""): ParsedSerp {
  const { document } = parseHTML(html);
  const kind = classifyPage(url, html, document);
  const empty: ParsedSerp = { kind, organic: [], relatedQuestions: [], relatedSearches: [] };
  if (kind !== "serp") return empty;

  const aioRoot = aiOverviewRoot(document);
  const paaRoots = Array.from(document.querySelectorAll("[data-initq]"));
  const inside = (el: El, roots: (El | null)[]) => roots.some((r) => r && r.contains(el));

  // Organic results: every linked <h3> in the results column, outside the AI Overview and ads.
  const scope = document.querySelector("#rso") ?? document.querySelector("#search") ?? document.body;
  const organic: RawOrganic[] = [];
  const seenHref = new Set<string>();
  for (const h3 of Array.from(scope.querySelectorAll("a h3"))) {
    const a = h3.closest("a");
    if (!a) continue;
    if (inside(a, [aioRoot, ...paaRoots])) continue;
    if (a.closest("#tads, #tadsb, #bottomads, [data-text-ad]")) continue;
    const href = a.getAttribute("href") ?? "";
    if (isInternal(href) || seenHref.has(href)) continue;
    seenHref.add(href);

    const block = h3.closest("[data-rpos]") ?? h3.closest("[data-hveid]") ?? a.parentElement ?? a;
    const title = inlineText(h3);
    const cite = a.querySelector("cite") ?? block.querySelector("cite");
    const citeText = cite ? inlineText(cite) : "";
    // Social results (Medium, Reddit…) put "1 like · 2 years ago" where the URL breadcrumb usually is.
    const displayed = /^(https?:\/\/|[\w-]+(\.[\w-]+)*\.[a-z][\w-]+(?=$|[\s›/:]))/i.test(citeText) ? citeText : undefined;
    const sourceEl = a.querySelector(".VuuXrf");
    let source = sourceEl ? inlineText(sourceEl) : textWithout(a, [h3, ...(cite ? [cite] : [])]);
    if (citeText && source.endsWith(citeText)) source = source.slice(0, -citeText.length).trim();
    // Google repeats the site name (once for screen readers, once visible).
    const half = source.length / 2;
    if (source.length > 1 && Number.isInteger(half) && source.slice(0, half) === source.slice(half)) {
      source = source.slice(0, half);
    }
    const snippetEl =
      Array.from(block.querySelectorAll("[data-snf]")).find((e) => !e.querySelector("h3") && !e.contains(a)) ??
      block.querySelector("[data-sncf], .VwiC3b");
    // The "Read more" link inside a snippet is a redirect to the same result.
    const moreLinks = snippetEl
      ? Array.from(snippetEl.querySelectorAll("a[href]")).filter((x) => isRedirect(x.getAttribute("href") ?? ""))
      : [];
    const rawSnippet = snippetEl ? textWithout(snippetEl, moreLinks) : "";
    const { date, snippet } = splitDate(rawSnippet);
    const media = a.closest("[data-curl]") ?? block.querySelector("[data-curl], [data-surl]");
    const stated = media?.getAttribute("data-curl") || media?.getAttribute("data-surl") || "";
    const url = /^https?:\/\//.test(stated) ? stated : undefined;

    organic.push({
      title,
      href,
      ...(url ? { url } : {}),
      displayed_link: displayed || undefined,
      source: source || undefined,
      snippet: snippet || undefined,
      date,
    });
  }

  // People also ask.
  let questions = paaRoots.flatMap((r) => Array.from(r.querySelectorAll("[data-q]")));
  if (questions.length === 0) {
    questions = Array.from(document.querySelectorAll("[data-q]")).filter((e) => !inside(e, [aioRoot]));
  }
  const relatedQuestions = [
    ...new Set(questions.map((e) => (e.getAttribute("data-q") ?? "").trim()).filter(Boolean)),
  ];

  // Related searches: /search links in the bottom block, minus pagination.
  const bottom = document.querySelector("#botstuff") ?? document.body;
  const relatedSearches = [
    ...new Set(
      Array.from(bottom.querySelectorAll('a[href^="/search"]'))
        .filter((a) => !a.closest('[role="navigation"], table, #foot, #fbar'))
        .map((a) => inlineText(a))
        .filter((t) => t && !/^(\d+|Next|Previous|More results)$/i.test(t) && t.length < 120),
    ),
  ];

  const location = findLocation(html);

  return {
    kind,
    organic,
    aiOverview: aioRoot ? parseAiOverview(aioRoot) : undefined,
    relatedQuestions,
    relatedSearches,
    location,
  };
}

/** Buttons, toasts and hidden counters around the AI Overview ("Copy", "Good response", "+6"). */
function isOverviewChrome(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === "button" || el.getAttribute("role") === "button") return true;
  const live = el.getAttribute("aria-live");
  if (live === "polite" || live === "assertive" || el.getAttribute("role") === "status") return true;
  // Hidden counters such as "+6"; long hidden blocks are the collapsed part of the overview, keep those.
  return el.getAttribute("aria-hidden") === "true" && (el.textContent ?? "").trim().length <= 6;
}
