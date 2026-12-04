import axios from "axios";
import * as cheerio from "cheerio";
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { normalizeUrlForCache } from "../shared/urlNormalize.ts";

export { normalizeUrlForCache as normalizeCacheKey };

export const MAX_ARTICLE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_PROXY_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB

export function isHostOrSubdomain(hostname: string, domain: string): boolean {
  const host = hostname.toLowerCase();
  return host === domain || host.endsWith(`.${domain}`);
}

export const defaultHttpGet: HttpGetFn = (url, config = {}) => {
  const { resolvedIp, ...axiosConfig } = config as Record<string, any>;
  if (resolvedIp && typeof resolvedIp === "string") {
    const family = net.isIP(resolvedIp);
    if (family === 4 || family === 6) {
      const pinnedLookup = (
        _hostname: string,
        options: any,
        callback?: (...args: any[]) => void
      ) => {
        const cb = typeof options === "function" ? options : callback;
        if (!cb) return;
        if (options && typeof options === "object" && options.all) {
          cb(null, [{ address: resolvedIp, family }]);
        } else {
          cb(null, resolvedIp, family);
        }
      };
      axiosConfig.httpAgent = new http.Agent({ lookup: pinnedLookup as any });
      axiosConfig.httpsAgent = new https.Agent({ lookup: pinnedLookup as any });
    }
  }
  axiosConfig.proxy = false;
  return axios.get(url, axiosConfig);
};

export type LookupAddressFn = (hostname: string) => Promise<{ address: string }[]>;

export const defaultLookupAddresses: LookupAddressFn = async (hostname: string) => {
  const results = await dns.promises.lookup(hostname, { all: true });
  return results.map((r) => ({ address: r.address }));
};

export interface ExtractedArticle {
  title: string;
  author: string;
  image: string;
  publishedAt: string;
  contentHtml: string;
  url: string;
  wordCount: number;
  readingTime: number;
  sourceName?: string;
}

export type InternalErrorKind =
  | "invalid_url"
  | "blocked"
  | "network_error"
  | "timeout"
  | "not_found"
  | "rate_limited"
  | "provider_unavailable"
  | "parse_error";

export interface ProviderFailure {
  kind: InternalErrorKind;
  provider: string;
  status?: number;
  message: string;
}

export type UiErrorType =
  | "invalid_url"
  | "blocked"
  | "not_found"
  | "network_error"
  | "timeout"
  | "parse_error"
  | "server_error"
  | "unknown";

export interface HttpErrorPayload {
  status: number;
  body: {
    error: string;
    errorType: UiErrorType;
    message: string;
    suggestion: string;
  };
}

export interface HttpResponseLike<T = any> {
  data: T;
  status: number;
  headers?: Record<string, any>;
}

export type HttpGetFn = (
  url: string,
  config?: Record<string, any>
) => Promise<HttpResponseLike>;

export function isPrivateOrInternalIp(rawIp: string): boolean {
  let ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, "");
  // Strip IPv6 zone ID (e.g., fe80::1%eth0)
  const zoneIdx = ip.indexOf("%");
  if (zoneIdx !== -1) ip = ip.slice(0, zoneIdx);

  // Unwrap IPv4-mapped / IPv4-translated / IPv4-compatible IPv6 addresses
  const compatHexMatch = ip.match(/^::([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (compatHexMatch) {
    const hi = parseInt(compatHexMatch[1], 16);
    const lo = parseInt(compatHexMatch[2], 16);
    ip = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
  } else if (ip.startsWith("::ffff:") || /^::[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/.test(ip)) {
    const isTranslated = ip.startsWith("::ffff:0:");
    const mapped = isTranslated ? ip.slice(9) : ip.startsWith("::ffff:") ? ip.slice(7) : ip.slice(2);
    if (net.isIPv4(mapped)) {
      ip = mapped;
    } else {
      const hexParts = mapped.split(":");
      if (hexParts.length === 2) {
        const hi = parseInt(hexParts[0], 16);
        const lo = parseInt(hexParts[1], 16);
        if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
          ip = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
        }
      }
    }
  }

  // Unwrap NAT64 well-known (64:ff9b::/96) and local-use (64:ff9b:1::/48) suffixes when trailing IPv4/hex exists
  if (/^64:ff9b:(?::|1:)/i.test(ip)) {
    return true;
  }

  if (net.isIPv4(ip)) {
    const parts = ip.split(".").map(Number);
    const [a, b, c] = parts;
    return (
      a === 0 || // 0.0.0.0/8 ("this" network)
      a === 10 || // 10.0.0.0/8 (RFC1918)
      a === 127 || // 127.0.0.0/8 (loopback)
      (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10 (CGNAT)
      (a === 169 && b === 254) || // 169.254.0.0/16 (link-local / cloud metadata)
      (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12 (RFC1918)
      (a === 192 && b === 0 && (c === 0 || c === 2)) || // 192.0.0.0/24, 192.0.2.0/24
      (a === 192 && b === 168) || // 192.168.0.0/16 (RFC1918)
      (a === 198 && (b === 18 || b === 19)) || // 198.18.0.0/15 (benchmarking)
      a >= 224 // 224.0.0.0/4 multicast & 240.0.0.0/4 reserved/broadcast
    );
  }

  if (net.isIPv6(ip)) {
    return (
      ip === "::" ||
      ip === "::1" ||
      /^100::/i.test(ip) || // 100::/64 discard-only
      /^(fc|fd)[0-9a-f]{2}:/i.test(ip) || // fc00::/7 (ULA)
      /^fe[89ab][0-9a-f]:/i.test(ip) || // fe80::/10 (link-local)
      /^ff[0-9a-f]{2}:/i.test(ip) // ff00::/8 (multicast)
    );
  }

  return false;
}

export function isPrivateOrInternalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return true;
  }
  if (net.isIP(host)) {
    return isPrivateOrInternalIp(host);
  }
  return false;
}

export function normalizeAndValidateUrl(rawUrl: string): {
  valid: boolean;
  normalizedUrl?: string;
  error?: string;
  errorType?: string;
  suggestion?: string;
} {
  if (!rawUrl || typeof rawUrl !== "string" || !rawUrl.trim()) {
    return {
      valid: false,
      error: "Please enter an article URL.",
      errorType: "invalid_url",
      suggestion: "Paste a complete link such as https://example.com/story-title"
    };
  }

  let trimmed = rawUrl.trim();

  // If user entered without protocol (e.g. medium.com/@user/story or substack.com/...)
  if (!/^https?:\/\//i.test(trimmed)) {
    if (trimmed.includes(".") && !trimmed.includes(" ") && !trimmed.startsWith("/")) {
      trimmed = "https://" + trimmed;
    } else {
      return {
        valid: false,
        error: "Invalid URL structure.",
        errorType: "invalid_url",
        suggestion: "Ensure the web address begins with http:// or https:// and contains a valid domain name."
      };
    }
  }

  try {
    const parsed = new URL(trimmed);

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return {
        valid: false,
        error: "Unsupported protocol.",
        errorType: "invalid_url",
        suggestion: "Only http:// and https:// URLs are supported."
      };
    }

    if (parsed.username || parsed.password) {
      return {
        valid: false,
        error: "URLs with embedded credentials are not supported.",
        errorType: "invalid_url",
        suggestion: "Remove any username or password from the URL and try again."
      };
    }

    const hostname = parsed.hostname.toLowerCase();

    if (isPrivateOrInternalHost(hostname)) {
      return {
        valid: false,
        error: "Local and private network addresses cannot be extracted.",
        errorType: "invalid_url",
        suggestion: "Please provide a publicly accessible internet URL."
      };
    }

    if (!hostname.includes(".")) {
      return {
        valid: false,
        error: "Incomplete web address.",
        errorType: "invalid_url",
        suggestion: "The domain name must include a valid top-level domain (e.g., .com, .org, .io)."
      };
    }

    return { valid: true, normalizedUrl: parsed.href };
  } catch {
    return {
      valid: false,
      error: "Malformed URL.",
      errorType: "invalid_url",
      suggestion: "Check the address for typos or special characters that may break the URL format."
    };
  }
}

export async function assertPublicHttpUrl(
  rawUrl: string,
  lookupFn: LookupAddressFn = defaultLookupAddresses
): Promise<{
  valid: boolean;
  normalizedUrl?: string;
  resolvedIp?: string;
  error?: string;
  errorType?: string;
  suggestion?: string;
}> {
  const syntaxCheck = normalizeAndValidateUrl(rawUrl);
  if (!syntaxCheck.valid || !syntaxCheck.normalizedUrl) {
    return syntaxCheck;
  }

  let resolvedIp: string | undefined;
  try {
    const parsed = new URL(syntaxCheck.normalizedUrl);
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");

    if (!net.isIP(host)) {
      try {
        const records = await lookupFn(host);
        if (!records || records.length === 0) {
          return {
            valid: false,
            error: "Domain name could not be resolved.",
            errorType: "network_error",
            suggestion: "Check the domain spelling or ensure the website is publicly reachable."
          };
        }
        if (records.some((r) => isPrivateOrInternalIp(r.address))) {
          return {
            valid: false,
            error: "Local and private network addresses cannot be extracted.",
            errorType: "invalid_url",
            suggestion: "Please provide a publicly accessible internet URL."
          };
        }
        resolvedIp = records[0].address;
      } catch {
        return {
          valid: false,
          error: "Domain name could not be resolved.",
          errorType: "network_error",
          suggestion: "Check the domain spelling or verify the website is reachable from this network."
        };
      }
    } else {
      resolvedIp = host;
    }
  } catch {
    return {
      valid: false,
      error: "Malformed URL.",
      errorType: "invalid_url",
      suggestion: "Check the address for typos or special characters."
    };
  }

  return { ...syntaxCheck, resolvedIp };
}

export async function fetchWithSafeRedirects(
  initialUrl: string,
  config: Record<string, any>,
  httpGet: HttpGetFn,
  lookupFn: LookupAddressFn = defaultLookupAddresses,
  maxRedirects = 5
): Promise<HttpResponseLike> {
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (config.signal?.aborted) {
      const abortErr: any = new Error("Request budget exceeded");
      abortErr.code = "ERR_CANCELED";
      throw abortErr;
    }

    const check = await assertPublicHttpUrl(currentUrl, lookupFn);
    if (!check.valid || !check.normalizedUrl) {
      const blockedErr: any = new Error(check.error || "Unsafe URL or redirect target");
      blockedErr.code = "ERR_SSRF_BLOCKED";
      blockedErr.response = { status: 403, data: blockedErr.message };
      throw blockedErr;
    }

    const res = await httpGet(check.normalizedUrl, {
      ...config,
      ...(check.resolvedIp ? { resolvedIp: check.resolvedIp } : {}),
      maxRedirects: 0,
      validateStatus: (status: number) => status >= 200 && status < 400
    });

    const location = res.headers?.location || res.headers?.Location;
    if (res.status >= 300 && res.status < 400 && typeof location === "string" && location.trim()) {
      if (typeof res.data?.destroy === "function") {
        res.data.destroy();
      }
      if (hop === maxRedirects) {
        const loopErr: any = new Error("Maximum redirects exceeded");
        loopErr.response = { status: 502, data: loopErr.message };
        throw loopErr;
      }
      currentUrl = new URL(location.trim(), check.normalizedUrl).href;
      continue;
    }

    return res;
  }

  throw new Error("Exceeded maximum redirects");
}

function buildTooLargeHtmlError(maxBytes: number): HttpErrorPayload {
  return {
    status: 413,
    body: {
      error: "Article Too Large",
      errorType: "parse_error",
      message: `The remote page exceeds the ${(maxBytes / (1024 * 1024)).toFixed(0)} MB maximum size limit.`,
      suggestion: "Please enter a link to a standard web article rather than a large file download."
    }
  };
}

/**
 * Validates HTTP Content-Type and Content-Length immediately on header arrival before reading
 * a streaming HTML body, destroying non-HTML or oversized streams prior to buffering.
 */
export async function readHtmlResponseWithGuard(
  response: HttpResponseLike,
  maxBytes = MAX_ARTICLE_BYTES,
  signal?: AbortSignal
): Promise<{ ok: true; html: string } | { ok: false; error: HttpErrorPayload }> {
  const destroyBody = () => {
    if (typeof response.data?.destroy === "function") {
      response.data.destroy();
    }
  };

  const rawContentType =
    response.headers?.["content-type"] ?? response.headers?.["Content-Type"];
  const contentType =
    typeof rawContentType === "string" ? rawContentType : String(rawContentType || "");
  const mime = contentType.split(";")[0].trim().toLowerCase();

  if (mime && !mime.includes("text/html") && !mime.includes("application/xhtml+xml")) {
    destroyBody();
    return {
      ok: false,
      error: {
        status: 415,
        body: {
          error: "Unsupported Content Type",
          errorType: "parse_error",
          message: `The URL points to non-HTML content (${mime}).`,
          suggestion:
            "Please enter a link to a readable text web page rather than a media file or raw API endpoint."
        }
      }
    };
  }

  const rawLength = Number(
    response.headers?.["content-length"] ?? response.headers?.["Content-Length"]
  );
  if (Number.isFinite(rawLength) && rawLength > maxBytes) {
    destroyBody();
    return { ok: false, error: buildTooLargeHtmlError(maxBytes) };
  }

  const body = response.data;
  if (typeof body === "string") {
    if (Buffer.byteLength(body, "utf8") > maxBytes) {
      return { ok: false, error: buildTooLargeHtmlError(maxBytes) };
    }
    return { ok: true, html: body };
  }

  if (Buffer.isBuffer(body) || body instanceof Uint8Array) {
    if (body.byteLength > maxBytes) {
      return { ok: false, error: buildTooLargeHtmlError(maxBytes) };
    }
    return { ok: true, html: Buffer.from(body).toString("utf8") };
  }

  if (body && typeof body.on === "function") {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      let settled = false;

      const cleanup = () => {
        if (typeof body.off === "function") {
          body.off("data", onData);
          body.off("end", onEnd);
        }
        if (signal) {
          signal.removeEventListener("abort", onAbort);
        }
      };

      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        destroyBody();
        const abortErr: any = new Error("Request budget exceeded");
        abortErr.code = "ERR_CANCELED";
        reject(abortErr);
      };

      const onData = (chunk: Buffer | Uint8Array | string) => {
        if (settled) return;
        const buf =
          typeof chunk === "string"
            ? Buffer.from(chunk, "utf8")
            : Buffer.isBuffer(chunk)
              ? chunk
              : Buffer.from(chunk);
        totalBytes += buf.length;
        if (totalBytes > maxBytes) {
          settled = true;
          cleanup();
          destroyBody();
          resolve({ ok: false, error: buildTooLargeHtmlError(maxBytes) });
          return;
        }
        chunks.push(buf);
      };

      const onEnd = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve({ ok: true, html: Buffer.concat(chunks).toString("utf8") });
      };

      const onError = (err: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
      }

      body.on("data", onData);
      body.on("end", onEnd);
      body.on("error", onError);
    });
  }

  const fallbackText = String(body ?? "");
  if (Buffer.byteLength(fallbackText, "utf8") > maxBytes) {
    return { ok: false, error: buildTooLargeHtmlError(maxBytes) };
  }
  return { ok: true, html: fallbackText };
}

// Helper to extract best candidate from srcset
export function parseBestFromSrcset(srcset?: string, baseUrl?: string): string {
  if (!srcset || typeof srcset !== "string") return "";
  const parts = srcset.split(",").map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) return "";
  const lastCandidate = parts[parts.length - 1];
  const urlPart = lastCandidate.split(/\s+/)[0];
  if (!urlPart) return "";
  return normalizeImageUrl(urlPart, baseUrl || "");
}

// Convert relative URLs and fix CDN hotlinking / relative redirect issues
export function normalizeImageUrl(rawSrc: string, baseUrl: string): string {
  if (!rawSrc || typeof rawSrc !== "string") return "";
  let src = rawSrc.replace(/&amp;/g, "&").trim();
  if (!src) return "";
  if (src.startsWith("data:image/svg") && (src.includes("placeholder") || src.includes("spinner") || src.includes("loading"))) {
    return "";
  }
  if (src.startsWith("data:image/") && src.length < 150) return "";

  if (src.startsWith("//")) {
    src = "https:" + src;
  }

  if (!src.startsWith("http://") && !src.startsWith("https://")) {
    try {
      src = new URL(src, baseUrl).href;
    } catch {
      return "";
    }
  }

  const mediumCdnMatch = src.match(/cdn-images-1\.medium\.com\/(?:max\/\d+|fit\/[^\/]+|\w+)\/([0-9]\*[a-zA-Z0-9_\-\.]+)/i);
  if (mediumCdnMatch) {
    return `https://miro.medium.com/v2/resize:fit:1200/${mediumCdnMatch[1]}`;
  }

  const miroMatch = src.match(/miro\.medium\.com\/(?:max\/\d+)\/([0-9]\*[a-zA-Z0-9_\-\.]+)/i);
  if (miroMatch) {
    return `https://miro.medium.com/v2/resize:fit:1200/${miroMatch[1]}`;
  }

  return src;
}

// Clean and normalize all images and links in content
export function processContentImagesAndLinks(
  $: cheerio.CheerioAPI,
  container: cheerio.Cheerio<any>,
  baseUrl: string,
  heroImageUrl?: string
): void {
  container.find("iframe").remove();
  container.find("img[src*='_/stat'], img[src*='tracking'], img[width='1'], img[height='1'], img[src*='beacon'], img[src*='pixel']").remove();
  container.find("picture source").remove();

  const heroKey = heroImageUrl ? heroImageUrl.split("/").pop()?.split("?")[0] || "" : "";
  const hasDistinctHeroKey = heroKey.length >= 12;

  container.find("img").each((idx, el) => {
    const $img = $(el);
    let rawSrc =
      $img.attr("data-src") ||
      $img.attr("data-original") ||
      $img.attr("data-actualsrc") ||
      $img.attr("data-orig-file") ||
      $img.attr("data-lazy-src") ||
      $img.attr("data-hi-res-src") ||
      $img.attr("data-full-url") ||
      $img.attr("data-src-zoom") ||
      $img.attr("data-url") ||
      $img.attr("src") ||
      "";

    if (!rawSrc || (rawSrc.startsWith("data:") && rawSrc.length < 200)) {
      const bestFromSrcset = parseBestFromSrcset($img.attr("srcset") || $img.attr("data-srcset"), baseUrl);
      if (bestFromSrcset) {
        rawSrc = bestFromSrcset;
      }
    }

    const normalized = normalizeImageUrl(rawSrc, baseUrl);
    if (!normalized) {
      $img.remove();
      return;
    }

    if (
      idx === 0 &&
      heroImageUrl &&
      (normalized === heroImageUrl || (hasDistinctHeroKey && normalized.includes(heroKey)))
    ) {
      const parent = $img.parent();
      const isStandaloneWrapper =
        parent.is("figure") || (parent.is("p") && parent.text().trim().length === 0);
      if (isStandaloneWrapper) {
        parent.remove();
      } else {
        $img.remove();
      }
      return;
    }

    $img.attr("src", normalized);
    $img.attr("data-original-src", normalized);
    $img.attr("referrerpolicy", "no-referrer");
    $img.attr("loading", "lazy");
    $img.removeAttr("srcset");
    $img.removeAttr("sizes");
    $img.removeAttr("crossorigin");
  });

  container.find("a").each((_, el) => {
    const href = $(el).attr("href");
    if (href) {
      try {
        $(el).attr("href", new URL(href, baseUrl).href);
        $(el).attr("target", "_blank");
        $(el).attr("rel", "noopener noreferrer");
      } catch {
        // keep existing href
      }
    }
  });
}

export function cleanTitleString(rawTitle: string): string {
  if (!rawTitle) return "Untitled Article";
  return rawTitle
    .replace(/\s*(\||\u2014|\u2013|-)\s*(Medium|Substack|The Verge|Wired|TechCrunch|Forbes|BBC News|CNN|Reuters|The Guardian|The New York Times|Ars Technica|Dev\.to|Wikipedia).*$/i, "")
    .trim();
}

export function computeWordMetrics(text: string): { wordCount: number; readingTime: number } {
  const words = text.replace(/\s+/g, " ").trim().split(/\s+/).filter(Boolean);
  const wordCount = words.length;
  const readingTime = Math.max(1, Math.ceil(wordCount / 200));
  return { wordCount, readingTime };
}

const STRONG_BLOCKED_PATTERNS: RegExp[] = [
  /you'?ve been blocked by network security/i,
  /your request has been blocked due to a network policy/i,
  /attention required!\s*\|\s*cloudflare/i,
  /challenges\.cloudflare\.com/i,
];

const SHORT_GATE_PATTERNS: RegExp[] = [
  /enable javascript and cookies to continue/i,
  /verify you are human/i,
  /just a moment\.\.\./i,
];

export function isBlockedOrGateContent(text: string): boolean {
  if (!text) return false;
  if (STRONG_BLOCKED_PATTERNS.some((pattern) => pattern.test(text))) {
    return true;
  }
  // Short-document guard prevents false positives on long essays discussing bot checks
  if (text.trim().length < 2500) {
    return SHORT_GATE_PATTERNS.some((pattern) => pattern.test(text));
  }
  return false;
}

export class TtlLruCache<T> {
  private readonly store = new Map<string, { value: T; expiresAt: number }>();

  constructor(
    private readonly maxEntries = 200,
    private readonly ttlMs = 20 * 60 * 1000
  ) {}

  get(key: string, now = Date.now()): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= now) {
      this.store.delete(key);
      return undefined;
    }
    // Refresh LRU recency
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T, now = Date.now()): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, { value, expiresAt: now + this.ttlMs });
  }

  has(key: string, now = Date.now()): boolean {
    return this.get(key, now) !== undefined;
  }
}

export class SlidingWindowRateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly maxRequests: number,
    private readonly windowMs = 60_000,
    private readonly maxTrackedKeys = 2000
  ) {}

  check(key: string, now = Date.now()): { allowed: boolean; retryAfterSec: number } {
    const cutoff = now - this.windowMs;
    const prev = this.hits.get(key) || [];
    const recent = prev.filter((ts) => ts > cutoff);

    if (recent.length >= this.maxRequests) {
      // Refresh MRU position so active rate-limited keys cannot be evicted by burst traffic
      this.hits.delete(key);
      this.hits.set(key, recent);
      const oldest = recent[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      return { allowed: false, retryAfterSec };
    }

    recent.push(now);
    if (this.hits.has(key)) {
      this.hits.delete(key);
    } else if (this.hits.size >= this.maxTrackedKeys) {
      const oldestKey = this.hits.keys().next().value;
      if (oldestKey !== undefined) this.hits.delete(oldestKey);
    }
    this.hits.set(key, recent);
    return { allowed: true, retryAfterSec: 0 };
  }
}

export function classifyAxiosError(err: any, provider: string): ProviderFailure {
  const status: number | undefined = err?.response?.status;
  const code: string | undefined = err?.code;
  const message: string = err?.message || "Request failed";

  if (status === 401 || status === 403 || status === 451) {
    return { kind: "blocked", provider, status, message };
  }
  if (status === 404 || status === 410) {
    return { kind: "not_found", provider, status, message };
  }
  if (status === 429) {
    return { kind: "rate_limited", provider, status, message };
  }
  if (status && status >= 500) {
    return { kind: "provider_unavailable", provider, status, message };
  }
  if (code === "ECONNABORTED" || code === "ETIMEDOUT" || code === "ERR_CANCELED" || /timeout|abort/i.test(message)) {
    return { kind: "timeout", provider, message };
  }
  if (
    code === "ENOTFOUND" ||
    code === "ECONNREFUSED" ||
    code === "EAI_AGAIN" ||
    code === "ECONNRESET"
  ) {
    return { kind: "network_error", provider, message };
  }

  return { kind: "network_error", provider, status, message };
}

export function selectPrimaryFailure(failures: ProviderFailure[]): ProviderFailure {
  if (failures.length === 0) {
    return {
      kind: "provider_unavailable",
      provider: "pipeline",
      message: "All extraction providers failed."
    };
  }

  // Prefer explicit origin signals (direct fetch or platform adapter) over fallback-only misses
  const originFailure = failures.find(
    (f) => f.provider !== "jina" && f.provider !== "archive"
  );

  // If the origin itself gave an unambiguous terminal response, honor it
  if (originFailure) {
    if (originFailure.kind === "not_found") return originFailure;
    if (originFailure.kind === "rate_limited") return originFailure;
    if (originFailure.kind === "blocked") return originFailure;
    if (originFailure.kind === "timeout") {
      // Do not misclassify an origin timeout as a publisher block
      return originFailure;
    }
    if (originFailure.kind === "network_error") return originFailure;
  }

  const priority: InternalErrorKind[] = [
    "blocked",
    "rate_limited",
    "not_found",
    "timeout",
    "provider_unavailable",
    "network_error",
    "parse_error"
  ];

  for (const kind of priority) {
    const match = failures.find((f) => f.kind === kind);
    if (match) return match;
  }

  return failures[0];
}

export function mapFailureToHttpError(
  failure: ProviderFailure,
  targetUrl: string,
  hostname: string,
  allFailures: ProviderFailure[] = []
): HttpErrorPayload {
  const jinaAlsoBlocked = allFailures.some(
    (f) => f.provider === "jina" && f.kind === "blocked"
  );

  switch (failure.kind) {
    case "blocked":
      return {
        status: 403,
        body: {
          error: "Access Restricted by Publisher",
          errorType: "blocked",
          message: `The website at "${hostname}" denied automated access (HTTP ${failure.status || 403}). It is protected by anti-bot verification, network security, or a subscriber paywall.`,
          suggestion: "This publication requires user credentials or restricts reader bots. You can view the story directly in your web browser."
        }
      };

    case "rate_limited":
      return {
        status: 429,
        body: {
          error: "Rate Limit Exceeded",
          errorType: "blocked",
          message: `The website at "${hostname}" is temporarily throttling requests (HTTP 429).`,
          suggestion: "Too many requests were made to this domain. Please wait a few moments before trying again."
        }
      };

    case "not_found":
      return {
        status: 404,
        body: {
          error: "Article Not Found (404)",
          errorType: "not_found",
          message: `The page at "${targetUrl}" was not found on the host server.`,
          suggestion: "The article may have been unpublished, removed, or the link has a typo."
        }
      };

    case "timeout":
      return {
        status: 504,
        body: {
          error: "Connection Timed Out",
          errorType: "timeout",
          message: jinaAlsoBlocked
            ? `Direct connection to "${hostname}" timed out, and fallback proxy access was restricted by the publisher.`
            : `The server at "${hostname}" took too long to respond (timed out).`,
          suggestion: jinaAlsoBlocked
            ? "Your network may be blocking direct access to this site while the site also restricts fallback proxies. Try opening the link directly in your browser."
            : "The site may be under heavy load, unreachable from this network, or unresponsive. Try again shortly."
        }
      };

    case "provider_unavailable":
      return {
        status: 503,
        body: {
          error: "Upstream Service Unavailable",
          errorType: "server_error",
          message: `The upstream service at "${hostname}" is temporarily unavailable${failure.status ? ` (HTTP ${failure.status})` : ""}.`,
          suggestion: "The target server or extraction fallback returned a temporary error. Please try again in a few moments."
        }
      };

    case "parse_error":
      return {
        status: 422,
        body: {
          error: "Content Parsing Failed",
          errorType: "parse_error",
          message: "The page was reached, but no readable article text could be extracted.",
          suggestion: "This page may be an interactive Single-Page App requiring client-side login, an empty index page, or media-only content."
        }
      };

    case "network_error":
    default:
      return {
        status: 502,
        body: {
          error: "Unable to Fetch Article",
          errorType: "network_error",
          message: `Unable to establish a reliable connection to "${hostname}".`,
          suggestion: "Please confirm that the link is correct and accessible from your current network."
        }
      };
  }
}
