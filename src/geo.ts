/** Browser locale settings that match a proxy exit country, so the browser does not contradict its IP. */
export interface Geo {
  /** Default Google interface language (`hl`). */
  hl: string;
  /** Browser locale (Accept-Language, navigator.language). */
  locale: string;
  /** IANA time zone. For countries with several, the most populous one. */
  timezoneId: string;
}

const GEO: Record<string, [hl: string, locale: string, timezoneId: string]> = {
  us: ["en", "en-US", "America/New_York"],
  ca: ["en", "en-CA", "America/Toronto"],
  gb: ["en", "en-GB", "Europe/London"],
  ie: ["en", "en-IE", "Europe/Dublin"],
  au: ["en", "en-AU", "Australia/Sydney"],
  nz: ["en", "en-NZ", "Pacific/Auckland"],
  in: ["en", "en-IN", "Asia/Kolkata"],
  sg: ["en", "en-SG", "Asia/Singapore"],
  za: ["en", "en-ZA", "Africa/Johannesburg"],
  ph: ["en", "en-PH", "Asia/Manila"],
  ng: ["en", "en-NG", "Africa/Lagos"],
  de: ["de", "de-DE", "Europe/Berlin"],
  at: ["de", "de-AT", "Europe/Vienna"],
  ch: ["de", "de-CH", "Europe/Zurich"],
  fr: ["fr", "fr-FR", "Europe/Paris"],
  be: ["fr", "fr-BE", "Europe/Brussels"],
  nl: ["nl", "nl-NL", "Europe/Amsterdam"],
  es: ["es", "es-ES", "Europe/Madrid"],
  mx: ["es", "es-MX", "America/Mexico_City"],
  ar: ["es", "es-AR", "America/Argentina/Buenos_Aires"],
  co: ["es", "es-CO", "America/Bogota"],
  cl: ["es", "es-CL", "America/Santiago"],
  pe: ["es", "es-PE", "America/Lima"],
  it: ["it", "it-IT", "Europe/Rome"],
  pt: ["pt-PT", "pt-PT", "Europe/Lisbon"],
  br: ["pt-BR", "pt-BR", "America/Sao_Paulo"],
  pl: ["pl", "pl-PL", "Europe/Warsaw"],
  cz: ["cs", "cs-CZ", "Europe/Prague"],
  se: ["sv", "sv-SE", "Europe/Stockholm"],
  no: ["no", "nb-NO", "Europe/Oslo"],
  dk: ["da", "da-DK", "Europe/Copenhagen"],
  fi: ["fi", "fi-FI", "Europe/Helsinki"],
  gr: ["el", "el-GR", "Europe/Athens"],
  ro: ["ro", "ro-RO", "Europe/Bucharest"],
  hu: ["hu", "hu-HU", "Europe/Budapest"],
  ua: ["uk", "uk-UA", "Europe/Kyiv"],
  tr: ["tr", "tr-TR", "Europe/Istanbul"],
  il: ["iw", "he-IL", "Asia/Jerusalem"],
  ae: ["ar", "ar-AE", "Asia/Dubai"],
  sa: ["ar", "ar-SA", "Asia/Riyadh"],
  eg: ["ar", "ar-EG", "Africa/Cairo"],
  jp: ["ja", "ja-JP", "Asia/Tokyo"],
  kr: ["ko", "ko-KR", "Asia/Seoul"],
  tw: ["zh-TW", "zh-TW", "Asia/Taipei"],
  hk: ["zh-TW", "zh-HK", "Asia/Hong_Kong"],
  id: ["id", "id-ID", "Asia/Jakarta"],
  th: ["th", "th-TH", "Asia/Bangkok"],
  vn: ["vi", "vi-VN", "Asia/Ho_Chi_Minh"],
  my: ["en", "en-MY", "Asia/Kuala_Lumpur"],
  pk: ["en", "en-PK", "Asia/Karachi"],
};

/** Locale settings for a country code; unknown countries get English with the UTC time zone. */
export function geoFor(gl: string): Geo {
  const row = GEO[gl.toLowerCase()];
  if (!row) return { hl: "en", locale: "en-US", timezoneId: "UTC" };
  const [hl, locale, timezoneId] = row;
  return { hl, locale, timezoneId };
}

export interface GoogleUrlParams {
  q: string;
  gl: string;
  hl: string;
  start?: number;
  tbs?: string;
  safe?: "active" | "off";
}

/** The google.com results URL for one page. Google ignores `num` since 2025, so pages are always 10 results. */
export function buildGoogleUrl(p: GoogleUrlParams): string {
  const u = new URL("https://www.google.com/search");
  u.searchParams.set("q", p.q);
  u.searchParams.set("hl", p.hl);
  u.searchParams.set("gl", p.gl);
  if (p.start) u.searchParams.set("start", String(p.start));
  if (p.tbs) u.searchParams.set("tbs", p.tbs);
  if (p.safe) u.searchParams.set("safe", p.safe);
  return u.toString();
}
