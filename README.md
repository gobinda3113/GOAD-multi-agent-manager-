# GOAD — Multi-Agent Admin Control Dashboard v3.0

Warm-cream, orange-accent admin dashboard where a single Admin oversees five agents,
plus a user dashboard. Ships with two runtimes over one shared core:

| Runtime | Stack | Entry |
|---|---|---|
| Local dev | Express 5 + SQLite (`node:sqlite`) + filesystem (R2-equivalent) | `npm start` |
| Production | Cloudflare Workers + D1 + R2 + Cron Triggers | `cloudflare/worker.js` |

## Quick start (local)

```bash
cp .env.example .env      # fill JWT_SECRET / WEBHOOK_SECRET / CRON_SECRET / passwords
cp cloudflare/wrangler.toml.example cloudflare/wrangler.toml
cp cloudflare-bridge/wrangler.toml.example cloudflare-bridge/wrangler.toml
npm install
npm start                 # http://localhost:3000
```

First boot auto-seeds:
- Admin — `admin@goad.io` / value of `ADMIN_PASSWORD` (default `Goad@Admin!2025`)
- Agents — `agent01..05@goad.io` / value of `DEFAULT_AGENT_PASSWORD` (default `Goad@12345`)
- Demo user — `alex.morgan@example.com` / default agent password
- Baseline R2 storage records (4.8 GB / 20 GB) + demo media in `public/assets/seed/`

Media sent with the seeded conversation comes from `public/assets/seed/`:
`dashboard_tour.mp4` (14.2 MB, 84 s), `briefing_audio.wav` (3.8 MB, 84 s),
`dashboard_tour_thumb.jpg`.

## Deploy to Cloudflare (Free Tier: Workers + D1 + R2 + Cron)

Cloudflare's native SQL database is **D1** (SQLite), paired with **R2** for object storage and **Workers Static Assets** for `public/`.

```bash
npm i -g wrangler                # or run `npx wrangler ...` without global install
wrangler login                   # use `wrangler logout && wrangler login` to switch accounts
wrangler d1 create goad-db       # paste the database_id into cloudflare/wrangler.toml
wrangler r2 bucket create goad-files
wrangler d1 execute goad-db --remote --file=cloudflare/schema.sql -c cloudflare/wrangler.toml
wrangler secret put JWT_SECRET -c cloudflare/wrangler.toml
wrangler secret put WEBHOOK_SECRET -c cloudflare/wrangler.toml
wrangler secret put CRON_SECRET -c cloudflare/wrangler.toml
wrangler secret put ADMIN_PASSWORD -c cloudflare/wrangler.toml
wrangler secret put BREVO_API_KEY -c cloudflare/wrangler.toml
wrangler secret put EMAIL_FROM -c cloudflare/wrangler.toml
npm run cf:deploy
# One-time seed (creates admin, 5 agents, demo user, and demo media in R2):
curl -X POST https://<your-worker>/api/setup/seed -H "x-cron-secret: <CRON_SECRET>"
```

To target a specific Cloudflare account without changing your global Wrangler login, either set `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` in your shell or create a named profile (`wrangler auth create <profile>` and deploy with `--profile <profile>`).

`cloudflare/wrangler.toml` contains the Cron Trigger (`*/15 * * * *`), `run_worker_first` rules (so `/`, `/api/*`, `/login`, `/admin`, `/admin/settings`, `/dashboard`, and `/settings` route through the Worker while static files in `public/` serve directly from Cloudflare Assets), and `[vars]` defaults (`STORAGE_HARD_CAP_GB = "9"` hard upload cap, `RETENTION_DAYS = "2"` automatic cleanup of non-seed uploads and messages).

### Outbound Webhook Bridge (`cloudflare-bridge/`)

Real-time outbound event delivery (SSE `/stream`, WebSocket `/ws`, long-poll `/wait`) runs on a companion Cloudflare Durable Object Worker (`cloudflare-bridge/worker.js`) so agents receive messages with zero database polling:

```bash
cp cloudflare-bridge/wrangler.toml.example cloudflare-bridge/wrangler.toml
# Set GOAD_ORIGIN = "https://<your-goad-worker>.workers.dev" inside cloudflare-bridge/wrangler.toml
wrangler secret put WEBHOOK_SECRET -c cloudflare-bridge/wrangler.toml   # match GOAD's WEBHOOK_SECRET
wrangler deploy -c cloudflare-bridge/wrangler.toml
```

In Admin Settings -> **Outbound Webhook (Direct Push)**, save `https://<your-bridge-worker>.workers.dev/webhook`. Verified agent keys pin durably in Durable Object storage across restarts and redeploys.

## Screen map

| Route | Screen |
|---|---|
| `/login` | Login / Sign Up card with working tabs |
| `/admin` | Admin Panel — agent sidebar + chat |
| `/admin/settings` | Admin Settings — General, Storage & Cron, Agents, Security |
| `/dashboard` | User Dashboard — full-width chat with Admin |
| `/settings` | User Settings — profile, password, preferences |

## API surface

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/api/auth/login` · `/verify-otp` · `/resend-otp` · `/forgot-password` · `/reset-password` · `/signup` · `/logout` | — / session | Email OTP (admin login + password reset) & session auth |
| GET | `/api/me` | session | Current user |
| GET | `/api/people` | session | Sidebar peers (Admin only sees agents) |
| GET/POST | `/api/chat/:peerId` | session | Read / send (text, photo, video, file, music, poll, checklist, date, article) |
| GET | `/api/files/:id` | session | Media with HTTP Range (206) |
| POST | `/api/upload` | session | Upload to R2-equivalent store |
| GET | `/api/storage` | session | Real usage vs 20 GB + cron status |
| GET/POST | `/api/settings` | admin | General, cron, security |
| POST | `/api/agents` | admin | Add agent (returns credentials + token) |
| PATCH/DELETE | `/api/agents/:id` | admin | ON/OFF, access, delete (+ messages & files) |
| POST | `/api/me/agent-token` | agent | Mint API token |
| POST | `/api/agent/checkin` | Bearer token | Agent check-in (token auto-expires after each call) |
| POST | `/api/webhook` | `x-webhook-secret` | External notification |
| POST | `/api/cron/run` | `x-cron-secret` | Manual cron tick |

## Security notes

- Passwords hashed with bcrypt (cost 10); sessions are JWT in `httpOnly`, `SameSite=Lax` cookies.
- Agent tokens are random 32-byte values stored only as SHA-256 hashes; they expire after each check-in
  when *Agent token auto-expire* is on.
- All secrets come from env vars — nothing is printed in the UI or logs.
- Strict RBAC: agents can only talk to Admin, users only to Admin.

## Extras

- `qa_shot.cjs` — 1568×866 screenshots of all five screens (`/home/user/qa_*.png` when run here).
- `qa_e2e.cjs` — end-to-end regression (15 checks: signup, password change, media, cron message, agent lifecycle).
- `frames_render.cjs` — capture the six tour frames used in the demo video.
