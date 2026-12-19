# AI dashboard and assistant UX refactoring

## Initial findings

The administration pages presented primary and secondary metrics together, and assistant settings were rendered as a single long form. Usage history and reporting already shared server-side filter semantics, but usage aggregates had no dated, model, or operation breakdowns. The floating chat used one fixed-size modal. It kept the request state in the existing public layout provider and scrolled to the bottom whenever a message arrived.

## User-facing changes

- **AI Usage.** Separate overview and secondary KPIs, responsive filter controls and reset, status chips, localized counts and durations, and estimates with up to eight decimal places. Charts use filtered day, model and operation aggregates from the server, plus token and outcome totals. Dated charts identify UTC buckets. Unpriced records remain visible in history, and all-unpriced buckets are omitted from cost charts. CSV follows the selected filters across all authorized history pages. It contains operational metadata, applies spreadsheet formula protection to text cells, and omits identifiers, prompts and responses.
- **Assistant administration.** Five scrollable settings tabs share a single draft. Client-side ranges mirror the existing backend bounds. Unsaved edits are marked and protected by in-app navigation and reload warnings. The UTC daily card distinguishes estimates and reservations, shows remaining capacity and indicates proximity to the limit. The RAG panel uses the existing pending state and error metadata to show deferred items. Ordinary reindex and explicit paid OCR retain separate actions and confirmations.
- **Assistant statistics.** The primary overview separates traffic, success, cost and latency from reliability, token counts and identifier activity. Agent, intent, topic and hourly charts use the reporting contract. History keeps its existing date filter, pagination, and authorized detail panel. A successful request status describes technical execution. The dashboard identifies daily pseudonyms as an activity measure.
- **Public assistant.** One chat view supports a non-modal compact or expanded window and a focus-trapped, in-app full-screen workspace. Desktop resizing uses a pointer-captured corner control with arrow-key equivalents. Width and height are clamped to the viewport and restored after full-screen. Window dimensions are the only new persisted preference. On narrow or touch tablet viewports the chat uses full-screen, dynamic viewport height, and safe-area spacing.
- **Reading and interaction.** The conversation remains scrollable independently from the composer. Automatic following pauses when the reader scrolls away and can be restored with a jump control. Enter sends and Shift+Enter inserts a newline. Cancel remains explicit. Failed requests can restore the question to the draft without resending. Copy operates on the answer only. Source links preserve their existing route construction and include available topic and grade metadata.

## Component and API decisions

[AiDashboard.tsx](frontend/math-archive-web/src/pages/admin/AiDashboard.tsx) shares metric cards, labeled bars and formatting across pages. MUI bars display values directly, so a separate charting library was unnecessary. [AssistantWidget.tsx](frontend/math-archive-web/src/components/assistant/AssistantWidget.tsx) and [useAssistantPresentation.ts](frontend/math-archive-web/src/components/assistant/useAssistantPresentation.ts) own shell and sizing behavior. The existing AssistantSession provider owns the conversation, draft, cancellation, request guard and React Query interactions. The same chat DOM remains mounted across presentation changes. The composer and safe Markdown pipeline are shared with the existing assistant page.

The existing AdminOnly usage summary is extended with optional breakdown fields. PostgreSQL groups the same filtered rows as summary and history, before pagination. UTC daily buckets and model/operation cost buckets preserve null cost when no record in the bucket is priced. CSV uses existing AdminOnly history requests. There are no write API or database schema changes in this refactoring.

Added `remark-gfm` to the existing lazy Markdown pipeline for tables. Raw HTML remains skipped, remote images are suppressed, URLs are validated, and KaTeX retains the existing trust and expansion settings. No other new UI dependency was selected.

## Mascot and accessibility

The assistant-owned title is **AI-помічник**. The existing Nora component, assets, settings, navigation triggers and animation logic remain in the public layout. Desktop compact and expanded windows leave the underlying site reachable. Full-screen keeps focus within the workspace and restores the previous dimensions when exited. Escape exits desktop full-screen or closes the normal/mobile window. Closing returns focus to the launcher. Source navigation closes the shell without clearing the conversation. Keyboard handling respects IME composition.

## Remaining limitations and follow-up

The source contract offers title, grade, topic and material link. Document type would require an additive source field. Assistant statistics omit grade-wide distributions because the existing aggregate contract does not provide one. There is no student feedback action; designing its privacy and retention behavior is separate work. Client CSV export uses a series of ordinary paginated history requests, so incoming writes can shift pages during a long export. Live provider output, physical-device virtual keyboards and an assistive-technology audit require separate validation.

## Verification

- Backend build succeeded with zero errors or warnings. All 389 backend tests passed against a disposable PostgreSQL 16 container, including filtered aggregation, UTC buckets, partial cost data, and the AdminOnly response.
- All 402 frontend tests passed across 52 files. Focused regressions cover currency precision, CSV escaping, settings tab persistence and validation, separate OCR confirmations, size bounds and restoration, retained chat requests, neutral branding, source navigation and Markdown tables. Existing public mascot regressions also ran.
- The frontend production build and all seven SEO tests passed. The local build exercised the static SEO fallback for the materials API. Vite reported the existing large-bundle warnings.
- Headless Edge rendered the three dashboards and the chat at 360, 390, 768, 1024, 1440 and 1920 px. The fixture checked the page for horizontal overflow, confirmed keyboard resizing and restoration, kept the draft across viewports, and observed exactly one mocked request during presentation changes. Synthetic fixtures were used for all screenshots.
- No paid requests or production changes were made.

## Screenshots

The baseline is the checked-in app at the start of the task. Both sets use the same synthetic fixtures. There was no expanded or desktop full-screen mode in the baseline.

| View | Before | After |
| --- | --- | --- |
| AI Usage | [Before](docs/ai-ui/before-usage.png) | [After](docs/ai-ui/after-usage.png) |
| Assistant administration | [Before](docs/ai-ui/before-administration.png) | [After](docs/ai-ui/after-administration.png) |
| Assistant statistics | [Before](docs/ai-ui/before-statistics.png) | [After](docs/ai-ui/after-statistics.png) |
| Compact chat | [Before](docs/ai-ui/before-compact.png) | [After](docs/ai-ui/after-compact.png) |
| Expanded chat | — | [After](docs/ai-ui/after-expanded.png) |
| Full-screen workspace | — | [After](docs/ai-ui/after-fullscreen.png) |
| Mobile chat | [Before](docs/ai-ui/before-mobile.png) | [After](docs/ai-ui/after-mobile.png) |
