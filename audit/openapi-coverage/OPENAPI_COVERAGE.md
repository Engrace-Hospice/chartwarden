# ChartWarden — OpenAPI Enrichment Coverage

> **Generated** (`bun run openapi:coverage`). Do not hand-edit — `arch:openapi-coverage`
> (in `arch:fitness`) keeps this in sync with source and enforces the ratchet.

`openapi:check` proves openapi.json was regenerated and that no enrichment targets a dead route. It does NOT prove a route carries a request contract — an unenriched route is still emitted, with no `requestBody` and a bare `200: OK`, and the generated client then types its body as `never`. This report is the coverage half.

**Totals:** 2179/2179 routes enriched (100%) · **1/1249 mutating routes read a body they publish none for** · 10/876 GETs carry no response schema

`Deficit` = routes with no enrichment entry; it is the ratcheted number (see `baseline.json`). `Mut. unpublished body` counts a POST/PUT/PATCH whose HANDLER READS a payload and whose contract publishes none — `client:gen` then types that body `never`, so the generated client cannot express the call. It used to count every mutating route with no body schema, which could never honestly reach 0 (an action POST correctly publishes none) and made shipping an empty `{}` schema the cheapest way to move it — 25 routes did exactly that. The reverse direction — a published body no handler reads, which returns 200 and discards the payload — is enforced by `arch:request-body-contract`, not counted here.

| Module | Routes | Enriched | Deficit | Mutating | Mut. unpublished body | GET | GET no resp |
|---|--:|--:|--:|--:|--:|--:|--:|
| 02-identity | 57 | 57 (100%) | 0 | 35 | 0 | 18 | 0 |
| 03-authorization | 19 | 19 (100%) | 0 | 10 | 0 | 7 | 0 |
| 04-audit | 13 | 13 (100%) | 0 | 5 | 0 | 8 | 0 |
| 05-patient | 49 | 49 (100%) | 0 | 28 | 0 | 21 | 4 |
| 06-admission | 100 | 100 (100%) | 0 | 74 | 0 | 26 | 0 |
| 07-care-plan | 32 | 32 (100%) | 0 | 19 | 0 | 12 | 0 |
| 08-encounters | 70 | 70 (100%) | 0 | 39 | 0 | 30 | 0 |
| 09-assessments | 26 | 26 (100%) | 0 | 12 | 0 | 14 | 0 |
| 10-hope | 33 | 33 (100%) | 0 | 17 | 0 | 16 | 1 |
| 11-orders | 38 | 38 (100%) | 0 | 25 | 0 | 13 | 0 |
| 12-dosespot | 43 | 43 (100%) | 0 | 30 | 0 | 13 | 0 |
| 13-emar | 28 | 28 (100%) | 0 | 18 | 0 | 10 | 0 |
| 14-idg | 39 | 39 (100%) | 0 | 22 | 0 | 14 | 0 |
| 15-discipline-care-plans | 31 | 31 (100%) | 0 | 19 | 0 | 12 | 0 |
| 16-bereavement | 82 | 82 (100%) | 0 | 54 | 0 | 28 | 0 |
| 17-scheduling | 39 | 39 (100%) | 0 | 20 | 0 | 17 | 0 |
| 18-evv | 26 | 26 (100%) | 0 | 16 | 0 | 10 | 0 |
| 19-oncall | 40 | 40 (100%) | 0 | 28 | 0 | 12 | 0 |
| 20-field-safety | 33 | 33 (100%) | 0 | 17 | 0 | 15 | 0 |
| 21-supplies | 40 | 40 (100%) | 0 | 27 | 0 | 12 | 0 |
| 22-documents | 60 | 60 (100%) | 0 | 31 | 0 | 27 | 3 |
| 23-billing-medicare | 128 | 128 (100%) | 0 | 69 | 0 | 57 | 0 |
| 24-billing-medicaid | 48 | 48 (100%) | 0 | 28 | 0 | 18 | 0 |
| 25-remittance | 184 | 184 (100%) | 0 | 117 | 0 | 64 | 0 |
| 26-cap | 27 | 27 (100%) | 0 | 12 | 0 | 15 | 0 |
| 27-cost-report | 45 | 45 (100%) | 0 | 28 | 0 | 16 | 0 |
| 28-fhir | 35 | 35 (100%) | 0 | 18 | 0 | 16 | 0 |
| 29-external-interfaces | 33 | 33 (100%) | 0 | 16 | 0 | 17 | 0 |
| 30-quality | 63 | 63 (100%) | 0 | 38 | 0 | 25 | 0 |
| 31-portal | 72 | 72 (100%) | 0 | 35 | 0 | 37 | 0 |
| 32-ai-platform | 32 | 32 (100%) | 0 | 11 | 0 | 17 | 0 |
| 33-reporting | 43 | 43 (100%) | 0 | 22 | 0 | 21 | 0 |
| 34-saas-tenant-platform | 107 | 107 (100%) | 0 | 68 | 0 | 38 | 0 |
| 35-subscription | 72 | 72 (100%) | 0 | 40 | 1 | 31 | 0 |
| 36-messaging | 221 | 221 (100%) | 0 | 109 | 0 | 94 | 1 |
| 37-ipu | 52 | 52 (100%) | 0 | 34 | 0 | 16 | 0 |
| 38-terminology | 19 | 19 (100%) | 0 | 6 | 0 | 12 | 0 |
| 39-consent | 27 | 27 (100%) | 0 | 13 | 0 | 13 | 0 |
| 40-mdm | 25 | 25 (100%) | 0 | 17 | 0 | 8 | 0 |
| 41-billing-commercial | 33 | 33 (100%) | 0 | 19 | 0 | 14 | 0 |
| bootstrap | 15 | 15 (100%) | 0 | 3 | 0 | 12 | 1 |
