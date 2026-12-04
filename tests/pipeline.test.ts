import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Duplex, Readable } from "node:stream";
import { JSDOM } from "jsdom";
import createDOMPurify from "dompurify";
import { ARTICLE_SANITIZE_CONFIG } from "../frontend/src/utils/sanitizeConfig.ts";
import {
  ExtractedArticle,
  SlidingWindowRateLimiter,
  TtlLruCache,
  assertPublicHttpUrl,
  isBlockedOrGateContent,
  isPrivateOrInternalIp,
  normalizeCacheKey,
  readHtmlResponseWithGuard
} from "../server/extractionUtils.ts";
import {
  buildDocumentCsp,
  computeInlineScriptHashes,
  createApp,
  extractArticlePipeline,
  fetchSafeProxyImage,
  runCheerioExtraction
} from "../server/index.ts";
import {
  clearAllSavedArticlesFromDb,
  deleteSavedArticleFromDb,
  extractPlainTextFromHtml,
  initSavedArticlesStore,
  isValidSavedArticle,
  restoreSavedArticleInDb,
  saveArticleToDb,
  saveArticleToStorage,
  updateArticleFlagsInDb,
  updateArticleScrollProgress
} from "../frontend/src/utils/storage.ts";
import { articleToMarkdown, buildMarkdownFilename } from "../frontend/src/utils/markdownExport.ts";

const publicLookup = async () => [{ address: "93.184.216.34" }];

function assertValidExtractedArticle(article: ExtractedArticle | null | undefined, expectedUrl: string) {
  assert.ok(article, "Expected ExtractedArticle object");
  assert.equal(typeof article.title, "string");
  assert.ok(article.title.length > 0);
  assert.equal(typeof article.author, "string");
  assert.equal(typeof article.image, "string");
  assert.equal(typeof article.publishedAt, "string");
  assert.equal(typeof article.contentHtml, "string");
  assert.ok(article.contentHtml.length > 0);
  assert.equal(article.url, expectedUrl);
  assert.equal(typeof article.wordCount, "number");
  assert.ok(article.wordCount >= 1);
  assert.equal(typeof article.readingTime, "number");
  assert.ok(article.readingTime >= 1);
}

function makeAxiosError(message: string, opts?: { status?: number; code?: string }) {
  const err: any = new Error(message);
  if (opts?.code) err.code = opts.code;
  if (opts?.status) {
    err.response = { status: opts.status, data: message };
  }
  return err;
}

test("Pipeline: direct fetch + Readability extracts clean HTML article", async () => {
  const url = "https://example.com/articles/calm-reading";
  const res = await extractArticlePipeline(url, {
    lookupFn: publicLookup,
    httpGet: async () => ({
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
      data: `<html><head><title>Calm Reading</title><meta name="author" content="Ada" /></head><body><article><h1>Calm Reading</h1><p>${"Reading long-form essays without ads or popups improves focus and comprehension. ".repeat(8)}</p></article></body></html>`
    })
  });

  assert.equal(res.ok, true);
  if (!res.ok) return;
  assertValidExtractedArticle(res.article, url);
  assert.equal(res.article.title, "Calm Reading");
  assert.equal(res.article.author, "Ada");
});

test("Pipeline: Jina Reader rejects security-gate responses and never runs twice per request", async () => {
  const url = "https://example.com/spa-article";
  let jinaCalls = 0;

  const res = await extractArticlePipeline(url, {
    lookupFn: publicLookup,
    httpGet: async (reqUrl) => {
      if (reqUrl === url) {
        return {
          status: 200,
          headers: { "content-type": "text/html" },
          data: "<html><body><div id='root'></div></body></html>"
        };
      }
      if (reqUrl.startsWith("https://r.jina.ai/")) {
        jinaCalls++;
        return {
          status: 200,
          data: "Title:\nURL Source: https://example.com/spa-article\n\nMarkdown Content:\nYou've been blocked by network security."
        };
      }
      throw new Error(`Unexpected URL ${reqUrl}`);
    }
  });

  assert.equal(jinaCalls, 1);
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.error.status, 403);
    assert.equal(res.error.body.errorType, "blocked");
  }
});

test("Pipeline: timeout classifies as 504 timeout even when fallback proxy is blocked", async () => {
  const url = "https://example.com/slow-blog";
  const res = await extractArticlePipeline(url, {
    lookupFn: publicLookup,
    httpGet: async (reqUrl) => {
      if (reqUrl === url) {
        throw makeAxiosError("timeout of 9000ms exceeded", { code: "ECONNABORTED" });
      }
      if (reqUrl.startsWith("https://r.jina.ai/")) {
        return {
          status: 200,
          data: "Title:\nURL Source: https://example.com/slow-blog\n\nMarkdown Content:\nYou've been blocked by network security."
        };
      }
      if (reqUrl.startsWith("https://web.archive.org/")) {
        throw makeAxiosError("Not Found", { status: 404 });
      }
      throw new Error(`Unexpected URL ${reqUrl}`);
    }
  });

  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.error.status, 504);
    assert.equal(res.error.body.errorType, "timeout");
  }
});

test("Guard: isBlockedOrGateContent does not false-positive on long essays quoting gate text", () => {
  const longEssay = `${"Web scraping and anti-bot systems often display messages like 'verify you are human' when traffic spikes. ".repeat(40)}`;
  assert.equal(isBlockedOrGateContent(longEssay), false);
  assert.equal(isBlockedOrGateContent("Verify you are human to continue."), true);
  assert.equal(isBlockedOrGateContent("You've been blocked by network security."), true);
});

test("Regression: Substack, Medium, and Dev.to extractors work and Medium 404 returns 404", async () => {
  const substackUrl = "https://newsletter.substack.com/p/calm-reading";
  const subRes = await extractArticlePipeline(substackUrl, {
    lookupFn: publicLookup,
    httpGet: async () => ({
      status: 200,
      data: {
        title: "Calm Reading",
        publishedBylines: [{ name: "Jane" }],
        post_date: "2026-01-01",
        body_html: `<p>${"Thoughtful writing about calm interfaces and reading tools. ".repeat(8)}</p>`
      }
    })
  });
  assert.equal(subRes.ok, true);
  if (subRes.ok) {
    assertValidExtractedArticle(subRes.article, substackUrl);
    assert.equal(subRes.article.sourceName, "Substack");
  }

  const devToUrl = "https://dev.to/alice/building-mcp";
  const devRes = await extractArticlePipeline(devToUrl, {
    lookupFn: publicLookup,
    httpGet: async () => ({
      status: 200,
      data: {
        title: "Building MCP",
        user: { name: "Alice" },
        published_at: "2026-02-01",
        body_html: `<p>${"Clean technical guide to building MCP tools in TypeScript. ".repeat(8)}</p>`
      }
    })
  });
  assert.equal(devRes.ok, true);
  if (devRes.ok) {
    assertValidExtractedArticle(devRes.article, devToUrl);
    assert.equal(devRes.article.sourceName, "Dev.to");
  }

  const mediumUrl = "https://medium.com/@bob/clean-web-1234abcd";
  const medRes = await extractArticlePipeline(mediumUrl, {
    lookupFn: publicLookup,
    httpGet: async () => ({
      status: 200,
      data: `<?xml version="1.0"?><rss><channel><item><title>Clean Web</title><link>${mediumUrl}</link><dc:creator>Bob</dc:creator><content:encoded><![CDATA[<p>${"Editorial reading layout principles for the web. ".repeat(8)}</p>]]></content:encoded></item></channel></rss>`
    })
  });
  assert.equal(medRes.ok, true);
  if (medRes.ok) {
    assertValidExtractedArticle(medRes.article, mediumUrl);
    assert.equal(medRes.article.sourceName, "Medium");
  }

  const med404 = await extractArticlePipeline(mediumUrl, {
    lookupFn: publicLookup,
    httpGet: async () => {
      throw makeAxiosError("Not Found", { status: 404 });
    }
  });
  assert.equal(med404.ok, false);
  if (!med404.ok) {
    assert.equal(med404.error.status, 404);
    assert.equal(med404.error.body.errorType, "not_found");
  }
});

test("Security (Phase 1): blocks private IPv4/IPv6 literals and DNS rebinding to internal IPs", async () => {
  assert.equal(isPrivateOrInternalIp("127.0.0.1"), true);
  assert.equal(isPrivateOrInternalIp("169.254.169.254"), true);
  assert.equal(isPrivateOrInternalIp("10.0.0.5"), true);
  assert.equal(isPrivateOrInternalIp("100.64.0.1"), true);
  assert.equal(isPrivateOrInternalIp("::1"), true);
  assert.equal(isPrivateOrInternalIp("::ffff:127.0.0.1"), true);
  assert.equal(isPrivateOrInternalIp("fc00::1"), true);
  assert.equal(isPrivateOrInternalIp("fe80::1"), true);
  assert.equal(isPrivateOrInternalIp("93.184.216.34"), false);

  const rebindRes = await assertPublicHttpUrl("https://rebind.example.test/article", async () => [
    { address: "169.254.169.254" }
  ]);
  assert.equal(rebindRes.valid, false);

  const publicRes = await assertPublicHttpUrl("https://public.example.test/article", async () => [
    { address: "93.184.216.34" }
  ]);
  assert.equal(publicRes.valid, true);
});

test("Security (Phase 1): fetchWithSafeRedirects blocks SSRF redirects in article extraction", async () => {
  const url = "https://example.com/open-redirect";
  const res = await extractArticlePipeline(url, {
    lookupFn: async () => [{ address: "93.184.216.34" }],
    httpGet: async (reqUrl) => {
      if (reqUrl === url) {
        return {
          status: 302,
          data: "",
          headers: { location: "http://169.254.169.254/latest/meta-data/" }
        };
      }
      if (reqUrl.startsWith("https://r.jina.ai/") || reqUrl.startsWith("https://web.archive.org/")) {
        throw makeAxiosError("Forbidden", { status: 403 });
      }
      throw new Error(`Should not have requested unsafe redirect ${reqUrl}`);
    }
  });

  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.error.status, 403);
    assert.equal(res.error.body.errorType, "blocked");
  }
});

test("Security (Phase 1): proxy-image enforces public URLs, safe redirects, image MIME, and size cap", async () => {
  const publicLookup = async () => [{ address: "93.184.216.34" }];

  // Private IP literal blocked
  const privRes = await fetchSafeProxyImage("http://127.0.0.1:8080/secret.png");
  assert.equal(privRes.ok, false);
  if (!privRes.ok) assert.equal(privRes.status, 400);

  // DNS rebinding blocked
  const dnsRes = await fetchSafeProxyImage("https://internal.example.test/img.png", {
    lookupFn: async () => [{ address: "10.0.0.2" }]
  });
  assert.equal(dnsRes.ok, false);
  if (!dnsRes.ok) assert.equal(dnsRes.status, 400);

  // Redirect to private IP blocked
  const redirRes = await fetchSafeProxyImage("https://example.com/hop.png", {
    lookupFn: publicLookup,
    httpGet: async () => ({
      status: 302,
      data: { destroy: () => {} },
      headers: { location: "http://127.0.0.1/admin" }
    })
  });
  assert.equal(redirRes.ok, false);
  if (!redirRes.ok) assert.equal(redirRes.status, 403);

  // Non-image MIME rejected (415)
  let destroyed = false;
  const htmlRes = await fetchSafeProxyImage("https://example.com/not-image", {
    lookupFn: publicLookup,
    httpGet: async () => ({
      status: 200,
      data: { destroy: () => { destroyed = true; } },
      headers: { "content-type": "text/html; charset=utf-8" }
    })
  });
  assert.equal(htmlRes.ok, false);
  assert.equal(destroyed, true);
  if (!htmlRes.ok) assert.equal(htmlRes.status, 415);

  // Oversized image rejected (413)
  const bigRes = await fetchSafeProxyImage("https://example.com/huge.png", {
    lookupFn: publicLookup,
    httpGet: async () => ({
      status: 200,
      data: { destroy: () => {} },
      headers: { "content-type": "image/png", "content-length": String(20 * 1024 * 1024) }
    })
  });
  assert.equal(bigRes.ok, false);
  if (!bigRes.ok) assert.equal(bigRes.status, 413);

  // Valid public image passes
  const okRes = await fetchSafeProxyImage("https://example.com/photo.webp", {
    lookupFn: publicLookup,
    httpGet: async () => ({
      status: 200,
      data: { pipe: () => {} },
      headers: { "content-type": "image/webp", "content-length": "1024" }
    })
  });
  assert.equal(okRes.ok, true);
  if (okRes.ok) assert.equal(okRes.contentType, "image/webp");
});

test("Phase 2: TTL LRU cache serves cached article and supports forceRefresh", async () => {
  const publicLookup = async () => [{ address: "93.184.216.34" }];
  const cache = new TtlLruCache<ExtractedArticle>(10, 60_000);
  let networkCalls = 0;

  const httpGet = async () => {
    networkCalls += 1;
    const label = networkCalls === 1 ? "First Fetch" : "Refreshed Fetch";
    return {
      status: 200,
      data: `<html><head><title>${label}</title></head><body><article><h1>${label}</h1><p>${"Readable body text for cache testing. ".repeat(18)}</p></article></body></html>`,
      headers: { "content-type": "text/html" }
    };
  };

  const first = await extractArticlePipeline("https://example.com/cached-post/", {
    lookupFn: publicLookup,
    httpGet,
    cache
  });
  assert.equal(first.ok, true);
  assert.equal(networkCalls, 1);

  // Normalized key (without trailing slash) hits cache without calling httpGet
  const second = await extractArticlePipeline("https://example.com/cached-post", {
    lookupFn: publicLookup,
    httpGet,
    cache
  });
  assert.equal(second.ok, true);
  assert.equal(networkCalls, 1);
  if (second.ok) assert.match(second.article.title, /First Fetch/);

  // forceRefresh bypasses cache and updates entry
  const refreshed = await extractArticlePipeline("https://example.com/cached-post", {
    lookupFn: publicLookup,
    httpGet,
    cache,
    forceRefresh: true
  });
  assert.equal(refreshed.ok, true);
  assert.equal(networkCalls, 2);
  if (refreshed.ok) assert.match(refreshed.article.title, /Refreshed Fetch/);
});

test("Phase 2: AbortController latency budget aborts slow requests with 504", async () => {
  const publicLookup = async () => [{ address: "93.184.216.34" }];
  let observedSignalAborted = false;

  const res = await extractArticlePipeline("https://example.com/slow-budget", {
    lookupFn: publicLookup,
    budgetMs: 25,
    httpGet: (_url, config) =>
      new Promise((_resolve, reject) => {
        const signal = config?.signal;
        if (signal?.aborted) {
          observedSignalAborted = true;
          return reject(makeAxiosError("aborted", { code: "ERR_CANCELED" }));
        }
        signal?.addEventListener("abort", () => {
          observedSignalAborted = true;
          reject(makeAxiosError("aborted", { code: "ERR_CANCELED" }));
        });
      })
  });

  assert.equal(observedSignalAborted, true);
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.error.status, 504);
    assert.equal(res.error.body.errorType, "timeout");
  }
});

test("Phase 2: Stage C (Jina) and Stage D (Archive) race in parallel and recover cleanly", async () => {
  const publicLookup = async () => [{ address: "93.184.216.34" }];

  const res = await extractArticlePipeline("https://example.com/race-fallback", {
    lookupFn: publicLookup,
    httpGet: async (url) => {
      if (url === "https://example.com/race-fallback") {
        throw makeAxiosError("Forbidden", { status: 403 });
      }
      if (url.startsWith("https://r.jina.ai/")) {
        throw makeAxiosError("Blocked by Jina upstream", { status: 403 });
      }
      if (url.startsWith("https://web.archive.org/web/2/")) {
        return {
          status: 200,
          data: `<html><head><title>Archived Recovery</title></head><body><article><h1>Archived Recovery</h1><p>${"Recovered archived paragraph content for parallel race validation. ".repeat(15)}</p></article></body></html>`,
          headers: { "content-type": "text/html" }
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    }
  });

  assert.equal(res.ok, true);
  if (res.ok) {
    assertValidExtractedArticle(res.article, "https://example.com/race-fallback");
    assert.match(res.article.title, /Archived Recovery/);
  }
});

test("Phase 2: SlidingWindowRateLimiter enforces per-IP limits and resets after window", () => {
  const limiter = new SlidingWindowRateLimiter(2, 1000);
  const t0 = 10_000;

  assert.equal(limiter.check("1.2.3.4", t0).allowed, true);
  assert.equal(limiter.check("1.2.3.4", t0 + 100).allowed, true);

  const blocked = limiter.check("1.2.3.4", t0 + 200);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSec, 1);

  // Separate IP is unaffected
  assert.equal(limiter.check("5.6.7.8", t0 + 200).allowed, true);

  // After window elapses, requests are allowed again
  assert.equal(limiter.check("1.2.3.4", t0 + 1001).allowed, true);
});

test("Phase 3: Medium older-post RSS miss falls through cleanly and Substack non-host probes are negative-cached", async () => {
  const publicLookup = async () => [{ address: "93.184.216.34" }];

  // Medium RSS returns 200 OK XML with newer posts only -> falls through to Stage B without error
  const mediumRes = await extractArticlePipeline("https://medium.com/@author/old-story-deadbeef1234", {
    lookupFn: publicLookup,
    httpGet: async (url) => {
      if (url.includes("medium.com/feed/")) {
        return {
          status: 200,
          data: `<rss><channel><item><title>Newer Story</title><link>https://medium.com/@author/new-story-9999</link><guid>9999</guid></item></channel></rss>`,
          headers: { "content-type": "application/xml" }
        };
      }
      if (url === "https://medium.com/@author/old-story-deadbeef1234") {
        return {
          status: 200,
          data: `<html><head><title>Old Story Recovered</title></head><body><article><h1>Old Story Recovered</h1><p>${"Full story content recovered cleanly on direct fallback. ".repeat(14)}</p></article></body></html>`,
          headers: { "content-type": "text/html" }
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    }
  });
  assert.equal(mediumRes.ok, true);
  if (mediumRes.ok) assert.match(mediumRes.article.title, /Old Story Recovered/);

  // Non-Substack /p/ host returning 404 on API probe gets negative-cached
  const nonSubstackCache = new TtlLruCache<boolean>(50, 60_000);
  let substackProbeCount = 0;

  const substackHttpGet = async (url: string) => {
    if (url.includes("/api/v1/posts/")) {
      substackProbeCount += 1;
      throw makeAxiosError("Not Found", { status: 404 });
    }
    return {
      status: 200,
      data: `<html><head><title>Normal Blog</title></head><body><article><h1>Normal Blog</h1><p>${"Standard HTML blog post content with a /p/ path. ".repeat(14)}</p></article></body></html>`,
      headers: { "content-type": "text/html" }
    };
  };

  const p1 = await extractArticlePipeline("https://blog.example.org/p/first-post", {
    lookupFn: publicLookup,
    httpGet: substackHttpGet,
    nonSubstackCache
  });
  assert.equal(p1.ok, true);
  assert.equal(substackProbeCount, 1);

  const p2 = await extractArticlePipeline("https://blog.example.org/p/second-post", {
    lookupFn: publicLookup,
    httpGet: substackHttpGet,
    nonSubstackCache
  });
  assert.equal(p2.ok, true);
  assert.equal(substackProbeCount, 1, "Expected second /p/ request on cached non-Substack host to skip API probe");
});

test("Phase 4: IndexedDB store migrates legacy localStorage articles and supports save/delete/clear", async () => {
  const storeMap = new Map<string, any>();
  const legacyStorage = new Map<string, string>();
  const prevWindow = (globalThis as any).window;

  legacyStorage.set(
    "clean_web_reader_saved_articles_v1",
    JSON.stringify([
      {
        id: "https://example.com/legacy",
        title: "Legacy Article",
        author: "Author",
        image: "",
        publishedAt: "",
        contentHtml: "<p>Legacy offline body</p>",
        url: "https://example.com/legacy",
        wordCount: 3,
        readingTime: 1,
        savedAt: 1000
      }
    ])
  );

  (globalThis as any).window = {
    localStorage: {
      getItem: (k: string) => legacyStorage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        legacyStorage.set(k, v);
      },
      removeItem: (k: string) => {
        legacyStorage.delete(k);
      }
    }
  };

  const mockIdbFactory = {
    open: () => {
      const req: any = {
        result: {
          objectStoreNames: { contains: () => true },
          createObjectStore: () => ({ createIndex: () => {} }),
          close: () => {},
          transaction: () => {
            let scheduledComplete = false;
            const scheduleComplete = () => {
              if (scheduledComplete) return;
              scheduledComplete = true;
              setTimeout(() => tx.oncomplete?.(), 0);
            };
            const tx: any = {
              oncomplete: null,
              onerror: null,
              onabort: null,
              objectStore: () => ({
                getAll: () => {
                  const r: any = { result: Array.from(storeMap.values()), onsuccess: null, onerror: null };
                  queueMicrotask(() => {
                    r.onsuccess?.();
                    scheduleComplete();
                  });
                  return r;
                },
                put: (item: any) => {
                  storeMap.set(item.id, item);
                  scheduleComplete();
                },
                delete: (id: string) => {
                  storeMap.delete(id);
                  scheduleComplete();
                },
                clear: () => {
                  storeMap.clear();
                  scheduleComplete();
                }
              })
            };
            return tx;
          }
        },
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
        onblocked: null
      };
      queueMicrotask(() => req.onsuccess?.());
      return req;
    }
  } as unknown as IDBFactory;

  try {
    const initial = await initSavedArticlesStore(mockIdbFactory);
    assert.equal(initial.length, 1);
    assert.equal(initial[0].title, "Legacy Article");
    assert.equal(legacyStorage.has("clean_web_reader_saved_articles_v1"), false);

    const afterSave = await saveArticleToDb(
      {
        title: "New IDB Article",
        author: "Writer",
        image: "",
        publishedAt: "",
        contentHtml: "<p>Fresh body</p>",
        url: "https://example.com/fresh",
        wordCount: 2,
        readingTime: 1
      },
      mockIdbFactory
    );
    assert.equal(afterSave.length, 2);
    assert.equal(afterSave[0].title, "New IDB Article");

    const afterDelete = await deleteSavedArticleFromDb("https://example.com/legacy", mockIdbFactory);
    assert.equal(afterDelete.length, 1);
    assert.equal(afterDelete[0].title, "New IDB Article");

    await clearAllSavedArticlesFromDb(mockIdbFactory);
    assert.equal(storeMap.size, 0);
  } finally {
    (globalThis as any).window = prevWindow;
  }
});

test("Audit fixes: DNS fail-closed, Stage A redirect SSRF block, and case-sensitive cache keys", async () => {
  // DNS failure fails closed
  const dnsErrorRes = await assertPublicHttpUrl("https://broken.example.test/post", async () => {
    throw makeAxiosError("ENOTFOUND", { code: "ENOTFOUND" });
  });
  assert.equal(dnsErrorRes.valid, false);
  assert.equal(dnsErrorRes.errorType, "network_error");

  // DNS check returns resolvedIp for socket pinning
  const dnsOkRes = await assertPublicHttpUrl("https://ok.example.test/PostA", publicLookup);
  assert.equal(dnsOkRes.valid, true);
  assert.equal(dnsOkRes.resolvedIp, "93.184.216.34");

  // Stage A Substack /p/ custom host redirect to private IP is blocked by fetchWithSafeRedirects
  let reachedMetadata = false;
  const stageARedir = await extractArticlePipeline("https://custom.example.org/p/trap", {
    lookupFn: publicLookup,
    httpGet: async (reqUrl) => {
      if (reqUrl.includes("169.254.169.254")) {
        reachedMetadata = true;
      }
      if (reqUrl.includes("/api/v1/posts/trap")) {
        return {
          status: 302,
          data: "",
          headers: { location: "http://169.254.169.254/latest/meta-data/" }
        };
      }
      return {
        status: 200,
        headers: { "content-type": "text/html" },
        data: `<html><head><title>Safe Page</title></head><body><article><h1>Safe Page</h1><p>${"Fallback direct HTML still works safely without calling internal IP. ".repeat(12)}</p></article></body></html>`
      };
    }
  });
  assert.equal(reachedMetadata, false);
  assert.equal(stageARedir.ok, true);

  // Case-sensitive paths and query params are preserved
  assert.notEqual(
    normalizeCacheKey("https://EXAMPLE.COM/PostA?id=AbC&utm_source=newsletter"),
    normalizeCacheKey("https://example.com/posta?id=abc")
  );
  assert.equal(
    normalizeCacheKey("https://EXAMPLE.COM/PostA/?id=AbC&utm_source=newsletter"),
    "https://example.com/PostA?id=AbC"
  );
});

test("Audit fixes: hero div preservation, iframe stripping, Medium empty link, Cheerio fallback, and race abort", async () => {
  // Wrapper <div> text survives hero deduplication and Cheerio extracts body
  const htmlWithSharedDiv = `
    <html>
      <head>
        <title>Shared Wrapper Div</title>
        <meta property="og:image" content="https://cdn.example.com/1" />
      </head>
      <body>
        <article>
          <div>
            <img src="https://cdn.example.com/1" />
            <p>${"This paragraph shares a div wrapper with the lead image and must remain intact. ".repeat(10)}</p>
          </div>
        </article>
      </body>
    </html>
  `;
  const cheerioRes = runCheerioExtraction(htmlWithSharedDiv, "https://example.com/shared-div");
  assert.ok(cheerioRes.article);
  assert.match(cheerioRes.article.contentHtml, /must remain intact/);

  // Substack strips <iframe> tags
  const subIframe = await extractArticlePipeline("https://pub.substack.com/p/iframe-test", {
    lookupFn: publicLookup,
    httpGet: async () => ({
      status: 200,
      data: {
        title: "Iframe Test",
        body_html: `<iframe src="https://tracker.example/embed"></iframe><p>${"Clean content with no embedded tracking frames left behind. ".repeat(12)}</p>`
      }
    })
  });
  assert.equal(subIframe.ok, true);
  if (subIframe.ok) {
    assert.equal(subIframe.article.contentHtml.includes("<iframe"), false);
  }

  // Medium empty <link> does not falsely match unrelated item
  const medEmptyLink = await extractArticlePipeline("https://medium.com/@author/wanted-story-9999eeee", {
    lookupFn: publicLookup,
    httpGet: async (url) => {
      if (url.includes("medium.com/feed/")) {
        return {
          status: 200,
          data: `<rss><channel><item><title>Wrong Unrelated Story</title><guid>other-id</guid><content:encoded><![CDATA[<p>${"Wrong story text ".repeat(20)}</p>]]></content:encoded></item></channel></rss>`
        };
      }
      return {
        status: 200,
        headers: { "content-type": "text/html" },
        data: `<html><head><title>Wanted Story</title></head><body><article><h1>Wanted Story</h1><p>${"Correct requested story loaded via direct fallback. ".repeat(14)}</p></article></body></html>`
      };
    }
  });
  assert.equal(medEmptyLink.ok, true);
  if (medEmptyLink.ok) {
    assert.match(medEmptyLink.article.title, /Wanted Story/);
  }

  // Losing Stage C/D branch is aborted when winner resolves first
  let jinaSignalAborted = false;
  const raceAbort = await extractArticlePipeline("https://example.com/abort-loser", {
    lookupFn: publicLookup,
    httpGet: (url, config) => {
      if (url === "https://example.com/abort-loser") {
        return Promise.reject(makeAxiosError("Forbidden", { status: 403 }));
      }
      if (url.startsWith("https://r.jina.ai/")) {
        return new Promise((_resolve, reject) => {
          config?.signal?.addEventListener("abort", () => {
            jinaSignalAborted = true;
            reject(makeAxiosError("aborted", { code: "ERR_CANCELED" }));
          });
        });
      }
      if (url.startsWith("https://web.archive.org/web/2/")) {
        return Promise.resolve({
          status: 200,
          data: `<html><head><title>Fast Archive</title></head><body><article><h1>Fast Archive</h1><p>${"Archive recovered immediately and aborted slow Jina request. ".repeat(12)}</p></article></body></html>`,
          headers: { "content-type": "text/html" }
        });
      }
      return Promise.reject(new Error(`Unexpected URL ${url}`));
    }
  });
  assert.equal(raceAbort.ok, true);
  assert.equal(jinaSignalAborted, true);
});

async function dispatchExpress(
  app: ReturnType<typeof createApp>,
  method: string,
  url: string,
  opts?: { body?: unknown; headers?: Record<string, string> }
): Promise<{ status: number; headers: Record<string, string | string[] | number | undefined>; bodyText: string }> {
  return new Promise((resolve, reject) => {
    const rawBody = opts?.body !== undefined ? JSON.stringify(opts.body) : "";
    const socket = new Duplex({
      read() {},
      write(_chunk, _enc, cb) {
        cb();
      }
    }) as any;
    socket.remoteAddress = "10.0.0.1";

    const req = new http.IncomingMessage(socket);
    req.method = method;
    req.url = url;
    req.headers = {
      ...(opts?.headers || {}),
      ...(rawBody
        ? {
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(rawBody))
          }
        : {})
    };
    if (rawBody) {
      req.push(rawBody);
    }
    req.push(null);

    const res = new http.ServerResponse(req);
    const chunks: Buffer[] = [];
    (res as any).write = (chunk: any, encOrCb?: any, cb?: () => void) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      const callback = typeof encOrCb === "function" ? encOrCb : cb;
      if (callback) queueMicrotask(callback);
      return true;
    };
    (res as any).end = (chunk?: any, encOrCb?: any, cb?: () => void) => {
      if (chunk && typeof chunk !== "function") {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const callback =
        typeof chunk === "function" ? chunk : typeof encOrCb === "function" ? encOrCb : cb;
      if (callback) queueMicrotask(callback);
      resolve({
        status: res.statusCode,
        headers: res.getHeaders(),
        bodyText: Buffer.concat(chunks).toString("utf8")
      });
      return res;
    };

    (app as any)(req, res, (err: any) => {
      if (err) {
        reject(err);
      } else if (!res.writableEnded) {
        res.statusCode = 404;
        res.end();
      }
    });
  });
}

test("Audit fixes: createApp HTTP routes enforce per-IP rate limits (with trustProxy) and Retry-After", async () => {
  const app = createApp({
    lookupFn: publicLookup,
    trustProxy: 1,
    articleRateLimiter: new SlidingWindowRateLimiter(1, 60_000),
    imageRateLimiter: new SlidingWindowRateLimiter(1, 60_000),
    httpGet: async () => ({
      status: 200,
      headers: { "content-type": "text/html" },
      data: `<html><head><title>Route OK</title></head><body><article><h1>Route OK</h1><p>${"Express route integration test article content. ".repeat(14)}</p></article></body></html>`
    })
  });

  const first = await dispatchExpress(app, "POST", "/api/fetch-article", {
    body: { url: "https://example.com/route-test" },
    headers: { "x-forwarded-for": "203.0.113.10" }
  });
  assert.equal(first.status, 200);

  // Same client IP hits 429 + Retry-After
  const limited = await dispatchExpress(app, "POST", "/api/fetch-article", {
    body: { url: "https://example.com/route-test" },
    headers: { "x-forwarded-for": "203.0.113.10" }
  });
  assert.equal(limited.status, 429);
  assert.ok(limited.headers["retry-after"]);

  // Distinct forwarded IP succeeds because trustProxy is enabled
  const otherIp = await dispatchExpress(app, "POST", "/api/fetch-article", {
    body: { url: "https://example.com/route-test" },
    headers: { "x-forwarded-for": "203.0.113.99" }
  });
  assert.equal(otherIp.status, 200);
});

test("Review fixes: DOMPurify strips style/form/iframe tags and style attribute; proxy-image enforces 429 and chunked 10 MB limit", async () => {
  const { window } = new JSDOM("");
  const DOMPurify = createDOMPurify(window as any);
  const dirty =
    '<style>body{display:none}</style><form action="https://evil.test"><input name="x"/><button>Go</button></form><iframe src="https://evil.test"></iframe><p style="position:fixed" class="lead">Safe paragraph</p>';
  const sanitized = String(DOMPurify.sanitize(dirty, ARTICLE_SANITIZE_CONFIG));
  assert.equal(sanitized.includes("<style"), false);
  assert.equal(sanitized.includes("<form"), false);
  assert.equal(sanitized.includes("<input"), false);
  assert.equal(sanitized.includes("<button"), false);
  assert.equal(sanitized.includes("<iframe"), false);
  assert.equal(sanitized.includes("style="), false);
  assert.match(sanitized, /Safe paragraph/);

  let destroyedStream = false;
  const app = createApp({
    lookupFn: publicLookup,
    imageRateLimiter: new SlidingWindowRateLimiter(1, 60_000),
    httpGet: async () => {
      const stream = new Readable({ read() {} });
      const origDestroy = stream.destroy.bind(stream);
      (stream as any).destroy = (...args: any[]) => {
        destroyedStream = true;
        return origDestroy(...args);
      };
      queueMicrotask(() => {
        stream.push(Buffer.alloc(6 * 1024 * 1024));
        stream.push(Buffer.alloc(5 * 1024 * 1024));
        stream.push(null);
      });
      return {
        status: 200,
        headers: { "content-type": "image/png" },
        data: stream
      };
    }
  });

  // Chunked > 10 MB stream triggers stream destruction
  await new Promise<void>((resolve) => {
    const sock = new Duplex({ read() {}, write(_c, _e, cb) { cb(); } }) as any;
    sock.remoteAddress = "10.0.0.1";
    const req = new http.IncomingMessage(sock);
    req.method = "GET";
    req.url = "/api/proxy-image?url=https%3A%2F%2Fexample.com%2Fhuge.png";
    req.push(null);
    const res = new http.ServerResponse(req);
    (res as any).write = () => true;
    (res as any).destroy = () => {
      resolve();
      return res;
    };
    (res as any).end = () => {
      resolve();
      return res;
    };
    (app as any)(req, res, () => {});
  });
  assert.equal(destroyedStream, true);

  // Second request from same IP hits 429 on /api/proxy-image
  const imgLimited = await dispatchExpress(app, "GET", "/api/proxy-image?url=https%3A%2F%2Fexample.com%2Fa.png");
  assert.equal(imgLimited.status, 429);
  assert.ok(imgLimited.headers["retry-after"]);
});

test("Review fixes: credentialed URLs rejected, transition IPv6 blocked, Jina/Archive 302 SSRF blocked, metadata coerced, and rate-limiter retains blocked keys", async () => {
  // Embedded credentials rejected
  const credRes = await assertPublicHttpUrl("https://user:pass@example.com/post", publicLookup);
  assert.equal(credRes.valid, false);

  // Special IPv4 & IPv6 transition ranges blocked
  for (const badIp of ["64:ff9b::a9fe:a9fe", "::ffff:0:7f00:1", "::7f00:1", "198.18.0.1", "224.0.0.1"]) {
    assert.equal(isPrivateOrInternalIp(badIp), true, `Expected ${badIp} to be rejected`);
  }

  // Jina & Archive redirects to internal IP are blocked via fetchWithSafeRedirects
  let hitInternal = false;
  const fallbackRedir = await extractArticlePipeline("https://example.com/fallback-redir", {
    lookupFn: publicLookup,
    httpGet: async (url) => {
      if (url.includes("169.254.169.254")) hitInternal = true;
      if (url === "https://example.com/fallback-redir") throw makeAxiosError("Forbidden", { status: 403 });
      if (url.startsWith("https://r.jina.ai/") || url.startsWith("https://web.archive.org/")) {
        return {
          status: 302,
          data: "",
          headers: { location: "http://169.254.169.254/latest/meta-data/" }
        };
      }
      throw new Error(`Unexpected URL ${url}`);
    }
  });
  assert.equal(hitInternal, false);
  assert.equal(fallbackRedir.ok, false);

  // Non-string Substack JSON metadata coerces to strings cleanly, and non-string stored records are rejected
  const subNonString = await extractArticlePipeline("https://example.org/p/weird-json", {
    lookupFn: publicLookup,
    httpGet: async () => ({
      status: 200,
      data: {
        title: { bad: 1 },
        publishedBylines: [{ name: ["bad"] }],
        post_date: 12345,
        body_html: `<p>${"Valid body words even when metadata fields are malformed JSON types. ".repeat(10)}</p>`
      }
    })
  });
  assert.equal(subNonString.ok, true);
  if (subNonString.ok) {
    assertValidExtractedArticle(subNonString.article, "https://example.org/p/weird-json");
  }
  assert.equal(isValidSavedArticle({ id: "1", title: { bad: 1 }, contentHtml: "<p>ok</p>" }), false);

  // Rate limiter refreshes blocked keys so key churn does not evict blocked attacker
  const limiter = new SlidingWindowRateLimiter(1, 60_000, 3);
  assert.equal(limiter.check("attacker", 1000).allowed, true);
  assert.equal(limiter.check("attacker", 1010).allowed, false);
  assert.equal(limiter.check("other1", 1020).allowed, true);
  assert.equal(limiter.check("other2", 1030).allowed, true);
  assert.equal(limiter.check("attacker", 1040).allowed, false);
  assert.equal(limiter.check("other3", 1050).allowed, true);
  assert.equal(limiter.check("attacker", 1060).allowed, false);

  // Variant query ?source= is preserved in cache key
  assert.notEqual(
    normalizeCacheKey("https://example.com/post?source=a"),
    normalizeCacheKey("https://example.com/post?source=b")
  );
});

test("Review fixes: deleteSavedArticleFromDb also deletes legacy localStorage fallback entry", async () => {
  const legacyStorage = new Map<string, string>();
  const prevWindow = (globalThis as any).window;
  (globalThis as any).window = {
    localStorage: {
      getItem: (k: string) => legacyStorage.get(k) ?? null,
      setItem: (k: string, v: string) => { legacyStorage.set(k, v); },
      removeItem: (k: string) => { legacyStorage.delete(k); }
    }
  };
  try {
    saveArticleToStorage({
      title: "Fallback Item",
      author: "A",
      image: "",
      publishedAt: "",
      contentHtml: "<p>body</p>",
      url: "https://example.com/fallback-item",
      wordCount: 1,
      readingTime: 1
    });
    assert.equal(legacyStorage.has("clean_web_reader_saved_articles_v1"), true);
    await deleteSavedArticleFromDb("https://example.com/fallback-item");
    const parsed = JSON.parse(legacyStorage.get("clean_web_reader_saved_articles_v1") || "[]");
    assert.equal(parsed.length, 0);
  } finally {
    (globalThis as any).window = prevWindow;
  }
});

test("Enhancements Phase 1: articleToMarkdown and buildMarkdownFilename convert structured article HTML cleanly", () => {
  assert.equal(buildMarkdownFilename("  Hello: World / Guide?  "), "hello-world-guide.md");
  assert.equal(buildMarkdownFilename("!!!"), "article.md");

  const parser = new JSDOM("").window.DOMParser as unknown as typeof DOMParser;
  const md = articleToMarkdown(
    {
      title: "Sample Post",
      author: "Ada Lovelace",
      image: "",
      publishedAt: "2026-05-01",
      url: "https://example.com/posts/sample",
      wordCount: 42,
      readingTime: 1,
      contentHtml: `
        <h2>Overview</h2>
        <p>Read <strong>bold</strong>, <em>italic</em>, <code>inline()</code>, and <a href="https://example.com/docs">docs</a>.</p>
        <blockquote><p>Quoted wisdom</p></blockquote>
        <ul>
          <li>First item
            <ul><li>Nested bullet</li></ul>
          </li>
          <li>Second item</li>
        </ul>
        <pre><code class="language-ts">const x = 1;</code></pre>
        <table>
          <thead><tr><th>Key</th><th>Val</th></tr></thead>
          <tbody><tr><td>A</td><td>1</td></tr></tbody>
        </table>
        <figure>
          <img src="https://example.com/pic.png" alt="Diagram" />
          <figcaption>Figure 1</figcaption>
        </figure>
      `
    },
    parser
  );

  assert.match(md, /^# Sample Post/);
  assert.match(md, /\*By Ada Lovelace · 2026-05-01\*/);
  assert.match(md, /Source: https:\/\/example\.com\/posts\/sample/);
  assert.match(md, /## Overview/);
  assert.match(md, /\*\*bold\*\*, \*italic\*, `inline\(\)`, and \[docs\]\(https:\/\/example\.com\/docs\)/);
  assert.match(md, /> Quoted wisdom/);
  assert.match(md, /- First item\n  - Nested bullet\n- Second item/);
  assert.match(md, /```ts\nconst x = 1;\n```/);
  assert.match(md, /\| Key \| Val \|\n\| --- \| --- \|\n\| A \| 1 \|/);
  assert.match(md, /!\[Diagram\]\(https:\/\/example\.com\/pic\.png\)\n\n\*Figure 1\*/);
});

test("Enhancements Phase 1: scroll progress updates clamp bounds and deleted articles restore intact", async () => {
  const storeMap = new Map<string, any>();
  const prevWindow = (globalThis as any).window;
  (globalThis as any).window = undefined;

  const mockIdbFactory = {
    open: () => {
      const req: any = {
        result: {
          objectStoreNames: { contains: () => true },
          createObjectStore: () => ({ createIndex: () => {} }),
          close: () => {},
          transaction: () => {
            let scheduledComplete = false;
            const scheduleComplete = () => {
              if (scheduledComplete) return;
              scheduledComplete = true;
              setTimeout(() => tx.oncomplete?.(), 0);
            };
            const tx: any = {
              oncomplete: null,
              onerror: null,
              onabort: null,
              objectStore: () => ({
                getAll: () => {
                  const r: any = { result: Array.from(storeMap.values()), onsuccess: null, onerror: null };
                  queueMicrotask(() => {
                    r.onsuccess?.();
                    scheduleComplete();
                  });
                  return r;
                },
                put: (item: any) => {
                  storeMap.set(item.id, item);
                  scheduleComplete();
                },
                delete: (id: string) => {
                  storeMap.delete(id);
                  scheduleComplete();
                },
                clear: () => {
                  storeMap.clear();
                  scheduleComplete();
                }
              })
            };
            return tx;
          }
        },
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
        onblocked: null
      };
      queueMicrotask(() => req.onsuccess?.());
      return req;
    }
  } as unknown as IDBFactory;

  try {
    const savedList = await saveArticleToDb(
      {
        title: "Scroll & Undo Target",
        author: "Tester",
        image: "",
        publishedAt: "",
        contentHtml: "<p>Body content</p>",
        url: "https://example.com/scroll-target",
        wordCount: 2,
        readingTime: 1
      },
      mockIdbFactory
    );
    assert.equal(savedList.length, 1);
    const originalSavedAt = savedList[0].savedAt;

    const updated = await updateArticleScrollProgress("https://example.com/scroll-target", 63.6, mockIdbFactory);
    assert.equal(updated.length, 1);
    assert.equal(updated[0].lastScrollPercent, 64);
    assert.equal(updated[0].savedAt, originalSavedAt);

    const clamped = await updateArticleScrollProgress("https://example.com/scroll-target", 145, mockIdbFactory);
    assert.equal(clamped[0].lastScrollPercent, 100);

    const deletedSnapshot = clamped[0];
    const afterDelete = await deleteSavedArticleFromDb(deletedSnapshot.id, mockIdbFactory);
    assert.equal(afterDelete.length, 0);

    const restored = await restoreSavedArticleInDb(deletedSnapshot, mockIdbFactory);
    assert.equal(restored.length, 1);
    assert.equal(restored[0].id, deletedSnapshot.id);
    assert.equal(restored[0].savedAt, originalSavedAt);
    assert.equal(restored[0].lastScrollPercent, 100);
    assert.equal(isValidSavedArticle(restored[0]), true);
  } finally {
    (globalThis as any).window = prevWindow;
  }
});

test("Enhancements Phase 2: plainText extraction, favorite/archive triage flags, and preservation on re-save", async () => {
  const plain = extractPlainTextFromHtml(
    "<h2>Architecture &amp; Latency</h2><script>secret()</script><p>Calm&nbsp;reading &#8212; &quot;fast&quot;</p>"
  );
  assert.equal(plain, 'Architecture & Latency Calm reading \u2014 "fast"');

  const storeMap = new Map<string, any>();
  const prevWindow = (globalThis as any).window;
  (globalThis as any).window = undefined;

  const mockIdbFactory = {
    open: () => {
      const req: any = {
        result: {
          objectStoreNames: { contains: () => true },
          createObjectStore: () => ({ createIndex: () => {} }),
          close: () => {},
          transaction: () => {
            let scheduledComplete = false;
            const scheduleComplete = () => {
              if (scheduledComplete) return;
              scheduledComplete = true;
              setTimeout(() => tx.oncomplete?.(), 0);
            };
            const tx: any = {
              oncomplete: null,
              onerror: null,
              onabort: null,
              objectStore: () => ({
                getAll: () => {
                  const r: any = { result: Array.from(storeMap.values()), onsuccess: null, onerror: null };
                  queueMicrotask(() => {
                    r.onsuccess?.();
                    scheduleComplete();
                  });
                  return r;
                },
                put: (item: any) => {
                  storeMap.set(item.id, item);
                  scheduleComplete();
                },
                delete: (id: string) => {
                  storeMap.delete(id);
                  scheduleComplete();
                },
                clear: () => {
                  storeMap.clear();
                  scheduleComplete();
                }
              })
            };
            return tx;
          }
        },
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
        onblocked: null
      };
      queueMicrotask(() => req.onsuccess?.());
      return req;
    }
  } as unknown as IDBFactory;

  try {
    const savedList = await saveArticleToDb(
      {
        title: "Offline Triage Article",
        author: "Tester",
        image: "",
        publishedAt: "",
        contentHtml: "<p>Indexed <strong>body phrase</strong> for offline search.</p>",
        url: "https://example.com/triage-item",
        wordCount: 7,
        readingTime: 1
      },
      mockIdbFactory
    );
    assert.equal(savedList[0].plainText, "Indexed body phrase for offline search.");

    const originalSavedAt = savedList[0].savedAt;
    const favorited = await updateArticleFlagsInDb(
      savedList[0].id,
      { isFavorite: true },
      mockIdbFactory
    );
    assert.equal(favorited[0].isFavorite, true);
    assert.equal(favorited[0].savedAt, originalSavedAt);

    const archived = await updateArticleFlagsInDb(
      favorited[0].id,
      { isArchived: true },
      mockIdbFactory
    );
    assert.equal(archived[0].isFavorite, true);
    assert.equal(archived[0].isArchived, true);

    // Refreshing article content keeps favorite & archive triage flags intact
    const refreshed = await saveArticleToDb(
      {
        title: "Offline Triage Article",
        author: "Tester",
        image: "",
        publishedAt: "",
        contentHtml: "<p>Updated searchable paragraph.</p>",
        url: "https://example.com/triage-item",
        wordCount: 3,
        readingTime: 1
      },
      mockIdbFactory
    );
    assert.equal(refreshed[0].isFavorite, true);
    assert.equal(refreshed[0].isArchived, true);
    assert.equal(refreshed[0].plainText, "Updated searchable paragraph.");
    assert.equal(isValidSavedArticle(refreshed[0]), true);
  } finally {
    (globalThis as any).window = prevWindow;
  }
});

test("Enhancements Phase 3: Stage B stream guard destroys non-HTML streams before buffering and enforces 5 MB cap", async () => {
  const seenUrls: string[] = [];
  let nonHtmlDestroyed = false;
  let nonHtmlReadCalled = false;

  const nonHtmlStream = new Readable({
    read() {
      nonHtmlReadCalled = true;
      this.push(Buffer.from("%PDF-1.7 binary payload"));
      this.push(null);
    },
    destroy(err, cb) {
      nonHtmlDestroyed = true;
      cb(err);
    }
  });

  const pdfResult = await extractArticlePipeline("https://example.com/report.pdf", {
    lookupFn: publicLookup,
    httpGet: async (url, config) => {
      seenUrls.push(url);
      assert.equal(config?.responseType, "stream");
      return {
        status: 200,
        headers: { "content-type": "application/pdf" },
        data: nonHtmlStream
      };
    }
  });

  assert.equal(pdfResult.ok, false);
  if (!pdfResult.ok) {
    assert.equal(pdfResult.error.status, 415);
  }
  assert.equal(nonHtmlDestroyed, true);
  assert.equal(nonHtmlReadCalled, false);
  assert.deepEqual(seenUrls, ["https://example.com/report.pdf"]);

  // Oversized chunked HTML stream (> 5 MB) is destroyed mid-stream and returns 413
  let oversizedDestroyed = false;
  let pushedChunks = 0;
  const oneMbChunk = Buffer.alloc(1024 * 1024, "a");
  const oversizedStream = new Readable({
    read() {
      if (pushedChunks < 6) {
        pushedChunks++;
        this.push(oneMbChunk);
      } else {
        this.push(null);
      }
    },
    destroy(err, cb) {
      oversizedDestroyed = true;
      cb(err);
    }
  });

  const bigResult = await extractArticlePipeline("https://example.com/huge-page", {
    lookupFn: publicLookup,
    httpGet: async () => ({
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
      data: oversizedStream
    })
  });

  assert.equal(bigResult.ok, false);
  if (!bigResult.ok) {
    assert.equal(bigResult.error.status, 413);
  }
  assert.equal(oversizedDestroyed, true);

  // Valid streamed HTML chunks assemble and parse cleanly
  const validStream = Readable.from([
    Buffer.from("<!doctype html><html><head><title>Streamed Essay</title></head><body><article>"),
    Buffer.from("<h1>Streamed Essay</h1><p>" + "calm ".repeat(60) + "</p></article></body></html>")
  ]);

  const okStreamResult = await extractArticlePipeline("https://example.com/stream-ok", {
    lookupFn: publicLookup,
    httpGet: async () => ({
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
      data: validStream
    })
  });

  assert.equal(okStreamResult.ok, true);
  if (okStreamResult.ok) {
    assert.equal(okStreamResult.article.title, "Streamed Essay");
    assert.ok(okStreamResult.article.wordCount >= 60);
  }

  // Content-Length > maxBytes rejects immediately before consuming stream
  let headerCapDestroyed = false;
  const headerCapStream = new Readable({
    read() {
      this.push("never read");
      this.push(null);
    },
    destroy(err, cb) {
      headerCapDestroyed = true;
      cb(err);
    }
  });
  const headerGuard = await readHtmlResponseWithGuard(
    {
      status: 200,
      headers: { "content-type": "text/html", "content-length": "99999999" },
      data: headerCapStream
    },
    5 * 1024 * 1024
  );
  assert.equal(headerGuard.ok, false);
  if (!headerGuard.ok) {
    assert.equal(headerGuard.error.status, 413);
  }
  assert.equal(headerCapDestroyed, true);
});

test("Enhancements Phase 4: /api/health, security headers, and document CSP hash for index.html", async () => {
  const realHtml = fs.readFileSync(path.join(process.cwd(), "frontend", "index.html"), "utf8");
  const hashes = computeInlineScriptHashes(realHtml);
  assert.equal(hashes.length, 1);
  assert.match(hashes[0], /^'sha256-[A-Za-z0-9+/=]+'$/);

  const csp = buildDocumentCsp(hashes);
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /object-src 'none'/);
  assert.ok(csp.includes(hashes[0]));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rip-phase4-"));
  try {
    fs.writeFileSync(path.join(tmpDir, "index.html"), realHtml, "utf8");
    fs.writeFileSync(path.join(tmpDir, "app.js"), "console.log('ok');", "utf8");

    const app = createApp({ staticDir: tmpDir });

    const health = await dispatchExpress(app, "GET", "/api/health");
    assert.equal(health.status, 200);
    assert.deepEqual(JSON.parse(health.bodyText), { ok: true });
    assert.equal(health.headers["x-content-type-options"], "nosniff");
    assert.equal(health.headers["x-frame-options"], "DENY");
    assert.equal(health.headers["referrer-policy"], "no-referrer");
    assert.equal(health.headers["x-powered-by"], undefined);

    const apiMissing = await dispatchExpress(app, "GET", "/api/does-not-exist");
    assert.equal(apiMissing.status, 404);

    const rootPage = await dispatchExpress(app, "GET", "/");
    assert.equal(rootPage.status, 200);
    assert.equal(rootPage.headers["x-content-type-options"], "nosniff");
    assert.equal(rootPage.headers["x-frame-options"], "DENY");
    assert.equal(rootPage.headers["content-security-policy"], csp);

    const spaRoute = await dispatchExpress(app, "GET", "/reader/preview");
    assert.equal(spaRoute.status, 200);
    assert.equal(spaRoute.headers["content-security-policy"], csp);

    const jsAsset = await dispatchExpress(app, "GET", "/app.js");
    assert.equal(jsAsset.status, 200);
    assert.equal(jsAsset.headers["x-content-type-options"], "nosniff");
    assert.equal(jsAsset.headers["content-security-policy"], undefined);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
