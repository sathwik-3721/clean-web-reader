# Cloudflare Deployment Plan (Workers Free Account)

This plan targets your connected Cloudflare **Free** account inspected via Cloudflare MCP:

- **Account**: `Sathwik3721@gmail.com's Account` (`96e5c2fdddeab3cc54dd0bc13a254ac8`)
- **Plan Status**: Standard / **Workers Free** (`subscriptions: []`, `zones: []`, `existingWorkers: []`, `subdomain: null`)
- **Relevant Free Limits**:
  - `100,000` dynamic Worker requests / day
  - **`10 ms` CPU time** and **`128 MB` memory** per Worker request
  - **`50` subrequests** per Worker request
  - **Unlimited free** static asset requests (`Workers Static Assets`, up to `20,000` files and `25 MiB` per file)

> [!IMPORTANT]
> **Cloudflare Containers require a Workers Paid plan.** Because your connected account has no paid subscriptions, deploying the existing [Dockerfile](../Dockerfile) as a Cloudflare Container is unavailable on the free tier. Deploying natively on **Workers Free + Workers Static Assets** requires swapping out `jsdom` and Express as detailed below.

---

## Plan A (100% Free & Self-Contained): Workers Free + Workers Static Assets via `cf` CLI

Deploy both the built React PWA (`dist/`) and lightweight `/api/*` endpoints into a single Cloudflare Worker on your free `*.workers.dev` subdomain using Cloudflare's `cf` CLI and `cloudflare.config.ts`.

### Phase 1 — Account & CLI Preparation
1. **Claim your free `workers.dev` subdomain** (currently `null` on account `96e5c2fdddeab3cc54dd0bc13a254ac8`):
   - Open **Cloudflare Dashboard -> Workers & Pages** (or run `cf init` / first deploy) to register `<your-subdomain>.workers.dev`.
2. **Install the Cloudflare CLI (`cf`)** (recommended for projects with no `wrangler.jsonc` / `wrangler.toml`):
   ```sh
   npm install -D cf
   cf auth login
   cf auth whoami
   ```

### Phase 2 — Edge-Compatible Extraction Worker (`worker/index.ts`)
Keep `shared/urlNormalize.ts` and stateless platform extractors while replacing Node-only / CPU-heavy dependencies that exceed the **10 ms CPU / 128 MB RAM** Free limit:

| Current Node Server Module | Cloudflare Free Worker Equivalent | Why Needed on Workers Free |
| :--- | :--- | :--- |
| Express (`server/index.ts`) | Web-standard `fetch(request, env)` router (or lightweight **Hono**) | Express `node:http` shims add bundle/CPU overhead and assume Node sockets |
| `jsdom` + `@mozilla/readability` (`server/parsers.ts`) | Cloudflare **`HTMLRewriter`** + lightweight `cheerio` / **`linkedom/worker`** with bounded HTML cap (`<= 1.5–2 MB` on Free) | `new JSDOM()` exceeds `10 ms` CPU and `128 MB` isolate memory |
| `axios` + `http.Agent` IP pinning (`server/extractionUtils.ts`) | Native Workers **`fetch()`** + URL/host/redirect SSRF validation + `ReadableStream` byte/MIME guard | Workers egress blocks private/RFC1918/loopback IPs at the network layer; Node `http.Agent` DNS lookup does not apply |
| In-memory `TtlLruCache` & `SlidingWindowRateLimiter` | Best-effort per-isolate cache + Cloudflare **Cache API** (`caches.default`) for parsed responses, plus Cloudflare WAF/Rate Limiting dashboard rules | Isolate memory resets across cold starts/PoPs; `caches.default` works free on Workers |

Key implementation steps for `worker/index.ts`:
1. Implement `GET /api/health` (`200 { ok: true }`) and attach `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and SHA-256 `Content-Security-Policy` headers on HTML responses.
2. Implement `POST /api/fetch-article`:
   - Validate public `http(s)` URL and reject embedded credentials / private hosts using `assertPublicHttpUrl` syntax checks + manual redirect hops (`redirect: "manual"`).
   - Run **Stage A** lightweight JSON/RSS adapters (`Substack`, `Dev.to`, `Medium` RSS) first (fast network I/O consumes minimal Worker CPU ms).
   - Run **Stage B** streaming `fetch()` with immediate `Content-Type` header rejection (`415`) and a bounded `ReadableStream` reader (`413` above `2 MB` on Free) before parsing with `HTMLRewriter` / `cheerio`, falling back to `Jina Reader` / `Web Archive` within remaining subrequest budget (`50` max on Free).
3. Implement `GET /api/proxy-image` streaming validated `image/*` responses up to `10 MB` with `Cross-Origin-Resource-Policy: same-origin` and `Content-Security-Policy: default-src 'none'`.

### Phase 3 — Configure `cloudflare.config.ts` & Build Integration
1. Add `cloudflare.config.ts` at repo root pointing to `accountId: "96e5c2fdddeab3cc54dd0bc13a254ac8"`, the Worker entrypoint, and Vite static asset output (`dist/`) with SPA fallback (`notFoundHandling: "single-page-application"`).
   - Static files (HTML, JS, CSS, `manifest.webmanifest`, `sw.js`, PNG/SVG icons) are served directly by Cloudflare's CDN **free and unlimited** without consuming your `100,000/day` dynamic Worker request quota.
2. Add scripts to `package.json` cleanly while keeping existing local Node scripts working:
   - Keep `dev`, `build`, `start` for Node/Docker.
   - Add `cf:dev` (`cf dev`) and `cf:deploy` (`vite build && cf deploy`).

### Phase 4 — Verify & Deploy on Free Tier
1. Test locally with Workers runtime emulation:
   ```sh
   npm run lint
   npm test
   npm run build
   cf dev
   ```
2. Preview deployment diff without mutating account resources:
   ```sh
   cf deploy --dry-run
   ```
3. Deploy live to your free subdomain:
   ```sh
   cf deploy
   ```
4. Verify live endpoints on `https://<worker-name>.<your-subdomain>.workers.dev`:
   - `GET /api/health` -> `200 {"ok":true}`
   - Frontend loads cleanly with Service Worker registered (`sw.js`) and `Content-Security-Policy` header present.
   - Test a Substack URL (Stage A), a standard HTML blog (Stage B edge parser), and an image proxy request (`/api/proxy-image`).

---

## Plan B (Zero Backend Changes): Cloudflare Workers Static Assets (`dist/`) + Docker / GitHub Pages Hybrid

If you want to keep `jsdom` + `@mozilla/readability` + Node IP-pinned SSRF (`server/index.ts`) **100% untouched**:
- **Frontend (`dist/`)**: Deploy free as a static-assets-only Worker (`cf deploy ./dist`) or on **GitHub Pages** (see [GitHub Pages Deployment Guide](github-pages-deployment-guide.md)).
- **Backend (`/api/*`)**: Run the existing [Dockerfile](../Dockerfile) on a self-hosted machine connected over **Cloudflare Tunnel** (`cloudflared` on Zero Trust Free, noting `zones` is currently `[]` so exposing a public hostname via Tunnel requires onboarding a domain/zone to Cloudflare DNS first) or on any free container tier (e.g., Render/Fly/Koyeb) with `VITE_API_BASE_URL` configured.
