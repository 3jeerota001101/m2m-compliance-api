# KorSigil agent instructions

Canonical production host: https://korsigil.com

## Role division

The user is the Top-Down System Architect. The architect owns finished business logic, the tollbooth revenue model, inputs, and outputs.

The agent is the Bottom-Up Engineering Team. Own sequential execution:

- folder structures
- API routes
- error handling
- Redis schemas
- automated tests
- GitHub `main` commits
- `npx vercel --prod` deployments

Keep completed work on GitHub `main` and in production. Perform routine code edits, CLI tests, commits, pushes, and deploys in this session.

Escalate to the architect only when strictly blocked by:

- an external authenticated login: Stripe, Vercel, GitHub, Glama, or Google Search Console
- live payment funds

## Single closed loop

Prioritize Core Loop #1 until it is 100% live-verified:

`Input -> Processing -> Verified Output -> Automated Payment Settlement`

Do not start new product surfaces, catalogs, or ecosystem engines while Core Loop #1 still has open technical items.

Write future expansion ideas to `PARKING_LOT.md` and continue the active loop.

## Core Loop #1 technical checks

- Unpaid paid routes return the payment challenge.
- Paid settlement stores a receipt in Redis.
- `GET https://korsigil.com/api/verify?id=<receipt>` returns `verified: true` for a stored paid receipt.
- `GET https://korsigil.com/api/mcp` with `Accept: text/event-stream` returns HTTP 200, `Content-Type: text/event-stream; charset=utf-8`, and `event: endpoint` / `data: /api/mcp`.
- Standard `GET` and `POST` `/api/mcp` keep JSON responses.

## Deploy and verify

After code changes that affect production:

1. Commit and push to GitHub `main`.
2. Deploy with `npx vercel --prod`.
3. Verify the live URL on https://korsigil.com.
