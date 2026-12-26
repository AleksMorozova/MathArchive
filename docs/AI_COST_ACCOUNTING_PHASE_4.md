# AI cost accounting · Phase 4

Phase 4 adds operational intelligence to the existing AI Usage, Assistant Statistics, RAG and budget views. PostgreSQL remains authoritative for known usage estimates, held commitments and administrative adjustments. Native .NET telemetry explains timing and execution faults. It does not replace or amend financial records.

## Architecture and correlation

```mermaid
flowchart LR
    R[Student request or admin operation] --> A[Phase 3 admission and attempt]
    A --> P[OpenAI operation]
    P --> S[Settlement or late evidence]
    S --> L[(AI usage records)]
    R --> Q[(Assistant request audit)]
    Q --> D[Existing admin views]
    L --> D
    A --> T[ActivitySource and Meter]
    P --> T
    S --> T
    T --> B[Bounded local timing snapshot]
    B --> D
```

`MathArchive.AI` is the source name for both activity spans and metrics. Assistant, agent, provider, retrieval, pricing, calculation, indexing, admission, budget lock/projection, settlement and dashboard work have timed scopes. Nested operations inherit the asynchronous activity context, including concurrent Tutor and Exercise tasks. A request or attempt ID can appear on a trace span or in a structured audit log. Metric labels contain bounded stage, known operation, budget scope, period or outcome values. Prompts, source text, model strings, student IDs and provider request IDs are excluded from metric labels. The application works with or without a collector. [Telemetry source](../backend/src/MathArchive.Application/Ai/AiTelemetry.cs)

The duration histogram records milliseconds. The event counter includes admission, hard and shared-cap rejections, missing pricing or envelope, overruns, conflicts, late evidence, resolutions and late adjustments. Budget gauges use the most recent successful current-period administration snapshot in this process. Refreshing a dashboard updates sampled state and does not send notifications. Advisory-lock timing is the lock command's elapsed time, including PostgreSQL round trips. [Budget lock and adjustments](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.Budgets.cs)

## Metric catalog

| Metric | Numerator and denominator or inclusion rule |
|---|---|
| Attempts and dispatch | All matching ledger rows for attempts. A dispatched attempt has a recorded dispatch timestamp. Rejected admission creates no paid attempt. Historical rows without a dispatch marker still contribute known ledger cost. |
| Success, failure, cancellation and timeout | Counts by canonical terminal execution status among dispatched attempts. Success refers to a usable provider operation. Verification logic and student delivery have separate outcomes. |
| Missing usage and unpriced | Terminal dispatched rows with a missing input or output count, or without calculated cost, respectively. A zero count or amount is valid data. |
| Unresolved | Currently unsettled attempts with stale or terminal unpriced state, plus accepted uncertainty still held. Resolved releases and audited late adjustments leave this cohort. Phase 3 budget projections remain the source for outstanding dollar amounts. |
| Known calculated spending | Sum of available stored per-attempt estimates, including applicable failed operations and legacy estimates. A completely unknown amount is absent. Late evidence and manual budget adjustments remain separate. |
| Average priced dispatched attempt | Sum of known dispatched estimates divided by the number of priced dispatched attempts. Coverage is that count divided by all dispatched attempts. Unknown prices remain outside the average denominator. |
| Average completed student request | Known attempt costs of completed parents divided by completed parents with at least one recorded dispatch. Coverage of their workload is shown separately. A request cohort uses parent creation time and includes correlated dispatches even if a child crosses the date boundary. |
| Average server-completed answer | Known costs of parents with a server completion marker divided by their count. A second measure divides the entire cohort's known cost, including failed and abandoned work, by the same delivered count. Both require a nonzero denominator. |
| Failed, abandoned and not sent | Known costs of unsuccessful terminal parents, aged `Started` parents and explicit delivery failures respectively. Categories may overlap. The operation report also exposes cancelled-operation cost separately from the combined non-success total. |
| Repeat and verification costs | Regeneration is explicitly marked when verification starts another round. The request-level regeneration total uses Tutor/Exercise generation only, and verification reports all Verifier calls separately. Index retries and reindexing are marked when the existing index state identifies them. Costs can reflect legitimate quality or recovery work. |
| Provider latency | Raw provider-call measurements on attempt rows, grouped by operation and model. PostgreSQL computes P50/P95/P99 over individual observations and reports the sample count. Older attempts without a duration are excluded. |
| Request latency | Stored wall-clock duration of completed paid parent requests. Overlapping children remain independent and do not add to the parent's duration. |
| Local timings | Fixed histogram bucket upper bounds over the lifetime of this process. Percentiles are approximate and unavailable above the last bucket. These readings are independent of historical filters. |

The server delivery marker is written after successful HTTP response completion. It cannot establish that a browser rendered or a student read the answer. Cancellation or known failure can record `NotSent`. An interrupted or unrecorded completion remains unknown. Direct answers with no paid stage are excluded from paid-request economics. Older parent audits retain their available original data. [Request audit](../backend/src/MathArchive.Application/Assistant/AssistantOrchestrator.cs) · [Delivery recording](../backend/src/MathArchive.Api/Controllers/AssistantController.cs) · [Aggregation queries](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.Observability.cs)

## Reservation accuracy, cache and indexing

Reservation totals compare dispatched attempts with both an initial reserve and a calculated result. Released capacity is the sum of positive `reserve − cost`. Overrun count and amount use positive `cost − reserve`. Mean reservation-to-cost ratio excludes zero calculated costs and retains zero cost in absolute comparisons. Signed reservation error is also grouped by operation and model with discrete P50 and P95. The system makes no automatic adjustment to envelopes or safety margins.

The cached-token ratio divides reported cached input by reported input on attempts with cache metadata. The request cache-hit fraction is separately available from the hit and sample counts. The provider does not report eligibility for all tokens, so eligible-token share is unavailable. Calculated savings come from Phase 2 snapshots. The standard-rate counterfactual adds those savings only to the calculated costs of the same observed operations. Index reporting distinguishes paid embedding/OCR dispatches, explicitly recognized repeats, reuse of vectors and cached extracted text. Reuse adds inexpensive counters to the existing index audit. Old snapshots are left unknown.

## Administration and anomalies

The optional analysis panel on AI Usage reuses its dates and operation, status and model filters. It shows coverage, known cost, anomalies, operation/model detail, reservation accuracy, cache and indexing results, and local performance. RAG administration can open the same 30-day indexing summary on demand. Assistant Statistics shows paid request economics and a drill-down with relative dispatch times, parallel branches, provider durations, model, pricing, reservation and budget outcome. Existing student query and answer text remain available in collapsed sections. The budget review shows original resolution, late provider evidence and any separate corrective decision.

The analysis endpoint defaults to 30 days and caps analysis and comparison windows at 92 days. Comparisons use the preceding equal-duration window and the same filters. A small sample never triggers a rate or increase warning. The default `AiObservability` settings use 20 samples, 20% failure or timeout, 25% repeats, 15% overrun, 100% spending increase with at least $0.01 in known baseline cost, and 100 ms local budget lock P95. Growing unresolved counts compare current outstanding rows by creation cohort, rather than a reconstructed historical balance. Missing usage, unpriced operations and unreviewed conflicting evidence are shown as direct observations. Pricing readiness stays in Administration. Warnings are derived on read and no durable duplicate-alert table or external notification system is required.

## Late evidence and independently audited adjustments

Phase 3's finalization predicate excluded an already resolved attempt. That dropped valid late provider evidence. The amended transaction takes the same original-month lock and, if normal settlement loses to an existing resolution, records the first available valid late evidence on the same attempted operation. It retains reported counters, identifiers, provider outcome, known calculated estimate and pricing details separately. Conflict means the late estimate differs from the amount retained by a verified resolution. Accepting uncertainty alone makes no factual charge assertion.

Late evidence does not touch the original calculated cost, provider snapshot, resolution, or daily balance. The AdminOnly budget history offers one explicit follow-up when the evidence includes a priced amount. It requires a reason and reference and records the new decision and signed delta in a separate audit with its own conditional transition. The original UTC budget projection changes once. Replaying closure, late evidence, or a competing adjustment cannot settle twice. Evidence without a supported amount remains visible without exposing an adjustment action. [Late completion](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.cs) · [Independent adjustment](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.Budgets.cs)

## Migration and local performance

The [additive migration](../backend/src/MathArchive.Infrastructure/Migrations/20261225150000_AddAiObservability.cs) adds nullable timing, repeat, evidence and adjustment fields to operation rows, and nullable delivery/reuse markers to existing request audits. It preserves existing money, reservations, immutable prices, and resolution history. It does not reconstruct old delivery markers or late evidence lost before Phase 4.

The [synthetic benchmark](../backend/tests/MathArchive.Application.Tests/Integration/AiObservabilityIntegrationTests.cs) used .NET 9.0.20 Release on a Windows host reporting 16 logical processors, PostgreSQL 16 in a loopback Docker container, 6,000 attempts, 3,000 request audits and 12 concurrent admissions with a hard global month policy. No provider calls were made. One observed run measured:

| Check | Elapsed |
|---|---:|
| Admission batch, 12 parallel requests | 403.7 ms |
| Local budget lock P50 / P95 / P99, 12 samples, bucket upper bounds | 500 / 500 / 500 ms |
| Budget projections for ten scope/period combinations | 75.9 ms |
| Usage analysis and comparison | 88.7 ms |
| Existing assistant statistics | 128.0 ms |
| Request audit and two child details | 57.3 ms |

Timing includes local connection/EF overhead and single-run effects. The simplified unfiltered operation grouping plan used a sequential scan and hash aggregation. Range queries reuse timestamp indexes and the existing correlation index for child lookup. The report SQL uses set aggregates and bounded detail reads. This run does not establish production throughput or justify new indexes, projections or locking infrastructure.

## Verification

- The Release backend build and 175 affected tests passed on disposable PostgreSQL 16. Coverage included Phase 1–3 regressions, original-period budget integrity, request and operation aggregations, observed HTTP response completion, concurrent acceptance of late evidence, stable original snapshots and the synthetic benchmark.
- The full frontend suite passed 420 tests. The production build and SEO generator test passed, with the existing Vite large-chunk warning. New browser-independent tests exercised date filtering, coverage, missing cache eligibility, a parallel timeline and approval of a separate budget correction.
- All provider interactions were synthetic or stubbed. No paid AI requests, production migrations or deployments were performed.

## Updated scorecard and Phase 5

| Area | Phase 4 score | Basis |
|---|---:|---|
| Observability | 9/10 | Cost, delivery, performance, unresolved operations and operational spans are connected. Warning history remains derived. |
| Attribution | 9/10 | Independent attempt and request cohorts, explicit repeats, index reuse and cost coverage. |
| Reliability and budget protection | 9/10 | Preserved atomic admission and replay-safe settlement, with independently audited late corrections. |
| Historical accuracy | 9/10 for observed attempts | Reproducible estimates and immutable original evidence. Legacy gaps and invoice verification remain. |
| Scalability | 7/10 | Bounded reports and no extra ledger. Monthly writer contention is measurable. |

Phase 5 should compare immutable attempts and audit adjustments with provider billing exports, define matching and discrepancy rules, and establish which external charge fields can verify invoice totals. It should keep known estimated spending, authorized budget adjustments and provider-confirmed charges distinct. Provider cache eligibility, unavailable old delivery records, and usage lost before observation remain genuine unknowns.
