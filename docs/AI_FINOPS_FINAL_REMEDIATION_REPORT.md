# MathArchive AI FinOps targeted remediation

## 1. Executive summary

This change addresses F1–F5 from the [final architecture audit](AI_FINOPS_FINAL_ARCHITECTURE_AUDIT.md). PostgreSQL remains the authoritative source for attempts, usage-based estimates, reserves and administrative decisions. The provider is called at the original dispatch boundary. Recovery writes concern only the evidence already received for that attempt.

The baseline PostgreSQL suite for this task confirmed the original USD 0.03 → USD 0.06 projection, the discarded outcome after a forced settlement write failure, and partial-first late evidence blocking a complete result. It also confirmed that a legacy estimate had no rate provenance and that the process histogram emitted percentiles at one observation. For F5 the source and admin screen used the old monthly threshold as a general AI limit even though it was an admin pre-check.

## 2. Corrections and decisions

### F1 · Legacy counter overlap

The pre-Phase-1 assistant writer settled the shared daily counter and subsequently emitted a successful agent operation to history. The global projection first removes its existing, directly attributed canonical amounts from the counter. For the remaining amount it considers only known, successful pre-attempt rows from the historical shared-writer operations, with no provider marker, reservation day, admin marker or current-rate backfill evidence. It accounts for that successful cohort once if the entire same-UTC-day cohort fits in the residual. Older admin-only operations have distinct names and do not participate. The monthly calculation applies the same rule day by day. The residual remains committed capacity and is labeled as uncertain. Scope-specific projections remain separate.

The historical writer stored execution start time immediately after reserve acceptance. It did not persist the original reservation day alongside legacy usage. Same-day attribution uses the legacy writer's UTC convention and the full-cohort check. An exact reservation date for a call that straddled UTC midnight cannot be reconstructed. No attempt identifier, reservation date, or historical amount was filled in. The budget view separately displays proven overlap and the uncertain remainder. [Budget projection](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.Budgets.cs)

### F2 · Settlement retries and durable pending evidence

The application computes observed usage, tariff and amount once and generates an evidence ID for that completion. The repository attempts settlement at most three times within a five-second window, with 75 ms and 225 ms backoff for transient failures. Npgsql transient classification and timeouts can retry. A constraint failure goes directly to staging. Every attempt uses a new PostgreSQL context and transaction and reacquires the original UTC-month lock. The canonical update commits the evidence ID and daily-counter delta together. After an ambiguous commit acknowledgement, the same ID is checked under the lock before a retry can conditionally update the row.

If settlement cannot be written, a separate write with a two-second deadline stages the normalized completion and immutable applied price on the existing attempt row. Until settled, it has no financial effect. The pending slot is conditional and cannot overwrite a prior staged completion. The worker processes up to ten due records per pass. It uses the original transition and only removes the exact staged payload after confirming canonical or late audit storage. Transient background failures are deferred for five minutes. Nontransient failures are parked, remain visible to the administrator, and get another pass after restart. Manual resolution and replay compete through the existing lock and transition guards. A replay after manual resolution records eligible late evidence.

The staged payload contains observed counters, identifiers, status, duration and pricing evidence. It contains no prompt, generated content, credential, or second ledger. The trade-off is one bounded database evidence slot per attempt. If the same slot is already occupied, unsuccessful staging is observable and the existing payload remains intact. Normal retries and recovery never repeat the provider dispatch. [Persistence and recovery](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.Recovery.cs) · [Hosted recovery](../backend/src/MathArchive.Infrastructure/Ai/AiPendingCompletionRecovery.cs)

### F3 · Late evidence amendments

The original late evidence stays immutable. The processor distinguishes missing counters, partial counters, complete counters and priceable evidence. An effective amendment requires the same provider request identifier for the same durable OpenAI attempt, a strictly higher completeness rank, and agreement with known counters, model and tier in the current effective observation. The whole incoming observation becomes the active candidate. No fields are combined across observations. Incompatible payloads are retained as distinct, deduplicated conflict observations and never become the effective pricing candidate merely by having more fields.

The existing administrative adjustment now reads the strongest eligible candidate, still requires complete priceable usage and records the selected evidence reference with its signed delta. Prior resolutions and adjustments are preserved. The administrator can see conflicting data before choosing to accept the effective candidate. A second adjustment for the same attempt is rejected. [Late evidence and comparison rule](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.cs) · [Adjustment and audit](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.Budgets.cs)

### F4 · Reproducible current-rate estimates

Backfill only updates a legacy row whose amount is still absent and whose operation and observed token counters support an estimate. It captures the current standard token rate, configured tariff, estimate timestamp, reported counters, applied lines, calculation version and amount in separate legacy provenance JSON. It does not populate a historical quote or canonical pricing result. Historical image-edit pricing, unknown operations, invalid counters and legacy all-zero counters without verifiable usage remain unpriced. Existing populated amounts and provenance cannot be overwritten by subsequent runs. Current-rate estimates are marked in admin history and CSV, with date and applied rates, and displayed separately from committed budget consumption. Already populated legacy costs without provenance are distinguished from reproducible canonical calculations. [Legacy backfill](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.cs) · [Usage history and export](../frontend/math-archive-web/src/pages/admin/AiUsagePage.tsx)

### F5 · Enforcement and telemetry labels

The legacy monthly threshold is now labeled as a warning on reported calculated spending, with the optional non-atomic admin upload pre-check identified separately. Budget policies explain transactional admission and distinguish hard budgets, soft thresholds, calculated charges, holds and historical uncertainty. Existing configuration keys and admission semantics remain compatible.

The operational panel identifies local process data, report/sample time, approximate upper edges and sample counts. P50 requires at least 5 samples, P95 at least 20 and P99 at least 100. The existing native meter publishes age for budget gauges and the dashboard marks a sample stale after two minutes. Added edges between 100 and 500 ms improve resolution around the raw 155 ms P95 and 204 ms maximum observed in the audit's synthetic 12-caller test. Upper edges remain estimates. Historical provider latency percentiles still come from observed database samples. [Telemetry](../backend/src/MathArchive.Application/Ai/AiTelemetry.cs) · [Runtime panel](../frontend/math-archive-web/src/pages/admin/AiObservabilityPanel.tsx)

## 3. Reproduction and verification matrix

| Finding | Original reproduction | Correction | Maintained regression | Result |
|---|---|---|---|---|
| F1 | Same USD 0.03 in a pre-attempt Tutor operation and the counter projected USD 0.06 globally. | Match only the historical shared-writer success cohort within each UTC day. Leave ambiguous residual in committed capacity. | Populated migration reproduces the original pair at USD 0.03, then mixes legacy admin spend, an unresolved counter reservation, saved Phase 4 evidence and a canonical settlement. The hard-cap race admits precisely the remaining capacity. A second case preserves a smaller ambiguous remainder across UTC days. | Fixed and verified |
| F2 | Rejected terminal write left Dispatched with its reserve but no tokens or price result. | Retry the same completion after transient errors, detect committed acknowledgement loss, and stage evidence when persistence cannot settle it. | Force the original type of PostgreSQL check failure. Assert pending evidence, preserved capacity, restart recovery, a contest with normal completion and admin resolution, and one corrective release. Intercept before and after commit in a real provider-stub flow and assert exactly one provider call. | Fixed and verified |
| F3 | Weak late counters filled the single slot, suppressing a later payload. | Keep the initial observation, append a stronger correlated result and retain conflicts separately. | Test partial-first, complete-first, simultaneous ordering, identical replay, separate provider request identifier before an eligible amendment, conflicting counts, accepted uncertainty, verified no charge and one adjustment. | Fixed and verified |
| F4 | A backfilled amount was populated without rates or timestamp. | Persist explicit provenance for new current-rate estimates and keep earlier costs and quote history intact. | Verify unsupported operations remain unknown, changed rates cannot reprice populated history, and API, UI and CSV distinguish the provenance. | Fixed and verified |
| F5 | The old threshold was shown as a general monthly limit and one histogram observation produced tail estimates. | Explicit legacy pre-check and hard/soft labels. Runtime readings expose age, upper bucket edges, counts and minimum samples. | Tests verify stale gauges, missing tail estimates at small sample counts, distinct labels, and existing budget actions. | Fixed and verified |

The four baseline checks, including one combined F2/F3 case, ran before the corrections. They were removed after reproduction. The regression suite contains separate maintained tests in [AiFinOpsRemediationTests](../backend/tests/MathArchive.Application.Tests/Integration/AiFinOpsRemediationTests.cs), [AiObservabilityTests](../backend/tests/MathArchive.Application.Tests/AiObservabilityTests.cs), and the admin [usage](../frontend/math-archive-web/src/pages/admin/AiUsagePage.test.tsx), [observability](../frontend/math-archive-web/src/pages/admin/AiObservabilityPanel.test.tsx) and [budget](../frontend/math-archive-web/src/pages/admin/AiBudgetPanel.test.tsx) tests.

## 4. Updated accounting invariants

| Invariant | Remediation evidence |
|---|---|
| Durable attempt before paid dispatch | Prepared creation, reservation and dispatch marker retain their original ordering. Retries begin after the provider call returned. |
| Atomic hierarchical admission | Same UTC-month lock covers global and scoped checks and reserve creation. The corrected historical budget test competes for the remaining headroom. |
| Global overlap and uncertainty | Proven same-day shared-writer overlap is counted once. Unexplained residual remains capacity held in both daily and monthly views. |
| Original UTC-period settlement | Recovery reuses the same canonical attempt and original period, including when another request or an administrator wins first. |
| Idempotent settlement and release | Conditional state transition and persisted evidence ID handle already-committed acknowledgements. Only one ledger/counter delta commits. |
| Durable received evidence | When the PostgreSQL staging write can commit, it survives process restart. Permanent replay failures stay visible as parked evidence. |
| Immutable pricing or administrative evidence | Original amounts, quotes, settlement results and prior decisions stay intact. Historical current-rate estimates and late amendments are recorded separately. |
| No invented usage or inappropriate source merging | Missing data stays nullable. Stronger late evidence requires independent correlation and compatible values. |
| Authorization and reconciliation | Existing AdminOnly routes and independent provider-report publication/review remain. Pending evidence is surfaced through existing admin views and cannot release a reservation through reconciliation. |

## 5. Remaining durability limitations

If PostgreSQL remains unavailable for both the five-second settlement window and two-second staging window, evidence still resides only in process memory and can be lost. A process can terminate before the first successful database write, and a write restriction affecting the entire attempt row can reject both settlement and staging. No ephemeral filesystem, local disk queue or second database is used. The durable dispatched state and reserved capacity remain the source of truth when actual usage is unknown. Operators can recover that uncertainty only with independently available provider evidence. The recovery worker is enabled with the normal hosted services on the existing single-instance deployment; environments running without hosted jobs rely on their operational recovery plan. No recovery path automatically releases a reserve because a provider aggregate is lower.

## 6. Database and migration

`20261225231243_AddAiFinOpsRemediation` adds nullable settlement identity, pending completion and scheduling, late amendment and conflict, and legacy estimate provenance columns, plus a filtered pending-evidence index. It does not rewrite historical rows. Fresh creation and a populated upgrade verify existing attempt IDs, amounts, reserves, old pricing snapshots, previous decisions and late evidence. The compatibility and recovery model requires coordinated paid writers. Older binaries can read the additive schema where their existing fields are compatible, but should not continue paid writes alongside the new writer. Down migration would discard remediation evidence and is not a routine rollback strategy. [Migration](../backend/src/MathArchive.Infrastructure/Migrations/20261225231243_AddAiFinOpsRemediation.cs)

## 7. Test results

- The complete frontend suite passed **426/426** with `--maxWorkers=4`, with no changes to assertions or timeouts. The initial default-worker run passed 420/426. Six tests reached their five-second limit across PublicLayout, AdminTests, AI reconciliation, and local reconciliation. The affected behaviors were custom draft retention, adding and duplicating test questions, reordering and deleting test questions, discrepancy review, mixed-grade upload review and bidirectional local comparison. All passed in the controlled-worker run.
- The frontend production build and SEO generator check passed. The EF Core consistency check reported no pending changes after scaffolding, and tests applied the migrations on disposable PostgreSQL 16.
- The final backend Release build succeeded with zero warnings and errors. The full suite on disposable PostgreSQL 16 passed **468/468**, with no skips, including accounting, tariffs, concurrency, restart recovery, reconciliation, authorization and migrations.

## 8. Production readiness checklist

- On restored staging data, verify the full migration sequence, audit amounts, active hard policies and evidence replay. Designate a single migrator, drain old paid writers and enable paid operations only after every writer is running the same code. Preserve the expanded schema and pending evidence if binaries need rollback.
- Verify effective saved public assistant and RAG switches independently. Keep paid uploads behind the Admin role during staging. Smoke-test authorization, hard-zero rejection, budget UTC boundaries and uncaptured/parked evidence states with synthetic inputs.
- Verify logs and metrics communicate sample age and recovery status. Give the administrator a procedure for checking parked evidence, confirming source usage, applying one adjustment and reviewing provider discrepancies.
- Confirm application/file health, relevant migration IDs, reserve totals and overall alerts before opening any paid path. Keep original database backups, educational-file backups and external provider evidence under their respective recovery controls.

## 9. Operator-dependent prerequisites

Render topology and mount behavior, Neon backup/restore evidence, trusted ingress and forwarded-header configuration, production secrets and administrator authorization, coordinated writer replacement, actual OpenAI project exclusivity, model availability and dated tariffs, reservation envelopes, effective policies, and enabled student/indexing paths require operator confirmation. The original billing export retained outside MathArchive needs authorized source validation. No live proxy configuration, provider account, paid operation, migration or deployment was exercised.

## 10. Comparable scorecard

| Category | Original audit | Final architecture audit | After remediation | Rationale |
|---|---:|---:|---:|---|
| Calculation correctness | 6 | 8 | 8 | Legacy overlap corrected and current-rate provenance explicit. Invoice evidence remains separate. |
| Pricing architecture | 5 | 8 | 8 | Canonical tariff snapshots preserved. Legacy estimates have an explicit current-rate source. |
| Cost attribution | 6 | 8 | 8 | Correlated stronger evidence is retained. Historical UTC and external project limitations remain. |
| Reliability | 4 | 7 | 8 | Bounded retry, idempotent acknowledgement recovery and durable staging where PG is reachable. |
| Historical accuracy | 4 | 7 | 8 | Overlap correction and estimate provenance improve auditability. Earlier unknowable values remain unknown. |
| Scalability | 7 | 7 | 7 | Existing single-database architecture. Recovery is bounded. No production latency claim. |
| Observability | 5 | 8 | 8 | Bucket semantics, freshness and pending evidence visible without new infrastructure. |
| Cost optimization | 7 | 8 | 8 | Existing RAG reuse, shared budgets and reservation observations preserved. |
| Security and budget protection | 7 | 8 | 8 | Admin boundaries preserved. Production deployment prerequisites remain. |
| Test coverage | 6 | 8 | 8 | Regression cases added; no unaudited real provider or multi-instance claim. |
| Maintainability | 7 | 7 | 7 | Existing transaction model and admin views, with small evidence and telemetry extensions. |

Comparable score after remediation is **86 ÷ 11 = 7.8/10**. The final architecture audit was 7.6/10 and the original audit was 5.8/10.

## 11. Final deployment verdict

**Production-ready with mandatory configuration and deployment prerequisites.** F1–F5 were reproduced and verified through the maintained regression suite. Paid activation is conditional on the operator checks in sections 8 and 9, especially coordinated backend writers, a rehearsed database restore, trusted ingress and validated provider scope, tariffs, reservation envelopes and effective budget policies. Recovery is durable once its PostgreSQL write commits. A simultaneous process exit and failed settlement/staging write can still leave a dispatched attempt with unknown actual cost.

