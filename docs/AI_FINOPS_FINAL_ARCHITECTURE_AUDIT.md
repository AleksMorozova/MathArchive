# MathArchive AI FinOps architecture and production readiness audit

## 1. Executive summary

**Verdict: Requires targeted fixes before production.** The architecture is proportionate to a single administrator and a small public educational site. The application commits one attempt before every supported paid call, serializes budget admission in PostgreSQL and settles the canonical row and daily projection together. Reconciliation preserves report revisions and review decisions without writing to the usage ledger.

The global budget projection can count the same pre-Phase-1 spend twice when a historical settled attempt and the daily counter reflect that spend. A failed settlement write can also discard valid provider evidence already received by the process, leaving a durable but unpriced dispatch and a held reserve. Late completion has a related first-write limitation. These defects have bounded corrections within the existing architecture. **No P0 issues were found** in the reviewed scope.

This audit reviewed the working tree on base commit `b5b631d61c9f856d7819e523506002abb2d7f979`. The tree already contained Phases 1–5 and unrelated edits. The original audit and the five phase reports were treated as claims, checked against current code, migrations and synthetic tests. There was no production database, provider account, sanitized billing export, production proxy configuration or student data available. All financial observations here are synthetic or independently derived from source. [Original audit](AI_COST_ARCHITECTURE_AUDIT.md) · [Phase 1](AI_COST_ACCOUNTING_PHASE_1.md) · [Phase 2](AI_COST_ACCOUNTING_PHASE_2.md) · [Phase 3](AI_COST_ACCOUNTING_PHASE_3.md) · [Phase 4](AI_COST_ACCOUNTING_PHASE_4.md) · [Phase 5](AI_COST_ACCOUNTING_PHASE_5.md)

| Previous claim | Independent check |
|---|---|
| Phase 1 durable attempts survive unsuccessful requests. | Confirmed for the attempt and reserve. An experiment forced a database error after receipt and reproduced the documented loss of non-durable counters. |
| Phase 2 priced attempts are reproducible after reconfiguration. | Confirmed for supported, populated snapshots. Legacy null backfill has no applied-rate provenance. Current registry resolution of a different returned model is not an authenticated provider tariff. |
| Phase 3 global projections reconcile the legacy counter. | Confirmed for rows linked to a reservation day. A pre-Phase-1 fixture representing one settled charge in both places contradicted disjointness of the projected total. |
| Phase 4 late provider evidence is retained and adjustments replay safely. | Confirmed for one complete late response. The first-write acceptance condition also accepts partial evidence and can prevent a more complete follow-up. The 500 ms local statistic is a bucket boundary. |
| Phase 5 aggregate reconciliation keeps earlier accounting intact. | Confirmed for report publication, revisions and reviews through app entry points. Import completeness and dedicated-project attribution require external evidence. |

## 2. Verified architecture

```mermaid
flowchart LR
    Student[Public assistant] --> Gate[Process admission and request deadline]
    Gate --> Parent[Assistant request audit and orchestration]
    Parent --> Agents[Router / Tutor / Exercise / Verifier]
    Parent --> Search[Retrieval and query embedding]
    Admin[Authorized administration] --> Upload[Material analysis / poster]
    Admin --> Index[Schedule or retry indexing]
    Worker[Persisted pending work] --> Index
    Index --> Reuse[Claim material and reuse text or vectors]
    Agents --> Accounting[Quote and durable attempt admission]
    Search -->|embedding only| Accounting
    Reuse -->|new embedding or OCR| Accounting
    Upload --> Accounting
    Accounting --> Mark[Commit dispatch intent]
    Mark --> Provider[OpenAI API client]
    Provider --> Normalize[Usage normalization and pricing]
    Normalize --> Settle[Conditional settlement or late evidence]
    Settle --> Ledger[(AI usage records)]
    Settle --> Counter[(Legacy UTC daily spend)]
    Ledger --> Views[Usage / budget / statistics]
    Parent --> Views
    Accounting --> Telemetry[ActivitySource and Meter]
    Provider --> Telemetry
    Imported[(Versioned reports)] --> Compare[Aggregate reconciliation]
    Ledger --> Compare
    Compare --> Audit[(Run snapshot and reviews)]
```

| Paid path | Model and provider entry point | Local control and attribution |
|---|---|---|
| Router, Tutor, Exercise, Verifier | Saved role model or OpenAI default. Responses API via `PaidAiService`. | Parent GUID, independent attempt GUID, local call/input/reservation cap and legacy daily plus configured policies. Mixed Tutor/Exercise can overlap. Verification can trigger a new paid generation. |
| Query embedding | Saved embedding model. Embeddings API. | Same paid service, operation `Embedding` and assistant budget scope. Local document search itself has no provider dispatch. |
| Index embedding | Same embedding provider, operation `IndexEmbedding`. | Index audit and material ID, index scope and shared daily counter. Vector reuse avoids a new dispatch. |
| OCR and vision | Saved vision model, validated supported family, Responses with image/PDF input. | Index claim, upload/page controls, modeled input allowance and shared/index policy. Reused extraction has no new dispatch. |
| Material analysis | Configured text model. Provider Responses client after upload validation. | Admin role, audit actor, independent request and attempt IDs. Hard policies require pricing and a configured envelope. |
| Poster generation | Configured image model. Multipart image edit client. | Admin role, file signature/size checks, separate poster budget scope and image tariff. |

[Assistant orchestration](../backend/src/MathArchive.Application/Assistant/AssistantOrchestrator.cs#L42) · [Paid service](../backend/src/MathArchive.Application/Assistant/AssistantContext.cs#L46) · [Index work](../backend/src/MathArchive.Infrastructure/Assistant/RagIndexer.cs#L117) · [Material](../backend/src/MathArchive.Application/Ai/MaterialAnalysisService.cs#L33) · [Poster](../backend/src/MathArchive.Application/Ai/ImagePosterService.cs#L29) · [Provider routing](../backend/src/MathArchive.Infrastructure/Assistant/OpenAiAssistantProvider.cs#L12)

```mermaid
sequenceDiagram
    participant App
    participant DB as PostgreSQL
    participant AI as OpenAI
    App->>DB: TX1 begin, lock UTC month, read budget and commitments
    App->>DB: Reserve legacy daily amount if applicable, insert Prepared, commit
    App->>DB: Conditional standalone update to Dispatched
    Note over App,AI: No accounting transaction spans the network call
    App->>AI: Single provider call for this attempt
    AI-->>App: Observed usage or partial / uncertain outcome
    App->>DB: TX2 original month lock and conditional terminal write
    App->>DB: Settle daily delta or preserve eligible late evidence, commit
    App->>DB: Independent parent outcome and server response marker
```

`ai_usage_records` is authoritative for internally observed attempts, saved tariffs, original amounts and attempt-level adjustments. `ai_daily_spend` is the older shared admission projection and includes historical residuals. The parent audit describes educational intent, delivery and derived totals. The budget and statistics views are derived queries. Imported reports, run snapshots and review history own the external evidence and decisions. Meter samples and percentiles are process telemetry. [Repository transactions](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.cs#L14) · [Budget projections](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.Budgets.cs#L29) · [Reconciliation data model](../backend/src/MathArchive.Infrastructure/Persistence/AiReconciliationModel.cs#L55)

## 3. Accounting invariants

Results apply to supported entry points and the audited database schema. Constraints and application predicates are identified individually. The database key guarantees one row per local attempt GUID. It has no unique provider request-ID constraint, no provider-side idempotency guarantee and no database policy preventing a privileged direct writer from changing a snapshot.

| Invariant | Implementation and database guarantee | Test evidence and residual | Result |
|---|---|---|---|
| Durable before send | TX1 writes Prepared and holds capacity. A conditional PostgreSQL update must commit the dispatch marker before the provider delegate runs. | Duplicate insert rolls back the reserve. Restart between the marker and HTTP send leaves uncertainty. [Start](../backend/src/MathArchive.Application/Ai/AiAttemptAccounting.cs#L44) · [Tests](../backend/tests/MathArchive.Application.Tests/Integration/AssistantIntegrationTests.cs#L149) | Verified |
| Rejected admission sends nothing | Each caller awaits admission before its provider call. A refused TX1 rolls back. | Shared and scoped rejections and a mixed request are covered. Provider rejection after entry is a different outcome. [Admission](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.cs#L14) · [Scope test](../backend/tests/MathArchive.Application.Tests/Integration/AiBudgetIntegrationTests.cs#L25) | Verified |
| One identity per local dispatch | Fresh GUID per invocation. PostgreSQL primary key. Parent correlation is independent. | Mixed parallel request asserts independent attempts. Re-running a user request creates new paid work. [Entity](../backend/src/MathArchive.Domain/AiUsage/AiUsageRecord.cs#L5) · [Mixed test](../backend/tests/MathArchive.Application.Tests/Integration/AssistantIntegrationTests.cs#L293) | Verified |
| Settlement once | A single conditional UPDATE from Dispatched plus original-month lock and daily delta in the same transaction. | Concurrent settlement and replays covered. A failed transaction rolls back evidence and delta together, leaving a hold. [Finalize](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.cs#L77) · [Test](../backend/tests/MathArchive.Application.Tests/Integration/AssistantIntegrationTests.cs#L149) | Verified for committed transitions |
| No double release | Resolution compares state, dispatch timestamp and resolution-null. Late adjustment checks its own null marker. Both use the same month lock. | Competitions and adjusted replays covered. Money can stay held when no evidence reaches the application. [Resolution](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.Budgets.cs#L109) · [Race test](../backend/tests/MathArchive.Application.Tests/Integration/AiBudgetIntegrationTests.cs#L92) | Verified |
| Hard caps against admission races | Global and applicable scope policies are evaluated after the transaction advisory lock. Counter UPDATE tests remaining daily capacity. | Real DB concurrent callers and cap rejection covered. Requires homogeneous writers and verified reservation envelopes. Actual charges can overrun an envelope. [Lock](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.Budgets.cs#L14) · [Concurrency test](../backend/tests/MathArchive.Application.Tests/Integration/AiBudgetIntegrationTests.cs#L25) | Verified for modeled admission |
| Parent failure cannot erase paid children | Child transactions have their own scopes and no cascading foreign key to the parent audit. | Mixed execution and counted failed children tested. Existing suite does not force every parent-write failure. Orphan children lose parent drill-down, retain operation evidence. [Parent finish](../backend/src/MathArchive.Application/Assistant/AssistantOrchestrator.cs#L116) · [Child mapping](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRecordConfiguration.cs#L9) | Verified for preservation |
| Missing usage distinct from genuine zero | Nullable integer counters. Embedding output is known zero only when prompt usage is present. Unsupported and missing usage leave nullable cost. | Provider fixtures and pricing tests. Legacy rows lack equivalent provenance. [Normalize](../backend/src/MathArchive.Infrastructure/Ai/OpenAiObservedUsage.cs#L13) · [Tariff tests](../backend/tests/MathArchive.Application.Tests/OpenAiTariffTests.cs) | Verified for canonical rows |
| Costs distinct from holds | Nullable original amount and reserve fields. Budget views decompose committed, unsettled and adjusted money. | Upgrade and snapshot tests cover known paths. Legacy provenance can overlap in global totals, F1. [Projection](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.Budgets.cs#L47) | Verified for storage, partial for projection |
| Immutable, reproducible historical rates | Quote and result JSONB, normal finalization predicate, legacy updater restricted to previously unpriced legacy rows. | Stored returned tariff is replayed in a test. Pre-snapshot records and live returned-model lookup have limitations. No DB trigger makes JSON immutable. [Pricing](../backend/src/MathArchive.Application/Ai/OpenAiUsageCostCalculator.Tariffs.cs#L107) · [Replay test](../backend/tests/MathArchive.Application.Tests/Integration/AssistantIntegrationTests.cs#L198) | Partially verified across history |
| Admin adjustment keeps original evidence | Result and resolution JSONB are separate fields. Admin audit carries actor, reason, evidence and applied delta. | Verified-usage resolution asserts frozen price and original cost preservation. Previous configuration edits exist in structured logs only. [Resolution](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.Budgets.cs#L142) · [Test](../backend/tests/MathArchive.Application.Tests/Integration/AiBudgetIntegrationTests.cs#L167) | Verified through app |
| Late evidence cannot vanish | Eligible first late write has its own conditional update under the month lock. | Existing single valid late completion is covered. Finalization failure and partial-first ordering can lose better evidence, F2/F3. [Late storage](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.cs#L131) · [Test](../backend/tests/MathArchive.Application.Tests/Integration/AiObservabilityIntegrationTests.cs#L113) | Violated for the unconditional claim |
| Reconciliation does not amend accounting | Separate table mappings and queries. Publication and review have no ledger UPDATE. | Integration compares serialized ledger and legacy counter before and after review and revision. [Store](../backend/src/MathArchive.Infrastructure/Persistence/AiReconciliationStore.cs#L110) · [Test](../backend/tests/MathArchive.Application.Tests/Integration/AiReconciliationIntegrationTests.cs#L105) | Verified through app |
| Internal scopes do not inflate global spend | Global scans ledger once. Scope rows are filtered subsets. Older counter residual is subtracted only if there is an identifiable ReservationDay. | Verified for canonical rows. Reproduced counter overlap with a pre-Phase-1 row, F1. [Projection](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.Budgets.cs#L37) | Violated for some legacy history |
| External reports do not double count | Unique normalized checksum, partial unique active interval key, transaction lock for cross-interval overlap checks. | Concurrent duplicates, overlap and revision rollback covered. The relational unique index alone does not prove arbitrary interval exclusion, and normalization depends on truthful disjoint source rows. [Import](../backend/src/MathArchive.Infrastructure/Persistence/AiReconciliationStore.cs#L21) · [Test](../backend/tests/MathArchive.Application.Tests/Integration/AiReconciliationIntegrationTests.cs#L31) | Verified through app for the same scope |

## 4. Financial correctness

The strongest guarantees are transactional preservation of local intent and capacity, and replay-safe local transitions. There is no atomic transaction with OpenAI. Attempts that crossed the dispatch boundary without usable billing evidence remain uncertain. Valid purchase evidence can be lost after an uncommitted settlement, and a resolved attempt can retain only its first late payload. Existing estimates are stored once and amount-bearing misclassifications should be corrected through audited decisions, never by overwriting tariff JSON or historical amounts.

The historical counter can describe the same amount as legacy usage rows. The baseline paid assistant reserved and settled `ai_daily_spend` and the parent saver also wrote priced child rows. The current projection has a legitimate ambiguity for old attempts with no reservation links. It treats all remaining counter money as additional even when a reconstructed example has explicitly shared provenance. This is conservative on spend admission at the cost of financial accuracy and possible denial of valid work. The proper remedy must distinguish proven overlap from unknown commitments, keeping uncertainty explicit. [Global residual](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.Budgets.cs#L62)

The legacy `MonthlyWarningLimitUsd` and optional blocking switch are a separate reported-spend threshold in two admin tools. It is a pre-check outside the admission lock and excludes unknown holds in its comparison. The Phase 3 hard policy is the transactional budget. A historical report, a modeled commitment, an internal estimate, a provider charge aggregate and an invoice are different measures. [Usage summary](../backend/src/MathArchive.Application/Ai/AiUsageService.cs#L9) · [Legacy admin pre-check](../backend/src/MathArchive.Application/Ai/MaterialAnalysisService.cs#L86)

## 5. Failure and concurrency analysis

| Scenario | Observed behavior or source result | Verification and remaining exposure |
|---|---|---|
| Crash before/during reserve or duplicate insert | No committed paid attempt or charged reserve if TX1 fails. | Existing duplicate-PK rollback integration. Real process kill before COMMIT is inferred from PostgreSQL transaction behavior. |
| Crash after reserve, before dispatch | Prepared row and booked capacity remain. Stale guarded AdminOnly cancellation can release once. | Dispatch-versus-cancel test. No automatic expiry or provider charge assumption. |
| Crash after marker but before send or response | Dispatched can mean intent, sent-but-unconfirmed, or executed. Hold remains and operator review is needed. | Marker and invariants inspected. Actual network/crash distinction is unobservable without provider evidence. |
| Failure after provider response or during finalization | TX2 rollback keeps prior status and hold. Original observed payload is only in process memory and is discarded if persistence fails. | Local database constraint fault observed the rollback, F2. Independent 5-second deadline also leaves capacity held if exhausted. |
| Parent audit persistence or response completion fails | Parent status/delivery can remain unknown, retries log failures, child rows remain independent. | Source ordering and no child FK. No deterministic process kill or parent write fault for all paths. |
| Timeout/cancel and malformed/partial responses | Finished content and billed usage are independent. Invalid output can retain parsed counters. Network/no valid counters remains unpriced. | Provider contract tests and stub workflow. Non-success HTTP retains ID/status, not independent token data from the error body. |
| Duplicate completion or concurrent resolution | Status predicates and original-month lock enforce a single committed write/delta. An eligible losing completion may record late evidence. | PostgreSQL settlement, race and late correction tests. Partial evidence can suppress a later stronger payload, F3. |
| Restart during indexing | DB claim and persisted pending state support resumption. Worker suppresses auto-repeat of uncertain dispatched work until explicit retry. Material version/claim guards publishing. | Existing stub index tests exercise retry, reuse and interruptions. A known paid response can precede failed chunk publication, causing a new paid attempt on recovery. |
| Multiple instances | Shared PG budget and claims serialize homogeneous callers. Per-instance throttling, activity histograms and RAG gate are local. | Independent contexts compete in tests. No multi-host end-to-end run. Keep the existing single-instance Render storage deployment. |
| Conflicting billing imports | Publication lock, exact active slot and unique digest are rechecked with preview token. Failure rolls back supersession. | PostgreSQL concurrent duplicates and forced revision write failure verified in suite. |

Admission takes a transaction-scoped advisory lock keyed on the attempted UTC month, then evaluates caps and writes ledger and counter. Settlement and resolutions first find the immutable original month, then take that same lock before modifying money. Dispatch has a short row-status update with no monthly lock and the cancellation predicate checks the previous dispatch timestamp and status. Reconciliation uses a separate advisory namespace for publication and a row lock for review. There is no lock-order cycle with billing runs. PostgreSQL default Read Committed is used for money writers, Repeatable Read for dashboard budget projections and reconciliation snapshots. EF scopes open short connections per operation. Parallel agents use fresh contexts through repositories. RAG releases the short DB claim transaction before provider work, while intentionally holding its application gate through indexing. [Budget lock](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.Budgets.cs#L14) · [RAG application gate and claim](../backend/src/MathArchive.Infrastructure/Assistant/RagIndexer.cs#L103) · [Review lock](../backend/src/MathArchive.Infrastructure/Persistence/AiReconciliationStore.cs#L170)

Budget settings are read under the admission lock for supported calls. Saving settings uses a separate transaction. An already admitted call is authorized using the policy it read. A policy change or feature switch is not a provider cancellation mechanism and a dashboard may briefly show a different policy snapshot. The database protects money for the original period even when policies are edited mid-flight. Month-boundary accounting uses the saved quote/start period for reservations and the dispatch UTC day for reconciliation. This distinction is intentional and should be visible in comparative incident analysis.

## 6. Pricing engine

Standard formulas independently checked below use decimal arithmetic. Pricing version intervals are start-inclusive/end-exclusive. Lookup uses model and operation, accepts a single explicit alias, rejects intersecting version intervals, prefers exact configured schedules and avoids falling back through a configured gap. A different returned model is resolved at the saved quote time and its tariff is stored with calculated lines. A same-model response uses its frozen quote. The returned-model path depends on the process registry at finalization, while completed rows have self-contained pricing evidence. Legacy current-rate backfill updates only null provider-null estimate fields and cannot recreate a historical tariff. [Registry and arithmetic](../backend/src/MathArchive.Application/Ai/OpenAiUsageCostCalculator.Tariffs.cs#L56) · [Legacy backfill](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.cs#L199)

| Independent example | Decimal USD |
|---|---:|
| 1,000 GPT-4o mini inputs × 0.15 plus 500 outputs × 0.60, per million | 0.00045000 |
| 2,000 inputs with 1,500 cached × 0.075 and 500 standard × 0.15, plus 500 outputs × 0.60 | 0.00048750 |
| Same 500 outputs include 200 reasoning tokens. No second charge for the subset. | 0.00048750 |
| Uncached reservation/counterfactual for the same bounds, savings as difference | 0.00060000 / 0.00011250 |
| 1,500 embedding prompt tokens × 0.02 per million | 0.00003000 |
| Direct GPT-Image-2 edit with 200 text inputs × 5, 800 image inputs × 8 and 800 image outputs × 30 per million | 0.03140000 |

The code rounds after summing pricing lines to eight decimal places, midpoint-to-even. The reservation rounds upward at eight places, uses uncached input and the largest applicable input/output image rates. Reasoning is part of output. Cache writes, unsupported service tiers and unknown modalities can remain unpriced. Missing exact cache usage with a configured cache tariff remains unknown. A labeled `StandardRateEstimate` can still have a stored amount when the cache split is absent and no cached rate is configured. A known cached subset with no rate is unpriced. Direct image edits use reported text/image dimensions and treat missing output breakdown as image outputs only when no text-output dimension is present. Official documentation separates directly billed image edits from image-tool prompt-cache discounts. [OpenAI pricing](https://developers.openai.com/api/docs/pricing) · [GPT-4o mini](https://developers.openai.com/api/docs/models/gpt-4o-mini) · [Embedding model](https://developers.openai.com/api/docs/models/text-embedding-3-small) · [Reasoning](https://developers.openai.com/api/docs/guides/reasoning) · [Prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching) · [Images](https://developers.openai.com/api/docs/guides/image-generation)

Schema/type validation detects negative, inconsistent or unsupported counters. The default pricing readiness warnings do not certify entitlements, exact provider tier or future alias behavior. Known missing pricing prevents assistant/RAG dispatch. Material and poster may proceed unpriced when there is no applicable hard policy. Account time windows, pricing region, proportion of cache use, discounts and provider adjustments still require independent evidence. Reconciliation coverage counts calculated estimates and can report a numerical aggregate match with those assumptions. It is not usage-level verification.

## 7. Budget management

Phase 3 defines global plus assistant, indexing, material and poster scopes, with daily and monthly Hard, Soft and Disabled modes. A Hard zero target rejects all applicable admissions before provider work. Soft policies report threshold crossings on reads. Disabled policies have no cap. The legacy assistant and index counter remains independently enforced. Configured hard policies need a compatible quote and, for paid uploads, an explicit envelope. All applicable hard checks and writes share one month lock. Existing in-flight reservations are preserved if limits are lowered. Recorded outcome cost can exceed estimated capacity, and the code commits actual calculated cost and emits the overrun. [Policy](../backend/src/MathArchive.Application/Ai/AiBudgetPolicy.cs#L12) · [Admission](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.cs#L27) · [Budget UI](../frontend/math-archive-web/src/pages/admin/AiBudgetPanel.tsx#L32)

Budget views report active, unresolved, calculated and manually retained amounts over the original period. Verified no charge, verified usage, accept uncertainty and stale undispatched cancellation each preserve the original fields and conditionally update capacity. Legacy residual in F1 creates an inflated total when pre-Phase-1 counter provenance overlaps. Administrative rules can acknowledge uncertainty without releasing its reserve. Late corrections apply a new signed delta only once. Unknown cost without a reservation, disabled or incomplete policies, changed model rates, retry and overrun can all lead to provider spend beyond the modeled figures.

## 8. Provider cost reconciliation

Inputs are normalized JSON v1, bounded to 1 MiB, 4,000 rows, 250 rows/day and 92 days. Scope, decimal syntax, ISO-code allowlist, date boundaries, row identity, uniqueness and complete days are validated. Preview creates no evidence. Confirmation binds exact uploaded bytes, semantic checksum and the current revision ID. A semantic reimport is idempotent across order/decimal formatting. Exact-window changes create new versions; a partial overlap is rejected for the same provider/organization/project. Both original and normalized digests survive as evidence. The normalized rows are retained, while the original source file is retained externally. [Parser](../backend/src/MathArchive.Application/Ai/AiReconciliation.cs#L45) · [Import workflow](../backend/src/MathArchive.Infrastructure/Persistence/AiReconciliationStore.cs#L33)

Reports compare closed UTC windows with explicit project attribution. The ledger lacks project IDs on attempts, so a configured dedicated provider/project and confirmed interval are operational prerequisites. Shared projects, absent dimensions, unknown pricing, missing local observations, provisional days and different currencies prevent a definitive comparison where detectable. Observed returned-model ID or requested fallback is matched exactly with available normalized labels. The import attestation cannot verify whether the operator mixed projects or summed two provider subtotal levels. Underlying OpenAI data is aggregate, with bucket/project/line-item granularity and optional usage dimensions. No documented request-level bill ID is used. [Comparison model](../backend/src/MathArchive.Application/Ai/AiReconciliation.cs#L222) · [Costs API](https://developers.openai.com/api/reference/resources/admin/subresources/organization/subresources/usage/methods/costs) · [Monthly exports](https://help.openai.com/en/articles/20001072-exporting-monthly-usage-details-from-the-api-usage-dashboard)

Differences use provider minus internal, absolute magnitude and percentage against positive internal cost. Both tolerances must pass for a nonzero difference. An exact zero difference can match at a zero denominator. Separate status fields preserve machine result and user review outcome. Run snapshots store thresholds, quantities and report IDs. Reviews require the latest preceding review ID, reason and actor, with cited evidence for a confirmed cause. CSV quotes text and neutralizes formula prefixes. Reports never settle provider attempts, release reserves, or act as an invoice receipt. For one admin, manual normalization and scope confirmation are a reasonable trade-off. Test one sanitized real export after authorization before relying on that workflow. [Run storage and review](../backend/src/MathArchive.Infrastructure/Persistence/AiReconciliationStore.cs#L110) · [CSV](../backend/src/MathArchive.Api/Controllers/AdminAiReconciliationController.cs#L83)

## 9. Security and data protection

| Surface | Verified control | Scope of residual evidence |
|---|---|---|
| Anonymous assistant | Public feature switch, bounded JSON/prompt, per-process per-identity and global minute quotas, concurrency, timeout, input/output and financial admission. The actor is pseudonymized daily on the server. | Verify the trusted ingress topology and client identity mapping before enablement. A shared school NAT groups students. A process restart resets volatile rate limits, while PostgreSQL holds persist. |
| Admin money and data | Usage, budget/settings, manual adjustment, indexing, report import, reviews and CSV sit behind AdminOnly. Production JWT validation, configured allowed origins and production Swagger exclusion are wired. | Verify deployment secrets, admin ownership, and current role enforcement in unpaid staging. No live account or credentials inspected. |
| Paid admin uploads | File signature/extension and size checks, per-identity rate limiting, provider deadlines, request body bounds. | A legacy reported-cost threshold is advisory or pre-check based. Set the configured hard scopes if rejection is operationally required. |
| Reconciliation input | Strict normalized JSON, bounded body/rows, no archive execution, parameterized EF queries/static locking SQL and guarded CSV cells. | Source normalization still needs human verification. Reject credential-containing data at the source and keep the original export in an authorized private location. |
| Student content and evidence | Responses requests set `store = false`. Prompt/answer persisted in the existing admin audit with separate retention. Provider IDs/evidence visible only in authorized drill-down. Low-cardinality telemetry omits prompts and IDs from metric labels. | `store = false` is an API setting, not assurance of provider contractual retention. Privileged DB access and deployed logging/retention require review. Correlation IDs and administrator identity may appear in audit/log fields. |
| Forwarded IP and rate-limit trust | Reverse-proxy forwarding configured before request handling. | Both trusted lists are cleared and no checked-in Render ingress proof establishes how forwarding headers are sanitized. Treat as mandatory deployment evidence. This audit did not test exploitation or expose request payloads. |

[Auth, proxy and limits](../backend/src/MathArchive.Api/Program.cs#L87) · [Assistant admission](../backend/src/MathArchive.Application/Assistant/AssistantOrchestrator.cs#L11) · [Public and AdminOnly routes](../backend/src/MathArchive.Api/Controllers/AssistantController.cs#L18) · [Retention job](../backend/src/MathArchive.Infrastructure/Assistant/AssistantAuditRetention.cs#L11) · [Reconciliation API validation](../backend/src/MathArchive.Api/Controllers/AdminAiReconciliationController.cs#L13)

Clearing both trust lists permits forwarding from any proxy or network under ASP.NET Core's current behavior. Confirm that the backend is reachable only through a trusted ingress that establishes forwarding metadata, or configure the legitimate proxies explicitly. This is a defensive launch check, distinct from the database-backed budget caps. [Microsoft forwarded-header guidance](https://learn.microsoft.com/en-us/dotnet/core/compatibility/aspnet-core/8.0/forwarded-headers-unknown-proxies)


## 10. Local performance

The local experiment ran Release on Windows NT 10.0.26300, .NET runtime 9.0.20, 16 available logical processors and PostgreSQL 16.16 in a loopback Docker container. Two datasets seeded 300 and 6,000 attempts and 150 and 3,000 parent audits, including index operations and reuse fields. Admission and settlement used the real repositories, one same-month hard global policy and local stub usage with no network provider call. Concurrency was 1, 4 and 12. Each mutation group had one untimed warm-up batch followed by eight measured batches, adding 153 attempts including warm-up to each starting dataset. Reports used one warm-up and 24 serial samples. Parser used one warm-up and 30 samples, publication one warm-up and 12 samples. Zero unexpected errors or rejected modeled admissions occurred in the completed benchmarks. An intentional fault is reported separately in F2.

### Admission, settlement and raw lock command latency

All entries are milliseconds. Each cell shows **P50 / P95 / max**. For 96 samples, also report nearest-rank P99 explicitly; it equals max for this sample size. With 8 or 32 samples the tail is too sparse for a reliable P99. Lock time comes from the raw meter recording around the actual SQL command, including client/DB round trips. It excludes predecessor work before issuing the lock command.

| Seeded attempts | Concurrency | Samples per stage | Admission | Admission lock | Settlement | Settlement lock |
|---:|---:|---:|---:|---:|---:|---:|
| 300 | 1 | 8 | 16.72 / 17.81 / 17.81 | 0.83 / 1.16 / 1.16 | 11.21 / 11.97 / 11.97 | 0.71 / 0.91 / 0.91 |
| 300 | 4 | 32 | 27.11 / 47.33 / 48.36 | 11.96 / 33.01 / 34.47 | 14.80 / 21.29 / 21.49 | 5.54 / 12.41 / 12.50 |
| 300 | 12 | 96 | 67.48 / 121.10 / 127.72 | 51.76 / 106.97 / 113.75 | 27.24 / 41.41 / 45.06 | 17.45 / 32.41 / 35.97 |
| 6,000 | 1 | 8 | 20.14 / 50.89 / 50.89 | 0.92 / 1.25 / 1.25 | 11.62 / 14.03 / 14.03 | 0.74 / 0.83 / 0.83 |
| 6,000 | 4 | 32 | 45.06 / 66.62 / 69.95 | 17.40 / 46.15 / 46.26 | 17.03 / 24.99 / 26.05 | 5.96 / 14.64 / 14.85 |
| 6,000 | 12 | 96 | 97.33 / 176.13 / 226.44 | 75.50 / 154.81 / 203.66 | 29.41 / 44.99 / 49.93 | 18.89 / 34.64 / 38.83 |

At concurrency 12, nearest-rank P99s were 127.72/113.75/45.06/35.97 ms for the smaller data and 226.44/203.66/49.93/38.83 ms for the larger data in table order. The raw 203.66 ms maximum admission-lock sample at 6,000 falls in the **500 ms upper bucket** because configured edges jump from 200 to 500. The raw P95 in that case is 154.81 ms, corresponding to the 200 ms bucket. The older 500 ms Phase 4 report is a bucket summary with 12 samples and provides no exact lock delay or directly comparable regression baseline. Queueing is measurable under deliberately aligned same-month traffic. Current deployment scale and lack of production tail data do not justify a locking redesign. [Histogram edges](../backend/src/MathArchive.Application/Ai/AiTelemetry.cs#L16)

### Reporting, import, memory and query plans

Cells show P50 / P95 / max ms. Dashboards below measure server-side repository or store calls. They do not include rendering, browser network or provider processing.

| Operation | Samples per size | 300 seeded attempts | 6,000 seeded attempts |
|---|---:|---:|---:|
| Budget views for ten policy scope/period pairs | 24 | 21.53 / 23.88 / 25.87 | 35.70 / 41.31 / 47.94 |
| Usage observability, prior period and RAG reuse/cost query | 24 | 27.82 / 32.76 / 39.78 | 36.44 / 40.44 / 41.16 |
| Assistant statistics | 24 | 44.02 / 48.76 / 49.35 | 53.01 / 55.18 / 56.07 |
| Parent audit plus attempt history drill-down | 24 | 24.13 / 27.09 / 29.50 | 25.53 / 31.82 / 33.69 |
| Reconciliation aggregate and run snapshot | 24 | 14.05 / 15.48 / 16.16 | 14.47 / 17.96 / 18.75 |
| JSON preview parsing at 20 and 500 rows respectively | 30 | 0.11 / 0.17 / 0.18 | 4.38 / 8.94 / 12.03 |
| Initial report publication at 20 and 500 rows, parse excluded | 12 | 11.94 / 15.09 / 15.09 | 17.31 / 20.41 / 20.41 |

The reconciliation timing used one complete provider row alongside the internal dataset. The two publication sizes exercise the validated row limits without representing a provider's actual export. Parsing allocated about 55.5 KB per 2,574-byte file and 1.17 MB per 60,094-byte file on the invoking thread, including test overhead. That measures allocations, not peak process memory. Warmed local query plans used a sequential scan and `MixedAggregate` for unfiltered grouping (0.424/1.907 ms), bitmap index lookup for request children (0.105/0.044 ms), and a sequential scan for broad dispatch-day/provider sums (0.164/1.001 ms), smaller/larger data respectively. These were representative simplified `EXPLAIN (ANALYZE, BUFFERS)` queries; they do not account for the complete EF and multi-query endpoint timings above.

The measured quote/result JSONB fields occupied 106,737 and 887,637 bytes for 453 and 6,153 rows after the benchmark writes. The snapshots were intentionally small synthetic data. The full relation and indexes were roughly 3.22 and 3.01 MB respectively, with physical allocation influenced by fixture reset, previously used pages and maintenance. This does not establish a per-row storage slope. A post-run `pg_stat_activity` snapshot found one idle session in the test DB in both cases. It does not establish peak pool occupancy. A waiting transaction uses a connection until it completes, while the actual provider phase does not hold the accounting transaction or its DB connection.

A separate connection experiment deliberately held the month advisory lock and started 1, 4 and 12 concurrent admissions. PostgreSQL reported 1, 4 and 12 sessions waiting on the advisory lock, respectively, plus a separate blocker and observer. All admissions succeeded after release. This demonstrates a directly measurable connection cost proportional to concurrent waiters under contention. It is a controlled lock test, not an estimate of production pool occupancy.

Frontend source inspection found two parallel requests on opening AI Usage, followed by an opt-in operational analysis request. Assistant Statistics only loads the request-list tab and detail on demand. Reconciliation opens with three reads for scope, reports and run history and fetches evidence on demand. These call counts come from TanStack Query code, not capture of a browser waterfall. Browser latency, provider latency, production-tail concurrency and sustained pool load remain unmeasured. [AI Usage queries](../frontend/math-archive-web/src/pages/admin/AiUsagePage.tsx#L45) · [Statistics queries](../frontend/math-archive-web/src/pages/admin/AssistantStatisticsPage.tsx#L41) · [Reconciliation queries](../frontend/math-archive-web/src/pages/admin/AiReconciliationPage.tsx#L41)


## 11. Observability assessment

Assistant, agent, retrieval, provider, pricing, admission, settlement, indexing and report spans use `MathArchive.AI`. Async execution context follows parallel Tutor and Exercise operations. The explicit correlation tag is an application attempt/request GUID. A meter allowlist collapses unknown operations into one category. Provider request IDs, models, prompts and student identifiers are absent from metric labels. Histograms and gauges can operate locally with no collector. Structured failure logs retain operation references and expected category outcomes. [Instrumentation](../backend/src/MathArchive.Application/Ai/AiTelemetry.cs#L9) · [Parallel dispatch](../backend/src/MathArchive.Application/Assistant/AssistantOrchestrator.cs#L87)

- Attempt coverage divides priced dispatched attempts by dispatched attempts. The known-cost numerator retains incomplete coverage. Per-request economics joins only paid parent cohorts, distinguishes completed, server-delivered and all-workload cost per delivered answer, and uses elapsed parent duration rather than adding parallel durations. Costs with unknown parent persistence are still visible in operation reporting. The HTTP callback records server-side completion, which cannot attest to receipt or reading. [Operational aggregation](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.Observability.cs#L68) · [Parent cohort](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.Observability.cs#L105) · [HTTP completion](../backend/src/MathArchive.Api/Controllers/AssistantController.cs#L40)
- Retry and regeneration analysis is based on explicit marks and persisted reuse counts. It does not establish that a repeated call was waste. Cache hits and token ratio have separate denominators, and cache eligibility is unavailable. Savings require matching cached/standard rate evidence. Reservation accuracy excludes unpriced operation pairs and avoids division by zero. [Retry markers](../backend/src/MathArchive.Application/Assistant/AssistantContext.cs#L108) · [Cost distributions](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.Observability.cs#L81)
- Durable provider P50/P95/P99 are computed from raw rows, with sample counts. Process percentiles are bucket edges, reset on process restart, and combine workload since startup. Budget gauges update from the latest current-period read. They can go stale between reads. Alerts are derived on reads and have no guaranteed delivery. Provider call, lock command, admission, settlement and dashboard timings must be read as separate measurements. [Approximation](../backend/src/MathArchive.Application/Ai/AiTelemetry.cs#L74) · [Derived anomalies](../backend/src/MathArchive.Application/Ai/AiObservability.cs#L51)
- Reconciliation emits successes, failures, duplicates, completed comparisons and review events. Overlaps and invalid preview results remain visible in the admin section. The financial evidence for an alert remains the underlying row and its audit trail. [Publication and run events](../backend/src/MathArchive.Infrastructure/Persistence/AiReconciliationStore.cs#L32)

## 12. Architecture quality and proportionality

| Component | Classification | Assessment |
|---|---|---|
| Canonical row, dispatch CAS and transactional reserve/settle | Essential | Smallest reliable mapping between attempted paid I/O and committed money. State is explicit and UTC period is reproducible. |
| Legacy daily counter plus new projections | Appropriate transitional design | Required for existing cap compatibility. Maintaining two descriptions of overlapping history introduces the F1 risk. Keep the projection but document and test the legacy bridge. |
| Effective-dated tariffs and two pricing snapshots | Essential | Modalities and returned-model differences justify rules and immutable evidence. Legacy pricing options and newer versions create configuration friction. |
| Single month advisory lock plus per-operation app controls | Appropriate | One node and one DB already exist. Linkage across scopes is straightforward. No distributed lock, queue or financial service is justified by these measurements. |
| `AiUsageRepository` and partial implementations | Appropriate with cohesion pressure | Canonical mutation and the month-lock helper belong together. Summary, operational SQL, budget and legacy backfill all share EF and the same data but make financial policy hard to inspect in one place. Existing narrow interfaces prevent consumers from depending on all methods. Keep the current split until there is repeated drift or measurable pressure. |
| RAG lease, sequential gate and reuse | Appropriate | Keeps persistent work recoverable and reduces duplicate work on one instance. It cannot prove exactly-once external execution. |
| Derived anomaly thresholds and in-process gauges | Useful but optional | No extra store or collector dependency. Reading a gauge is a sample, and its freshness must remain clear. |
| Normalized report, original run snapshot and review chain | Appropriate | Minimal separate evidence store with versioning and append-only reviews. Explicit input prepares one-admin operations without billing credentials. |
| Duplicate legacy cap presentation/pre-check across two upload services | Unnecessarily complex as a second safety story | The old pre-check remains source-compatible but can be mistaken for the real atomic policy. Prefer the existing shared policy in operational instructions; remove the duplicated gate only if legacy compatibility is intentionally retired. |

Domain types hold operation facts and tariff/money definitions. Application code orchestrates and owns provider-normalized contracts. Infrastructure owns PostgreSQL locks, persistence and external client details. Controllers retain some practical query assembly and timestamps, while admin React components reuse existing HTTP, query and themed components. The architecture needs targeted semantics and operator clarity, not new services, global UI state, event sourcing or speculative read models.

## 13. Migration and deployment readiness

| Stage | Additive schema evidence | Verification |
|---|---|---|
| Phase 1 `20261225120000` | Nullable attempt/dispatched/completed/usage provenance, reservation fields, RAG lease/retry fields, correlation/material indexes. | Historical amount preservation in existing test and sequential upgrade check. |
| Phase 2 `20261225130000` | Nullable pricing quote and result snapshots. | Phase 1 priced attempt preserved, null historical dimensions remain unknown. |
| Phase 3 `20261225140000` | Nullable scope and original budget resolution audit/delta. | Existing Phase 2 counter and amount preservation, adjustment and replay tests. Legacy overlap is still a read/projection defect. |
| Phase 4 `20261225150000` | Nullable timing, repeat/delivery/reuse and late evidence/adjustment. | Snapshot conforms to current model and existing late correction test protects originals. The additional migration fixture checked earlier-phase amounts through later phases. |
| Phase 5 `20261225215035` | Adds report, run and review tables, filtered active identity, unique hash and review foreign keys. | Fresh schema and row-level immutability/revision tests. No synthetic old provider rows. |

[Migration directory](../backend/src/MathArchive.Infrastructure/Migrations/) · [Populated migration fixture](../backend/tests/MathArchive.Application.Tests/Integration/AiUsageCostIntegrationTests.cs#L107) · [Phase 3 fixture](../backend/tests/MathArchive.Application.Tests/Integration/AiBudgetIntegrationTests.cs#L231) · [Schema snapshot](../backend/src/MathArchive.Infrastructure/Migrations/MathArchiveDbContextModelSnapshot.cs)

Additive columns permit older readers where the previous model is compatible. A mixed **writer** deployment is not financially safe. Pre-Phase-1 writers call provider and publish costs through the old two-stage path. Pre-Phase-3 writers do not honor the new global and operation caps. Earlier finalizers can have different evidence and manual adjustment semantics. Coordinate one backend writer version during activation, and keep new paid triggers and budget actions disabled while old writers drain. Startup migrates by default unless disabled. For a planned migration designate a single migrator and verify it completed before enabling the new backend writer. [Startup migration](../backend/src/MathArchive.Api/Program.cs#L256)

A code rollback may require returning the application to read-only paid features while preserving the expanded schema and original data. Down migrations can drop audit-relevant columns and all reconciliation tables and are not a routine rollback strategy. A database restore reverts the broader site state and can omit provider spend after the backup cut. Recovery should use tested backups and regenerate external comparisons after reviewing newer attempts. Keep educational-file backup and DB recovery separate. Repository evidence supports the deployment model but does not prove Render mount, Neon backup status or runtime configuration.

## 14. Automated test evidence

- Release build of the complete backend solution succeeded with zero warnings and errors. The complete existing suite passed **456/456**, with no skipped tests, against fresh disposable PostgreSQL. The suite includes EF model-diff assertions, populated migrations, original-period settlement, concurrent admissions, idempotency, retry, provider fixtures, export safety and authorization.
- Six temporary audit-only checks passed separately. They exercised sequential Phase 1–5 migration with a pre-Phase-1 settled row and matching daily counter, a second populated Phase 3–5 upgrade preserving the hold, quote, result, decision, delta and late evidence, deterministic finalization failure and partial-first late evidence, two seeded benchmark workloads, and controlled month-lock connection occupancy. In the fault and legacy overlap checks, passing means the suspected defect was reproduced as asserted.
- Frontend default-worker runs reported **422/424** and **423/424**. `LocalReconciliationPage.test.tsx` (“sends only file metadata and reviews a mixed-grade bulk upload before submitting”) exceeded its 5-second timeout in both runs. `AdminTests.test.tsx` (“adds and duplicates a question with independent identifiers”) timed out in the first run. Across all 56 files with `npm test -- --maxWorkers=4`, **424/424** passed with unchanged assertions and timeouts. Both failures are outside AI FinOps and were observed under the default scheduler; their underlying timing cause was not independently established. The production frontend build and SEO-generator test passed. Vite retained the large-chunk warning and unrelated React test warnings were present.
- Existing tests assert actual PostgreSQL updates and state for money and evidence, rather than mocking the core concurrency boundary. The pricing/HTTP fixtures are synthetic and do not demonstrate live provider data shape for every tariff. Current completed phases do not independently cover the historical double-count combination or a partial-first late completion. The audit-only harness exercised those conditions and database write failure without changing product sources.
- Both Compose files passed `docker compose config --quiet`. Full local replica orchestration and trainer-specific browser security checks were outside the AI audit verification run.
- The synthetic benchmark's passing workload measures operation/query behavior, not student traffic, provider delivery or production throughput. Local Docker topology, build/runtime versions, sample sizes and observed errors are recorded with the results.

[PostgreSQL integration fixture](../backend/tests/MathArchive.Application.Tests/Integration/ApiIntegrationFixture.cs#L36) · [Provider contract tests](../backend/tests/MathArchive.Application.Tests/OpenAiAssistantUsageTests.cs) · [Frontend reconciliation](../frontend/math-archive-web/src/pages/admin/AiReconciliationPage.test.tsx) · [CI configuration](../.github/workflows/ci.yml)

## 15. Architecture decision inventory

| Decision | Problem and selected approach | Benefit and cost | Alternative deferred and revisit condition |
|---|---|---|---|
| One canonical attempt ledger | Reuse EF/PostgreSQL table for each paid local call. | Durable attribution and simple operations. Historical provenance stays incomplete. | A second internal ledger would duplicate money. Revisit only for a demonstrated external accounting obligation. |
| Write before dispatch | Persist Prepared and then mark Dispatched before invoking HTTP. | No supported I/O without a durable row. Intent can outlive a call that never left the host. | Provider-first telemetry loses attempted money. Revisit with supported verified provider lookup/idempotency. |
| Short transactions around external I/O | Commit before provider, settle after. | Frees DB during remote wait. In-flight failure creates explicit uncertainty. | Long database transaction across HTTP buys no remote atomicity. Revisit evidence capture when repeated outages justify it. |
| Reserve and settle atomically | Write ledger and relevant daily-counter delta in one transaction. | Prevents half-commits. Finance writers share one database. | Async dual writes need compensation. Revisit only if writers no longer share a database. |
| Transaction-scoped month lock | Lock by original UTC month while evaluating overlapping policy scopes. | Simple ordering locks all relevant daily/monthly scopes. Same-month writers wait behind one another. | Scope-specific locks increase ordering risk. Revisit only with measured sustained admission issues. |
| Two pricing snapshots | Persist quote and observed result, including applied tariff. | Reproduce costs independent of later config. Additional JSONB storage. | Recompute from current config invalidates history. Revisit retention or compression only with measured storage pressure. |
| Effective tariffs and exact aliases | Resolve by operation, model and effective time at configured rates. | Handles billing dimensions and price changes. Operators maintain a rate registry. | Automatic model guessing risks underpricing. Revisit if an authoritative, supported rate sync becomes available. |
| Hierarchical policy | Combine global and operation budgets across daily/monthly windows. | Admin can contain different workloads. Quotes and envelopes need configuration. | One aggregate cap cannot isolate admin or OCR spend. Revisit scope list when a real new workload needs one. |
| Explicit uncertain spending | Keep reserve and unknown usage separate after ambiguous dispatches. | Avoids fictitious zero charges. Requires operator review. | Automatic age-based release can understate spend. Revisit with independently provable settlement evidence. |
| Audited adjustments | Original amount and evidence retained alongside specific decisions and deltas. | Recoverable, traceable manual control. Review cannot repair missing evidence by itself. | Overwriting original amounts loses auditability. Revisit workflow only if operator volume grows. |
| Native .NET instrumentation | Supplement durable accounting with spans and bounded meter dimensions. | Useful locally with optional export. Process gauges require freshness context. | Mandatory monitoring platform adds cost. Revisit when production operations need external alerts. |
| Aggregate reconciliation | Import verified-scope normalized evidence, snapshot comparisons and review state. | No organization key in application. Manual, aggregated and sensitive to completeness. | Request-level matching from aggregates is unsupported. Revisit if real evidence exposes finer reliable granularity. |

## 16. Independent scorecard

Scores use the original eleven categories and reflect the verified gaps as well as implemented capabilities.

| Category | Original | Final | Evidence and remaining risk |
|---|---:|---:|---|
| Calculation correctness | 6 | 8 | Independently checked decimal, cache, reasoning and image arithmetic. Provider-specific pricing and legacy global overlap remain. |
| Pricing architecture | 5 | 8 | Effective schedules, aliases and preserved quotes/results. Readiness is advisory for some admin cases and tariff setup is manual. |
| Cost attribution | 6 | 8 | Independent operations and parent correlation with completeness. Historical and organization/project attribution have gaps. |
| Reliability | 4 | 7 | Durable admission and atomic replay-safe local settlement. F2/F3 and remote ambiguity prevent a higher rating. |
| Historical accuracy | 4 | 7 | Extended snapshots, immutable run results and original money. F1 and pre-snapshot rates remain unresolved. |
| Scalability | 7 | 7 | Single-site SQL and proportional locking fit observed experiments. Production tails, JSON growth and remote DB latency unverified. |
| Observability | 5 | 8 | Bounded native traces, distinct coverage/latency denominators and durable audit. Bucketed waits and gauge freshness limit interpretation. |
| Cost optimization | 7 | 8 | Reuse, capped agents, reservation accuracy and cache savings estimates. No observed production savings or quality trade-off baseline. |
| Security and budget protection | 7 | 8 | Server authorization and modeled caps verified under concurrency. Proxy/runtime configuration and overrun remain operational dependencies. |
| Test coverage | 6 | 8 | PostgreSQL integration for transactions, migrations, security and reports. The audited gaps lacked explicit persistent tests. |
| Maintainability | 7 | 7 | Interfaces and one ledger keep architecture proportional. Legacy compatibility and cross-dashboard semantics add complexity. |

**Comparable score: 84 ÷ 11 = 7.6/10**, from **64 ÷ 11 = 5.8/10** originally. Additional ratings are excluded from those means.

| Additional category | Score | Basis |
|---|---:|---|
| Reconciliation correctness | 8 | Reliable versioning, scope, decimal status logic and review. Manual source normalization and exclusive-project attestation limit proof. |
| Deployment readiness | 6 | Local additive migrations and suites pass. F1/F2 and production rollout prerequisites remain. |
| Operational simplicity | 7 | One PostgreSQL database, one admin interface and no provider synchronization service. Tariff and project configuration plus ambiguous cases need care. |

## 17. Prioritized findings

### F1 · P1 · Legacy settled spend can enter the global projection twice

**Confirmed.** The baseline paid assistant wrote the daily amount and a priced operation row. The latter had no `ReservationDay`. The new global projection adds the estimate and also counts the portion of the daily counter it cannot link. A synthetic pre-Phase-1 pair representing the same USD 0.03 stayed intact through all five migrations and projected USD 0.06 committed. Current attempts with attributable reservations passed the existing concurrency and legacy-residual scenarios. This is an overstatement that can deny legitimate admission if an active global hard window includes old rows. It does not create a second provider charge. Likelihood is meaningful for overlapping historical periods and declines after clean UTC windows begin. [Projection and residual](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.Budgets.cs#L47) · [Existing narrower upgrade case](../backend/tests/MathArchive.Application.Tests/Integration/AiBudgetIntegrationTests.cs#L230)

**Smallest correction.** Separate proven overlap from the unresolved counter residual using legacy provenance, and label irreducibly ambiguous amounts separately. Do not automatically release previously held legacy money. Add a populated upgrade regression with both representations, independent unknown reservations and admin-only usage. Assert historical, daily/monthly and hard-admission totals. **Launch blocker** for authoritative reporting or hard enforcement in windows with this legacy overlap.

### F2 · P1 · Received provider evidence can disappear when settlement persistence fails

**Confirmed.** The provider wrapper has an observed payload before finalization. `FinishAsync` makes one bounded persistence call, logs failures, returns null and drops the payload. A disposable database constraint rejected the terminal write after a synthetic provider result. The row stayed Dispatched, USD 0.001 remained held, and the observed tokens and price snapshot were absent. The hold protects capacity but no automatic work resumes the evidence write. A provider response lost before application receipt is a distinct irreducible uncertainty. Likelihood is intermittent during database faults; impact is material when an admin cannot recover the observed billing data and indexing may wait for review. [Application finalization](../backend/src/MathArchive.Application/Ai/AiAttemptAccounting.cs#L91) · [Atomic settlement](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.cs#L77)

**Smallest correction.** Use a bounded retry for transient failures of the existing idempotent completion and retain an explicit recoverable evidence path if the known payload still cannot be committed. Avoid retrying provider calls on an accounting write failure. Test transient failure before commit, ambiguous commit acknowledgement, persistent failure and simultaneous admin resolution. **Launch blocker** for the requested received-evidence reliability guarantee.

### F3 · P2 · Partial late evidence can suppress stronger evidence

**Confirmed in a deterministic internal ordering check.** An eligible late payload with just one usable counter can occupy the single null-guarded slot. A subsequent complete, priceable result for the same resolved dispatch is ignored because that slot is populated. The audit check retained a partial result, rejected a complete replay and could not apply a late correction. Existing tests cover one complete late result and its replay, not this ordering. Low likelihood under a single completion path today, higher if recovery retries are added. [First-write predicate](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.cs#L131) · [Adjustment eligibility](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.Budgets.cs#L119)

**Smallest correction.** Retain the initial audit evidence and allow validated stronger evidence through an explicit monotonic rule or separately audited amendment. Assert partial→complete, complete→partial, conflict visibility and exactly one corrective adjustment. Treat with F2; no independent launch block where the single completion path is the only producer.

### F4 · P2 · Legacy backfill lacks reproducible rate provenance

**Confirmed by source and existing backfill test.** The null-only provider-null workflow writes a current-rate amount without a quote or result provenance on old rows. It preserves previously populated amounts, but fills historical gaps with a rate assumption that cannot later be reproduced from the row alone. The normal hosted-service startup and explicit admin action can both invoke it. Label estimates clearly and record applied rate/source if the workflow remains operational, or leave old values unknown where reasonable. Test repeated backfill with changed configuration and distinct UI labeling. **Not a launch blocker** if the historical limitation is explicit and old totals are excluded from authoritative billing assertions. [Backfill](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.cs#L199) · [Hosted startup](../backend/src/MathArchive.Infrastructure/Ai/AiUsageCostBackfillService.cs#L10) · [Regression](../backend/tests/MathArchive.Application.Tests/Integration/AiUsageCostIntegrationTests.cs#L20)

### F5 · P2 · Process and legacy thresholds can be read as current hard enforcement

**Confirmed by source.** The old month spent warning still drives two admin pre-checks outside the reservation transaction, while runtime lock warnings use approximate process-lifetime percentiles and budget gauges update on admin reads. This can create policy confusion or false precision. An automatic alerting system is absent and unnecessary for the current site unless operational evidence warrants it. Name and display legacy as a reported-cost check and show telemetry freshness/bucket interpretation. Keep a focused UI test for legacy-versus-hard labels and for gauge timestamp behavior if changed. **Not a launch blocker** if written operations distinguish the actual modeled hard policy and check warnings deliberately. [Legacy threshold](../backend/src/MathArchive.Application/Ai/ImagePosterService.cs#L80) · [Bucket source](../backend/src/MathArchive.Application/Ai/AiTelemetry.cs#L74)

**Production-dependent risks, not confirmed incidents.** Trusted-proxy behavior, Render and Neon restore capability, provider account/model availability, actual tariffs, completeness of official exports and exclusive project ownership require operator evidence. Do not infer an exploit, invoice mismatch, loss of paid content or live production impact from the repository audit.

## 18. Go/No-Go checklist and rollout

Mandatory before paid production activation:

- Resolve F1 for relevant historical windows and F2 for received provider evidence. Test the F3 ordering with the selected recovery mechanism. Run the safe migration and adversarial accounting regressions before activation.
- Inventory paid writers and stop older workers/instances. Confirm the single-instance storage topology, persistent mount, Neon endpoint selection and least-privilege runtime access. Verify backup recency and a disposable restore with representative usage, commitments and review history. A source document backup alone cannot recover financial records.
- Apply the migrations with one controlled writer or migrator. Check the applied IDs and schema version, sample amounts, outstanding reservations and canonical IDs. Bring up only compatible binaries. Hold student requests, RAG processing and paid admin tools until checks finish.
- Audit server-side credentials, JWT secret, administrator authorization, logs, production origins, HTTPS and reverse-proxy trust. Smoke-test at the expected ingress with harmless requests. Confirm runtime dashboards did not expose prompt content publicly.
- Verify effective saved feature settings. Public assistant defaults disabled in checked-in app settings; the typed RAG default is enabled unless overridden. Explicitly disable both switches and gate the admin upload tools during migration and smoke checks. [Feature defaults](../backend/src/MathArchive.Application/Assistant/AssistantContracts.cs#L8) · [Effective saved settings](../backend/src/MathArchive.Infrastructure/Assistant/AssistantStore.cs#L23)
- Confirm actual provider project, model/access, current dated tariffs and intended service tier for each paid path. Verify role/vision model readiness and explicit material/poster reserve envelopes against chosen limits. Enable global and scoped hard caps only once writer coordination and legacy windows are safe. Confirm USD boundaries, hard-zero safety switch and separate RAG/public switches.
- Verify alert access and log delivery. Give the administrator a cadence for reviewing unknown commitments and billing discrepancies. Confirm reconciliation's dedicated project/time interval, report provenance, approval workflow and tolerance; keep it non-comparable until the project's attribution can be certified.
- Smoke-test public disabled and enabled-but-unpaid paths, admin summary/usage/commitments/audit permissions, isolated stub provider flows in staging, reconciliation preview plus synthetic comparison, and DB/file health. Any subsequent paid real smoke test requires separate operator authorization. Check both hard rejection and normal stub dispatch before enabling traffic.
- Rollback decision: disable paid entry points quickly, preserve schema and evidence, capture pending/uncertain rows and external source cutoffs. Revert binaries only if paid writers remain compatible or disabled. Restore only after deciding how to reconcile activity after the backup point and protecting unrelated educational data.

Optional after activation: external metrics collection if on-call workflows need it, a sanitized export fixture, budget alert notifications if manual checks prove insufficient, and limited additional performance instrumentation based on actual contention. A new queue, database or distributed lock has no measured justification.

## 19. Portfolio and interview highlights

1. A canonical PostgreSQL attempt row precedes every supported paid provider call.
2. Atomic reservation couples hard-cap admission with creation of the attempt.
3. Native conditional updates give local settlement replay safety without a provider-long transaction.
4. UTC month locking coordinates global, scoped, daily and monthly projection decisions.
5. Parallel student-agent calls retain their own clocks, IDs, usage and costs.
6. Effective-dated tariffs and applied-rate snapshots reproduce recorded supported calculations.
7. Unknown spend remains an explicit commitment rather than a guessed charge.
8. OCR/text and embedding reuse avoids unnecessary dispatches when source evidence supports reuse.
9. .NET spans and meters separate provider latency from database and budget stages with bounded labels.
10. Report revisions and independent reviews preserve aggregate external evidence without modifying internal attempts.

Three system-design examples suited to interviews:

- **Concurrent requests reach one cap.** A row-level status predicate and UTC-month transaction lock eliminate write skew across global and scoped limits. The design allows remote calls to run concurrently once admission commits. The cost is serialization during database admission.
- **A provider response arrives after a manual resolution.** The canonical result and original decision remain immutable. Eligible late evidence can support a separate audited delta. The audit also surfaces the incomplete-first ordering case and the limits of local durability.
- **A provider publishes a corrected report.** A normalized checksum deduplicates formatting changes. The advisory publication transaction rejects partial overlap while preserving same-window revisions and prior run results. External comparisons remain aggregate and scope-dependent.

Before the work, the application used a split parent telemetry and daily counter path, with current-rate history estimates and less explicit unknown usage. After the work, new calls have durable identity, transactional reserve and settlement, captured tariffs and independent reconciliation. The before/after evidence comes from the baseline code and verified migration, concurrency and property checks. No before/after production throughput, real provider savings, invoice accuracy or incident claim is justified.

Five-minute explanation: spend the first minute describing how the one-teacher site bounds public paid traffic. Spend the second walking through Prepared, Dispatched, the provider call and terminal settlement. Use the third for different rate dimensions and explicit uncertainty. Use the fourth for late evidence, aggregate reconciliation and immutable audits. Close with the local benchmark and two verified production blockers, explaining why fixing those in PostgreSQL and the current application is preferable to adding a new service.

## 20. Final verdict

**Requires targeted fixes before production.** Preserve the architecture. Correct the overlapping legacy budget projection and improve recoverability of already received provider evidence, with regression coverage for stronger late evidence. Coordinate paid-writer rollout and confirm the deployment prerequisites above. The repo provides evidence for sound local transactional guarantees and useful operational controls, while exact invoiced amounts, provider-side delivery and production capacity remain outside what this audit can prove.


