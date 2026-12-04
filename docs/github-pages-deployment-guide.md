# GitHub Pages Deployment Guide

**GitHub Pages** hosts static files (`HTML`, `CSS`, `JS`, PWA icons/manifest/Service Worker) for free, directly from your repository.

> [!IMPORTANT]
> GitHub Pages is **static hosting only** — it cannot run the Node.js/Express backend (`server/index.ts`).
> - **Offline / Library / Markdown export** works standalone on GitHub Pages using browser IndexedDB.
> - **Live URL extraction (`POST /api/fetch-article`) & image proxying (`GET /api/proxy-image`)** require setting `VITE_API_BASE_URL` to a separately hosted backend (such as your free Cloudflare Worker API or Docker server) with CORS enabled.

---

## Step 1 — Code Preparations Required for GitHub Pages

Before deploying to a project URL like `https://<username>.github.io/<repo-name>/`, make these four small adjustments:

1. **Support subpath builds in [vite.config.ts](../vite.config.ts)**
   ```ts
   base: process.env.VITE_BASE_PATH || "/",
   ```
2. **Use `import.meta.env.BASE_URL` for PWA paths (`frontend/index.html`, `frontend/src/main.tsx`, `frontend/public/manifest.webmanifest`, `frontend/public/sw.js`)**
   - In [frontend/src/main.tsx](../frontend/src/main.tsx), register the Service Worker using `${import.meta.env.BASE_URL}sw.js` instead of hardcoded `/sw.js`.
   - In [frontend/index.html](../frontend/index.html), use relative asset links (`./manifest.webmanifest`, `./icon-192.png`, `./favicon.svg`).
   - In [frontend/public/manifest.webmanifest](../frontend/public/manifest.webmanifest), use relative `"start_url": "./"`, `"scope": "./"`, and `"./icon-192.png"` icon paths.
   - In [frontend/public/sw.js](../frontend/public/sw.js), resolve shell URLs relative to `self.registration.scope` (`new URL("index.html", self.registration.scope)`).
3. **Allow an external API base URL (`VITE_API_BASE_URL`) + Backend CORS**
   - Prefix `/api/fetch-article` in [frontend/src/App.tsx](../frontend/src/App.tsx) and `/api/proxy-image` in [frontend/src/components/SavedLibrary.tsx](../frontend/src/components/SavedLibrary.tsx) / [frontend/src/components/ArticleReader.tsx](../frontend/src/components/ArticleReader.tsx) with:
     ```ts
     const API_BASE = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/+$/, "");
     ```
   - On your backend host ([server/index.ts](../server/index.ts) or Cloudflare Worker), allow requests from `https://<username>.github.io` via `Access-Control-Allow-Origin` and handle `OPTIONS` preflight for `POST /api/fetch-article`.
   - Ensure document `Content-Security-Policy` `connect-src` (if served with custom headers) includes the external backend origin.
4. **SPA fallback copy (`404.html`)**
   - GitHub Pages has no server-side rewrite rules; copying `dist/index.html` to `dist/404.html` lets SPA routes or `?url=...` links boot cleanly on refresh.

---

## Step 2 — Add GitHub Actions Workflow (`.github/workflows/deploy-pages.yml`)

Create `.github/workflows/deploy-pages.yml`:

```yaml
name: Deploy Frontend to GitHub Pages

on:
  push:
    branches: ["main"]
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

concurrency:
  group: "pages"
  cancel-in-progress: false

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4

      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: "22"
          cache: "npm"

      - name: Install dependencies
        run: npm ci

      - name: Build frontend for GitHub Pages
        env:
          VITE_BASE_PATH: "/${{ github.event.repository.name }}/"
          VITE_API_BASE_URL: "${{ vars.VITE_API_BASE_URL }}"
        run: |
          npx vite build
          cp dist/index.html dist/404.html

      - name: Setup Pages
        uses: actions/configure-pages@v5

      - name: Upload artifact
        uses: actions/upload-pages-artifact@v3
        with:
          path: ./dist

  deploy:
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    runs-on: ubuntu-latest
    needs: build
    steps:
      - name: Deploy to GitHub Pages
        id: deployment
        uses: actions/deploy-pages@v4
```

*(Note: If you attach a custom apex domain via a `CNAME` file in `frontend/public/CNAME`, change `VITE_BASE_PATH` to `"/"`.)*

---

## Step 3 — Enable Pages & Optional Backend Variable on GitHub

1. In your GitHub repository, open **Settings -> Pages** and set **Build and deployment -> Source** to **GitHub Actions**.
2. *(Optional, for live URL extraction)* Open **Settings -> Secrets and variables -> Actions -> Variables**, click **New repository variable**, and set:
   - **Name**: `VITE_API_BASE_URL`
   - **Value**: your deployed API origin (e.g., `https://read-in-peace.<your-subdomain>.workers.dev`)
3. Push to `main` (or trigger **Actions -> Deploy Frontend to GitHub Pages -> Run workflow**).
4. Verify your live site at `https://<username>.github.io/<repo-name>/`:
   - Confirm UI loads with styles, icons, and PWA manifest (`./manifest.webmanifest`) returning `200`.
   - Confirm Service Worker registers at `<repo-name>/sw.js`.
   - If `VITE_API_BASE_URL` is set, test extracting an article and verify CORS headers on `POST <API_BASE>/api/fetch-article`.
