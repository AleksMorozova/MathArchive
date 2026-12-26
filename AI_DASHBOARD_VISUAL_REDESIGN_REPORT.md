# AI dashboard visual redesign

## What the original screens showed

At 100% zoom, the AI Usage filters occupied the top of the page, so primary metrics and charts started farther down. Assistant statistics displayed primary KPIs, technical counters and request history in a single long view. The same orange progress treatment represented unrelated categories. Currency labels could break inside tight cards. Assistant administration nested budget cards and stretched configuration across the available width.

## Information architecture and layout

- **AI Usage** leads with four primary metrics and their supporting figures. Filters share a smaller panel. Daily activity and estimated cost sit alongside model and operation cost distributions, with token composition and history farther down. The existing model, status, operation and date filters still drive summary, history and CSV.
- **Assistant Statistics** separates Overview, Agents, Reliability and Request History. The date selection stays shared across tabs. Agent comparison and table ordering follow one metric selector. The history query starts when its tab opens, and an authorized side drawer displays the selected record. Reliability distinguishes technical completion from mathematical quality.
- **Assistant Administration** uses a narrower configuration surface. Desktop settings and the daily UTC budget sit side by side. Smaller screens stack the budget and settings. Index coverage and activity appear before maintenance and text-review controls. Ordinary reindex and explicit paid OCR retain separate confirmations.

The centered content limit is 1480 px for reporting and 1240 px for configuration. Reporting uses a flexible 3:2 major grid, single-column charts on smaller screens, and up to four primary KPIs in a row. Titles use 26–32 px, section headings 18 px, primary metrics 28–34 px, and secondary metrics 22 px. The existing theme supplies typography, surfaces and orange accent. Restrained blue, teal, purple and slate distinguish categories and agents.

## Visualization and data

The design uses lines for dated cost, vertical columns for activity, horizontal bars for category comparisons, donuts for cost composition and a stacked strip for token mix. Only the daily budget retains a progress bar representing consumption against a defined ceiling. Timelines have value axes and focusable observations. Legends and comparison bars present labels and quantitative values alongside color. Empty, single-bucket, and all-zero charts use compact text states. Unpriced cost buckets remain distinct from measured zero. The charts use server aggregates, and the history page never drives global totals.

MUI X Charts was considered. These four chart forms fit native SVG, CSS and the existing MUI Tooltip components, so this redesign introduces no dependency. Color, formatting, chart surfaces and date controls remain shared in the existing AI dashboard component module. A dedicated chart library would become more useful if interactive zoom, brushing or larger datasets became requirements.

The existing AdminOnly assistant statistics response adds a small UTC daily aggregate for requests and estimated cost. It reuses the same filtered request set as the other assistant statistics. No route, schema migration, write path, policy, or pricing change was needed. The frontend accepts an older response without daily buckets and shows available hourly activity with a compact empty cost state.

## Scope and limitations

Public assistant behavior, mascot integration, prompts, models, budget enforcement and RAG processing were outside the redesign. Estimated costs describe recorded application estimates. The dashboards do not infer quality scores, failure time series, or historical comparisons from data the server does not return. Daily cost lines connect recorded observations without generating missing data. Underlying tables retain horizontal scrolling on narrow screens. Physical devices and assistive technology require separate testing.

## Screenshots

The browser fixtures use synthetic data. The original screens were captured and inspected before editing.

| View | Baseline | Redesigned desktop | Mobile | Tablet |
| --- | --- | --- | --- | --- |
| AI Usage | [Before](docs/ai-dashboard-visual/before-usage.png) | [After](docs/ai-dashboard-visual/after-usage.png) | [390 px](docs/ai-dashboard-visual/after-usage-390.png) | [768 px](docs/ai-dashboard-visual/after-usage-768.png) |
| Assistant Statistics | [Before](docs/ai-dashboard-visual/before-statistics.png) | [After](docs/ai-dashboard-visual/after-statistics.png) | [390 px](docs/ai-dashboard-visual/after-statistics-390.png) | [768 px](docs/ai-dashboard-visual/after-statistics-768.png) |
| Assistant Administration | [Before](docs/ai-dashboard-visual/before-administration.png) | [After](docs/ai-dashboard-visual/after-administration.png) | [390 px](docs/ai-dashboard-visual/after-administration-390.png) | [768 px](docs/ai-dashboard-visual/after-administration-768.png) |

Additional rendered evidence: [Agents](docs/ai-dashboard-visual/after-agents.png), [Reliability](docs/ai-dashboard-visual/after-reliability.png), [Request History](docs/ai-dashboard-visual/after-history.png), and [request detail drawer](docs/ai-dashboard-visual/after-request-detail.png). Small-data examples: [empty](docs/ai-dashboard-visual/after-statistics-0.png), [one request](docs/ai-dashboard-visual/after-statistics-1.png), and [five requests](docs/ai-dashboard-visual/after-statistics-5.png).

## Verification results

- Headless Edge rendered all three pages at 100% zoom at 360, 390, 768, 1024, 1280, 1440, 1920 and 2560 CSS px. Page-level overflow checks passed. The browser exercised all four statistics tabs, shared date presets, selector-driven agent comparisons, tooltip display, the authorized detail drawer, and the loading and empty transitions. Synthetic fixtures covered 0, 1, 5 and 284 requests, several agents, zero and tiny costs, failures, multiple dates, and a long question preview.
- The full frontend suite passed **408 tests** across 53 files. The final focused dashboard rerun passed **13 tests** after the small-currency and single-category visual polish.
- The backend solution built with zero warnings or errors. **Nine PostgreSQL integration tests** passed against a disposable PostgreSQL 16 instance. They covered the assistant aggregate, daily boundaries, access controls, and usage costs.
- The final frontend production build passed. The local SEO build exercised its existing fallback, generating the stable pages and base sitemap. Vite retained its existing large-bundle warning.
- No paid AI requests or production deployments were made.

## Verification of checkout b5b631d

- The frontend production build passed. Vite reported its existing large-bundle warning.
- An initial parallel frontend run reported two failures, including a timeout. The complete rerun with two workers passed all 412 tests across 53 files.
- A fresh Chromium smoke check loaded the production build with mocked API responses. All three administration pages rendered at 360, 390, 768, 1024, 1280, 1440, 1920 and 2560 CSS px without page-level horizontal overflow or browser exceptions. The check exercised the seven-day preset and opened all four statistics tabs. Desktop, tablet and mobile screenshots were reviewed alongside the baseline above.
