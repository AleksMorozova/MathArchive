# AI cost accounting · Phase 5

## Verified OpenAI reporting capabilities

- OpenAI's organization Usage API returns capability-specific time buckets. Completions usage can group request counts and input, output and cached token counts by project, API key, user, model, batch and service tier where supported. These are usage observations. Activity exports can also be configured by capability and grouping. [Completions usage API](https://developers.openai.com/api/reference/resources/admin/subresources/organization/subresources/usage/methods/completions) · [Reviewing API usage and costs](https://help.openai.com/en/articles/10478918-reviewing-api-usage-and-costs)
- The organization Costs API uses one-day buckets with inclusive Unix start and exclusive end. It reports a decimal amount with currency and can group by project and charge line item, among other dimensions. Results can include billed model and quantity data where available. A billed model can differ from the request model. Null project or model fields are legitimate. Provider line items describe charges and are not MathArchive agent names. No request ID is documented in these aggregate responses. [Costs API](https://developers.openai.com/api/reference/resources/admin/subresources/organization/subresources/usage/methods/costs)
- The dashboard documents downloadable activity and cost exports, full UTC days and monthly cost breakdowns grouped by line item. Recent activity can appear with a delay and exports can take time to generate. Costs can contain signed adjustments or credits, and discounts can affect net cost. Invoice comparison requires the correct organization, invoice service dates and all billed scopes. The export describes consumption, which is distinct from receipt of a final invoice. [Monthly export guide](https://help.openai.com/en/articles/20001072-exporting-monthly-usage-details-from-the-api-usage-dashboard) · [Costs and usage example](https://developers.openai.com/cookbook/examples/completions_usage_api)
- Public documentation confirms the export workflow and grouping options. It does not establish a stable export CSV header or an authorized fixture for this implementation. MathArchive uses a versioned normalized JSON template. No provider account or live billing endpoint was accessed.

## Data ownership and architecture

The `ai_usage_records` ledger owns observed operations, original usage, prices and cost estimates. Phase 3 and Phase 4 own reserves, unresolved commitments, late evidence and administrative adjustments. Reconciliation reads those records and writes only to its own three tables. There are no repricing, budget, assistant availability or provider API calls on this path.

| Table | Contents |
|---|---|
| `ai_billing_imports` | External evidence normalized as immutable rows, scope, original file checksum, semantic checksum, importer, source, revision ancestry and active marker. |
| `ai_reconciliation_runs` | Original aggregate calculation and evidence IDs, attribution scope, thresholds, actor and timestamp. A review pointer tracks the current administrative state. |
| `ai_reconciliation_reviews` | Append-only state transitions with the preceding review pointer, actor, timestamp, classification, confirmation flag, reason and evidence reference. |

An imported provider amount remains a provider report. Invoice totals require actual invoice evidence. Version 1 does not import invoices or perform automatic currency conversion. Reserve exposure and signed budget adjustments are displayed separately and excluded from the difference. Review does not modify the original result. Follow the existing [budget resolution](AI_COST_ACCOUNTING_PHASE_3.md#outstanding-commitments-and-manual-decisions) or [late evidence](AI_COST_ACCOUNTING_PHASE_4.md#late-evidence-and-independently-audited-adjustments) process if independently verified attempt-level evidence justifies an adjustment.

## Normalized JSON v1

Start with a provider cost export and retain it securely outside MathArchive. Supply one organization, one project (or explicit `null` for true organization-level charges), one currency and one reporting window per file. Use an opaque source reference to locate the original offline. Exports filtered by a key, service tier or subset of charges do not establish completeness for the whole project. Preserve every disjoint cost line once. Do not place a daily total alongside the detail it sums or join activity exports to cost rows in ways that repeat money. If source subcategories share a normalized key, combine them only when the source proves that their charges are disjoint. Optional quantity and unit are independently reported evidence and aren't used to calculate prices. A provider product label belongs in `lineItem`. Supply `model` or `operation` only where independent evidence grants that exact attribution.

`from` is inclusive and `toExclusive` is exclusive. Both name complete UTC calendar days. A file with `complete: true` attests that its source covers the full declared scope for each closed day. Supply an explicit zero row for any verified zero day. Set `complete: false` for partial, delayed or month-to-date data that cannot establish each day. Consult the source again before confirming completeness. A report that includes today or later cannot yield a completed match for those days. Multiple non-overlapping reports may supply consecutive days.

File format is UTF-8 JSON, optionally with a UTF-8 BOM, up to 1 MiB and 4,000 rows per upload, with up to 250 rows per UTC day and 92 days per window. `amount` is required. Monetary amounts and quantities are ordinary JSON decimal numbers with up to 12 significant fractional digits and a magnitude of at most one trillion. Signed cost adjustments are retained. The supported input currency codes are USD, EUR, GBP, CAD, JPY, UAH, AUD and CHF. Only USD is comparable with the current ledger. Unknown fields, duplicate JSON properties, invalid dates or dimensions, invalid currency, missing complete days and duplicate logical row keys block commitment. No executable, archive or provider credential is needed.

Save this as `synthetic-provider.json` for the example:

```json
{
  "version": 1,
  "provider": "OpenAI",
  "organization": "org-synthetic",
  "project": "proj-synthetic",
  "from": "2026-07-01",
  "toExclusive": "2026-07-03",
  "currency": "USD",
  "sourceReference": "synthetic-closed-cost-export",
  "complete": true,
  "rows": [
    {
      "day": "2026-07-01",
      "lineItem": "inference input",
      "model": "model-a",
      "operation": "TutorAgent",
      "amount": 0.25,
      "quantity": 200,
      "unit": "tokens"
    },
    {
      "day": "2026-07-02",
      "lineItem": "verified zero day",
      "amount": 0
    }
  ]
}
```

Open **Використання AI → Звірка витрат AI**, choose the file, and preview it. Expect two valid rows, no duplicates, and USD 0.25. Confirm the import explicitly. The same file or reordered rows preview as duplicate. Changing 0.25 to 0.24 with the same window previews as a revision. Confirming preserves both versions and the revision link. A new overlapping window such as July 2–4 is rejected. Split it into a new July 3 window or revise the original complete slot from authoritative data.

For synthetic comparison, configure the scope below for the disposable test deployment, then enter July 1 through July 2 inclusive and run the comparison. The API receives an exclusive July 3 boundary. Automated fixtures create local attempts directly with stubbed outcomes.

```dotenv
AiReconciliation__Organization=org-synthetic
AiReconciliation__Project=proj-synthetic
AiReconciliation__From=2026-07-01
AiReconciliation__ToExclusive=2026-07-03
AiReconciliation__AbsoluteToleranceUsd=0.01
AiReconciliation__RelativeTolerancePercent=2
```

| Fixture | Expected automatic result |
|---|---|
| Local USD 0.25 with confirmed usage and pricing | Matched. Signed difference USD 0. |
| Local USD 0.20 and external USD 0.25 | Discrepancy. Signed difference +0.05, absolute difference 0.05, relative difference +25%. |
| Local USD 0.25, one additional operation with unknown cost | Incomplete coverage. Known amounts remain visible and there is no authoritative difference. |
| Missing report in an otherwise confirmed scope | Awaiting provider data. External amount is absent. |
| External EUR 0.25, undedicated project or unconfirmed time interval | Not comparable. External evidence remains visible. |
| Both independently observed totals zero | Matched if the reporting period is closed and complete. Relative difference is unavailable. |

## Matching, completeness and discrepancies

An operator confirms one exclusive deployment project and the UTC interval when all relevant MathArchive provider traffic belonged to it. The current ledger lacks per-attempt project IDs. Confirm exclusivity using the deployment's source records before configuring a range. Shared, migrated and unconfirmed scopes cannot be inferred from imported project names. Run results preserve the scope used at the time. Date, provider, organization and project form the base grouping. A run can narrow that grouping by exact model and operation if both sides have those labels. Local model is the observed returned ID when available or the requested ID otherwise. The importer makes no assumptions about alias equivalence or which agent produced a provider charge. If a dimension is absent on a material line, the filtered scopes cannot be compared. A missing selected group with recorded local activity is incomplete.

The comparison uses the provider dispatch date in UTC. Pre-dispatch rejections and prepared operations do not count as provider operations. Historical rows without verified provider attribution enter the uncertainty count and contribute no amount. An attributable known dispatch estimate contributes its original stored USD value. Pricing coverage is `(operations − unknown) / operations × 100`. Unknown includes operations with missing costs or missing pricing snapshots and unattributed historical observations. Missing usage and unresolved operations prevent a complete comparison even where included estimates are known. The comparison shows active and uncertain reserve amounts for the dispatch cohort, using the existing budget stale setting, and separate adjustment deltas. See the budget view for full commitments, including pre-dispatch and older unattributable commitments.

For a closed, fully covered, USD-comparable group, signed difference is `provider − MathArchive`, absolute difference is its magnitude, and signed percentage difference is `signed difference / MathArchive × 100` when the internal amount is positive. The calculation uses decimal arithmetic. Zero is distinct from missing data. A group with no local operations and evidence of external activity is incomplete. No authoritative difference is published for partial data. Close the full period, resolve the missing input, or import additional verified evidence, then create a new run.

| Automated status | Rule |
|---|---|
| Awaiting provider data | The project and period are confirmed and no applicable report exists. |
| Matched | Closed, complete and comparable. Signed difference is exactly zero. |
| Within tolerance | Complete and comparable. Both configurable absolute and relative tolerances pass. At a zero denominator only an exact match can pass. |
| Discrepancy detected | Complete and comparable and the difference exceeds either tolerance. |
| Incomplete coverage | External days or selected group are missing, the period is still open, or local evidence is uncertain. |
| Not comparable | Project/time attribution is unconfirmed, currencies differ, or a selected dimension is missing. |

The UI displays data-supported signals such as missing usage, absent tariff history, unpriced attempts with usage, unresolved attempts, signed provider rows, period gaps, unmatched activity and administrative adjustments. These signals do not establish the cause of a difference. Review categories support tariff or model changes, caching, discounts and credits, reporting lag, overlap and external activity. Store a reference before confirming a specific cause. A difference without adequate evidence stays unexplained. A project-level match can still hide offsetting differences within the period.

## Import publication and review

The preview is read-only. Confirmation binds to the exact uploaded bytes, the normalized hash and the active revision seen at preview. Semantic identity uses SHA-256 over canonical ordered rows and normalized decimals, including the period, provider, organization, project, currency and completeness marker. It excludes the source reference and JSON formatting. The original file digest remains visible in the evidence view. The normalized logical row key is `day + lineItem + model + operation` within the report scope. The amount is not part of that key.

A PostgreSQL transaction lock serializes overlap checks and publication across sessions. A unique checksum prevents duplicate evidence, and a filtered unique constraint permits one active revision per exact scope/window. A partial overlap with an active report for that organization and project is rejected. For the same window a new hash is an explicit revision. The new evidence and deactivation commit together. Retry of an already imported version is idempotent and cannot reactivate a superseded version. Report files are never executed and the normalized evidence excludes raw binary uploads. A repeatable-read transaction keeps the original run consistent across the external revision selection and local aggregate.

In an open issue, record a reason and optionally cite evidence. Move from open to reviewed, then to resolved. Reviewed or resolved issues can reopen, for example after new evidence appears. Every action records the previous and new states and is conditional on the last review ID. The administrator chooses the classification. The automatic comparison status stays visible, including after closure. Use a fresh run to compare a new report version.

The Ukrainian admin section has UTC date and scope filters, import preview and version history, run history with comparison and coverage, provider evidence and audit review, and CSV export. For imported or administrator-entered CSV text, the server quotes cells and neutralizes spreadsheet formula prefixes. Access to imports, evidence, comparison, review and exports requires `AdminOnly`. Report/project identifiers and user-entered content do not appear in telemetry labels or structured reconciliation log messages. The existing `MathArchive.AI` meter records import successes, failures and duplicates, completed comparisons, discrepancies, incomplete coverage and reviews. Import and reconciliation stages record duration.

## Migration and verification

[Migration 20261225215035](../backend/src/MathArchive.Infrastructure/Migrations/20261225215035_AddAiProviderReconciliation.cs) creates only the three reconciliation tables and their indexes and constraints. It does not populate any historical evidence. Install it using the project's existing migration process when ready. Reconciliation configuration is optional. The default has no confirmed project. This change does not require a provider account connection, organization API key, background synchronization, monitoring collector or database extension.

The [unit tests](../backend/tests/MathArchive.Application.Tests/AiReconciliationTests.cs), [PostgreSQL and API tests](../backend/tests/MathArchive.Application.Tests/Integration/AiReconciliationIntegrationTests.cs) and [frontend tests](../frontend/math-archive-web/src/pages/admin/AiReconciliationPage.test.tsx) include reordered evidence, duplicates, revisions, overlapping windows, concurrent commits, revision rollback on database failure, dispatch-day boundaries, aggregate matching, missing usage and price coverage, scope and currency mismatches, tolerance and zero denominators, append-only review, authorization, CSV safety and the import and review interactions. The PostgreSQL fixture uses a disposable database with EF migrations. The tests use only synthetic inputs.

- The model snapshot matches the EF Core model. The additive migration applied successfully in the disposable PostgreSQL 16 suite.
- The complete Release backend suite passed all 456 tests on disposable PostgreSQL 16, including the Phase 1–4 accounting regressions.
- The focused reconciliation and Swagger run passed all 16 tests. Swagger caught incorrect multipart metadata in the initial regression run. The final upload actions use standard file binding and passed the development Swagger and upload checks.
- The frontend passed all 424 tests. The production build and SEO generator test passed. Vite reported the existing large-chunk warning.
- No live provider datasets or paid AI calls were used. No production migration or deployment was performed.

```powershell
# Set MATHARCHIVE_TEST_CONNECTION_STRING to an authorized disposable local PostgreSQL database.
dotnet test backend/MathArchive.sln -c Release --filter 'FullyQualifiedName~AiReconciliation'
Set-Location frontend/math-archive-web
npm test -- AiReconciliationPage
```

## Architecture scorecard and final audit

| Area | Assessment | Evidence or remaining question |
|---|---|---|
| Durable accounting and budget enforcement | 9/10 | Reconciliation reads original evidence and never issues a financial mutation. |
| Attribution and billing evidence | 8/10 | Verified aggregate scope and revision history. Historical or shared project usage cannot be attributed mechanically. |
| Historical reproducibility | 9/10 | Runs retain original results, thresholds and report references. Evidence is versioned and reviews are append-only. |
| Operational observability | 9/10 | Existing bounded telemetry and operational uncertainty are visible alongside reconciliation. |
| Practical scale | 8/10 | Bounded imports and history pages. One dedicated import transaction lock for one administrator. |

The final architecture audit should independently verify that all paid call paths still use the immutable attempt ledger, rerun reservation and settlement race cases, inspect Phase 1–5 migration order on a representative historical schema, review source attribution and trust assumptions, and compare normalized evidence with an authorized sanitized export when one becomes available. An authorized real export would help verify the operator's normalization process and the chosen project scope. Invoice assertions require invoice evidence. Do not infer individual billed requests, tax, prepaid balances, shared-project attribution, provider data freshness, or model alias mappings from this implementation. A future separately authorized synchronization could retrieve the same aggregate evidence with scoped infrastructure without changing ledger ownership. Until then preparation of normalized source files is manual.


