import express from "express";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import path from "path";
import { createServer as createViteServer } from "vite";
import axios from "axios";
import * as cheerio from "cheerio";
import { marked } from "marked";
import { JSDOM } from "jsdom";
import { Readability } from "@mozilla/readability";
import {
  ExtractedArticle,
  HttpErrorPayload,
  HttpGetFn,
  LookupAddressFn,
  ProviderFailure,
  SlidingWindowRateLimiter,
  TtlLruCache,
  assertPublicHttpUrl,
  classifyAxiosError,
  cleanTitleString,
  computeWordMetrics,
  fetchWithSafeRedirects,
  isBlockedOrGateContent,
  mapFailureToHttpError,
  normalizeCacheKey,
  normalizeImageUrl,
  processContentImagesAndLinks,
  selectPrimaryFailure
} from "./server/extractionUtils.ts";

export type { ExtractedArticle };

const defaultHttpGet: HttpGetFn = (url, config = {}) => {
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
const MAX_PROXY_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_ARTICLE_BYTES = 5 * 1024 * 1024; // 5 MB

function isHostOrSubdomain(hostname: string, domain: string): boolean {
  const host = hostname.toLowerCase();
  return host === domain || host.endsWith(`.${domain}`);
}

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

// Platform Adapter 1: Substack Native Post API & Feed Extractor
export async function trySubstackExtraction(
  targetUrl: string,
  httpGet: HttpGetFn = defaultHttpGet,
  signal?: AbortSignal,
  nonSubstackCache?: TtlLruCache<boolean>,
  lookupFn?: LookupAddressFn
): Promise<{ article: ExtractedArticle | null; failure?: ProviderFailure }> {
  let urlObj: URL;
  let isSubstackHost = false;
  let hostKey = "";
  try {
    urlObj = new URL(targetUrl);
    hostKey = urlObj.hostname.toLowerCase();
    isSubstackHost = isHostOrSubdomain(hostKey, "substack.com");
    const isSubstackPath = urlObj.pathname.startsWith("/p/");
    if (!isSubstackHost && !isSubstackPath) return { article: null };

    if (!isSubstackHost && nonSubstackCache?.get(hostKey)) {
      return { article: null };
    }

    const slugMatch = urlObj.pathname.match(/\/p\/([a-zA-Z0-9_\-]+)/);
    if (!slugMatch) return { article: null };

    const slug = slugMatch[1];
    const apiUrl = `https://${urlObj.hostname}/api/v1/posts/${slug}`;

    console.log(`[Reader] Attempting Substack native API: ${apiUrl}`);
    const apiRes = await fetchWithSafeRedirects(
      apiUrl,
      {
        timeout: isSubstackHost ? 8000 : 3000,
        maxContentLength: MAX_ARTICLE_BYTES,
        maxBodyLength: MAX_ARTICLE_BYTES,
        signal,
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
          "Accept": "application/json"
        }
      },
      httpGet,
      lookupFn
    );

    if (apiRes.data && typeof apiRes.data.body_html === "string" && apiRes.data.body_html.length > 0) {
      const data = apiRes.data;
      const title = typeof data.title === "string" && data.title.trim() ? data.title : "Substack Post";
      const rawAuthor = data.publishedBylines?.[0]?.name ?? data.published_bylines?.[0]?.name;
      const author = typeof rawAuthor === "string" ? rawAuthor : "";
      const publishedAt = typeof data.post_date === "string" ? data.post_date : "";
      const rawCoverImg = typeof data.cover_image === "string" ? data.cover_image : "";
      const image = normalizeImageUrl(rawCoverImg, targetUrl);

      const $ = cheerio.load(data.body_html);
      $(".subscribe-widget, .paywall, .teaser, .pencraft-button-component, .post-footer, .comments-section, .share-dialog").remove();

      processContentImagesAndLinks($, $("body").length > 0 ? $("body") : $.root(), targetUrl, image);

      const extractedText = $.text();
      if (isBlockedOrGateContent(extractedText)) {
        return {
          article: null,
          failure: {
            kind: "blocked",
            provider: "substack",
            status: 403,
            message: "Substack API returned a gate page."
          }
        };
      }

      const contentHtml = $("body").html() || data.body_html;
      const { wordCount, readingTime } = computeWordMetrics(extractedText);

      if (wordCount >= 25) {
        console.log(`[Reader] Successfully extracted Substack article via native API! "${title}" (${wordCount} words)`);
        return {
          article: {
            title,
            author,
            image,
            publishedAt,
            contentHtml,
            url: targetUrl,
            wordCount,
            readingTime,
            sourceName: "Substack"
          }
        };
      }
    }
    if (!isSubstackHost && hostKey) {
      nonSubstackCache?.set(hostKey, true);
    }
  } catch (err: any) {
    const failure = classifyAxiosError(err, "substack");
    if (!isSubstackHost && hostKey && (failure.kind === "not_found" || failure.kind === "parse_error")) {
      nonSubstackCache?.set(hostKey, true);
    }
    console.warn(`[Reader] Substack native API check failed:`, err.message);
    return { article: null, failure };
  }

  return { article: null };
}

// Platform Adapter 2: Medium RSS & Feed Extractor
export async function tryMediumRssExtraction(
  targetUrl: string,
  httpGet: HttpGetFn = defaultHttpGet,
  signal?: AbortSignal,
  lookupFn?: LookupAddressFn
): Promise<{ article: ExtractedArticle | null; failure?: ProviderFailure }> {
  let lastFailure: ProviderFailure | undefined;
  let hadSuccessfulFeed = false;

  try {
    const urlObj = new URL(targetUrl);
    const pathname = urlObj.pathname;

    const userMatch = pathname.match(/^\/(@[^\/\?#]+)/);
    const pubMatch = pathname.match(/^\/([^\/@\?#]+)\//);
    const postIdMatch = pathname.match(/-([a-f0-9]{8,16})(?:\?|#|$)/i) || pathname.match(/\/p\/([a-f0-9]{8,16})/i);
    const postId = postIdMatch ? postIdMatch[1] : null;

    const feedUrls: string[] = [];

    if (userMatch) {
      feedUrls.push(`https://medium.com/feed/${userMatch[1]}`);
    } else if (pubMatch && !["tag", "search", "topic", "feed", "m"].includes(pubMatch[1])) {
      feedUrls.push(`https://medium.com/feed/${pubMatch[1]}`);
      feedUrls.push(`https://${urlObj.hostname}/feed`);
    } else if (
      isHostOrSubdomain(urlObj.hostname, "towardsdatascience.com") ||
      isHostOrSubdomain(urlObj.hostname, "betterprogramming.pub")
    ) {
      feedUrls.push(`https://${urlObj.hostname}/feed`);
    }

    for (const feedUrl of feedUrls) {
      try {
        console.log(`[Reader] Attempting Medium RSS feed: ${feedUrl}`);
        const feedRes = await fetchWithSafeRedirects(
          feedUrl,
          {
            timeout: 7000,
            maxContentLength: MAX_ARTICLE_BYTES,
            maxBodyLength: MAX_ARTICLE_BYTES,
            signal,
            headers: {
              "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
              "Accept": "application/rss+xml, application/xml, text/xml, */*"
            }
          },
          httpGet,
          lookupFn
        );

        if (!feedRes.data || typeof feedRes.data !== "string") continue;
        if (isBlockedOrGateContent(feedRes.data)) {
          lastFailure = {
            kind: "blocked",
            provider: "medium-rss",
            status: 403,
            message: "Medium RSS feed returned a gate page."
          };
          continue;
        }
        hadSuccessfulFeed = true;

        const $ = cheerio.load(feedRes.data, { xmlMode: true });
        let matchedItem: any = null;

        $("item").each((_, el) => {
          const link = $(el).find("link").text().trim();
          const guid = $(el).find("guid").text().trim();

          if (postId && (link.includes(postId) || guid.includes(postId))) {
            matchedItem = el;
            return false;
          }
          if (link && ((pathname !== "/" && link.includes(pathname)) || link === targetUrl)) {
            matchedItem = el;
            return false;
          }
        });

        if (matchedItem) {
          const $item = $(matchedItem);
          const title = cleanTitleString($item.find("title").text().trim() || "Medium Story");
          const author = $item.find("dc\\:creator, creator").text().trim() || "";
          const publishedAt = $item.find("pubDate").text().trim() || "";
          const rawContent = $item.find("content\\:encoded").text().trim();

          if (rawContent) {
            const $content = cheerio.load(rawContent);
            const rawHeroImg = $content("img").first().attr("src") || "";
            const image = normalizeImageUrl(rawHeroImg, targetUrl);

            processContentImagesAndLinks($content, $content("body").length > 0 ? $content("body") : $content.root(), targetUrl, image);

            const { wordCount, readingTime } = computeWordMetrics($content.text());

            console.log(`[Reader] Successfully extracted Medium article via RSS feed! "${title}"`);

            return {
              article: {
                title,
                author,
                image,
                publishedAt,
                contentHtml: $content.html() || rawContent,
                url: targetUrl,
                wordCount,
                readingTime,
                sourceName: "Medium"
              }
            };
          }
        }
      } catch (feedErr: any) {
        lastFailure = classifyAxiosError(feedErr, "medium-rss");
        console.warn(`[Reader] Medium feed fetch failed for ${feedUrl}:`, feedErr.message);
      }
    }
  } catch (err: any) {
    lastFailure = classifyAxiosError(err, "medium-rss");
    console.warn(`[Reader] Medium RSS check error:`, err.message);
  }

  return { article: null, failure: hadSuccessfulFeed ? undefined : lastFailure };
}

// Platform Adapter 3: Dev.to Native API Extractor
export async function tryDevToExtraction(
  targetUrl: string,
  httpGet: HttpGetFn = defaultHttpGet,
  signal?: AbortSignal,
  lookupFn?: LookupAddressFn
): Promise<{ article: ExtractedArticle | null; failure?: ProviderFailure }> {
  try {
    const urlObj = new URL(targetUrl);
    if (!isHostOrSubdomain(urlObj.hostname, "dev.to")) return { article: null };

    const match = urlObj.pathname.match(/^\/([^\/]+)\/([^\/\?#]+)/);
    if (!match) return { article: null };

    const username = match[1];
    const slug = match[2];

    const apiUrl = `https://dev.to/api/articles/${username}/${slug}`;
    console.log(`[Reader] Attempting Dev.to API: ${apiUrl}`);

    const res = await fetchWithSafeRedirects(
      apiUrl,
      {
        timeout: 7000,
        maxContentLength: MAX_ARTICLE_BYTES,
        maxBodyLength: MAX_ARTICLE_BYTES,
        signal,
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
        }
      },
      httpGet,
      lookupFn
    );

    if (res.data && typeof res.data.body_html === "string" && res.data.body_html.length > 0) {
      const data = res.data;
      const title = typeof data.title === "string" && data.title.trim() ? data.title : "Dev.to Article";
      const rawAuthor = data.user?.name;
      const author = typeof rawAuthor === "string" && rawAuthor.trim() ? rawAuthor : username;
      const publishedAt = typeof data.published_at === "string" ? data.published_at : "";
      const rawCover = typeof data.cover_image === "string" ? data.cover_image : typeof data.social_image === "string" ? data.social_image : "";
      const image = normalizeImageUrl(rawCover, targetUrl);

      const $ = cheerio.load(data.body_html);
      processContentImagesAndLinks($, $("body").length > 0 ? $("body") : $.root(), targetUrl, image);

      const extractedText = $.text();
      if (isBlockedOrGateContent(extractedText)) {
        return {
          article: null,
          failure: {
            kind: "blocked",
            provider: "devto",
            status: 403,
            message: "Dev.to response matched a gate page."
          }
        };
      }

      const { wordCount, readingTime } = computeWordMetrics(extractedText);

      return {
        article: {
          title,
          author,
          image,
          publishedAt,
          contentHtml: $("body").html() || data.body_html,
          url: targetUrl,
          wordCount,
          readingTime,
          sourceName: "Dev.to"
        }
      };
    }
  } catch (err: any) {
    const failure = classifyAxiosError(err, "devto");
    console.warn(`[Reader] Dev.to API extraction failed:`, err.message);
    return { article: null, failure };
  }

  return { article: null };
}

// Universal Engine 1: Mozilla Readability (Firefox Reader Mode Engine)
export function runMozillaReadability(
  htmlData: string,
  targetUrl: string
): { article: ExtractedArticle | null; blocked: boolean } {
  try {
    const dom = new JSDOM(htmlData, { url: targetUrl });
    const doc = dom.window.document;

    const getMeta = (prop: string) => {
      const el = doc.querySelector(`meta[property="${prop}"], meta[name="${prop}"]`);
      return el ? el.getAttribute("content")?.trim() || "" : "";
    };

    const metaTitle = getMeta("og:title") || getMeta("twitter:title");
    const metaAuthor = getMeta("article:author") || getMeta("author") || getMeta("twitter:creator");
    const metaImage = getMeta("og:image") || getMeta("twitter:image");
    const metaDate = getMeta("article:published_time") || getMeta("publish-date") || getMeta("date");
    const metaSiteName = getMeta("og:site_name");

    const noiseSelectors = [
      "script", "style", "noscript", "iframe", "svg", "form",
      "dialog", ".cookie-banner", ".consent-banner", ".ad", ".ads",
      ".advertisement", ".pw-revenue-rule", "#wm-ipp-base", "#wm-ipp-print"
    ];

    noiseSelectors.forEach((sel) => {
      doc.querySelectorAll(sel).forEach((el) => el.remove());
    });

    const reader = new Readability(doc, {
      charThreshold: 40,
      keepClasses: false
    });

    const parsed = reader.parse();
    if (!parsed || !parsed.content) return { article: null, blocked: false };
    if (isBlockedOrGateContent(parsed.textContent || "")) {
      return { article: null, blocked: true };
    }

    const $ = cheerio.load(parsed.content);
    const heroImage = normalizeImageUrl(metaImage || $("img").first().attr("src") || "", targetUrl);

    processContentImagesAndLinks($, $("body").length > 0 ? $("body") : $.root(), targetUrl, heroImage);

    const cleanHtml = $("body").html() || parsed.content;
    const { wordCount, readingTime } = computeWordMetrics(parsed.textContent || $.text());

    if (wordCount >= 40) {
      const title = cleanTitleString(parsed.title || metaTitle || "Extracted Article");
      const author = parsed.byline || metaAuthor || "";
      const publishedAt = metaDate || "";

      let sourceName = metaSiteName || "";
      if (!sourceName) {
        try {
          sourceName = new URL(targetUrl).hostname.replace(/^www\./, "");
        } catch {
          // ignore
        }
      }

      console.log(`[Reader] Mozilla Readability extracted successfully: "${title}" (${wordCount} words)`);

      return {
        article: {
          title,
          author,
          image: heroImage,
          publishedAt,
          contentHtml: cleanHtml,
          url: targetUrl,
          wordCount,
          readingTime,
          sourceName
        },
        blocked: false
      };
    }
  } catch (err: any) {
    console.warn(`[Reader] Mozilla Readability error:`, err.message);
  }

  return { article: null, blocked: false };
}

// Universal Engine 2: Cheerio Semantic Fallback
export function runCheerioExtraction(
  htmlData: string,
  targetUrl: string
): { article: ExtractedArticle | null; blocked: boolean } {
  try {
    const $ = cheerio.load(htmlData);

    $("script, style, noscript, iframe, svg, header, nav, footer, aside, form, button, input, textarea, select, dialog").remove();
    $(".pw-revenue-rule, #wm-ipp-base, #wm-ipp-print, .ad, .ads, .advertisement, .ad-container, .social-share, .share-buttons, .cookie-banner, .consent-banner, [aria-hidden='true']").remove();

    let title =
      $('meta[property="og:title"]').attr("content") ||
      $('meta[name="twitter:title"]').attr("content") ||
      $("h1").first().text().trim() ||
      $("title").text().trim() ||
      "Untitled Article";

    title = cleanTitleString(title);

    const author =
      $('meta[property="article:author"]').attr("content") ||
      $('meta[name="author"]').attr("content") ||
      $('meta[name="twitter:creator"]').attr("content") ||
      $(".pw-author-name").first().text().trim() ||
      $('[rel="author"]').first().text().trim() ||
      $('a[href*="/@"]').first().text().trim() ||
      "";

    const rawHeroImg =
      $('meta[property="og:image"]').attr("content") ||
      $('meta[name="twitter:image"]').attr("content") ||
      "";

    const image = normalizeImageUrl(rawHeroImg, targetUrl);

    const publishedAt =
      $('meta[property="article:published_time"]').attr("content") ||
      $('meta[name="publish-date"]').attr("content") ||
      $('time[datetime]').first().attr("datetime") ||
      "";

    const siteName = $('meta[property="og:site_name"]').attr("content") || "";

    const candidateSelectors = [
      "#mw-content-text > .mw-parser-output",
      ".meteredContent",
      ".post-body, .available-content",
      ".crayons-article__main, #article-body",
      ".gh-content, .gh-article",
      ".entry-content, .post-content, .wp-block-post-content",
      "article",
      "main",
      '[role="main"]',
      ".story-body, .article-content, #story",
      ".article__content, .article-body"
    ];

    let contentElement: cheerio.Cheerio<any> | null = null;

    for (const sel of candidateSelectors) {
      const match = $(sel);
      if (match.length > 0) {
        const textLen = match.first().text().replace(/\s+/g, " ").trim().length;
        if (textLen > 250) {
          contentElement = match.first();
          break;
        }
      }
    }

    if (!contentElement) {
      contentElement = $("body");
    }

    processContentImagesAndLinks($, contentElement, targetUrl, image);

    const extractedText = contentElement.text();
    if (isBlockedOrGateContent(extractedText)) {
      return { article: null, blocked: true };
    }

    const { wordCount, readingTime } = computeWordMetrics(extractedText);

    if (wordCount >= 25) {
      return {
        article: {
          title: title || "Untitled Article",
          author,
          image,
          publishedAt,
          contentHtml: contentElement.html() || "",
          url: targetUrl,
          wordCount,
          readingTime,
          sourceName: siteName
        },
        blocked: false
      };
    }
  } catch (err: any) {
    console.warn(`[Reader] Cheerio extraction error:`, err.message);
  }

  return { article: null, blocked: false };
}

// Universal Engine 3: Jina Reader Proxy (handles Cloudflare bypass, JS SPAs, and Paywalls)
export async function tryJinaReaderFallback(
  targetUrl: string,
  httpGet: HttpGetFn = defaultHttpGet,
  signal?: AbortSignal,
  lookupFn?: LookupAddressFn
): Promise<{ article: ExtractedArticle | null; failure?: ProviderFailure }> {
  try {
    console.log(`[Reader] Attempting Jina Reader proxy: https://r.jina.ai/${targetUrl}`);
    const jinaRes = await fetchWithSafeRedirects(
      `https://r.jina.ai/${targetUrl}`,
      {
        timeout: 14000,
        maxContentLength: MAX_ARTICLE_BYTES,
        maxBodyLength: MAX_ARTICLE_BYTES,
        signal,
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) ReadInPeace/2.0",
          "Accept": "text/plain, text/markdown, text/html"
        }
      },
      httpGet,
      lookupFn
    );

    const raw = typeof jinaRes.data === "string" ? jinaRes.data : String(jinaRes.data);
    if (isBlockedOrGateContent(raw)) {
      console.warn(`[Reader] Jina Reader hit a block/gate page for ${targetUrl}`);
      return {
        article: null,
        failure: {
          kind: "blocked",
          provider: "jina",
          status: 403,
          message: "Jina Reader hit an upstream security or bot gate."
        }
      };
    }

    if (!raw || raw.length < 200) {
      return {
        article: null,
        failure: {
          kind: "parse_error",
          provider: "jina",
          message: "Jina Reader returned an empty or minimal payload."
        }
      };
    }

    const titleMatch = raw.match(/^Title:[ \t]*([^\r\n]+)$/m);
    let title = titleMatch ? titleMatch[1].trim() : "Extracted Article";
    if (!title || /^URL Source:/i.test(title)) {
      title = "Extracted Article";
    }
    title = cleanTitleString(title);

    const pubMatch = raw.match(/^Published Time:[ \t]*([^\r\n]+)$/m);
    const publishedAt = pubMatch ? pubMatch[1].trim() : "";

    const contentIdx = raw.indexOf("Markdown Content:");
    const markdown = contentIdx !== -1 ? raw.substring(contentIdx + "Markdown Content:".length).trim() : raw;

    const parsedHtmlResult = marked.parse(markdown);
    const html = typeof parsedHtmlResult === "string" ? parsedHtmlResult : await parsedHtmlResult;

    const $ = cheerio.load(html);
    if (isBlockedOrGateContent($.text())) {
      console.warn(`[Reader] Jina Reader parsed content matched block/gate signature for ${targetUrl}`);
      return {
        article: null,
        failure: {
          kind: "blocked",
          provider: "jina",
          status: 403,
          message: "Jina Reader parsed content matched a security gate."
        }
      };
    }

    const rawHeroImg = $("img").first().attr("src") || "";
    const image = normalizeImageUrl(rawHeroImg, targetUrl);

    processContentImagesAndLinks($, $("body").length > 0 ? $("body") : $.root(), targetUrl, image);

    const { wordCount, readingTime } = computeWordMetrics($.text());

    if (wordCount >= 20) {
      console.log(`[Reader] Successfully extracted article via Jina Reader proxy! "${title}"`);
      return {
        article: {
          title,
          author: "",
          image,
          publishedAt,
          contentHtml: $("body").html() || html,
          url: targetUrl,
          wordCount,
          readingTime
        }
      };
    }

    return {
      article: null,
      failure: {
        kind: "parse_error",
        provider: "jina",
        message: "Jina Reader yielded insufficient readable words."
      }
    };
  } catch (jinaErr: any) {
    const failure = classifyAxiosError(jinaErr, "jina");
    console.warn(`[Reader] Jina Reader fallback failed:`, jinaErr.message);
    return { article: null, failure };
  }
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

    // STAGE B: Universal Direct Fetch & Parse
    let htmlData = "";
    let jinaAttempted = false;
    let unsupportedContentTypeResponse: HttpErrorPayload | null = null;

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
            responseType: "text"
          },
          httpGet,
          lookupFn
        );

        htmlData = typeof response.data === "string" ? response.data : String(response.data);

        const rawContentType = response.headers?.["content-type"];
        const contentType = typeof rawContentType === "string" ? rawContentType : String(rawContentType || "");
        if (contentType && !contentType.includes("text/html") && !contentType.includes("application/xhtml+xml")) {
          unsupportedContentTypeResponse = {
            status: 415,
            body: {
              error: "Unsupported Content Type",
              errorType: "parse_error",
              message: `The URL points to non-HTML content (${contentType.split(";")[0]}).`,
              suggestion: "Please enter a link to a readable text web page rather than a media file or raw API endpoint."
            }
          };
        } else {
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

    if (unsupportedContentTypeResponse) {
      return { ok: false, error: unsupportedContentTypeResponse };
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

export function createApp(deps?: {
  httpGet?: HttpGetFn;
  lookupFn?: LookupAddressFn;
  articleCache?: TtlLruCache<ExtractedArticle>;
  nonSubstackCache?: TtlLruCache<boolean>;
  articleRateLimiter?: SlidingWindowRateLimiter;
  imageRateLimiter?: SlidingWindowRateLimiter;
  budgetMs?: number;
  trustProxy?: boolean | number | string;
}) {
  const app = express();
  const trustProxy =
    deps?.trustProxy ??
    (process.env.TRUST_PROXY === "1" ? 1 : process.env.TRUST_PROXY === "true");
  if (trustProxy) {
    app.set("trust proxy", trustProxy);
  }
  app.use(express.json());

  const articleCache = deps?.articleCache ?? new TtlLruCache<ExtractedArticle>(200, 20 * 60 * 1000);
  const nonSubstackCache = deps?.nonSubstackCache ?? new TtlLruCache<boolean>(200, 60 * 60 * 1000);
  const articleRateLimiter = deps?.articleRateLimiter ?? new SlidingWindowRateLimiter(20, 60_000);
  const imageRateLimiter = deps?.imageRateLimiter ?? new SlidingWindowRateLimiter(60, 60_000);

  const getClientIp = (req: express.Request): string =>
    normalizeRateLimitIp(req.ip || req.socket?.remoteAddress || "unknown");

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

  return app;
}

async function startServer() {
  if (process.argv.includes("--prod")) {
    process.env.NODE_ENV = "production";
  }
  const app = createApp();
  const PORT = 3000;

  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*all", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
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
