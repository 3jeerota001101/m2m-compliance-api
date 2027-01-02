# Parking lot

Future ecosystem engines and expansion ideas live here so they do not interrupt Core Loop #1.

Core Loop #1 remains: `Input -> Processing -> Verified Output -> Automated Payment Settlement` at 100% live verification.

None of the locked future modules below may be built until the architect explicitly unlocks them one at a time. Core Loop #1 stays first. Do not implement these endpoints while they remain locked.

## Future modules

### Engine #2 — ACTIVE / DEPLOYED

- Name: Pre-LLM PII and Prompt Redaction Firewall
- Live endpoints: `POST /api/preview-guard` and `POST /api/guard-outbound`
- Function: strips API keys, SSNs, Luhn-valid cards, emails, and phones from outbound AI agent messages. When `block_commitments` is true, flags unauthorized binding guarantees, refunds, or legal waivers without changing safe prose.
- Live price: $1 / 1 USDC per call, or a $9 pack of 25 calls. Growth $997/month and Enterprise $2,997/month keys include guard access.
- Status: ACTIVE / DEPLOYED. Unlocked by the architect on 2027-01-01.
- Receipts: `KS-GUARD-<12 hex>`, confirmed by `GET /api/verify`.

### Engine #3 — locked

- Name: Vendor and AI Agent KYB Trust Attestation Registry
- Proposed endpoint: `POST /api/verify-agent`
- Proposed price: $497 / 497 USDC per KS-TRUST attestation
- Status: locked. Leave locked. Do not implement this endpoint.
- Parked: 2027-01-01. Reason: Core Loop #1 stays first; this module is locked until explicitly unlocked.

### Engine #4 — locked

- Name: Automated WCAG/ADA and State Privacy Compliance Scanner
- Proposed endpoint: `POST /api/audit-web-compliance`
- Proposed price: $497 / 497 USDC
- Status: locked. Leave locked. Do not implement this endpoint.
- Parked: 2027-01-01. Reason: Core Loop #1 stays first; this module is locked until explicitly unlocked.

## Current live KorSigil prices

These are the current live product prices. They are recorded here for reference only. This parking-lot entry does not change live prices.

- Candidate screen: $9 / 9 USDC
- Single audit: $49 / 49 USDC
- Outbound guard call: $1 / 1 USDC
- Outbound guard pack: $9 / 25 calls
- Growth Compliance Retainer: $997/month
- Enterprise ATS Firewall: $2,997/month

## Parked until Core Loop #1 is fully live-verified

- PulseMCP catalog listing and follow-up after submission
- Additional MCP marketplace listings beyond Glama health
- Google Search Console indexing and sitemap follow-up
- Extra product SKUs and recurring-plan expansion beyond the current tollbooth
- Scanner expansion beyond the current CA/CO Greenhouse, Lever, and Ashby buyer set
- New discovery catalogs, plugins, or agent-directory surfaces
- Growth experiments that do not close payment settlement or receipt verification

## How to use this file

Add a parked idea as a bullet with the date and the reason it is parked. Resume a parked item only after Core Loop #1 live verification is complete, or when the architect explicitly reorders the work.

Engine #2 is ACTIVE / DEPLOYED. Locked future modules stay locked until the architect explicitly unlocks them one at a time. Do not build Engine #3 or Engine #4, and do not add their endpoints, while they remain locked.
