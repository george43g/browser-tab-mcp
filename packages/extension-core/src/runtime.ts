/**
 * Cross-browser WebExtension API shim. Safari and Firefox expose
 * `browser` (promise-based); Chrome exposes `chrome` (promise-based since
 * MV3). Both are close enough for the subset we use.
 */

function resolveApi(): typeof chrome {
  const g = globalThis as { browser?: typeof chrome; chrome?: typeof chrome };
  const found = g.browser ?? g.chrome;
  if (!found) {
    throw new Error("WebExtension API unavailable — not running inside a browser extension.");
  }
  return found;
}

/**
 * Lazily-resolved so pure mapper modules stay importable in Node (tests);
 * only actual API property access requires a browser context.
 */
export const api: typeof chrome = new Proxy({} as typeof chrome, {
  get(_target, prop) {
    return (resolveApi() as unknown as Record<PropertyKey, unknown>)[prop];
  },
});

// Hand-duplicates BrowserIdSchema (in shared-types) ON PURPOSE — extension-core
// bundles standalone and must not import it. Keep the two in sync manually.
export type BrowserName = "chrome" | "chromium" | "brave" | "edge" | "chatgpt" | "safari";

/** Best-effort self-identification, overridable from the options page. */
export function detectBrowserName(): BrowserName {
  const navigator = globalThis.navigator as
    | (Navigator & { userAgentData?: { brands?: readonly { brand: string }[] } })
    | undefined;
  const ua = (navigator?.userAgent ?? "").toLowerCase();
  const brands = (navigator?.userAgentData?.brands ?? [])
    .map(({ brand }) => brand.toLowerCase())
    .join(" ");
  // ChatGPT's browser exposes no marker today: it says Google Chrome in both
  // (measured 2026-12-14), and the daemon corrects the name from the process
  // that owns the socket. Kept in case a marker appears; before Chrome, whose
  // tokens every Chromium host carries.
  if (/chatgpt|codex browser|codex\//.test(`${ua} ${brands}`)) return "chatgpt";
  if (ua.includes("safari") && !ua.includes("chrome") && !ua.includes("chromium")) {
    return "safari";
  }
  // Edge UA carries BOTH "Chrome/…" and "Edg/…" — check edg/ before the
  // chrome fallback or Edge self-reports as chrome and evicts the real
  // Chrome session in the daemon (one WS session per BrowserId).
  if (ua.includes("edg/")) return "edge";
  // Brave/Chromium are not reliably distinguishable from the UA; the
  // options page lets the user pin the name when it matters.
  return "chrome";
}
