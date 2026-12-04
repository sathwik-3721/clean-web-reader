# Security Architecture & Hardening

## Server-Side Request Forgery (SSRF) Defenses

Implemented in [server/extractionUtils.ts](../server/extractionUtils.ts) and enforced across article extraction, fallback mirrors, and image proxying:

- **URL Syntax & Scheme Allowlist**: Only `http://` and `https://` URLs with valid public hostnames are accepted. Embedded credentials (`user:pass@host`) are rejected.
- **Private & Internal IP Blocking (`isPrivateOrInternalIp`)**: Blocks loopback (`127.0.0.0/8`, `::1`), RFC1918 (`10/8`, `172.16/12`, `192.168/16`), link-local / cloud metadata (`169.254/16`, `fe80::/10`), CGNAT (`100.64/10`), ULA (`fc00::/7`), NAT64/transition IPv6 (`::ffff:`, `64:ff9b::`, compatible hex forms), and `.localhost` / `.local` / `.internal` hostnames.
- **Fail-Closed DNS Pinning**: `assertPublicHttpUrl` resolves target DNS records before every hop and rejects unresolved domains or responses with any private IP. `defaultHttpGet` binds `http.Agent` / `https.Agent` to the validated `resolvedIp` to prevent DNS rebinding TOCTOU attacks.
- **Redirect Re-Validation (`fetchWithSafeRedirects`)**: Follows up to 5 redirects manually (`maxRedirects: 0`), destroying intermediate streams and re-running `assertPublicHttpUrl` on every `Location` target.

---

## Resource & Stream Limits

| Surface | Guard | Error / Behavior |
| :--- | :--- | :--- |
| Stage B Article HTML | `Content-Type` (`text/html`, `application/xhtml+xml`) | Destroys stream before buffering (`415`) |
| Stage B Article HTML | `Content-Length` & chunked stream cap (`5 MB`) | Destroys stream immediately (`413`) |
| Image Proxy (`/api/proxy-image`) | `image/*` MIME requirement | Destroys stream immediately (`415`) |
| Image Proxy (`/api/proxy-image`) | `Content-Length` & chunked pipe cap (`10 MB`) | Destroys upstream & response streams (`413` / destroy) |
| Pipeline Execution | Per-request `AbortController` (`18s` budget) & client disconnect abort | Returns `504` timeout |

---

## Rate Limiting & HTTP Security Headers

- **Per-IP Sliding Window Rate Limiting** (`SlidingWindowRateLimiter` in [server/index.ts](../server/index.ts)):
  - `/api/fetch-article`: `20` requests / `60s`
  - `/api/proxy-image`: `60` requests / `60s`
  - Returns `429` with `Retry-After`, normalizes IPv6 clients by `/64` prefix, and supports `TRUST_PROXY=1` behind reverse proxies.
- **Response Hardening**:
  - `X-Powered-By` disabled.
  - `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and `Referrer-Policy: no-referrer` applied globally.
  - `/api/proxy-image` sets `Cross-Origin-Resource-Policy: same-origin` and `Content-Security-Policy: default-src 'none'`.
  - Production static HTML (`dist/index.html` and `*` SPA fallback) applies a SHA-256 script-hashed `Content-Security-Policy` (`default-src 'self'`, `script-src 'self' 'sha256-...'`, `object-src 'none'`, `frame-ancestors 'none'`).

---

## Client HTML Sanitization

- Article bodies rendered in [ArticleReader.tsx](../frontend/src/components/ArticleReader.tsx) are sanitized on the client with **DOMPurify** using [sanitizeConfig.ts](../frontend/src/utils/sanitizeConfig.ts), forbidding `<style>`, `<iframe>`, `<form>` elements and inline `style` attributes, while setting `referrerPolicy="no-referrer"` on proxied/remote images.
