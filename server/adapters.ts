import * as cheerio from "cheerio";
import {
  ExtractedArticle,
  HttpGetFn,
  LookupAddressFn,
  MAX_ARTICLE_BYTES,
  ProviderFailure,
  TtlLruCache,
  classifyAxiosError,
  cleanTitleString,
  computeWordMetrics,
  defaultHttpGet,
  fetchWithSafeRedirects,
  isBlockedOrGateContent,
  isHostOrSubdomain,
  normalizeImageUrl,
  processContentImagesAndLinks
} from "./extractionUtils.ts";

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
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
          "Accept": "application/json"
        }
      },
      httpGet,
      lookupFn
    );

    if (apiRes.data && typeof apiRes.data.body_html === "string" && apiRes.data.body_html.length > 0) {
      const data = apiRes.data;
      const title =
        typeof data.title === "string" && data.title.trim() ? data.title : "Substack Post";
      const rawAuthor = data.publishedBylines?.[0]?.name ?? data.published_bylines?.[0]?.name;
      const author = typeof rawAuthor === "string" ? rawAuthor : "";
      const publishedAt = typeof data.post_date === "string" ? data.post_date : "";
      const rawCoverImg = typeof data.cover_image === "string" ? data.cover_image : "";
      const image = normalizeImageUrl(rawCoverImg, targetUrl);

      const $ = cheerio.load(data.body_html);
      $(
        ".subscribe-widget, .paywall, .teaser, .pencraft-button-component, .post-footer, .comments-section, .share-dialog"
      ).remove();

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
        console.log(
          `[Reader] Successfully extracted Substack article via native API! "${title}" (${wordCount} words)`
        );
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
    const postIdMatch =
      pathname.match(/-([a-f0-9]{8,16})(?:\?|#|$)/i) || pathname.match(/\/p\/([a-f0-9]{8,16})/i);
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

            processContentImagesAndLinks(
              $content,
              $content("body").length > 0 ? $content("body") : $content.root(),
              targetUrl,
              image
            );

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
      const title =
        typeof data.title === "string" && data.title.trim() ? data.title : "Dev.to Article";
      const rawAuthor = data.user?.name;
      const author = typeof rawAuthor === "string" && rawAuthor.trim() ? rawAuthor : username;
      const publishedAt = typeof data.published_at === "string" ? data.published_at : "";
      const rawCover =
        typeof data.cover_image === "string"
          ? data.cover_image
          : typeof data.social_image === "string"
            ? data.social_image
            : "";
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
