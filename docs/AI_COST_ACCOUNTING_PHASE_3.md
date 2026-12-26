# AI cost accounting · Phase 3

MathArchive uses the existing attempt ledger, tariff snapshots and assistant/RAG daily counter. Global and operation-specific budgets are projections of the same attempt rows. A single attempt counts once in its operation scope and once in the global scope, in both its original UTC day and month. Adding the scopes or time periods together would count the same spending more than once.

## Scope and enforcement

| Scope | Operations | Available policies | Default |
|---|---|---|---|
| Global | All paid AI operations | UTC daily and monthly, each disabled, soft or hard | Disabled |
| Student assistant | Router, Tutor, Exercise, Verifier, query embeddings and regenerated attempts | Same | Disabled |
| Indexing and OCR | Index embeddings and vision | Same | Disabled |
| Material analysis | Administrative document analysis | Same | Disabled |
| Posters | Administrative image edits | Same | Disabled |
| Existing assistant/RAG cap | Student assistant and indexing together | Existing hard UTC daily guard and per-request guard | Existing values |
| Existing admin monthly policy | Existing estimate-based warning and optional stop for admin tools | Existing OpenAI configuration | Existing values |

Soft limits produce reporting warnings and permit the call. A hard policy requires a priced reservation, with zero blocking admission. New policies are disabled until configured. An administrator can edit scope policies, threshold percentages, the threshold for outstanding commitments and the stale-attempt interval in the existing AI administration page. Settings are stored in the existing assistant settings row. Startup configuration can supply defaults through `Assistant:Spending` before any settings have been saved. [Policy model](../backend/src/MathArchive.Application/Ai/AiBudgetPolicy.cs) · [Admin UI](../frontend/math-archive-web/src/pages/admin/AiBudgetPanel.tsx)

For student and indexing operations, existing token envelopes determine the conservative reservation at uncached rates. For hard policies that cover admin operations, configure `OpenAI:MaterialBudgetEnvelope` and/or `OpenAI:PosterBudgetEnvelope` with positive `InputTokens` and `OutputTokens`, and supply supported tariffs. The inputs must cover the approved upload workload and model. Material analysis also sends the configured output ceiling to Responses. Posters use the more expensive input modality and the higher applicable output token rate for their envelope. The Images endpoint uses configured model, size and quality, so the envelope is an operator-validated sizing assumption. A missing envelope or tariff blocks the affected hard-limited call before dispatch. Templates are in [.env.example](../.env.example).

## What the dashboard amounts mean

- **Calculated spending** is the sum of stored operation estimates. It includes available historical estimates and uses Phase 2 snapshots on new priced attempts.
- **Active reservations** are held amounts for incomplete, recently prepared or potentially dispatched attempts. **Unresolved commitments** include stale attempts, terminal unpriced attempts with a held reserve, and explicitly accepted financial uncertainty.
- **Verified manual amount** is capacity consumed by a separate audit decision to accept evidenced usage priced using the saved tariff. **Adjustment delta** is the signed change to that attempt's reserve. Displaying the delta explains the decision. The commitment already reflects it.
- **Unattributed legacy commitment** is the positive residual between the original combined daily counter and identifiable assistant/RAG attempts. It is included only in global admission and reporting. It cannot be attributed safely to an individual operation scope.
- **Committed** is calculated spending plus active and unresolved reserves, retained amounts from verified manual usage, and any global unattributed commitment. Available capacity is the configured limit minus committed, floored at zero. A disabled policy has no capacity ceiling. Historical views compare original-period amounts against today's configuration.
- **Unpriced operations** are counted separately. Older calls or soft-only admin calls without an envelope can have unknown exposure without a numeric reserve. **Reservation overruns** count priced operations whose calculated amount exceeds the original reservation. Multiple overruns show as a count in each applicable period.
- **Provider invoice charges** remain outside the model. Pricing and commitments support operational control. They cannot guarantee an absolute invoice ceiling.

## Admission and settlement

```mermaid
sequenceDiagram
    participant Caller as Agent or admin operation
    participant Budget as Budget projection and attempt repository
    participant DB as PostgreSQL
    participant Provider as OpenAI
    Caller->>Budget: Quote requested model for operation
    Budget->>DB: Begin and lock original UTC month
    Budget->>DB: Read saved settings and current commitments
    alt Every applicable hard policy allows the reservation
        Budget->>DB: Reserve legacy daily capacity when applicable and insert Prepared attempt
        Budget->>DB: Commit and release month lock
        Budget->>DB: Conditionally mark Dispatched
        Caller->>Provider: Call after dispatch intent commits
    else Cap exceeded or quote unavailable
        Budget->>DB: Roll back
        Budget-->>Caller: Return budget rejection without dispatch
    end
```

```mermaid
sequenceDiagram
    participant App as Completion or administrator
    participant DB as PostgreSQL
    App->>DB: Begin and lock attempt's original UTC month
    alt First provider completion wins
        App->>DB: Conditionally store outcome, usage and full calculated amount
        App->>DB: Adjust legacy daily counter when applicable
    else First authorized resolution wins
        App->>DB: Verify lifecycle and conditionally write resolution audit and adjustment
        App->>DB: Apply corresponding legacy counter adjustment when applicable
    else Already completed or resolved
        App->>DB: Leave accounting unchanged
    end
    App->>DB: Commit and release month lock
```

One PostgreSQL transaction-scoped lock per UTC month orders writers across instances. It covers all global and operation-specific combinations for that month, so there is no acquisition order among multiple scope locks. Admissions read fresh ledger totals and settings under the lock. They write one attempt and, where applicable, the existing atomic daily counter in the same transaction. Dispatch uses a guarded state update after the transaction. Settlement and manual resolution take the same month lock before updating the attempt. Conditional writes prevent duplicate settlement or competing resolutions. PostgreSQL errors roll back the transaction. No transaction or database connection is held around provider calls. [Repository admission and settlement](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.cs) · [Budget projection, lock and resolution](../backend/src/MathArchive.Infrastructure/Persistence/AiUsageRepository.Budgets.cs)

The operation's scope and UTC quote date anchor its accounting. Each new paid stage obtains its own admission before dispatch. A later rejection keeps the costs of preceding stages and follows the existing request error path. Settlement adjusts the original period even across midnight or month end. Updating a policy changes future admission decisions. In-flight commitments keep their original reservation and settle even when a new limit is lower. The entire calculated amount is recorded if it exceeds the reservation. There are no destructive resets or automatic spend-based retries.

## Outstanding commitments and manual decisions

The existing AdminOnly UI shows paged unresolved attempts and a separate resolution history. It displays the attempt and parent IDs, model, operation scope, reserved amount, age, UTC timestamps, lifecycle, provider identifiers and recorded failure. A durable `Dispatched` state without completion indicates either potentially sent work or a failed completion write. It cannot establish which happened.

| Action | Required evidence and transition |
|---|---|
| Cancel stale Prepared attempt | A reason and a conditional write matching Prepared with no dispatch timestamp. The reservation is released only if cancellation wins the race with dispatch. |
| Verified absence of charge | A reason and evidence reference for a completed or stale dispatched attempt. Releases the reserve without inventing tokens or a provider amount. |
| Verified provider usage | A reason, external evidence reference and explicit counters. The server calculates the retained amount using an applicable saved tariff. The evidence and amount are kept in the audit, separate from observed provider usage. Ambiguous pricing is rejected. |
| Accept financial uncertainty | An explicit reason. Keeps the reserve and records the administrator's decision. |

Potentially dispatched reservations are never released automatically based on age. Actions on in-flight rows remain unavailable until stale. Age is measured from dispatch intent when present. A resolution stores the authenticated administrator, UTC timestamp, previous state, attempt ID, action, reason, evidence and budget delta. A second or contradictory action fails. The server records budget-setting changes with administrator identity and logs successful resolution IDs. The UI shows threshold warnings and anomalies from current data without emitting repeated per-poll notifications.

## Migration and verification

[AddAiBudgetManagement](../backend/src/MathArchive.Infrastructure/Migrations/20261225140000_AddAiBudgetManagement.cs) adds nullable allocation and audit fields to `ai_usage_records`. It leaves previous attempt IDs, costs, pricing snapshots, reservations, settings and daily counter rows intact. Historical views classify known recorded operations and preserve global counter residuals. The migration does not synthesize historical allocation or evidence. Apply the additive migration before running the new backend. Enable new hard policies only after every writer is on Phase 3 and uses the same startup defaults or the common saved settings.

- The Release backend build and 169 focused tests passed against disposable PostgreSQL 16. They covered the Phase 1 and 2 regressions, concurrent global and per-scope admission, rejection without a partial reservation, zero and soft limits, UTC day and month rollover, settlement replay, overrun accounting, a populated upgrade, authorization, dispatch versus cancellation, concurrent resolution, unchanged pricing snapshots and removal of released amounts from Usage totals.
- The full frontend suite passed 417 tests. A focused rerun of five affected suites passed 24 tests after the Usage reconciliation change. The production frontend build and SEO generator test passed. Vite retained its existing large-chunk warning.
- Verification used stub providers and a disposable database. No paid API calls, production configuration changes, production migrations or deployments were made.

## Remaining limitations and Phase 4

Monthly serialization trades some write concurrency for straightforward enforcement across the five small scopes. Assess lock wait and projection query time before adding a rollup. Operational budgets cannot include provider charges that were never recorded or attributed. Stale potentially billed operations require human evidence or continued reservation. Provider invoices are neither queried nor reconciled. Budget and usage views may differ by scope, date or treatment of legacy reserves and manual adjustments.

Phase 4 should add durable warning-transition and overrun metrics, trace links between budget decisions and paid stages, and views for long-lived uncertainty and reservation error. Measure policy rejections and lock latency before adding background notifications or precomputed totals.

| Audit area | Phase 3 score | Basis |
|---|---:|---|
| Budget correctness and security | 9/10 | Serialized hierarchical admission, server pricing and AdminOnly resolution. Invoice exposure remains modeled. |
| Reliability | 9/10 | Original-period settlement, durable uncertainty and conditional resolution with evidence. |
| Historical accuracy | 9/10 for newly priced attempts | Immutable provider data and separate manual adjustments. Some legacy exposure cannot be attributed. |
| Scalability | 7/10 | Indexed period projections and one monthly writer lock are appropriate for current traffic. |
| Observability | 8/10 | Poll-safe threshold and anomaly views, commitments and an administrator audit trail. |
