import express from "express";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "path";
import { createServer as createViteServer } from "vite";
import {
  ExtractedArticle,
  HttpErrorPayload,
  HttpGetFn,
  LookupAddressFn,
  MAX_ARTICLE_BYTES,
  MAX_PROXY_IMAGE_BYTES,
  ProviderFailure,
  SlidingWindowRateLimiter,
  TtlLruCache,
  assertPublicHttpUrl,
  classifyAxiosError,
  defaultHttpGet,
  fetchWithSafeRedirects,
  isBlockedOrGateContent,
  isHostOrSubdomain,
  mapFailureToHttpError,
  normalizeCacheKey,
  readHtmlResponseWithGuard,
  selectPrimaryFailure
} from "./server/extractionUtils.ts";
import {
  tryDevToExtraction,
  tryMediumRssExtraction,
  trySubstackExtraction
} from "./server/adapters.ts";
import {
  runCheerioExtraction,
  runMozillaReadability,
  tryJinaReaderFallback
} from "./server/parsers.ts";

export type { ExtractedArticle };
export {
  trySubstackExtraction,
  tryMediumRssExtraction,
  tryDevToExtraction,
  runMozillaReadability,
  runCheerioExtraction,
  tryJinaReaderFallback
};

function normalizeRateLimitIp(rawIp: string): string {
  const cleaned = rawIp.trim().toLowerCase().replace(/^::ffff:/, "");
  if (net.isIPv4(cleaned)) return cleaned;
  if (net.isIPv6(cleaned)) {
    // Expand :: to group IPv6 clients by /64 subnet
    const halves = cleaned.split("::");
    const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
    const right = halves.length > 1 && halves[1] ? halves[1].split(":").filter(Boolean) : [];
    const fillCount = Math.max(0, 8 - left.length - right.length);
    const full = [...left, ...Array(fillCount).fill("0"), ...right].map((g) => g.padStart(4, "0"));
    return `${full.slice(0, 4).join(":")}::/64`;
  }
  return cleaned || "unknown";
}

export async function extractArticlePipeline(
  rawUrl: string,
  deps?: {
    httpGet?: HttpGetFn;
    lookupFn?: LookupAddressFn;
    cache?: TtlLruCache<ExtractedArticle> | null;
    nonSubstackCache?: TtlLruCache<boolean>;
    budgetMs?: number;
    forceRefresh?: boolean;
    signal?: AbortSignal;
  }
): Promise<
  | { ok: true; article: ExtractedArticle }
  | { ok: false; error: HttpErrorPayload }
> {
  const httpGet = deps?.httpGet ?? defaultHttpGet;
  const lookupFn = deps?.lookupFn;
  const cache = deps?.cache ?? null;
  const nonSubstackCache = deps?.nonSubstackCache;

  const validation = await assertPublicHttpUrl(rawUrl, lookupFn);
  if (!validation.valid || !validation.normalizedUrl) {
    return {
      ok: false,
      error: {
        status: validation.errorType === "network_error" ? 502 : 400,
        body: {
          error: validation.error || "Invalid URL",
          errorType: (validation.errorType as any) || "invalid_url",
          message: validation.error || "Invalid URL",
          suggestion: validation.suggestion || "Please enter a valid http:// or https:// URL."
        }
      }
    };
  }

  const targetUrl = validation.normalizedUrl;
  const cacheKey = normalizeCacheKey(targetUrl);
  if (cache && !deps?.forceRefresh) {
    const cachedArticle = cache.get(cacheKey);
    if (cachedArticle) {
      console.log(`[Reader] Cache hit for ${cacheKey}`);
      return { ok: true, article: cachedArticle };
    }
  }

  const parsedTarget = new URL(targetUrl);
  const hostname = parsedTarget.hostname.toLowerCase();
  const failures: ProviderFailure[] = [];

  const returnSuccess = (article: ExtractedArticle): { ok: true; article: ExtractedArticle } => {
    cache?.set(cacheKey, article);
    return { ok: true, article };
  };

  const budgetMs = deps?.budgetMs ?? 18_000;
  const budgetController = new AbortController();
  const budgetTimer = setTimeout(() => {
    budgetController.abort(new Error(`Extraction exceeded ${budgetMs}ms budget`));
  }, budgetMs);
  const externalSignal = deps?.signal;
  const onExternalAbort = () => {
    budgetController.abort(externalSignal?.reason ?? new Error("Client disconnected"));
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      onExternalAbort();
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  console.log(`[Reader] Processing article: ${targetUrl}`);

  try {
    // STAGE A: Native Platform Adapters
    const isSubstackDomain = isHostOrSubdomain(hostname, "substack.com");
    if (isSubstackDomain || parsedTarget.pathname.startsWith("/p/")) {
      const substack = await trySubstackExtraction(
        targetUrl,
        httpGet,
        budgetController.signal,
        nonSubstackCache,
        lookupFn
      );
      if (substack.article) return returnSuccess(substack.article);
      if (substack.failure && isSubstackDomain) {
        failures.push(substack.failure);
      }
    }

    if (isHostOrSubdomain(hostname, "dev.to") && !budgetController.signal.aborted) {
      const devTo = await tryDevToExtraction(targetUrl, httpGet, budgetController.signal, lookupFn);
      if (devTo.article) return returnSuccess(devTo.article);
      if (devTo.failure) failures.push(devTo.failure);
    }

    const isMediumDomain =
      isHostOrSubdomain(hostname, "medium.com") ||
      hostname.endsWith(".pub") ||
      isHostOrSubdomain(hostname, "towardsdatascience.com") ||
      isHostOrSubdomain(hostname, "betterprogramming.pub");
    if (isMediumDomain && !budgetController.signal.aborted) {
      const mediumRss = await tryMediumRssExtraction(targetUrl, httpGet, budgetController.signal, lookupFn);
      if (mediumRss.article) return returnSuccess(mediumRss.article);
      if (mediumRss.failure) failures.push(mediumRss.failure);
    }

    // STAGE B: Universal Direct Fetch & Parse (streaming header/size guard)
    let htmlData = "";
    let jinaAttempted = false;
    let streamGuardError: HttpErrorPayload | null = null;

    if (!budgetController.signal.aborted) {
      try {
        const response = await fetchWithSafeRedirects(
          targetUrl,
          {
            headers: {
              "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
              "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
              "Accept-Language": "en-US,en;q=0.9",
              "Referer": "https://t.co/",
              "Sec-Ch-Ua": '"Chromium";v="126", "Not.A/Brand";v="24", "Google Chrome";v="126"',
              "Sec-Ch-Ua-Mobile": "?0",
              "Sec-Ch-Ua-Platform": '"Windows"',
              "Sec-Fetch-Dest": "document",
              "Sec-Fetch-Mode": "navigate",
              "Sec-Fetch-Site": "cross-site",
              "Upgrade-Insecure-Requests": "1"
            },
            timeout: 9000,
            maxContentLength: MAX_ARTICLE_BYTES,
            maxBodyLength: MAX_ARTICLE_BYTES,
            signal: budgetController.signal,
            responseType: "stream"
          },
          httpGet,
          lookupFn
        );

        const guardResult = await readHtmlResponseWithGuard(
          response,
          MAX_ARTICLE_BYTES,
          budgetController.signal
        );

        if (!("html" in guardResult)) {
          streamGuardError = guardResult.error;
        } else {
          htmlData = guardResult.html;
          const isCloudflareChallenge =
            htmlData.includes("challenges.cloudflare.com") ||
            htmlData.includes("Attention Required! | Cloudflare") ||
            (htmlData.includes("Just a moment...") && htmlData.includes("Cloudflare"));

          if (isCloudflareChallenge || isBlockedOrGateContent(htmlData)) {
            htmlData = "";
            failures.push({
              kind: "blocked",
              provider: "direct",
              status: 403,
              message: "Direct fetch hit anti-bot or network-security challenge."
            });
          }
        }
      } catch (directError: any) {
        const failure = classifyAxiosError(directError, "direct");
        failures.push(failure);
        console.warn(
          `[Reader] Direct fetch failed for ${targetUrl} (${failure.status || failure.message}). Attempting bypass fallbacks...`
        );
      }
    }

    if (streamGuardError) {
      return { ok: false, error: streamGuardError };
    }

    // If direct fetch failed or was skipped, race Stage C (Jina) and Stage D (Internet Archive + parse) in parallel
    if (!htmlData && !budgetController.signal.aborted) {
      jinaAttempted = true;
      const raceController = new AbortController();
      const onBudgetAbort = () => raceController.abort(budgetController.signal.reason);
      budgetController.signal.addEventListener("abort", onBudgetAbort, { once: true });

      const jinaPromise = tryJinaReaderFallback(targetUrl, httpGet, raceController.signal, lookupFn);
      const archivePromise = (async (): Promise<{
        article: ExtractedArticle | null;
        failures: ProviderFailure[];
      }> => {
        const archiveFailures: ProviderFailure[] = [];
        try {
          const archiveUrl = `https://web.archive.org/web/2/${targetUrl}`;
          const archiveResponse = await fetchWithSafeRedirects(
            archiveUrl,
            {
              timeout: 10000,
              maxContentLength: MAX_ARTICLE_BYTES,
              maxBodyLength: MAX_ARTICLE_BYTES,
              signal: raceController.signal,
              headers: {
                "User-Agent": "Mozilla/5.0 (compatible; ReadInPeace/2.0)"
              }
            },
            httpGet,
            lookupFn
          );

          const archiveBody =
            typeof archiveResponse.data === "string"
              ? archiveResponse.data
              : String(archiveResponse.data || "");

          if (isBlockedOrGateContent(archiveBody)) {
            archiveFailures.push({
              kind: "blocked",
              provider: "archive",
              status: 403,
              message: "Internet Archive snapshot contained an upstream block page."
            });
            return { article: null, failures: archiveFailures };
          }

          if (archiveBody.length <= 500) {
            archiveFailures.push({
              kind: "not_found",
              provider: "archive",
              status: 404,
              message: "Internet Archive returned an empty snapshot."
            });
            return { article: null, failures: archiveFailures };
          }

          console.log(`[Reader] Successfully recovered article via Web Archive mirror!`);
          const readabilityOutcome = runMozillaReadability(archiveBody, targetUrl);
          if (readabilityOutcome.article) {
            return { article: readabilityOutcome.article, failures: archiveFailures };
          }
          if (readabilityOutcome.blocked) {
            archiveFailures.push({
              kind: "blocked",
              provider: "readability",
              status: 403,
              message: "Extracted page matched a security gate."
            });
          }

          const cheerioOutcome = runCheerioExtraction(archiveBody, targetUrl);
          if (cheerioOutcome.article) {
            return { article: cheerioOutcome.article, failures: archiveFailures };
          }
          if (cheerioOutcome.blocked) {
            archiveFailures.push({
              kind: "blocked",
              provider: "cheerio",
              status: 403,
              message: "Extracted page matched a security gate."
            });
          }

          if (archiveFailures.length === 0) {
            archiveFailures.push({
              kind: "parse_error",
              provider: "parser",
              message: "The archived page was reached, but no readable article text could be extracted."
            });
          }
          return { article: null, failures: archiveFailures };
        } catch (archiveError: any) {
          const archiveFailure = classifyAxiosError(archiveError, "archive");
          archiveFailures.push(archiveFailure);
          console.error(`[Reader] All fallbacks failed for ${targetUrl}:`, archiveError.message);
          return { article: null, failures: archiveFailures };
        }
      })();

      try {
        const firstRecoveredArticle = await new Promise<ExtractedArticle | null>((resolve) => {
          let settled = 0;
          let resolved = false;
          const onCandidate = (article: ExtractedArticle | null) => {
            settled += 1;
            if (!resolved && article) {
              resolved = true;
              resolve(article);
            } else if (!resolved && settled === 2) {
              resolve(null);
            }
          };

          jinaPromise.then((res) => onCandidate(res.article), () => onCandidate(null));
          archivePromise.then((res) => onCandidate(res.article), () => onCandidate(null));
        });

        if (firstRecoveredArticle) {
          raceController.abort();
          return returnSuccess(firstRecoveredArticle);
        }

        const [jinaResult, archiveResult] = await Promise.all([jinaPromise, archivePromise]);
        if (jinaResult.failure) {
          failures.push(jinaResult.failure);
        }
        if (archiveResult.failures.length > 0) {
          failures.push(...archiveResult.failures);
        }
      } finally {
        budgetController.signal.removeEventListener("abort", onBudgetAbort);
      }
    }

    // STAGE E & F: Extract content with Mozilla Readability then Cheerio Semantic Fallback
    if (htmlData) {
      const readabilityOutcome = runMozillaReadability(htmlData, targetUrl);
      if (readabilityOutcome.article) {
        return returnSuccess(readabilityOutcome.article);
      }
      if (readabilityOutcome.blocked) {
        failures.push({
          kind: "blocked",
          provider: "readability",
          status: 403,
          message: "Extracted page matched a security gate."
        });
      }

      const cheerioOutcome = runCheerioExtraction(htmlData, targetUrl);
      if (cheerioOutcome.article) {
        return returnSuccess(cheerioOutcome.article);
      }
      if (cheerioOutcome.blocked) {
        failures.push({
          kind: "blocked",
          provider: "cheerio",
          status: 403,
          message: "Extracted page matched a security gate."
        });
      }

      // STAGE G: Single-run Jina fallback if static HTML yielded insufficient text (e.g. client-rendered JS SPA)
      if (!jinaAttempted && !readabilityOutcome.blocked && !cheerioOutcome.blocked && !budgetController.signal.aborted) {
        console.log(`[Reader] Static HTML yielded insufficient text; attempting Jina Reader for dynamic/SPA page...`);
        jinaAttempted = true;
        const jinaFinal = await tryJinaReaderFallback(targetUrl, httpGet, budgetController.signal, lookupFn);
        if (jinaFinal.article) {
          return returnSuccess(jinaFinal.article);
        }
        if (jinaFinal.failure) {
          failures.push(jinaFinal.failure);
        }
      }

      if (failures.length === 0) {
        failures.push({
          kind: "parse_error",
          provider: "parser",
          message: "The page was reached, but no readable article text could be extracted."
        });
      }
    }

    if (budgetController.signal.aborted && failures.length === 0) {
      failures.push({
        kind: "timeout",
        provider: "direct",
        status: 504,
        message: "Article extraction exceeded the request latency budget."
      });
    }

    const primaryFailure = selectPrimaryFailure(failures);
    return {
      ok: false,
      error: mapFailureToHttpError(primaryFailure, targetUrl, hostname, failures)
    };
  } finally {
    clearTimeout(budgetTimer);
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}

export async function fetchSafeProxyImage(
  rawUrl: unknown,
  deps?: { httpGet?: HttpGetFn; lookupFn?: LookupAddressFn }
): Promise<
  | { ok: true; contentType: string; contentLength?: number; stream: any }
  | { ok: false; status: number; message: string }
> {
  if (!rawUrl || typeof rawUrl !== "string") {
    return { ok: false, status: 400, message: "Invalid image URL" };
  }

  const imageUrl = rawUrl.replace(/&amp;/g, "&").trim();
  const httpGet = deps?.httpGet ?? defaultHttpGet;
  const lookupFn = deps?.lookupFn;

  const check = await assertPublicHttpUrl(imageUrl, lookupFn);
  if (!check.valid || !check.normalizedUrl) {
    return { ok: false, status: 400, message: check.error || "Invalid or private image URL" };
  }

  const parsedUrl = new URL(check.normalizedUrl);
  const baseHeaders = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8"
  };

  let response;
  try {
    response = await fetchWithSafeRedirects(
      check.normalizedUrl,
      {
        responseType: "stream",
        timeout: 12000,
        maxContentLength: MAX_PROXY_IMAGE_BYTES,
        headers: baseHeaders
      },
      httpGet,
      lookupFn
    );
  } catch (firstErr: any) {
    if (firstErr?.code === "ERR_SSRF_BLOCKED") {
      return { ok: false, status: 403, message: "Blocked unsafe image redirect target" };
    }
    const firstStatus = firstErr?.response?.status;
    if (firstStatus !== 401 && firstStatus !== 403) {
      return { ok: false, status: 502, message: "Could not retrieve image" };
    }
    try {
      response = await fetchWithSafeRedirects(
        check.normalizedUrl,
        {
          responseType: "stream",
          timeout: 12000,
          maxContentLength: MAX_PROXY_IMAGE_BYTES,
          headers: {
            ...baseHeaders,
            "Referer": `${parsedUrl.origin}/`
          }
        },
        httpGet,
        lookupFn
      );
    } catch (retryErr: any) {
      if (retryErr?.code === "ERR_SSRF_BLOCKED") {
        return { ok: false, status: 403, message: "Blocked unsafe image redirect target" };
      }
      return { ok: false, status: 502, message: "Could not retrieve image" };
    }
  }

  const rawContentType = String(response.headers?.["content-type"] || "");
  const mimeType = rawContentType.split(";")[0].trim().toLowerCase();
  if (!mimeType.startsWith("image/")) {
    if (typeof response.data?.destroy === "function") {
      response.data.destroy();
    }
    return { ok: false, status: 415, message: "Remote resource is not an image" };
  }

  const rawLength = Number(response.headers?.["content-length"]);
  if (Number.isFinite(rawLength) && rawLength > MAX_PROXY_IMAGE_BYTES) {
    if (typeof response.data?.destroy === "function") {
      response.data.destroy();
    }
    return { ok: false, status: 413, message: "Image exceeds maximum allowed size" };
  }

  return {
    ok: true,
    contentType: rawContentType,
    contentLength: Number.isFinite(rawLength) ? rawLength : undefined,
    stream: response.data
  };
}

export function computeInlineScriptHashes(html: string): string[] {
  const hashes: string[] = [];
  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = scriptRe.exec(html)) !== null) {
    const attrs = match[1] || "";
    const body = match[2] || "";
    if (!/\bsrc\s*=/i.test(attrs) && body.trim().length > 0) {
      const digest = crypto.createHash("sha256").update(body, "utf8").digest("base64");
      hashes.push(`'sha256-${digest}'`);
    }
  }
  return hashes;
}

export function buildDocumentCsp(inlineScriptHashes: string[] = []): string {
  const scriptSrc = ["'self'", ...inlineScriptHashes].join(" ");
  return [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' https: http: data: blob:",
    "connect-src 'self'",
    "manifest-src 'self'",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'"
  ].join("; ");
}

export function createApp(deps?: {
  httpGet?: HttpGetFn;
  lookupFn?: LookupAddressFn;
  articleCache?: TtlLruCache<ExtractedArticle>;
  nonSubstackCache?: TtlLruCache<boolean>;
  articleRateLimiter?: SlidingWindowRateLimiter;
  imageRateLimiter?: SlidingWindowRateLimiter;
  budgetMs?: number;
  trustProxy?: boolean | number | string;
  staticDir?: string;
}) {
  const app = express();
  app.disable("x-powered-by");
  const trustProxy =
    deps?.trustProxy ??
    (process.env.TRUST_PROXY === "1" ? 1 : process.env.TRUST_PROXY === "true");
  if (trustProxy) {
    app.set("trust proxy", trustProxy);
  }
  app.use((_, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    next();
  });
  app.use(express.json());

  const articleCache = deps?.articleCache ?? new TtlLruCache<ExtractedArticle>(200, 20 * 60 * 1000);
  const nonSubstackCache = deps?.nonSubstackCache ?? new TtlLruCache<boolean>(200, 60 * 60 * 1000);
  const articleRateLimiter = deps?.articleRateLimiter ?? new SlidingWindowRateLimiter(20, 60_000);
  const imageRateLimiter = deps?.imageRateLimiter ?? new SlidingWindowRateLimiter(60, 60_000);

  const getClientIp = (req: express.Request): string =>
    normalizeRateLimitIp(req.ip || req.socket?.remoteAddress || "unknown");

  // Readiness / liveness probe for containers and reverse proxies
  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });

  // Image Proxy Route: streams validated public image URLs with MIME & size enforcement
  app.get("/api/proxy-image", async (req, res) => {
    const rate = imageRateLimiter.check(getClientIp(req));
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfterSec));
      return res.status(429).send("Too many image proxy requests. Please slow down.");
    }

    try {
      const result = await fetchSafeProxyImage(req.query.url, deps);
      if (!("stream" in result)) {
        return res.status(result.status).send(result.message);
      }

      res.setHeader("Content-Type", result.contentType);
      res.setHeader("Cache-Control", "public, max-age=86400, s-maxage=86400");
      res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Security-Policy", "default-src 'none'");

      let streamedBytes = 0;
      const stream = result.stream;
      if (stream && typeof stream.on === "function") {
        res.on("close", () => {
          if (!res.writableEnded && typeof stream.destroy === "function") {
            stream.destroy();
          }
        });
        stream.on("data", (chunk: Buffer | Uint8Array) => {
          streamedBytes += chunk.length;
          if (streamedBytes > MAX_PROXY_IMAGE_BYTES) {
            if (typeof stream.destroy === "function") stream.destroy();
            res.destroy();
          }
        });
        stream.on("error", () => {
          if (!res.headersSent) {
            res.status(502).send("Could not stream image");
          } else {
            res.destroy();
          }
        });
        stream.pipe(res);
      } else {
        res.send(stream);
      }
    } catch (err: any) {
      console.warn(`[Reader] Failed to proxy image (${req.query.url}): ${err.message}`);
      if (!res.headersSent) {
        res.status(502).send("Could not retrieve image");
      }
    }
  });

  // Universal Article Fetch Route
  app.post("/api/fetch-article", async (req, res) => {
    const rate = articleRateLimiter.check(getClientIp(req));
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfterSec));
      return res.status(429).json({
        error: "Rate Limit Exceeded",
        errorType: "rate_limited",
        message: "Too many article extraction requests from this IP.",
        suggestion: `Please wait ${rate.retryAfterSec}s before trying again.`
      });
    }

    const clientAbortController = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) {
        clientAbortController.abort(new Error("Client disconnected"));
      }
    });

    const result = await extractArticlePipeline(req.body?.url, {
      httpGet: deps?.httpGet,
      lookupFn: deps?.lookupFn,
      cache: articleCache,
      nonSubstackCache,
      budgetMs: deps?.budgetMs,
      forceRefresh: Boolean(req.body?.forceRefresh),
      signal: clientAbortController.signal
    });
    if (res.writableEnded) return;
    if ("article" in result) {
      return res.json(result.article);
    }
    return res.status(result.error.status).json(result.error.body);
  });

  if (deps?.staticDir) {
    const distPath = deps.staticDir;
    const indexHtmlPath = path.join(distPath, "index.html");
    let scriptHashes: string[] = [];
    try {
      if (fs.existsSync(indexHtmlPath)) {
        scriptHashes = computeInlineScriptHashes(fs.readFileSync(indexHtmlPath, "utf8"));
      }
    } catch {
      scriptHashes = [];
    }
    const documentCsp = buildDocumentCsp(scriptHashes);

    app.use(
      express.static(distPath, {
        setHeaders: (res, filePath) => {
          if (filePath.toLowerCase().endsWith(".html")) {
            res.setHeader("Content-Security-Policy", documentCsp);
          }
        }
      })
    );
    app.get("*", (req, res) => {
      if (req.path.startsWith("/api/")) {
        return res.status(404).json({ error: "Not Found" });
      }
      res.setHeader("Content-Security-Policy", documentCsp);
      return res.sendFile(indexHtmlPath);
    });
  }

  return app;
}

async function startServer() {
  if (process.argv.includes("--prod")) {
    process.env.NODE_ENV = "production";
  }
  const isProd = process.env.NODE_ENV === "production";
  const distPath = path.join(process.cwd(), "dist");
  const app = createApp(isProd ? { staticDir: distPath } : undefined);
  const PORT = 3000;

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

const isDirectRun =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  Boolean(process.argv[1]) &&
  /server\.(ts|js|cjs|mjs)$/i.test(process.argv[1]);

if (isDirectRun) {
  startServer();
}
