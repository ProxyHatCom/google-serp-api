/**
 * Google draws an AI Overview in steps: the opening lines (often with source cards already) come
 * first, the rest is streamed in, and the bar with copy / share / feedback buttons is added last.
 * That bar is the only reliable sign that the answer is complete.
 */
// Answers under "People also ask" are overviews of other questions and use the same markup.
export const OVERVIEW_ROOT = '[data-dvz-sf="aio"]:not([data-initq] *)';
/** The bar under a finished answer. The attribute is the same in every language; the label is a fallback. */
export const OVERVIEW_FOOTER = '[data-xid="Gd7Hsc"], button[aria-label="Good response"]';

export interface OverviewState {
  /** An AI Overview is on the page. */
  present: boolean;
  /** Google has finished writing it. */
  complete: boolean;
  /** Source cards Google announced but has not drawn yet (it draws three, the rest seconds later). */
  missing: number;
  /** Changes whenever text or links are added. */
  size: string;
}

/** Runs inside the page (and on a parsed document in tests), so it must not use anything from outside. */
export function readOverviewState(sel: { root: string; footer: string }, doc: Document = document): OverviewState {
  const root = doc.querySelector(sel.root);
  // The list of cards ends with a comment that starts with the full number of cards: [[10,0,[…
  const missingCards = (node: Node): number => {
    let n = 0;
    for (const c of Array.from(node.childNodes)) {
      if (c.nodeType === 1) n = Math.max(n, missingCards(c));
      const m = c.nodeType === 8 ? /^TgQPHd\|\|\|\w+\|\[\[(\d{1,2}),0,\[/.exec(c.nodeValue ?? "") : null;
      const list = m ? (node as Element).querySelector("ul, ol, li") : null;
      if (m && list) n = Math.max(n, Number(m[1]) - (node as Element).querySelectorAll("li").length);
    }
    return n;
  };
  if (!root) return { present: false, complete: false, missing: 0, size: "" };
  return {
    present: true,
    complete: Boolean(root.querySelector(sel.footer)),
    missing: missingCards(root),
    size: `${(root.textContent ?? "").length}/${root.querySelectorAll("a[href]").length}`,
  };
}

export interface OverviewWaitOptions {
  /** Longest wait in total. Default 12 s. */
  timeoutMs?: number;
  /** A finished answer must stay unchanged this long. Default 600 ms. */
  settleMs?: number;
  /** Give up on an unfinished answer, or on missing source cards, after this long without a change. Default 5 s. */
  stalledMs?: number;
  pollMs?: number;
}

/**
 * Wait until the overview is complete, has all its source cards and has stopped changing. Returns the last state seen:
 * `complete: false` with `present: true` means Google never finished it in time.
 */
export async function waitForOverview(
  read: () => Promise<OverviewState>,
  opts: OverviewWaitOptions = {},
): Promise<OverviewState> {
  const { timeoutMs = 12_000, settleMs = 600, stalledMs = 5_000, pollMs = 200 } = opts;
  const t0 = Date.now();
  let state = await read();
  let changedAt = Date.now();
  while (state.present) {
    const quiet = Date.now() - changedAt;
    if (quiet >= (state.complete && !state.missing ? settleMs : stalledMs) || Date.now() - t0 >= timeoutMs) break;
    await new Promise((r) => setTimeout(r, pollMs));
    const next = await read();
    if (next.size !== state.size || next.complete !== state.complete) changedAt = Date.now();
    state = next;
  }
  return state;
}
