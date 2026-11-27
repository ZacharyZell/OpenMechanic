# OpenMechanic Cross-Platform Setup & PWA Install Guide

OpenMechanic runs identically across **macOS**, **Windows**, **iOS / iPadOS**, and **Android** using a unified Next.js 15 PWA (`apps/web`) and Fastify 5 API (`apps/api`).

## 1. Local Development (macOS, Windows, Linux)

Prerequisites:
- **Node.js >= 22** and **pnpm >= 10** (`pnpm@12.23.0`)
- **PostgreSQL 17** (native or via `deploy/compose.yaml`)

```bash
pnpm install
pnpm typecheck
pnpm test
```

Start the API (`:4100`) and Web PWA (`:3100`) in separate terminals (same commands on macOS zsh, Linux bash, and Windows PowerShell/cmd):

```bash
pnpm dev:api
pnpm dev:web
```

### Same-Origin Cookie Proxy (`/api/v1/*`)
`apps/web/next.config.ts` rewrites `/api/v1/:path*` to `${API_INTERNAL_URL || 'http://127.0.0.1:4100'}/v1/:path*`. Because browser requests stay same-origin against the web host, signed `HttpOnly; SameSite=Lax` session cookies work reliably on Safari (macOS/iOS), Chrome/Edge (Windows/Android), and LAN IP hostnames without cross-site cookie blocking.

## 2. Shop LAN HTTPS & PWA Installation

Bay tablets and phones require a **Secure Context (HTTPS)** for camera capture (`navigator.mediaDevices`) and Service Worker caching. In self-hosted deployments (`deploy/compose.yaml`), **Caddy 2** automatically provisions LAN TLS (`tls internal`) or public ACME certificates.

- **macOS (Chrome / Edge / Safari):**
  - Open the shop URL, then choose **Install OpenMechanic** (Chrome/Edge address bar) or **File -> Add to Dock** (Safari).
  - Counter hotkeys: **`⌘K`** (Command Palette), **`F9`** (New Intake), **`F10`** (Dispatch Board).
- **Windows (Chrome / Edge):**
  - Open the shop URL, click the **Install app** icon in the address bar (or **Apps -> Install this site as an app**).
  - Counter hotkeys: **`Ctrl+K`** (Command Palette), **`F9`** (New Intake), **`F10`** (Dispatch Board).
- **iOS & iPadOS (Safari):**
  - Open the HTTPS shop URL in Safari -> tap **Share** -> **Add to Home Screen**.
  - On self-hosted LANs using Caddy's `internal` CA, install and trust the Caddy root certificate in **Settings -> General -> About -> Certificate Trust Settings**.
  - *Offline Sync Note:* iOS Safari does not support Web Background Sync; OpenMechanic automatically flushes the IndexedDB DVI media outbox on `online`, `visibilitychange`, `focus`, and manual retry.
- **Android (Chrome / Edge):**
  - Open the HTTPS shop URL -> tap **Install app** / **Add to Home screen**.
  - Supports Service Worker Background Sync in addition to automatic `online` / `visibilitychange` queue flushing, plus responsive layouts for narrow foldable covers (`344px`), phones (`390px`), and unfolded tablets (`720px+`).
