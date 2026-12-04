import * as cheerio from "cheerio";
import { marked } from "marked";
import { JSDOM } from "jsdom";
import { Readability } from "@mozilla/readability";
import {
  ExtractedArticle,
  HttpGetFn,
  LookupAddressFn,
  MAX_ARTICLE_BYTES,
  ProviderFailure,
  classifyAxiosError,
  cleanTitleString,
  computeWordMetrics,
  defaultHttpGet,
  fetchWithSafeRedirects,
  isBlockedOrGateContent,
  normalizeImageUrl,
  processContentImagesAndLinks
} from "./extractionUtils.ts";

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
      "script",
      "style",
      "noscript",
      "iframe",
      "svg",
      "form",
      "dialog",
      ".cookie-banner",
      ".consent-banner",
      ".ad",
      ".ads",
      ".advertisement",
      ".pw-revenue-rule",
      "#wm-ipp-base",
      "#wm-ipp-print"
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

    $(
      "script, style, noscript, iframe, svg, header, nav, footer, aside, form, button, input, textarea, select, dialog"
    ).remove();
    $(
      ".pw-revenue-rule, #wm-ipp-base, #wm-ipp-print, .ad, .ads, .advertisement, .ad-container, .social-share, .share-buttons, .cookie-banner, .consent-banner, [aria-hidden='true']"
    ).remove();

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
      $("time[datetime]").first().attr("datetime") ||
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
    const markdown =
      contentIdx !== -1 ? raw.substring(contentIdx + "Markdown Content:".length).trim() : raw;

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
