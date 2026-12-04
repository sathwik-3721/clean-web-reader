# Development & Operations Guide

## Prerequisites

- **Node.js** 20+ (Docker builds target Node 22 Alpine)
- **npm**

## Local Setup & Scripts

```sh
npm install
npm run dev
```

Open `http://localhost:3000`. In development, [server/index.ts](../server/index.ts) runs Vite middleware pointing at [frontend/index.html](../frontend/index.html).

| Script | Command | Purpose |
| :--- | :--- | :--- |
| `npm run dev` | `tsx server/index.ts` | Start Express API + Vite dev server on port `3000` |
| `npm run lint` | `tsc --noEmit` | Type-check frontend, server, shared, and test files |
| `npm test` | `tsx --test tests/*.test.ts` | Run the offline automated test suite (no external network required) |
| `npm run clean` | `node -e ...` | Remove `dist/` and `dist-server/` |
| `npm run build` | `vite build && esbuild server/index.ts ...` | Build `dist/` client assets and `dist-server/server.cjs` bundle |
| `npm start` | `node dist-server/server.cjs --prod` | Run the production bundle serving `dist/` with CSP headers |
| `npm run preview` | `vite preview --outDir dist` | Preview the built client bundle |

---

## Keyboard Shortcuts & URL Entry

- **`?url=<encoded-url>`**: Opens saved articles offline immediately or extracts a fresh article cleanly and strips `?url=` from browser history.
- **`/`** *(Home View)*: Focuses the article URL input (ignored while typing or inside the About dialog).
- **`F`** *(Reader View)*: Toggles distraction-free Focus Mode (`Esc` exits).
- **`T`** *(Reader View)*: Toggles the Table of Contents drawer when headings exist.

---

## Environment Variables

No third-party API keys are required.

- `NODE_ENV`: Set to `production` (or pass `--prod`) to serve prebuilt `dist/` with HTML CSP headers instead of Vite middleware.
- `TRUST_PROXY`: Set to `1` or `true` behind reverse proxies (e.g., Cloudflare, Nginx, Docker ingress) so rate limiting inspects client IPs accurately.
- `DISABLE_HMR`: Set to `true` to disable Vite HMR file watching.

---

## Docker Container Build

```sh
docker build -t read-in-peace .
docker run -d -p 3000:3000 --name read-in-peace read-in-peace
```

The multi-stage [Dockerfile](../Dockerfile) builds as root in Stage 1, installs production-only dependencies in Stage 2, runs under non-root `USER node`, enables `TRUST_PROXY=1`, bounds V8 heap via `--max-old-space-size=512`, and configures a container `HEALTHCHECK` against `GET /api/health`.
