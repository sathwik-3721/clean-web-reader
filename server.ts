import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import axios from "axios";
import * as cheerio from "cheerio";
import { marked } from "marked";
import { JSDOM } from "jsdom";
import { Readability } from "@mozilla/readability";

interface ExtractedArticle {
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

function normalizeAndValidateUrl(rawUrl: string): { valid: boolean; normalizedUrl?: string; error?: string; errorType?: string; suggestion?: string } {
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

    const hostname = parsed.hostname.toLowerCase();

    // Check for private / internal addresses
    if (
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "0.0.0.0" ||
      hostname === "::1" ||
      hostname.endsWith(".local") ||
      hostname.endsWith(".internal") ||
      /^10\./.test(hostname) ||
      /^192\.168\./.test(hostname) ||
      /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(hostname)
    ) {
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

// Helper to extract best candidate from srcset
function parseBestFromSrcset(srcset?: string, baseUrl?: string): string {
  if (!srcset || typeof srcset !== "string") return "";
  const parts = srcset.split(",").map(s => s.trim()).filter(Boolean);
  if (parts.length === 0) return "";
  const lastCandidate = parts[parts.length - 1];
  const urlPart = lastCandidate.split(/\s+/)[0];
  if (!urlPart) return "";
  return normalizeImageUrl(urlPart, baseUrl || "");
}

// Convert relative URLs and fix CDN hotlinking / relative redirect issues
function normalizeImageUrl(rawSrc: string, baseUrl: string): string {
  if (!rawSrc || typeof rawSrc !== "string") return "";
  let src = rawSrc.replace(/&amp;/g, "&").trim();
  if (!src) return "";
  if (src.startsWith("data:image/svg") && (src.includes("placeholder") || src.includes("spinner") || src.includes("loading"))) return "";
  if (src.startsWith("data:image/") && src.length < 150) return "";

  // Protocol-relative
  if (src.startsWith("//")) {
    src = "https:" + src;
  }

  // Convert relative to absolute URL
  if (!src.startsWith("http://") && !src.startsWith("https://")) {
    try {
      src = new URL(src, baseUrl).href;
    } catch {
      return "";
    }
  }

  // Convert Medium legacy cdn-images-1 to direct miro.medium.com (prevents relative redirect failures)
  const mediumCdnMatch = src.match(/cdn-images-1\.medium\.com\/(?:max\/\d+|fit\/[^\/]+|\w+)\/([0-9]\*[a-zA-Z0-9_\-\.]+)/i);
  if (mediumCdnMatch) {
    return `https://miro.medium.com/v2/resize:fit:1200/${mediumCdnMatch[1]}`;
  }

  // Convert miro without resize:fit
  const miroMatch = src.match(/miro\.medium\.com\/(?:max\/\d+)\/([0-9]\*[a-zA-Z0-9_\-\.]+)/i);
  if (miroMatch) {
    return `https://miro.medium.com/v2/resize:fit:1200/${miroMatch[1]}`;
  }

  return src;
}

// Clean and normalize all images and links in content
function processContentImagesAndLinks($: cheerio.CheerioAPI, container: cheerio.Cheerio<any>, baseUrl: string, heroImageUrl?: string) {
  // Remove tracking pixels, spacers, beacons and ad widgets
  container.find("img[src*='_/stat'], img[src*='tracking'], img[width='1'], img[height='1'], img[src*='beacon'], img[src*='pixel']").remove();

  // Remove source tags in pictures so browser falls back to clean normalized <img>
  container.find("picture source").remove();

  const heroKey = heroImageUrl ? heroImageUrl.split("/").pop()?.split("?")[0] : "";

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

    // If rawSrc is empty or tiny data URI, check srcset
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

    // Deduplicate hero image if it appears as the first element in article body
    if (idx === 0 && heroImageUrl && heroKey && (normalized === heroImageUrl || normalized.includes(heroKey))) {
      const parent = $img.parent();
      if (parent.is("figure") || parent.is("p") || parent.is("div")) {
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

  // Convert relative anchor links to absolute links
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

function cleanTitleString(rawTitle: string): string {
  if (!rawTitle) return "Untitled Article";
  return rawTitle
    .replace(/\s*(\||\u2014|\u2013|-)\s*(Medium|Substack|The Verge|Wired|TechCrunch|Forbes|BBC News|CNN|Reuters|The Guardian|The New York Times|Ars Technica|Dev\.to|Wikipedia).*$/i, "")
    .trim();
}

function computeWordMetrics(text: string): { wordCount: number; readingTime: number } {
  const words = text.replace(/\s+/g, " ").trim().split(/\s+/).filter(Boolean);
  const wordCount = words.length;
  const readingTime = Math.max(1, Math.ceil(wordCount / 200));
  return { wordCount, readingTime };
}

// Platform Adapter 1: Substack Native Post API & Feed Extractor
async function trySubstackExtraction(targetUrl: string): Promise<ExtractedArticle | null> {
  try {
    const urlObj = new URL(targetUrl);
    const isSubstack = urlObj.hostname.includes("substack.com") || urlObj.pathname.startsWith("/p/");
    if (!isSubstack) return null;

    // Extract slug from /p/slug-name
    const slugMatch = urlObj.pathname.match(/\/p\/([a-zA-Z0-9_\-]+)/);
    if (!slugMatch) return null;

    const slug = slugMatch[1];
    const apiUrl = `https://${urlObj.hostname}/api/v1/posts/${slug}`;

    console.log(`[Reader] Attempting Substack native API: ${apiUrl}`);
    const apiRes = await axios.get(apiUrl, {
      timeout: 8000,
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        "Accept": "application/json"
      }
    });

    if (apiRes.data && apiRes.data.body_html) {
      const data = apiRes.data;
      const title = data.title || "Substack Post";
      const author = data.publishedBylines?.[0]?.name || data.published_bylines?.[0]?.name || "";
      const publishedAt = data.post_date || "";
      const rawCoverImg = data.cover_image || "";
      const image = normalizeImageUrl(rawCoverImg, targetUrl);

      const $ = cheerio.load(data.body_html);
      // Strip Substack subscribe buttons, paywall teaser widgets, podcast audio players
      $(".subscribe-widget, .paywall, .teaser, .pencraft-button-component, .post-footer, .comments-section, .share-dialog").remove();

      processContentImagesAndLinks($, $("body").length > 0 ? $("body") : $.root(), targetUrl, image);

      const contentHtml = $("body").html() || data.body_html;
      const { wordCount, readingTime } = computeWordMetrics($.text());

      if (wordCount >= 25) {
        console.log(`[Reader] Successfully extracted Substack article via native API! "${title}" (${wordCount} words)`);
        return {
          title,
          author,
          image,
          publishedAt,
          contentHtml,
          url: targetUrl,
          wordCount,
          readingTime,
          sourceName: "Substack"
        };
      }
    }
  } catch (err: any) {
    console.warn(`[Reader] Substack native API check failed:`, err.message);
  }

  return null;
}

// Platform Adapter 2: Medium RSS & Feed Extractor
async function tryMediumRssExtraction(targetUrl: string): Promise<ExtractedArticle | null> {
  try {
    const urlObj = new URL(targetUrl);
    const pathname = urlObj.pathname;

    const userMatch = pathname.match(/^\/(@[^\/\?#]+)/);
    const pubMatch = pathname.match(/^\/([^\/@\?#]+)\//);
    const postIdMatch = pathname.match(/-([a-f0-9]{8,16})(?:\?|#|$)/i) || pathname.match(/\/p\/([a-f0-9]{8,16})/i);
    const postId = postIdMatch ? postIdMatch[1] : null;

    let feedUrls: string[] = [];

    if (userMatch) {
      feedUrls.push(`https://medium.com/feed/${userMatch[1]}`);
    } else if (pubMatch && !["tag", "search", "topic", "feed", "m"].includes(pubMatch[1])) {
      feedUrls.push(`https://medium.com/feed/${pubMatch[1]}`);
      feedUrls.push(`https://${urlObj.hostname}/feed`);
    } else if (urlObj.hostname.includes("towardsdatascience.com") || urlObj.hostname.includes("betterprogramming.pub")) {
      feedUrls.push(`https://${urlObj.hostname}/feed`);
    }

    for (const feedUrl of feedUrls) {
      try {
        console.log(`[Reader] Attempting Medium RSS feed: ${feedUrl}`);
        const feedRes = await axios.get(feedUrl, {
          timeout: 7000,
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
            "Accept": "application/rss+xml, application/xml, text/xml, */*"
          }
        });

        if (!feedRes.data || typeof feedRes.data !== "string") continue;

        const $ = cheerio.load(feedRes.data, { xmlMode: true });
        let matchedItem: any = null;

        $("item").each((_, el) => {
          const link = $(el).find("link").text().trim();
          const guid = $(el).find("guid").text().trim();

          if (postId && (link.includes(postId) || guid.includes(postId))) {
            matchedItem = el;
            return false;
          }
          if (link.includes(pathname) || targetUrl.includes(link)) {
            matchedItem = el;
            return false;
          }
        });

        if (matchedItem) {
          const $item = $(matchedItem);
          const title = cleanTitleString($item.find("title").text().trim() || "Medium Story");
          const author = $item.find("dc\\:creator, creator").text().trim() || "";
          const publishedAt = $item.find("pubDate").text().trim() || "";
          let rawContent = $item.find("content\\:encoded").text().trim();

          if (rawContent) {
            const $content = cheerio.load(rawContent);
            const rawHeroImg = $content("img").first().attr("src") || "";
            const image = normalizeImageUrl(rawHeroImg, targetUrl);

            processContentImagesAndLinks($content, $content("body").length > 0 ? $content("body") : $content.root(), targetUrl, image);

            const { wordCount, readingTime } = computeWordMetrics($content.text());

            console.log(`[Reader] Successfully extracted Medium article via RSS feed! "${title}"`);

            return {
              title,
              author,
              image,
              publishedAt,
              contentHtml: $content.html() || rawContent,
              url: targetUrl,
              wordCount,
              readingTime,
              sourceName: "Medium"
            };
          }
        }
      } catch (feedErr: any) {
        console.warn(`[Reader] Medium feed fetch failed for ${feedUrl}:`, feedErr.message);
      }
    }
  } catch (err: any) {
    console.warn(`[Reader] Medium RSS check error:`, err.message);
  }

  return null;
}

// Platform Adapter 3: Dev.to Native API Extractor
async function tryDevToExtraction(targetUrl: string): Promise<ExtractedArticle | null> {
  try {
    const urlObj = new URL(targetUrl);
    if (!urlObj.hostname.includes("dev.to")) return null;

    // Pattern: /username/slug
    const match = urlObj.pathname.match(/^\/([^\/]+)\/([^\/\?#]+)/);
    if (!match) return null;

    const username = match[1];
    const slug = match[2];

    const apiUrl = `https://dev.to/api/articles/${username}/${slug}`;
    console.log(`[Reader] Attempting Dev.to API: ${apiUrl}`);

    const res = await axios.get(apiUrl, {
      timeout: 7000,
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
      }
    });

    if (res.data && res.data.body_html) {
      const data = res.data;
      const title = data.title || "Dev.to Article";
      const author = data.user?.name || username;
      const publishedAt = data.published_at || "";
      const image = normalizeImageUrl(data.cover_image || data.social_image || "", targetUrl);

      const $ = cheerio.load(data.body_html);
      processContentImagesAndLinks($, $("body").length > 0 ? $("body") : $.root(), targetUrl, image);

      const { wordCount, readingTime } = computeWordMetrics($.text());

      return {
        title,
        author,
        image,
        publishedAt,
        contentHtml: $("body").html() || data.body_html,
        url: targetUrl,
        wordCount,
        readingTime,
        sourceName: "Dev.to"
      };
    }
  } catch (err: any) {
    console.warn(`[Reader] Dev.to API extraction failed:`, err.message);
  }

  return null;
}

// Universal Engine 1: Mozilla Readability (Firefox Reader Mode Engine)
function runMozillaReadability(htmlData: string, targetUrl: string): ExtractedArticle | null {
  try {
    const dom = new JSDOM(htmlData, { url: targetUrl });
    const doc = dom.window.document;

    // Extract high-fidelity metadata from <meta> tags before DOM modifications
    const getMeta = (prop: string) => {
      const el = doc.querySelector(`meta[property="${prop}"], meta[name="${prop}"]`);
      return el ? el.getAttribute("content")?.trim() || "" : "";
    };

    const metaTitle = getMeta("og:title") || getMeta("twitter:title");
    const metaAuthor = getMeta("article:author") || getMeta("author") || getMeta("twitter:creator");
    const metaImage = getMeta("og:image") || getMeta("twitter:image");
    const metaDate = getMeta("article:published_time") || getMeta("publish-date") || getMeta("date");
    const metaSiteName = getMeta("og:site_name");

    // Remove noise elements that interfere with readability scoring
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
    if (!parsed || !parsed.content) return null;

    const $ = cheerio.load(parsed.content);
    const heroImage = normalizeImageUrl(metaImage || $("img").first().attr("src") || "", targetUrl);

    // Normalize images and links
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
        title,
        author,
        image: heroImage,
        publishedAt,
        contentHtml: cleanHtml,
        url: targetUrl,
        wordCount,
        readingTime,
        sourceName
      };
    }
  } catch (err: any) {
    console.warn(`[Reader] Mozilla Readability error:`, err.message);
  }

  return null;
}

// Universal Engine 2: Cheerio Semantic Fallback
function runCheerioExtraction(htmlData: string, targetUrl: string): ExtractedArticle | null {
  try {
    const $ = cheerio.load(htmlData);

    // Strip noise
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

    // Candidate selector list for diverse CMSs
    const candidateSelectors = [
      "#mw-content-text > .mw-parser-output", // Wikipedia
      ".meteredContent",                     // Medium
      ".post-body, .available-content",       // Substack
      ".crayons-article__main, #article-body",// Dev.to
      ".gh-content, .gh-article",             // Ghost blogs
      ".entry-content, .post-content, .wp-block-post-content", // WordPress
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

    const { wordCount, readingTime } = computeWordMetrics(contentElement.text());

    if (wordCount >= 25) {
      return {
        title: title || "Untitled Article",
        author,
        image,
        publishedAt,
        contentHtml: contentElement.html() || "",
        url: targetUrl,
        wordCount,
        readingTime,
        sourceName: siteName
      };
    }
  } catch (err: any) {
    console.warn(`[Reader] Cheerio extraction error:`, err.message);
  }

  return null;
}

// Universal Engine 3: Jina Reader Proxy (handles Cloudflare bypass, JS SPAs, and Paywalls)
async function tryJinaReaderFallback(targetUrl: string): Promise<ExtractedArticle | null> {
  try {
    console.log(`[Reader] Attempting Jina Reader proxy: https://r.jina.ai/${targetUrl}`);
    const jinaRes = await axios.get(`https://r.jina.ai/${targetUrl}`, {
      timeout: 14000,
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) CleanWebReader/2.0",
        "Accept": "text/plain, text/markdown, text/html"
      }
    });

    const raw = typeof jinaRes.data === "string" ? jinaRes.data : String(jinaRes.data);
    if (!raw || raw.length < 200) return null;

    const titleMatch = raw.match(/^Title:\s*(.+)$/m);
    let title = titleMatch ? titleMatch[1].trim() : "Extracted Article";
    title = cleanTitleString(title);

    const pubMatch = raw.match(/^Published Time:\s*(.+)$/m);
    const publishedAt = pubMatch ? pubMatch[1].trim() : "";

    const contentIdx = raw.indexOf("Markdown Content:");
    const markdown = contentIdx !== -1 ? raw.substring(contentIdx + "Markdown Content:".length).trim() : raw;

    const parsedHtmlResult = marked.parse(markdown);
    const html = typeof parsedHtmlResult === "string" ? parsedHtmlResult : await parsedHtmlResult;

    const $ = cheerio.load(html);
    const rawHeroImg = $("img").first().attr("src") || "";
    const image = normalizeImageUrl(rawHeroImg, targetUrl);

    processContentImagesAndLinks($, $("body").length > 0 ? $("body") : $.root(), targetUrl, image);

    const { wordCount, readingTime } = computeWordMetrics($.text());

    if (wordCount >= 20) {
      console.log(`[Reader] Successfully extracted article via Jina Reader proxy! "${title}"`);
      return {
        title,
        author: "",
        image,
        publishedAt,
        contentHtml: $("body").html() || html,
        url: targetUrl,
        wordCount,
        readingTime
      };
    }
  } catch (jinaErr: any) {
    console.warn(`[Reader] Jina Reader fallback failed:`, jinaErr.message);
  }

  return null;
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());

  // Image Proxy Route: streams cross-origin/hotlink-protected images securely
  app.get("/api/proxy-image", async (req, res) => {
    try {
      let imageUrl = req.query.url as string;
      if (!imageUrl || typeof imageUrl !== "string") {
        return res.status(400).send("Invalid image URL");
      }

      imageUrl = imageUrl.replace(/&amp;/g, "&").trim();
      if (!/^https?:\/\//i.test(imageUrl)) {
        return res.status(400).send("Invalid image protocol");
      }

      const parsedUrl = new URL(imageUrl);

      // Attempt 1: Fetch with standard browser headers (no referer to prevent hotlink blocks)
      let response;
      try {
        response = await axios.get(imageUrl, {
          responseType: "stream",
          timeout: 12000,
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
            "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8"
          },
          maxRedirects: 5,
          validateStatus: (status) => status >= 200 && status < 400
        });
      } catch (firstErr: any) {
        // Attempt 2: Retry with domain referer if host requires it
        response = await axios.get(imageUrl, {
          responseType: "stream",
          timeout: 12000,
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
            "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
            "Referer": `${parsedUrl.origin}/`
          },
          maxRedirects: 5,
          validateStatus: (status) => status >= 200 && status < 400
        });
      }

      const contentType = String(response.headers["content-type"] || "image/jpeg");
      res.setHeader("Content-Type", contentType);
      res.setHeader("Cache-Control", "public, max-age=86400, s-maxage=86400");
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");

      response.data.pipe(res);
    } catch (err: any) {
      console.warn(`[Reader] Failed to proxy image (${req.query.url}): ${err.message}`);
      res.status(502).send("Could not retrieve image");
    }
  });

  // Universal Article Fetch Route
  app.post("/api/fetch-article", async (req, res) => {
    const { url } = req.body;
    
    // 1. URL validation stage
    const validation = normalizeAndValidateUrl(url);
    if (!validation.valid || !validation.normalizedUrl) {
      return res.status(400).json({
        error: validation.error || "Invalid URL",
        errorType: validation.errorType || "invalid_url",
        suggestion: validation.suggestion
      });
    }

    const targetUrl = validation.normalizedUrl;
    const parsedTarget = new URL(targetUrl);
    const hostname = parsedTarget.hostname.toLowerCase();

    console.log(`[Reader] Processing article: ${targetUrl}`);

    // STAGE A: Native Platform Adapters
    // 1. Substack (posts under /p/ or substack domains)
    if (hostname.includes("substack.com") || parsedTarget.pathname.startsWith("/p/")) {
      const substackResult = await trySubstackExtraction(targetUrl);
      if (substackResult) {
        return res.json(substackResult);
      }
    }

    // 2. Dev.to
    if (hostname.includes("dev.to")) {
      const devToResult = await tryDevToExtraction(targetUrl);
      if (devToResult) {
        return res.json(devToResult);
      }
    }

    // 3. Medium & Medium publications
    const isMediumDomain = hostname.includes("medium.com") || 
                           hostname.endsWith(".pub") || 
                           hostname.includes("towardsdatascience.com") ||
                           hostname.includes("betterprogramming.pub");
    if (isMediumDomain) {
      const mediumRssResult = await tryMediumRssExtraction(targetUrl);
      if (mediumRssResult) {
        return res.json(mediumRssResult);
      }
    }

    // STAGE B: Universal Direct Fetch & Parse
    let htmlData = "";
    let initialErrorStatus: number | null = null;
    let initialErrorMessage = "";

    try {
      const response = await axios.get(targetUrl, {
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
        maxRedirects: 5,
        responseType: "text",
        validateStatus: (status) => status >= 200 && status < 400
      });

      htmlData = typeof response.data === "string" ? response.data : String(response.data);

      const rawContentType = response.headers["content-type"];
      const contentType = typeof rawContentType === "string" ? rawContentType : String(rawContentType || "");
      if (contentType && !contentType.includes("text/html") && !contentType.includes("application/xhtml+xml")) {
        return res.status(415).json({
          error: "Unsupported Content Type",
          errorType: "parse_error",
          message: `The URL points to non-HTML content (${contentType.split(";")[0]}).`,
          suggestion: "Please enter a link to a readable text web page rather than a media file or raw API endpoint."
        });
      }

      // Check for Cloudflare / anti-bot challenge signatures
      const isCloudflareChallenge = 
        htmlData.includes("challenges.cloudflare.com") || 
        htmlData.includes("Attention Required! | Cloudflare") || 
        (htmlData.includes("Just a moment...") && htmlData.includes("Cloudflare"));

      if (isCloudflareChallenge) {
        throw new Error("Direct fetch hit anti-bot challenge (Cloudflare)");
      }
    } catch (directError: any) {
      initialErrorStatus = directError.response?.status || null;
      initialErrorMessage = directError.message || "";
      console.warn(`[Reader] Direct fetch failed for ${targetUrl} (${initialErrorStatus || directError.code || directError.message}). Attempting bypass fallbacks...`);

      // STAGE C: Fallback A — Headless Jina Reader Proxy (handles Cloudflare, Paywalls, JS SPAs)
      const jinaResult = await tryJinaReaderFallback(targetUrl);
      if (jinaResult) {
        return res.json(jinaResult);
      }

      // STAGE D: Fallback B — Internet Archive Mirror
      try {
        const archiveUrl = `https://web.archive.org/web/2/${targetUrl}`;
        const archiveResponse = await axios.get(archiveUrl, { 
          timeout: 10000,
          headers: {
            "User-Agent": "Mozilla/5.0 (compatible; CleanWebReader/2.0)"
          }
        });

        if (archiveResponse.data && typeof archiveResponse.data === "string" && archiveResponse.data.length > 500) {
          htmlData = archiveResponse.data;
          console.log(`[Reader] Successfully recovered article via Web Archive mirror!`);
        } else {
          throw new Error("Empty archive response");
        }
      } catch (archiveError: any) {
        console.error(`[Reader] All fallbacks failed for ${targetUrl}:`, archiveError.message);

        if (initialErrorStatus === 403 || initialErrorStatus === 401 || initialErrorMessage.includes("challenge") || isMediumDomain) {
          return res.status(403).json({
            error: "Access Restricted by Publisher",
            errorType: "blocked",
            message: `The website at "${parsedTarget.hostname}" denied automated access (HTTP ${initialErrorStatus || 403}). It is protected by anti-bot verification or a subscriber paywall.`,
            suggestion: "This publication requires user credentials or restricts reader bots. You can view the story directly in your web browser."
          });
        }

        if (initialErrorStatus === 404) {
          return res.status(404).json({
            error: "Article Not Found (404)",
            errorType: "not_found",
            message: `The page at "${targetUrl}" was not found on the host server.`,
            suggestion: "The article may have been unpublished, moved to a new URL, or the link has a typo."
          });
        }

        if (initialErrorStatus === 429) {
          return res.status(429).json({
            error: "Rate Limit Exceeded",
            errorType: "blocked",
            message: `The website at "${parsedTarget.hostname}" is temporarily throttling requests.`,
            suggestion: "Too many requests were made to this domain. Please wait a few moments before trying again."
          });
        }

        if (directError.code === "ENOTFOUND") {
          return res.status(502).json({
            error: "Website Domain Not Found",
            errorType: "network_error",
            message: `Unable to locate the domain "${parsedTarget.hostname}". The server does not exist or DNS lookup failed.`,
            suggestion: "Please check for spelling errors in the domain name."
          });
        }

        if (directError.code === "ECONNABORTED" || directError.code === "ETIMEDOUT") {
          return res.status(504).json({
            error: "Connection Timed Out",
            errorType: "timeout",
            message: `The server at "${parsedTarget.hostname}" took too long to respond (timed out).`,
            suggestion: "The site may be under heavy load or unresponsive. Check your connection or try again shortly."
          });
        }

        return res.status(500).json({
          error: "Unable to Fetch Article",
          errorType: "network_error",
          message: directError.message || "Failed to establish a connection to the website.",
          suggestion: "Please confirm that the link is correct and accessible publicly."
        });
      }
    }

    // STAGE E: Extract content with Mozilla Readability (First Choice)
    const readabilityResult = runMozillaReadability(htmlData, targetUrl);
    if (readabilityResult) {
      return res.json(readabilityResult);
    }

    // STAGE F: Extract content with Cheerio Semantic Fallback (Second Choice)
    const cheerioResult = runCheerioExtraction(htmlData, targetUrl);
    if (cheerioResult) {
      return res.json(cheerioResult);
    }

    // STAGE G: If HTML was downloaded but yielded < 25 words (likely a client-rendered JS app), query Jina Reader
    console.log(`[Reader] Static HTML yielded insufficient text; attempting Jina Reader for dynamic/SPA page...`);
    const jinaFinalFallback = await tryJinaReaderFallback(targetUrl);
    if (jinaFinalFallback) {
      return res.json(jinaFinalFallback);
    }

    return res.status(422).json({
      error: "Content Parsing Failed",
      errorType: "parse_error",
      message: "The page was reached, but no readable article text could be extracted.",
      suggestion: "This page may be an interactive Single-Page App requiring client-side login, an empty index page, or media-only content."
    });
  });

  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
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

startServer();
