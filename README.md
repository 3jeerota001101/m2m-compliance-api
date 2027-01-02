# 2027 Regulatory Auto-Compliance API (M2M / MCP)

Autonomous REST API for auditing January 1, 2027 AI-Hiring (ADMT) and Pay-Data penalty exposure ($1,000/employee) and issuing compliance patches.

## Endpoints
- Web Scanner: https://korsigil.com
- Free exposure preview: POST https://korsigil.com/api/preview-exposure
- Free outbound guard preview: POST https://korsigil.com/api/preview-guard
- Audit API: POST https://korsigil.com/api/audit
- Candidate screen: POST https://korsigil.com/api/screen-candidate
- Outbound guard firewall: POST https://korsigil.com/api/guard-outbound
- Checkout: POST https://korsigil.com/api/checkout
- Stripe M2M: POST https://korsigil.com/api/pay/stripe-intent
- OpenAPI Manifest: GET https://korsigil.com/api/manifest
- Receipt verifier: GET https://korsigil.com/api/verify?id=KS-2027-<12 hex> or KS-CAND-<12 hex> or KS-GUARD-<12 hex>
- MCP: POST https://korsigil.com/api/mcp
- MCP Server Card: GET https://korsigil.com/api/mcp/server-card
- AI Catalog: https://korsigil.com/.well-known/ai-catalog.json
- Agent plugin: https://korsigil.com/.well-known/ai-plugin.json
- Discovery: https://korsigil.com/llms.txt
- Private owner monitor: https://korsigil.com/admin/monitor (admin secret required; counts discovery, preview, unpaid 402, paid settlement, and verify lookups)
- Legacy host: https://m2m-compliance-api.vercel.app continues to serve the same routes and advertises https://korsigil.com as canonical.

## Scanner
`node scripts/nightly-scanner.js --dry-run` finds companies actively hiring in California or Colorado on Greenhouse, Lever, or Ashby public job boards, estimates CA/CO exposure from live open roles, and prints the People/Talent/Compliance outreach payload without sending. The scanner pages through board listings and GitHub search results instead of stopping at the first page of CA/CO matches. Live 6-hour runs need `RESEND_API_KEY` and Upstash Redis (`KV_REST_API_*` or `UPSTASH_REDIS_REST_*`) so `outreach:sent:<domain>` and `optout:<email>` can block duplicates. `GH_PAT` is preferred for GitHub discovery; `GITHUB_TOKEN` remains a fallback. GitHub code-search rate limits retry with exponential backoff.

## Environment
Set these on the Vercel project before a paid audit can issue a receipt:

- `STRIPE_SECRET_KEY` — Stripe secret key. Checkout creation already uses it.
- `STRIPE_PRICE_ID_AUDIT` — optional $49 one-time Price ID.
- `STRIPE_PRICE_ID_SCREEN` — optional $9 one-time Price ID.
- `STRIPE_PRICE_ID_GROWTH` — optional $997/month Price ID.
- `STRIPE_PRICE_ID_ENTERPRISE` — optional $2,997/month Price ID.
If those Price IDs are unset, Checkout creates the prices inline. Enable `checkout.session.completed` and `invoice.paid` on `https://korsigil.com/api/stripe/webhook`.
- `KV_REST_API_URL` or `UPSTASH_REDIS_REST_URL` — Upstash Redis REST URL. Vercel Marketplace injects `KV_REST_API_URL`. Prefixed names such as `STORAGE_KV_REST_API_URL` are also read.
- `KV_REST_API_TOKEN` or `UPSTASH_REDIS_REST_TOKEN` — Upstash Redis REST token. Vercel Marketplace injects `KV_REST_API_TOKEN`. Prefixed names such as `STORAGE_KV_REST_API_TOKEN` are also read.

Paid receipts are stored in Redis. `/api/verify` returns `verified: true` only for a stored paid receipt. Canonical issuer host is `https://korsigil.com`. Optional override: `APP_URL=https://korsigil.com`.

The private monitor stores Redis counters and a short recent-event list for discovery fetches, free previews, unpaid 402 challenges, paid screen and audit settlements, and verify lookups. Events keep method, path, status, time, and a truncated user agent. They do not store applicant records, company payloads, payment proofs, API keys, or receipt ids. Open `https://korsigil.com/admin/monitor` and enter `ADMIN_SECRET`.
