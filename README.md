# 2027 Regulatory Auto-Compliance API (M2M / MCP)

Autonomous REST API for auditing January 1, 2027 AI-Hiring (ADMT) and Pay-Data penalty exposure ($1,000/employee) and issuing compliance patches.

## Endpoints
- Web Scanner: https://korsigil.com
- Audit API: POST https://korsigil.com/api/audit
- OpenAPI Manifest: GET https://korsigil.com/api/manifest
- Receipt verifier: GET https://korsigil.com/api/verify?id=KS-2027-<12 hex>
- MCP: POST https://korsigil.com/api/mcp
- MCP Server Card: GET https://korsigil.com/api/mcp/server-card
- AI Catalog: https://korsigil.com/.well-known/ai-catalog.json
- Agent plugin: https://korsigil.com/.well-known/ai-plugin.json
- Discovery: https://korsigil.com/llms.txt
- Legacy host: https://m2m-compliance-api.vercel.app continues to serve the same routes and advertises https://korsigil.com as canonical.

## Scanner
`node scripts/nightly-scanner.js --dry-run` finds recently active GitHub hiring/ATS repositories, prints the MCP + x402 payload, and skips sends. Live 6-hour runs need `GITHUB_TOKEN` or `GH_PAT`, `RESEND_API_KEY`, and Upstash Redis (`KV_REST_API_*` or `UPSTASH_REDIS_REST_*`) so `outreach:sent:<target>` can block duplicates. GitHub Issue creation stays off unless `ENABLE_GITHUB_ISSUES=true`.

## Environment
Set these on the Vercel project before a paid audit can issue a receipt:

- `STRIPE_SECRET_KEY` — Stripe secret key. Checkout creation already uses it.
- `KV_REST_API_URL` or `UPSTASH_REDIS_REST_URL` — Upstash Redis REST URL. Vercel Marketplace injects `KV_REST_API_URL`. Prefixed names such as `STORAGE_KV_REST_API_URL` are also read.
- `KV_REST_API_TOKEN` or `UPSTASH_REDIS_REST_TOKEN` — Upstash Redis REST token. Vercel Marketplace injects `KV_REST_API_TOKEN`. Prefixed names such as `STORAGE_KV_REST_API_TOKEN` are also read.

Paid receipts are stored in Redis. `/api/verify` returns `verified: true` only for a stored paid receipt. Canonical issuer host is `https://korsigil.com`. Optional override: `APP_URL=https://korsigil.com`.
