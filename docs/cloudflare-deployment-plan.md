# Cloudflare Deployment Plan

This plan covers deploying **Read in Peace** to Cloudflare without breaking its Node.js extraction stack.

## Why a Standard Static/V8 Worker Isn't Drop-In

The backend (`server/index.ts`, `server/parsers.ts`, `server/extractionUtils.ts`) relies on:

- **`jsdom` + `@mozilla/readability`**: Full DOM construction exceeds standard Cloudflare Workers V8 isolate limits (`128 MB` memory and strict CPU ceilings).
- **DNS-pinned SSRF protection**: `assertPublicHttpUrl` and `defaultHttpGet` use `dns.promises.lookup` and custom `http.Agent` / `https.Agent` instances to pin resolved public IPs and block private/rebound addresses.
- **Bounded Node streaming**: `readHtmlResponseWithGuard` and `fetchSafeProxyImage` inspect response headers and destroy non-HTML (`415`), oversized HTML (`5 MB` -> `413`), and oversized image (`10 MB` -> `413`) Node `Readable` streams directly.

Because of these dependencies, the fastest production path keeps the existing multi-stage [Dockerfile](../Dockerfile) intact.

---

## Option A (Recommended): Cloudflare Containers

Runs the existing Node `dist-server/server.cjs` + `dist/` container behind a lightweight Cloudflare Worker router via Durable Objects.

### Prerequisites

- Cloudflare account on a **Workers Paid** plan (required for Containers).
- Docker Desktop / Docker daemon running locally during deployment.
- Clean green build locally (`npm run lint`, `npm test`, `npm run build`).

### Phase 1 — Add Worker Router & Wrangler Config

1. Install deployment tooling:

   ```sh
   npm install -D wrangler
   npm install @cloudflare/containers
   ```

2. Create `cloudflare/worker.ts`:

   ```ts
   import { Container } from "@cloudflare/containers";

   export class ReaderContainer extends Container {
     defaultPort = 3000;
     sleepAfter = "10m";
   }

   export default {
     async fetch(
       request: Request,
       env: { READER_DO: DurableObjectNamespace<ReaderContainer> }
     ) {
       const id = env.READER_DO.idFromName("default");
       return env.READER_DO.get(id).fetch(request);
     },
   };
   ```

3. Create `wrangler.jsonc` at repo root:

   ```jsonc
   {
     "$schema": "node_modules/wrangler/config-schema.json",
     "name": "read-in-peace",
     "main": "cloudflare/worker.ts",
     "compatibility_date": "2026-11-26",
     "containers": [
       {
         "class_name": "ReaderContainer",
         "image": "./Dockerfile"
       }
     ],
     "durable_objects": {
       "bindings": [
         { "name": "READER_DO", "class_name": "ReaderContainer" }
       ]
     },
     "migrations": [
       { "tag": "v1", "new_sqlite_classes": ["ReaderContainer"] }
     ]
   }
   ```

4. Exclude Worker wrapper files from the Docker build context in [.dockerignore](../.dockerignore) (add `cloudflare/` and `wrangler.jsonc`) and ensure `tsconfig.json` keeps Cloudflare Worker types isolated or includes `@cloudflare/workers-types` cleanly so `npm run lint` stays green.

### Phase 2 — Local Container & Wrangler Verification

1. Verify local Docker build and health probe:

   ```sh
   docker build -t read-in-peace .
   docker run --rm -p 3000:3000 read-in-peace
   curl http://localhost:3000/api/health
   ```

   Expected response: `200 OK` with `{"ok":true}`.
2. Verify Wrangler container emulation locally:

   ```sh
   npx wrangler dev
   ```

   Confirm:
   - `/` loads UI assets, Service Worker (`/sw.js`), and `Content-Security-Policy` header.
   - `POST /api/fetch-article` extracts an essay cleanly.
   - `GET /api/proxy-image` streams images with `nosniff` and `Cross-Origin-Resource-Policy: same-origin`.

### Phase 3 — Edge Rollout & DNS

1. Authenticate and deploy:

   ```sh
   npx wrangler login
   npx wrangler deploy
   ```

2. Verify live endpoints (`https://<worker-subdomain>/api/health`, `/`, extraction flow, and PWA manifest).
3. Attach your custom domain in **Cloudflare Dashboard -> Workers & Pages -> Settings -> Domains & Routes**.

---

## Option B (Free-Tier Alternative): Self-Hosted Container + Cloudflare Tunnel

If you already host the Docker image on a VPS, home server, or free-tier VM:

1. Run the hardened [Dockerfile](../Dockerfile) container locally on port `3000` (`NODE_ENV=production`, `TRUST_PROXY=1`, `USER node`, `--max-old-space-size=512`).
2. Install `cloudflared`, authenticate (`cloudflared tunnel login`), and route your domain hostname to `http://127.0.0.1:3000`.
3. Same-origin `/api/*` requests, IndexedDB storage, PWA caching, and CSP headers work unchanged with zero edge code changes.

---

## Future Option C: Pure Serverless V8 Workers (If Eliminating Containers Later)

Only pursue this if you explicitly want container-free V8 Workers:

1. Replace `jsdom` + `@mozilla/readability` with a lightweight edge parser (`linkedom` or `HTMLRewriter` + semantic extraction).
2. Rewrite `server/index.ts` routes to Hono / Web Standard `fetch(Request)` handlers and Cloudflare Static Assets for `dist/`.
3. Replace Node `dns.promises.lookup` IP-pinning with Cloudflare Browser Rendering or an external egress proxy because Workers `fetch()` does not expose raw socket IP pinning.
