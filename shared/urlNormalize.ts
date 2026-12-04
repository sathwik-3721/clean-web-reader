const TRACKING_PARAMS = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
];

/**
 * Normalize a URL for cache keys and deduplication by stripping tracking query parameters,
 * fragments, and trailing slashes while preserving case-sensitive paths and query values.
 */
export function normalizeUrlForCache(rawUrl?: string): string {
  if (!rawUrl || typeof rawUrl !== "string") return "";
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";

  try {
    const parsed = new URL(trimmed);
    const params = new URLSearchParams(parsed.search);
    for (const p of TRACKING_PARAMS) {
      params.delete(p);
    }

    const cleanSearch = params.toString() ? `?${params.toString()}` : "";
    let cleanPath = parsed.pathname.replace(/\/+$/, "");
    if (!cleanPath) cleanPath = "/";

    // URL() lowercases protocol and host; preserve case on path and query string
    return `${parsed.protocol}//${parsed.host}${cleanPath}${cleanSearch}`;
  } catch {
    return trimmed.replace(/\/+$/, "");
  }
}
