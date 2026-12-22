/** Parameters of one Google search. Names follow SerpApi where they overlap. */
export interface SearchParams {
  /** The query, exactly as you would type it into Google. */
  q: string;
  /** Country of the results, ISO 3166-1 alpha-2 (`us`, `de`, `gb`). Also picks the proxy exit country. Default `us`. */
  gl?: string;
  /** Interface language (`en`, `de`, `pt-BR`). Default: the country's main language. */
  hl?: string;
  /** Number of organic results wanted, 1–100. Google serves 10 per page, so more means more pages. Default 10. */
  num?: number;
  /** Result offset (0, 10, 20 …), like Google's `start`. Default 0. */
  start?: number;
  /** Google's `tbs` filter, e.g. `qdr:w` for the past week. */
  tbs?: string;
  /** Safe search: `active` or `off`. */
  safe?: "active" | "off";
  /**
   * Resolve Google's redirect links to the real target URLs. Default true: organic results first,
   * then the AI Overview's sources. `"sources"`: the sources first, plus only those organic results
   * whose site Google does not show. Google slows down with every link opened, so fewer is faster.
   */
  resolve_links?: boolean | "sources";
}

/** How the search ended. Everything other than `ok` comes with `error`. */
export type SearchStatus =
  | "ok" // results parsed
  | "empty" // Google answered, but with no organic results (rare queries, typos)
  | "blocked" // every exit we tried was refused (/sorry, captcha)
  | "error"; // network, browser or configuration failure

export interface OrganicResult {
  position: number;
  title: string;
  /** Real target URL. When it could not be resolved in time: the site's origin from Google's breadcrumb, with `link_resolved: false`. */
  link: string;
  link_resolved: boolean;
  /** Google's redirect URL for this result (opens the target in a browser). */
  redirect_link?: string;
  /** Breadcrumb as Google shows it, e.g. `https://example.com › blog › post`. */
  displayed_link?: string;
  /** Site name Google shows above the title. */
  source?: string;
  snippet?: string;
  /** Date prefix of the snippet, e.g. `Mar 17, 2024`. */
  date?: string;
}

export interface AiOverviewReference {
  title: string;
  source?: string;
  snippet?: string;
  /** Real URL. When it could not be resolved in time: the site's origin if the source card shows it, else Google's redirect, with `link_resolved: false`. */
  link?: string;
  link_resolved: boolean;
  redirect_link?: string;
}

export interface AiOverview {
  /** Overview text, lists as `- ` lines, section headings on their own line. */
  text: string;
  references: AiOverviewReference[];
  /** Present (true) when Google did not finish writing the answer in time: text and sources may be cut short. */
  incomplete?: true;
  /** How many more sources Google announced but did not load in time. Absent when all are in `references`. */
  missing_references?: number;
}

export interface RelatedQuestion {
  question: string;
}

export interface RelatedSearch {
  query: string;
}

export interface SearchMetadata {
  status: SearchStatus;
  created_at: string;
  total_time_taken: number;
  /** The Google URL that was loaded. */
  google_url: string;
  /** Proxy exits tried for this search (a refused exit is replaced by a fresh one). */
  exits_tried: number;
  /** Location Google attributed to the exit, from the page footer, when shown. */
  location?: string;
  /** Links resolved / wanted, when resolve_links is on. */
  links_resolved?: string;
}

export interface SearchResult {
  search_metadata: SearchMetadata;
  search_parameters: Required<Pick<SearchParams, "q" | "gl" | "hl" | "num" | "start">> &
    Pick<SearchParams, "tbs" | "safe">;
  ai_overview?: AiOverview;
  organic_results: OrganicResult[];
  related_questions: RelatedQuestion[];
  related_searches: RelatedSearch[];
  error?: string;
}
