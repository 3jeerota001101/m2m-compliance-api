# Crawford Sterling 2027 Regulatory Auto-Compliance API (M2M / MCP)

Autonomous Machine-to-Machine (M2M) REST API for auditing **January 1, 2027 AI-Hiring (ADMT) and Pay-Data statutory exposure** ($1,000/employee repeat penalty) and issuing machine-readable HTML/JSON compliance patches.

## Live Endpoints
- **Executive Web Scanner:** https://m2m-compliance-api.vercel.app
- **Audit & Auto-Patch API:** POST https://m2m-compliance-api.vercel.app/api/audit
- **OpenAPI Discovery Manifest:** GET https://m2m-compliance-api.vercel.app/api/manifest

## Quick Machine-to-Machine Request
curl -X POST "https://m2m-compliance-api.vercel.app/api/audit" -H "Content-Type: application/json" -d '{"company": "Acme Corp", "state": "CA", "headcount": 150, "ats": "Greenhouse"}'
