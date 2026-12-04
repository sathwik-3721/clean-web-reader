# Architecture Overview

## Directory Layout

```text
clean-web-reader/
├── frontend/
│   ├── index.html                  # Document shell, manifest & pre-paint theme script
│   ├── public/                     # Static PWA assets (manifest.webmanifest, sw.js, icons)
│   └── src/
│       ├── App.tsx                 # Top-level reader/library state, shortcuts, ?url= entry
│       ├── main.tsx                # React mount & production Service Worker registration
│       ├── index.css               # Theme tokens (Light/Paper/Dark), editorial typography & motion
│       ├── types.ts                # Frontend interfaces (ArticleData, SavedArticle, preferences)
│       ├── components/             # UI views & primitives (HomeView, SavedLibrary, ReaderToolbar,
│       │                           #   ArticleReader, AppearancePopover, EditorialSelect, Tooltip, Logo)
│       └── utils/                  # storage.ts (IndexedDB + fallback), markdownExport.ts,
│                                   #   sanitizeConfig.ts, favicon.ts
├── server/
│   ├── index.ts                    # Express app, routes (/api/health, /api/fetch-article,
│   │                               #   /api/proxy-image), extractArticlePipeline, startServer
│   ├── adapters.ts                 # Platform adapters (Substack API, Medium RSS, Dev.to API)
│   ├── parsers.ts                  # Readability (JSDOM), Cheerio fallback, Jina Reader proxy
│   └── extractionUtils.ts          # SSRF guards, redirect/stream guards, LRU cache, rate limiter
├── shared/
│   └── urlNormalize.ts             # Shared URL normalization for client & server cache keys
├── tests/
│   └── pipeline.test.ts            # Automated unit & HTTP integration tests
└── docs/                           # Project documentation
```

---

## Article Extraction Pipeline (`POST /api/fetch-article`)

`extractArticlePipeline` in [server/index.ts](../server/index.ts) runs under an `18s` `AbortController` latency budget and caches extracted articles in a `200`-entry, `20`-minute `TtlLruCache`:

1. **URL & DNS Validation**: `assertPublicHttpUrl` rejects non-HTTP(S), embedded credentials, localhost/internal domains, and private/reserved IPv4/IPv6 ranges before connecting.
2. **Stage A — Native Platform Adapters** (`server/adapters.ts`):
   - **Substack** (`/api/v1/posts/:slug`) with negative host caching (`nonSubstackCache`, `60m` TTL) for non-Substack custom domains.
   - **Dev.to** (`https://dev.to/api/articles/:user/:slug`).
   - **Medium** user/publication RSS feeds (`/feed/...`).
3. **Stage B — Streaming Direct Fetch**:
   - Fetches via `fetchWithSafeRedirects(..., { responseType: "stream" })`.
   - `readHtmlResponseWithGuard` checks `Content-Type` (`text/html` / `application/xhtml+xml` -> else HTTP `415`) and `Content-Length` / streamed byte chunks (`> 5 MB` -> HTTP `413`), destroying disallowed streams before buffering.
4. **Stages C & D — Parallel Anti-Bot Fallback Race**:
   - When Stage B is blocked/challenged or times out, races **Jina Reader** (`https://r.jina.ai/...`) and **Internet Archive** (`https://web.archive.org/web/2/...`) in parallel, aborting the slower leg once one recovers a valid article.
5. **Stages E, F & G — Parsing**:
   - Runs **Mozilla Readability** (`JSDOM`), then **Cheerio** semantic fallback, and finally single-run Jina fallback for client-rendered SPAs with insufficient static words.

---

## Client Storage, Search & Offline PWA

- **IndexedDB + Fallback** (`frontend/src/utils/storage.ts`): Automatically saves extracted articles to `read_in_peace_db` (`articles` store) with one-time migration from legacy `localStorage`.
- **Saved Metadata**: Persists `plainText` (HTML-stripped body text for offline full-text search), `lastScrollPercent` (debounced scroll restore), `isFavorite`, and `isArchived` without losing triage flags when refreshing content.
- **PWA Shell (`frontend/public/sw.js`)**: Precaches `/`, `/index.html`, `/manifest.webmanifest`, and icons; serves navigation fallbacks to `/index.html` offline; caches `/api/proxy-image` responses network-first for offline image viewing.
- **Markdown Export (`frontend/src/utils/markdownExport.ts`)**: Converts article DOM structures (headings, lists, code fences, tables, quotes, figures) into clean `.md` downloads with zero extra dependencies.
