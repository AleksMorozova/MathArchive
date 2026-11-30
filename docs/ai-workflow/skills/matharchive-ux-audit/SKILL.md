---
name: matharchive-ux-audit
description: Audit the rendered MathArchive student and teacher experiences before a release or after a frontend change, using browser evidence, a weighted scorecard, and a prioritized UX backlog.
---

# Audit the MathArchive experience

Start with the [repository audit skill](../matharchive-audit/SKILL.md) for workflow, evidence, and data handling. Use the UX severity scale below. Inventory routes from [App.tsx](../../../../frontend/math-archive-web/src/App.tsx) and reuse the [trainer browser harness](../../../interactive-trainers.md#real-browser-checks) and frontend fixtures as applicable.

1. Run the local app with disposable data. Capture student use from home and direct QR entry, and teacher use from login through publishing, editing, assessment, reporting, and maintenance. Use 360, 390, 768, 1024, and 1440 CSS px across representative flows. Test populated, loading, empty, error, long Ukrainian text, formula, and validation states. Label browser responses supplied by fixtures and report unavailable backend interactions separately.
2. Save and inspect numbered screenshots. Record viewport, route, state, fixture or live local API, action count, scroll, feedback, and recovery. Check keyboard and focus, names, contrast, targets, overflow, assistive semantics, reduced motion, media scaling, and pending actions. Separate measurements from perceived speed, and spot checks from conformance.
3. Prioritize an independent fifth-grade student and a single teacher. Preserve Ukrainian wording, navy and gold branding, and educational character. For each finding give an ID, affected audience, behavior and impact, evidence and source, XS–XL effort, correction, regression risk, and acceptance criteria. Use P1 for a blocker, P2 for recurring friction, P3 for a moderate issue, and P4 for optional polish.
4. Score only verified areas from 0–10. Weight student usability 25%, admin usability 25%, mobile 20%, visual consistency 15%, accessibility 10%, and motion 5%. Report covered weight and withhold the full weighted score when a category is unverified. Include strengths, teacher feedback questions, and phases for quick wins, high-impact improvements, mobile and accessibility, consistency, and polish.

Keep an audit run to documentation and evidence. Check relative links and `git diff --check` before handoff.
