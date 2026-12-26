# AI cost accounting · Phase 2

Phase 2 extends the existing [attempt ledger and budget projection](AI_COST_ACCOUNTING_PHASE_1.md) with operation-specific, effective-dated OpenAI tariffs. Each priced operation can be reproduced using its observed counters and stored tariff after the configuration changes. Recorded cost is a calculation from configured rates and provider-reported usage. Estimates, unresolved commitments and actual invoice charges are separate quantities.

## Pricing and resolution

`OpenAI:Tariffs` is a list keyed by provider, model, operation and effective interval. Operation is `Responses`, `Embeddings` or `ImageEdits`. Versions must be unique per model and operation. Effective starts are inclusive and ends exclusive. An omitted end leaves a tariff active indefinitely. A gap in a configured schedule has no rate. An explicit schedule takes precedence over the old model-rate map for that operation, including during a gap.

Resolution trims the model identifier and compares it case-insensitively. It first tries the configured identity, then a one-hop `OpenAI:ModelAliases` mapping. A returned identifier uses the same rules at the original quote timestamp. When a returned model is absent, calculation uses the requested-model snapshot while the returned model remains empty. If the provider returns a different, unsupported identifier, the result is unpriced with the model mismatch recorded. A separately configured returned-model tariff can produce a higher settlement than the requested tariff. Both are visible in the operation details.

Startup checks schedules, aliases, rates and configured operation readiness. Invalid or overlapping schedules are unavailable to that model and operation. Startup reports configuration problems and continues serving unrelated features. The Administration budget panel reports readiness using saved settings, including separate rows for student, index, OCR and admin tools. Unsupported budget-controlled calls fail before dispatch. Admin tools keep their existing soft monthly policy and can record unpriced operations. The repository does not infer provider availability from a matching tariff. [Registry and formulas](../backend/src/MathArchive.Application/Ai/OpenAiUsageCostCalculator.Tariffs.cs) · [Readiness](../backend/src/MathArchive.Application/Ai/AiPricingReadiness.cs)

```mermaid
sequenceDiagram
    participant App as MathArchive
    participant Rates as Configured tariff registry
    participant DB as PostgreSQL
    participant AI as OpenAI
    App->>Rates: Resolve requested model at quote time for endpoint
    App->>DB: Save quote and attempt, reserve atomically if budgeted
    App->>DB: Commit dispatch intent
    App->>AI: Invoke provider
    AI-->>App: Returned model and observed counters, when available
    App->>Rates: Resolve any different returned model at quote time
    App->>App: Validate counters, partition subsets and calculate USD
    App->>DB: Atomically store final pricing and settle once
```

## Supported dimensions

| API | Observed usage and calculation |
|---|---|
| Responses | Standard input equals total input minus cached input. Both portions use their own rate. Output includes reasoning, which is shown as an informational subset. Responses vision uses aggregate input usage with the configured token rate for reviewed OCR families. If cached usage is reported without a cached rate, calculation is unavailable. When an applicable cached tariff exists but a positive input has no cache breakdown, calculation is also unavailable. Two-rate configuration and absent cache metadata can produce an explicitly labeled standard-rate estimate. |
| Embeddings | `prompt_tokens` use the input rate, with no billed output. |
| Direct Images edits | Use separate text input, image input and image output rates. Optional output details are honored. When output details are absent, direct image output uses the documented aggregate output. If text output is observed and an explicit text output rate is unavailable, the attempt is unpriced. A positive input without the modality split cannot be priced. |

For GPT-Image-2 and GPT-Image-2.5, cached text and cached image prices apply to the Responses image tool. MathArchive calls direct Images edits, so its image tariff has no cached input dimension. Separately billed cache writes, unsupported service tiers, SVG authoring and unfamiliar usage counters are left unpriced. Negative counters, incompatible sums and subsets larger than their parent count are rejected. Zero with sufficient metadata is a valid calculated amount. [Responses usage](https://developers.openai.com/api/reference/resources/responses/methods/retrieve) · [Embeddings usage](https://developers.openai.com/api/reference/resources/embeddings/methods/create) · [Image edit usage](https://developers.openai.com/api/reference/resources/images/methods/edit) · [Image API cache and billing rules](https://developers.openai.com/api/docs/guides/image-generation)

### Independently checked USD examples

Each line is decimal tokens × configured USD per million tokens ÷ 1,000,000. Sum the unrounded lines and round once per attempt to eight decimal places, midpoint to even. Aggregates sum stored attempt amounts. Reservations use the standard uncached rate and round upward to eight places. Text/image output ceilings and OCR input allowances remain in Phase 1's caller. A result exceeding its modeled reservation is settled at its calculated amount and marked as an anomaly. Cache savings are a calculation against the same tariff's undiscounted input price.

| Example | Arithmetic | USD |
|---|---|---:|
| GPT-4o mini standard Responses, 1,000 input and 500 output | (1,000 × 0.15 + 500 × 0.60) / 1M | 0.00045000 |
| GPT-4o mini, 2,000 input of which 1,500 cached and 500 output of which 200 reasoning | (500 × 0.15 + 1,500 × 0.075 + 500 × 0.60) / 1M | 0.00048750 |
| Same call, uncached reservation at these bounds | (2,000 × 0.15 + 500 × 0.60) / 1M | 0.00060000 |
| Same call, calculated cache savings | 1,500 × (0.15 − 0.075) / 1M | 0.00011250 |
| Embedding with 1,500 prompt tokens | 1,500 × 0.02 / 1M | 0.00003000 |
| Direct GPT-Image-2 edit with 200 text input, 800 image input and 800 image output | (200 × 5 + 800 × 8 + 800 × 30) / 1M | 0.03140000 |

The examples use published standard rates and synthetic counters. Account-specific availability and billing can differ. [GPT-4o mini](https://developers.openai.com/api/docs/models/gpt-4o-mini) · [text-embedding-3-small](https://developers.openai.com/api/docs/models/text-embedding-3-small) · [Expanded standard image pricing](https://developers.openai.com/api/docs/pricing?image-pricing-expanded=true&latest-pricing-expanded=true)

## Configuration and history

- Existing `Pricing` and `OpenAI:Pricing` maps still work for text and input-only embeddings. The root map retains precedence. Supply `CachedInputPerMillionTokensUsd` on the effective map to price reported cache hits. Legacy maps have no historical effective date and are labeled `legacy-config` when captured on a new attempt. A direct image edit requires a typed `ImageEdits` tariff because two undifferentiated rates cannot represent its usage.
- Configure effective-dated schedules with `OpenAI__Tariffs__0__Model`, `Operation`, `Version`, `EffectiveFrom`, `Input`, and operation-specific rates. Increment the index for another version. Use UTC timestamps and set the previous version's `EffectiveTo` to the next version's `EffectiveFrom`. Specify the activation date for your own registry. Never enter a provider price change date without independent evidence. The checked-in [environment template](../.env.example) shows optional dimensions and aliases. The options are process-scoped. Restart with validated configuration when changing rates.
- The [additive migration](../backend/src/MathArchive.Infrastructure/Migrations/20261225130000_AddAiTariffSnapshots.cs) adds nullable JSONB quote and result columns to the existing usage records. The first stores the requested tariff and bounds, if applicable. The second stores the observed counters, applied tariff, lines, amounts, rounding version and anomaly. No migration fills historical snapshots. Legacy amounts and reservations stay intact. Current-rate backfill never mutates previously priced rows or Phase 1/2 attempts, and it cannot price legacy poster rows from aggregate counts.
- Existing Usage and CSV now show the billing dimensions and version, and operation disclosure shows both tariff identities and calculated savings. Assistant request details and the selected RAG material reuse that disclosure. Historical estimates without complete dimensions stay labeled. The UTC accounting and date-filter semantics are unchanged.

## Limits and Phase 3

These are standard token-based calculations. They cannot prove which account-level discounts, regional uplifts, unpublished variants or invoice adjustments apply. Unsupported provider charges are kept unpriced and remain visible. No invoice import, automatic rate synchronization or provider model discovery is performed. Old attempts are not re-priced. Unknown costs and dispatched attempts without usage can still hold a reservation. Quote time is captured before the reservation transaction. A call crossing a rate boundary while in flight keeps the pre-dispatch pricing time.

Phase 3 can address budget policy across admin and assistant work, visibility into outstanding reservations, safe operator resolution of ambiguous attempts, and alerts for repeated reservation overruns. It should preserve existing per-attempt settlement and avoid releasing potentially billed calls based solely on age.

## Verification

- The focused Release backend run passed 157 tests against disposable PostgreSQL 16. It included Phase 1 concurrency and replay checks, rejected admission with zero dispatch, an upgrade with populated Phase 1 rows, returned-model settlement across a tariff boundary, historical reproduction from stored rates, aggregate totals, legacy backfill safety and stub Responses, Embeddings and Images edit contracts. A subsequent configuration-binding test passed and verified typed tariffs, legacy root precedence and exact alias resolution.
- The full frontend suite passed 415 tests. The production build and SEO generator test passed. The build retained the existing Vite large-chunk warning. New regressions cover readiness, displayed tariff provenance, cost details, cache savings and CSV dimensions.
- The examples were cross-checked independently using scaled integer arithmetic. OpenAI requests used stub providers. No paid AI requests, production migrations or deployments were made.

| Audit area | Phase 2 score | Basis |
|---|---:|---|
| Calculation correctness | 8/10 | Subset-aware and modality-specific arithmetic. Provider billing outside the supported standard dimensions remains unpriced. |
| Pricing architecture | 8/10 | Versioned configuration, exact identity and aliases, explicit readiness. No provider synchronization. |
| Attribution | 8/10 | Per-operation requested and returned models, counters and line-item provenance. Unknown provider responses remain unattributed. |
| Reliability | 8/10 | Existing transactional attempt lifecycle, replay-safe settlement and conservative unresolved commitments. |
| Historical accuracy | 9/10 for new supported estimates | New snapshots are reproducible. Legacy records and invoiced charges still have incomplete provenance. |
| Observability | 7/10 | Existing reporting exposes pricing readiness, calculation status, costs and overruns. Automated budget alerts remain Phase 3 work. |
| Scalability | 7/10 | Two JSONB snapshots on existing rows. No additional infrastructure or per-token rows. |
| Cost optimization | 7/10 | Cache savings can now be measured for eligible requests. Model routing and quality evaluation remain independent. |
| Security and budget protection | 7/10 | Existing authorization and atomic admission, with visible overruns and the separate admin soft limit. |
| Test coverage | 8/10 | Contract fixtures, decimal and pricing tests, populated migrations, PostgreSQL settlement and dashboard tests. |
| Maintainability | 8/10 | OpenAI normalization and typed tariff rules stay separate from the ledger and orchestration. |
