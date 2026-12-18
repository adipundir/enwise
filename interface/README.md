# enwise

An MCP server for running an invoicing business entirely through natural language in Claude. Recipients pay hosted invoices in USDC from their own wallet. Built on Next.js + Postgres, self-hosted (Docker on a home server behind a Cloudflare Tunnel).

## What it does

- **MCP server** at `/api/mcp`. Claude calls tools to create invoices, manage clients, send emails, and more.
- **Public invoice page** at `/i/[slug]`. shareable link for recipients with a downloadable PDF.
- **Web dashboard** at `/dashboard`. exists for sign-in, the API key (shown once on creation or rotation, with rotate and revoke; keys expire after a year), and a quick overview of what Claude has done. Everything else happens in Claude.
- **Attachment uploads** via presigned PUT. Claude calls `request_attachment_upload`, gets a 30-min scoped URL, PUTs bytes directly to the S3-compatible file store (files.enwise.app). The user's API token never leaves the MCP server, bytes never traverse our function.
- **Wallet payments.** The hosted invoice page renders a Pay-with-USDC button (`PayWithWalletButton`) that connects a wallet via WalletConnect / Reown and sends USDC on Base (mainnet `8453`, testnet Base Sepolia `84532`). Clicking Pay first creates a payment intent (`/api/invoices/[slug]/payment-intent`) that fixes the chain, token, recipient, payer wallet and an exact amount (outstanding plus a random sub-cent reference); `/api/invoices/[slug]/confirm-payment` then only accepts a transfer that matches that intent exactly and was mined inside its time window (see `lib/payments/onchain.ts`). Merchants set their receiving wallet per business (`evm_wallet_address`).

49 MCP tools shipped: `whoami`, business profile (3), clients (6), products (6), invoices (16), bank accounts (5), analytics (3), recurring (7), uploads (1), `revoke_api_key`. Share links, PDFs, and emails are automatic.

## Local development

### 1. Prerequisites

- **Node.js**. `~/.local/share/node` (v24.15.0 LTS) with `node`/`npm`/`npx` symlinked into `~/.local/bin`.
- **Postgres** 15+ with the `unaccent` and `pg_trgm` extensions (any host; production runs Postgres 17 in Docker).
- **At least one OAuth provider**:
  - **GitHub**. [Developer Settings → OAuth Apps](https://github.com/settings/developers). Callback: `http://localhost:3000/api/auth/callback/github`.
  - **Google**. [Cloud Console → Credentials](https://console.cloud.google.com/apis/credentials). Redirect: `http://localhost:3000/api/auth/callback/google`. Authorized origin: `http://localhost:3000`.

### 2. Environment

Required in `.env`:

```
DATABASE_URL=postgres://...         # Postgres
AUTH_SECRET=...                     # openssl rand -base64 32
AUTH_URL=http://localhost:3000
TOKEN_ENC_KEY=...                   # AES-256-GCM key for api_tokens at rest: openssl rand -base64 32
CRON_SECRET=...                     # openssl rand -hex 32

# Plus at least one OAuth provider:
AUTH_GITHUB_ID=...
AUTH_GITHUB_SECRET=...
AUTH_GOOGLE_ID=...
AUTH_GOOGLE_SECRET=...

# Optional. features degrade gracefully if absent:
RESEND_API_KEY=...                  # email sending
RESEND_FROM_ADDRESS=...             # sending address (falls back to Resend sandbox)
S3_BUCKET=... S3_PUBLIC_ENDPOINT=... S3_ACCESS_KEY_ID=... S3_SECRET_ACCESS_KEY=...  # uploads (else logo URLs stored verbatim, attachments disabled)
PUBLIC_BASE_URL=http://localhost:3000

# Wallet payments (USDC on Base). Pay button is hidden if unset:
NEXT_PUBLIC_REOWN_PROJECT_ID=...    # WalletConnect / Reown projectId, cloud.reown.com
NEXT_PUBLIC_DEFAULT_CHAIN_ID=8453   # 8453 Base mainnet, 84532 Base Sepolia. Per-business override available
# NEXT_PUBLIC_RPC_URL=...           # optional RPC override, falls back to viem default
# NEXT_PUBLIC_USDC_ADDRESS=...      # optional, defaults to Circle's verified USDC for the chain
```

See `.env.example` for the full annotated list.

### 3. Database

```bash
npm run db:migrate     # applies migrations + enables pg_trgm/unaccent + creates trigram indexes
```

`db:migrate` is idempotent.

### 4. Run

```bash
npm run dev
```

Visit [http://localhost:3000](http://localhost:3000).

### 5. Verify the MCP endpoint

```bash
npm run smoke:mcp
```

Spins up a throwaway user/business/token, hits every tool through `/api/mcp`, verifies PDF generation, then cleans up.

## Production (home server)

enwise.app runs on the home server (`spinalcore`, Ubuntu, SSH over Tailscale) as a Docker Compose
stack in `/opt/enwise`, behind a Cloudflare Tunnel (no open ports; Cloudflare terminates TLS):

| Service | What |
|---|---|
| `web` | this repo's `Dockerfile` (`runner` target), standalone Next.js on :3000 |
| `db` | Postgres 17, data in `/srv/enwise/pg` |
| `minio` | S3-compatible file store for uploads, public at `files.enwise.app` |
| `cron` | calls `/api/cron/recurring` daily at 09:00 UTC with `CRON_SECRET` |
| `backup` | nightly `pg_dump`, 14 kept in `/srv/enwise/backups` |
| `cloudflared` | tunnel: `enwise.app`, `www` -> web, `files.enwise.app` -> minio |
| `tools` | one-off `npm run db:migrate` (`tools` target) |

### Deploy

The server does not build. Build on the Mac for `linux/amd64` and load the images over SSH:

```bash
docker buildx build --platform linux/amd64 --target runner \
  --build-arg NEXT_PUBLIC_DEFAULT_CHAIN_ID --build-arg NEXT_PUBLIC_REOWN_PROJECT_ID \
  -t enwise-web:current --load .
docker buildx build --platform linux/amd64 --target tools -t enwise-tools:current --load .
docker save enwise-web:current enwise-tools:current | gzip -1 | ssh spinalcore "gunzip | sudo docker load -q"
ssh spinalcore "sudo docker compose -f /opt/enwise/compose.yaml run --rm tools && \
  sudo docker compose -f /opt/enwise/compose.yaml up -d --wait web"
```

Then purge Cloudflare, which caches the landing page and docs at the edge:
`~/Documents/Projects/spinalcore/cf-purge.sh enwise.app`.

`NEXT_PUBLIC_*` values are inlined at build time, so export them before building.

### Environment

Runtime variables live in `/opt/enwise/.env` on the server (root, mode 600), plus
`POSTGRES_PASSWORD`, `AUTH_TRUST_HOST=true` and the `S3_*` storage settings (see `.env.example`):

| Variable | Where from |
|---|---|
| `AUTH_SECRET` | `openssl rand -base64 32` |
| `TOKEN_ENC_KEY` | `openssl rand -base64 32`. Encrypts the signup API key until the user reveals it once. Changing it only makes unrevealed signup keys unrevealable (users can rotate). |
| `AUTH_URL` | `https://enwise.app` |
| `AUTH_GITHUB_ID` / `AUTH_GITHUB_SECRET` | GitHub OAuth app (create a separate app or add the prod callback to the existing one) |
| `AUTH_GOOGLE_ID` / `AUTH_GOOGLE_SECRET` | Google OAuth client (add prod callback + origin) |
| `CRON_SECRET` | `openssl rand -hex 32` |
| `PUBLIC_BASE_URL` | `https://enwise.app` |
| `RESEND_API_KEY` | [resend.com/api-keys](https://resend.com/api-keys). Verify a domain first or Resend will reject sends. |
| `RESEND_FROM_ADDRESS` | Sending address. For testing leave unset. we fall back to Resend's sandbox (`onboarding@resend.dev`), which only delivers to the Resend account owner's address. For production, verify a domain in Resend and set this to e.g. `invoices@yourdomain.com`. |
| `NEXT_PUBLIC_REOWN_PROJECT_ID` | WalletConnect / Reown projectId from [cloud.reown.com](https://cloud.reown.com). Required for the Pay-with-USDC button. |
| `NEXT_PUBLIC_DEFAULT_CHAIN_ID` | `8453` (Base mainnet) for prod, `84532` (Base Sepolia) for testing. Platform fallback when a business hasn't set its own `payment_chain_id`. |
| `NEXT_PUBLIC_RPC_URL` | Optional RPC override (Alchemy / Infura / QuickNode). Falls back to viem's chain default. |
| `NEXT_PUBLIC_USDC_ADDRESS` | Optional. Defaults to Circle's verified USDC address for the selected chain. |

OAuth callbacks: `https://enwise.app/api/auth/callback/github` and `.../google`.

### Health check

`GET /api/health` returns `{ ok, db_ok, latency_ms, version, timestamp }`. Use it for uptime monitors.

## Project layout

```
app/                  # Next.js App Router
├─ page.tsx           # public landing
├─ signin/            # custom Auth.js sign-in page
├─ dashboard/         # auth-gated web UI (API tokens + connection instructions + overview)
├─ api/auth/          # Auth.js handlers
├─ api/mcp/           # MCP server endpoint
├─ api/cron/recurring # daily recurring-invoice cron
├─ api/health/        # uptime probe
├─ api/invoices/[slug]/confirm-payment  # server-side USDC payment confirmation
└─ i/[slug]/          # public invoice page + PDF + PayWithWalletButton

lib/
├─ db/                # Drizzle schema + client + migrations
├─ mcp/               # MCP server + per-entity tool handlers
├─ web3/              # chain config + wagmi/WalletConnect providers
├─ pdf/               # React-PDF rendering
├─ email/             # Resend wrappers
├─ storage/           # S3 file storage + SSRF guard
├─ uploads/           # presigned PUT mint for attachment uploads
├─ analytics.ts       # client/revenue/outstanding aggregates
├─ recurring.ts       # recurring-invoice service + runner
├─ idempotency.ts     # withIdempotency() wrapper
└─ *.ts               # service layer per entity

auth.ts               # Auth.js v5 config (Google + GitHub + Drizzle adapter + DB sessions)
drizzle.config.ts     # Drizzle Kit config
vercel.json           # cron schedule
```

## Phase status

- [x] **Phase 0**. scaffold, DB, Auth.js Google+GitHub sign-in, gated dashboard
- [x] **Phase 1**. API tokens + MCP endpoint + bearer auth + `whoami`
- [x] **Phase 2**. business profile + logo upload (URL/base64, SSRF-guarded)
- [x] **Phase 3**. clients + products + fuzzy find (pg_trgm)
- [x] **Phase 4**. invoices, atomic numbering, public share, PDF rendering
- [x] **Phase 5**. `send_invoice` via Resend with PDF attachment
- [x] **Phase 6**. analytics (client summary, revenue, outstanding)
- [x] **Phase 7**. recurring invoices + Vercel cron
- [x] **Phase 8 (audit pass)**. SSRF guard, send idempotency, paid badge, dashboard overview, `/api/health`
- [x] **Phase 9**. wallet payments. USDC on Base via WalletConnect / Reown, per-business receiving wallet, bank-account tools, server-side payment confirmation
