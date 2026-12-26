# AI cost accounting · Phase 1

Every paid attempt gets an ID in the existing `ai_usage_records` table before OpenAI is called. The table is authoritative for operation accounting. `ai_daily_spend` is the UTC budget commitment projection. `assistant_requests` holds the educational audit and a derived cost snapshot. A parent can remain `Started` even when its paid children are recorded and reportable.

## Lifecycle and transaction boundaries

```mermaid
sequenceDiagram
    participant App as Assistant, indexing or admin tool
    participant DB as PostgreSQL
    participant AI as OpenAI
    App->>DB: Begin, check daily cap if applicable, reserve and insert Prepared
    DB-->>App: Commit or reject
    App->>DB: Conditional Prepared to Dispatched update
    DB-->>App: Commit dispatch intent
    App->>AI: Invoke provider with no open DB transaction
    AI-->>App: Content, observed usage or failure
    App->>DB: Begin and conditionally write terminal outcome from Dispatched
    App->>DB: Replace reservation with calculated cost when available
    DB-->>App: Commit together
    Note over App,DB: Parent audit is finalized independently
```

- **Prepared** means the attempt exists and no dispatch intent has committed. An assistant or indexing attempt also has a reservation. A rejected reservation creates neither a call record nor a debit.
- **Dispatched** conservatively means the provider may have received the call. The application commits this state before calling the adapter. A crash between that commit and the HTTP send leaves an uncertain record.
- **Succeeded, Failed, Cancelled and TimedOut** are terminal execution outcomes. Usage and cost are independent. Failed content with complete counters may have a calculated cost. Successful content can have missing counters. A real zero remains zero.
- **Unresolved** is derived at read time for unfinished rows older than 15 minutes or terminal failures without complete usage. Live attempts are shown separately as pending. An unknown amount keeps any reservation. Age alone never releases it. A failed finalization leaves the attempt discoverable as dispatched.
- The GUID primary key makes the prepared record unique. Conditional updates enforce forward-only transitions. PostgreSQL locks the matching attempt row during finalization, so a second instance cannot adjust the daily commitment again. Updating the attempt and replacing its reservation share a transaction. The UTC reservation day is fixed before dispatch. Admin material analysis and poster edits use the same attempt lifecycle and retain their monthly warning/soft stop.

The worker skips an index task with an ambiguous dispatched attempt. A deliberate per-material retry acknowledges prior attempts and can incur a new charge. Full reindex and explicit OCR remain administrator actions. The indexer claims a material for the timeout plus a short grace period on its existing state row. It commits the claim before provider work and checks ownership when committing extraction, publishing chunks or releasing the claim. This replaces the connection previously held for the length of the job. [Attempt service](../backend/src/MathArchive.Application/Ai/AiAttemptAccounting.cs) · [Repository and transitions](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.cs) · [Index worker](../backend/src/MathArchive.Infrastructure/Assistant/RagPendingIndexer.cs) · [Indexer](../backend/src/MathArchive.Infrastructure/Assistant/RagIndexer.cs)

## Migration and reporting

The additive EF migration adds nullable attempt provenance, reservation, timestamps, provider identifiers and rate snapshots to usage records, with correlation and material indexes. The RAG state gains nullable retry approval and claim timestamps. Existing rows retain amounts, statuses and correlation. Missing provider provenance identifies legacy rows. Legacy backfill still prices only historical null estimates using current rates. New attempts are excluded even when usage or cost is unavailable. Newly completed assistant calls are never copied into usage at parent finalization. Apply the migration with the updated backend together so old application instances cannot continue the obsolete projection. [Migration](../backend/src/MathArchive.Infrastructure/Migrations/20261225120000_AddAiAttemptAccounting.cs) · [Parent audit](../backend/src/MathArchive.Infrastructure/Assistant/AssistantStore.cs)

The Usage, Assistant Statistics and RAG administration views show calculated amounts, held reserves, pending and unresolved attempts, missing usage, unpriced calls and coverage. The history table and CSV retain blank token/cost cells separately from zero. Legacy estimates stay visible in the existing estimated-cost reports. The new calculated-cost figure covers new attempts with usable usage and applicable rates. Paid operation figures group by call-start time. Educational request graphs still group by request start. Dates selected in the browser convert to an inclusive UTC start and exclusive UTC end, with UTC daily buckets. The daily budget is committed capacity. It already includes the relevant reservations and settled costs. [Usage UI](../frontend/math-archive-web/src/pages/admin/AiUsagePage.tsx) · [Shared accounting summary](../frontend/math-archive-web/src/pages/admin/AiAccountingSummary.tsx)

## Residual risks and Phase 2

An interrupted provider call can still have unknown actual usage. A failed commit cannot recover counters that existed only in process memory. Accounting preserves the attempt and any reserve and leaves reconciliation to a human. A short interruption can delay automatic index recovery until the material claim expires. Request audits have separate retention and may expire before operation history. The daily ceiling applies to modeled reservations and can be exceeded if reported cost exceeds the reserved model. Rate snapshots record the configured requested-model tariff, so provider alias changes, cached input discounts, service tiers and separate image/text billing can still cause divergence from invoiced cost.

Phase 2 should establish effective-dated prices for supported model identities, explicit alias mapping and the billing dimensions actually in use. Keep original usage and rate snapshots immutable and mark unsupported price dimensions explicitly. Provider invoices and exact recovery of charges when usage was unavailable remain separate work.

| Audit area | Before | Phase 1 | Basis |
|---|---:|---:|---|
| Reliability | 4/10 | 8/10 | Pre-dispatch persistence, transactional settlement, replay safety and visible uncertain outcomes. Lost responses still require reconciliation. |
| Cost attribution | 6/10 | 8/10 | Each call has a stage, attempt ID and parent correlation, with material attribution for indexing. Billing dimensions and billed-versus-delivered attribution remain partial. |
| Historical accuracy | 4/10 | 7/10 | New supported estimates preserve input/output rates and observed counts. Legacy provenance, prices by effective date and provider invoice amounts remain unavailable. |

## Verification

- The full Release backend suite passed 406 tests against a disposable PostgreSQL 16 database. The accounting regressions verify rollback on a failed attempt insert, concurrent admission, concurrent and repeated settlement, invalid transitions, terminal-write failure, parent-write failure, historical migration, canonical totals for parallel agents, and recovery and reporting of stale attempts. The indexing regression verifies restart-style recovery skips uncertain calls until an explicit retry.
- The subsequent focused Release run passed 141 tests, including the final provider parser and a regression for preserving correlation on truncated JSON. One additional PostgreSQL test passed separately, verifying a daily-budget rejection invokes no provider and leaves no attempt or debit.
- All 413 frontend tests and the SEO generator test passed. The production frontend build passed with the existing Vite large-chunk warning. The new Usage test covers missing usage, a held reserve, an unresolved dispatch and the CSV distinction between a blank and zero.
- Tests used synthetic files and stub providers. The populated upgrade was exercised only on the disposable database. No production migration, deployment, provider billing comparison or paid AI call was performed.
