# Mascot and assistant integration

## Starting architecture

The [previous AI UI sprint](AI_UI_REFACTORING_REPORT.md) established one public assistant session, an independently openable widget, and compact, expanded, and full-screen modes. Nora already used a public-layout outlet, a MUI Popper menu and a notebook backed by optional local history. Existing interactions include petting, rest and wake, seasonal appearances, visibility settings, search and download reactions, and recent-material history. The existing trainer runs inside an isolated frame. Active tests and private student results use separate routes.

## Interaction flow

```mermaid
flowchart LR
    A[Student] --> B[Mascot action]
    B --> C[Resolve page context]
    C --> D[Open or focus existing assistant]
    D --> E[Review or edit draft]
    E --> F[Explicit submission]
    F --> G[Existing AI pipeline]
```

## Educational actions and launch contract

- Home offers access to the assistant and navigation to the materials catalog. The catalog can draft a search using the current grade and topic or navigate to the trainer catalog with existing filters.
- Material pages use metadata reported by the existing verified detail flow. The explanation draft includes the title, available grade/topic, and a removable material filter. Trainer prompts ask for an explanation and a different example. No trainer frame data is read. Context resolves only against the current navigation key. Other catalog filters remain in navigation because the assistant query accepts only grade, topic, and material ID.
- A typed local draft contains the question, optional grade and topic, and optional material identity. The public layout owns widget visibility and forwards the launch to the existing session. An empty draft is prefilled. An occupied draft is kept and the suggestion can be accepted or dismissed. Competing proposals clear on navigation. An accepted draft stays editable across navigation and displays its material filter explicitly. The filter and other mascot-applied constraints clear after submission so they cannot silently affect the next question.
- The assistant preserves conversation history, answers, sources, active requests, and its current dimensions. A launch into an already open window focuses it. The independent launcher remains available, including when Nora is disabled. The mascot menu leaves practice and catalog navigation available when the assistant is unavailable.

## Nora behavior and notebook

The notebook adds an optional mathematical fact and challenge from a teacher-reviewable local collection. They are selected from the browser's local calendar date when the notebook opens. The student can reveal the worked explanation or open an editable assistant draft. History navigation, deletion, and privacy controls remain in the notebook.

The education menu shows a short contextual hint when a relevant action is available. The hint opens and closes with the existing menu and uses no background timer or persistence. Educational clicks can use Nora's existing brief curious reaction, subject to the current preferences, reduced-motion setting and existing animation cleanup. Passive assistant lifecycle and outcome reactions remain follow-up work. The assistant has no evidence that a received answer is correct, and trainer results and private student outcomes are outside this integration.

## Presentation, accessibility and branding

The desktop footer mascot moves to the left while the chat is open, and the modal full-screen presentation hides the floating mascot using CSS while keeping the component mounted. The existing chat has higher stacking priority than the mascot controls. The menu retains its existing keyboard, Escape, click-away, and Popper viewport behavior. The assistant keeps **AI-помічник** as its title and owns the draft and focus controls. Nora retains her existing name and appearance outside the assistant.

## Cost and API boundary

Opening, resizing, focusing, and offering or accepting a draft are local UI operations. The existing submission method is the sole caller of the assistant API. On explicit submission, the client can now forward the API's existing optional material ID. There are no server contract changes, migrations, dependencies, analytics events, or paid asset calls. Existing admission, rate limits, budget checks, and retrieval rules continue to handle submitted requests.

## Screenshots

Headless Edge used synthetic data and a reduced-motion fixture. It verified menu and notebook launch, draft preservation, expanded dimensions after full-screen and minimize/restore, and layout at 360, 390, 768, 1024, 1440 and 1920 px. The interaction fixture observed zero assistant requests.

- Mascot menu [before](docs/mascot-assistant/before-menu.png) and [after](docs/mascot-assistant/after-menu.png)
- [Notebook and daily challenge](docs/mascot-assistant/after-notebook.png)
- [Full-screen assistant](docs/mascot-assistant/after-fullscreen.png)
- [Mobile assistant with an editable notebook draft](docs/mascot-assistant/after-mobile.png)

## Follow-up and limitations

Completed-test guidance would require an explicit policy for which feedback can leave the assessment flow. This sprint keeps the assistant outside active assessment routes and does not access student results. Trainer guidance uses verified public metadata, while completion telemetry across the isolated frame and automatic educational reactions remain separate decisions. Physical mobile keyboards and assistive-technology behavior require device testing.

## Test results

- The full frontend suite passed all 407 tests across 53 files. After the final draft-context cleanup, TypeScript and all 17 focused integration and daily-fact tests passed again.
- The production build and all seven SEO generator tests passed. The build used the existing SEO fallback because its local materials API was unavailable. Vite retained its existing large-bundle warnings.
- Regressions cover catalog filters, verified material ID on explicit submission, draft preservation and replacement, notebook launch, disabled-assistant navigation, and existing mascot settings, seasonality, and chat behavior. The printed React test warnings did not prevent the suites from passing.
- No backend code changed. No paid provider requests or production deployments were made.
