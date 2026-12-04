# Read in Peace — Clean Web Reader

A distraction-free web reader that fetches article URLs, strips away ads, popups, and sidebars, and renders clean long-form content in editorial typography with automatic local offline caching.

## Features

- **Multi-Stage Article Extraction (`POST /api/fetch-article`)**
  - **Platform Adapters**: Native extraction for **Substack** posts, **Dev.to** articles, and **Medium** RSS feeds.
  - **Universal Parsing**: HTML extraction powered by **Mozilla Readability** (`@mozilla/readability` + `jsdom`) with a **Cheerio** semantic fallback.
  - **Resilient Fallbacks**: Automatically falls back to **Jina Reader** (`r.jina.ai`) and the **Internet Archive** (`web.archive.org`) when direct fetches hit anti-bot gates or client-rendered SPAs.
  - **Image Proxy (`GET /api/proxy-image`)**: Streams hotlink-protected or cross-origin images with automatic fallback handling.
  - **Health Probe (`GET /api/health`)**: Returns `{ ok: true }` for container and load-balancer readiness checks.
- **Calm Editorial Reading View**
  - **Themes**: **Light**, **Paper**, and **Dark** color palettes persisted to `localStorage`.
  - **Typography & Layout**: Switch between **Serif** (`Source Serif 4`), **Sans** (`Plus Jakarta Sans`), and **Mono** (`JetBrains Mono`) presets, and adjust font size (`14–26px`), line width (`Compact`, `Standard`, `Wide`), and line spacing (`Tight`, `Balanced`, `Relaxed`).
  - **Reader Utilities**: Auto-generated Table of Contents (`T` to toggle), scroll progress tracking & resume-scroll, **Focus Mode** (`F` to toggle, `Esc` to exit), Copy Clean Text, **Download Markdown (`.md`)**, Share, and print-ready styles.
- **Local-First Offline Library & PWA**
  - Automatically stores extracted articles locally in **IndexedDB** (with automatic `localStorage` fallback/migration), full-text offline search, **Newest / Shortest read / Title** sorting, **Queue / Favorites / Archived** triage, single-article delete **Undo**, `?url=` deep-link loading, and Service Worker app-shell caching.

## Tech Stack

- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS v4, Motion (`motion/react`), Lucide React, DOMPurify
- **Backend**: Express, Axios, `@mozilla/readability`, JSDOM, Cheerio, Marked

## Getting Started

**Prerequisites:** Node.js

1. Install dependencies:

   ```sh
   npm install
   ```

2. Start the development server (Express + Vite middleware on port `3000`):

   ```sh
   npm run dev
   ```

3. Open `http://localhost:3000` in your browser.

### Available Scripts

| Command | Description |
| :--- | :--- |
| `npm run dev` | Run the Express + Vite development server via `tsx server/index.ts` |
| `npm run lint` | Run TypeScript type-checking (`tsc --noEmit`) |
| `npm test` | Run the automated backend & utility test suite (`tsx --test tests/*.test.ts`) |
| `npm run clean` | Remove build outputs (`dist/` and `dist-server/`) |
| `npm run build` | Build the Vite client bundle (`dist/`) and server bundle (`dist-server/server.cjs`) |
| `npm start` | Run the production server (`node dist-server/server.cjs --prod`) |
| `npm run preview` | Preview the Vite production build |

## Docker Deployment

```sh
docker build -t read-in-peace .
docker run -d -p 3000:3000 --name read-in-peace read-in-peace
```

## Environment Variables

No API keys are required to run the app. Only optional runtime flags are read from `process.env`:

- `NODE_ENV` — Set to `production` to serve the built `dist/` bundle instead of Vite dev middleware ([server/index.ts](server/index.ts)).
- `TRUST_PROXY` — Set to `'1'` (or `'true'`) when running behind a reverse proxy so per-IP rate limiting reads the client IP accurately.
- `DISABLE_HMR` — Set to `'true'` to disable Vite HMR and file watching ([vite.config.ts](vite.config.ts#L17-L19)).

## Documentation

- [Architecture Overview](docs/architecture.md) — Directory structure, extraction pipeline stages, IndexedDB storage, and PWA caching
- [Cloudflare Deployment Plan](docs/cloudflare-deployment-plan.md) — Workers Free (`cf` CLI + `cloudflare.config.ts`) + Workers Static Assets plan for your free account
- [GitHub Pages Deployment Guide](docs/github-pages-deployment-guide.md) — Static frontend CI/CD workflow (`deploy-pages.yml`), subpath `base`, and `VITE_API_BASE_URL` setup
- [Security Architecture](docs/security.md) — SSRF DNS-pinning guards, streaming byte/MIME limits, rate limiting, CSP, and DOMPurify rules
- [Development & Operations](docs/development.md) — Setup scripts, shortcuts, environment flags, and Docker execution
