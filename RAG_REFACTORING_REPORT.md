# RAG indexing reliability refactoring

## Confirmed problems

The findings in [the architecture audit](REFACTORING_PLAN.md) and [the cost audit](AI_COST_AUDIT.md) were checked against the implementation. The indexer recorded daily-budget and RAG-switch interruptions as Failed even though the worker only revisited Pending and Indexing. Ordinary full reindex inherited a Vision-enabled default, and incremental indexing could invoke Vision automatically. Intermediate extraction used a freshness read followed by a separate write. In between, a replacement or teacher approval could change what the indexer was allowed to publish. [Indexer](backend/src/MathArchive.Infrastructure/Assistant/RagIndexer.cs#L109) · [Worker](backend/src/MathArchive.Infrastructure/Assistant/RagPendingIndexer.cs#L35) · [Admin actions](backend/src/MathArchive.Api/Controllers/AssistantController.cs#L118)

## Implementation phases

1. **Deferred indexing and recovery.** Budget refusals and RAG-switch interruptions retain a recoverable state and safe reason. The worker pauses for one minute when disabled, when the ledger is at its cap, or when the remaining positive balance cannot fund the next reservation. Its ordinary interval is five seconds. Older Failed rows with a DailyBudget or Disabled reason are also eligible for recovery. Caller cancellation records Cancelled and requeues the material. A per-material deadline records TimedOut and leaves the material visible as Failed for deliberate retry. Other failures remain Failed. The UTC accounting and reservation rules are unchanged.
2. **Explicit extraction modes.** The full-reindex API calls the indexer with NativeOnly. Both confirmed OCR actions use AllowVision. Ordinary background work uses native, approved, or cached text. PendingVision and IndexingVision preserve already-authorized OCR through deferral or process interruption. The admin API maps those values to the existing Pending and Indexing labels. File changes and teacher approvals reset the state to ordinary Pending. No new column or migration is needed. The admin confirmation describes the ordinary pass as proceeding without new OCR.
3. **Concurrency-safe writes.** The indexer claims a consistent snapshot and checks the document version, stored filename, indexing state, and approved text under short PostgreSQL document and index-state row locks. Extraction data and NeedsText become visible in one guarded write. The final chunk replacement and failure handler use the same check. The teacher approval action saves under the same document-first lock order and releases the transaction before indexing. The provider calls, source reads, and chunk preparation run outside these transactions. Superseded work is audited without changing the newer row.

The existing document/file lifecycle and concurrency protections still own the upload path. The indexer retains native extraction, approved-text priority, the extraction cache, content/model-based embedding reuse, and atomic chunk replacement. The single-process semaphore continues to serialize indexing.

## State transitions

Before

```mermaid
stateDiagram-v2
    Pending --> Indexing
    Indexing --> Indexed: chunks committed
    Indexing --> NeedsText: insufficient text
    Indexing --> Failed: budget, RAG switch, timeout or other error
    Indexing --> Pending: caller cancellation
    Failed --> Pending: operator retry
```

After

```mermaid
stateDiagram-v2
    Pending --> Indexing: native or saved text
    PendingVision --> IndexingVision: prior explicit OCR resumes
    Indexing --> Indexed: guarded chunk commit
    IndexingVision --> Indexed: guarded chunk commit
    Indexing --> NeedsText: insufficient text
    IndexingVision --> NeedsText: unusable or unsupported text
    Indexing --> Pending: budget, RAG switch or caller cancellation
    IndexingVision --> PendingVision: budget, RAG switch or caller cancellation
    Indexing --> Failed: terminal error or timeout
    IndexingVision --> Failed: terminal error or timeout
    Failed --> Pending: operator retry
    Indexing --> Pending: newer document or approval supersedes work
    IndexingVision --> Pending: newer document or approval supersedes work
```

Superseded is an audit outcome. The current row remains owned by the newer operation. Interrupted Indexing and IndexingVision states are eligible for another worker tick after a restart.

## Architectural decisions and trade-offs

Persisted status values reuse the existing string column. A new flag or separate queue would add schema or operational work just to remember deferred OCR consent. An in-memory flag would lose that consent on restart. The database guard uses short transactions instead of a read-then-write check or a transaction across provider calls. Reusing the existing semaphore, ledger, and hosted worker fits the single-instance deployment. The worker stops the batch after a budget refusal, even if a cheaper later item could run. This keeps retries bounded and preserves predictable processing order.

## Regression coverage

The PostgreSQL tests use synthetic files and fake providers. They cover budget recovery without an operator retry, insufficient positive balance and the retry interval, older budget failures, RAG disable/re-enable, terminal native extraction failure, ordinary reindex with zero Vision dispatches, explicit OCR and cached transcription reuse, replacement during native extraction, approval during Vision, and caller cancellation before chunks publish. Existing tests cover embedding reuse, authorization, document upload concurrency, and analytics. [Extraction regressions](backend/tests/MathArchive.Application.Tests/Integration/RagExtractionTests.cs) · [Assistant integration tests](backend/tests/MathArchive.Application.Tests/Integration/AssistantIntegrationTests.cs)

## Actual validation results

- Phase 1 built successfully. All 29 focused assistant unit tests passed. The focused recovery integration test also passed once disposable PostgreSQL was available.
- Phase 2 built successfully. All 29 focused assistant unit tests, three focused PostgreSQL mode cases, and five focused admin UI tests passed.
- Phase 3 built successfully. The full concurrency-phase suite passed 388 tests. After adding the legacy recovery and retry-interval checks, the final backend build had zero warnings and errors and the full suite passed all **389 tests**, including PostgreSQL integration.
- The checked-in default credentials were rejected by the existing local Compose database. Verification used temporary PostgreSQL 16 containers with synthetic credentials and fixture-generated databases. The temporary containers were stopped after testing.
- The default frontend runner passed 395 tests and timed out on one local reconciliation test. A complete single-worker rerun with `npm test -- --maxWorkers=1` passed all **396 tests** across 51 files.
- All seven SEO generator tests passed. The frontend production build passed against a dummy loopback API URL. The SEO fallback generated stable pages and the base sitemap. Live material SEO was outside this run. Vite reported its existing large-bundle warning.
- `git diff --check` passed. No paid requests, production writes, schema migration, or dependency changes were made.

## Remaining limitations and follow-ups

A full pass is still synchronous and can be interrupted by a hosting timeout. The worker resumes a deferred material, while unvisited materials in a stopped full pass may need another maintenance run. Paid calls already dispatched can complete or incur a charge after cancellation or a switch change. Retained reservations and cached text reduce ambiguity and repeated work, but a process crash during provider execution can still cause another call later. OCR quality and live provider behavior require separate verification. Follow-up work can address full-pass keyset traversal and teacher-reviewed retrieval evaluation independently.

**LinkedIn story candidate.** “When a Daily Budget Should Pause a Job.” Show how a positive remaining balance can still reject the next reservation, how the existing PostgreSQL row represents recoverable work, and how a fake-provider regression proves resumption. A second diagram could show the narrow commit window that keeps a late OCR response from replacing newer teacher text. Use the test results as evidence and avoid cost-savings claims.
