# 2027 Regulatory Auto-Compliance API (M2M / MCP)

Autonomous REST API for auditing January 1, 2027 AI-Hiring (ADMT) and Pay-Data penalty exposure ($1,000/employee) and issuing compliance patches.

## Endpoints
- Web Scanner: https://m2m-compliance-api.vercel.app
- Audit API: POST https://m2m-compliance-api.vercel.app/api/audit
- OpenAPI Manifest: GET https://m2m-compliance-api.vercel.app/api/manifest
- Receipt verifier: GET https://m2m-compliance-api.vercel.app/api/verify?id=KS-2027-<12 hex>
- MCP: POST https://m2m-compliance-api.vercel.app/api/mcp

## Environment
Set these on the Vercel project before a paid audit can issue a receipt:

- `STRIPE_SECRET_KEY` — Stripe secret key. Checkout creation already uses it.
- `KV_REST_API_URL` or `UPSTASH_REDIS_REST_URL` — Upstash Redis REST URL. Vercel KV injects `KV_REST_API_URL`.
- `KV_REST_API_TOKEN` or `UPSTASH_REDIS_REST_TOKEN` — Upstash Redis REST token. Vercel KV injects `KV_REST_API_TOKEN`.

Paid receipts are stored in Redis. `/api/verify` returns `verified: true` only for a stored paid receipt. The issuer host stays `m2m-compliance-api.vercel.app` until `korsigil.com` has DNS.
