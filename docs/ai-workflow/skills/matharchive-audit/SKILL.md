---
name: matharchive-audit
description: Audit MathArchive code, tests, and checked-in operations for practical regressions and verification gaps. Use for a repository-wide audit or a focused review of a MathArchive subsystem.
---

# Audit MathArchive

Read [AGENTS.md](../../../../AGENTS.md), the [AI workflow](../../README.md), the [AI rules](../../ai-rules.md), and the [review checklist](../../checklists/ai-code-review.md). Record the checkout revision and worktree status. For a full audit, inventory the current repository because the route and feature lists in older documentation may lag the source.

Follow user actions through their frontend entry points, API policies and contracts, persistence, and existing tests. Start with public material access and protection of referenced files. For a repository-wide audit also cover student authentication and grading, interactive trainer isolation, analytics, AI quotas and indexing, the local processor, and checked-in CI, deployment, and backup configuration.

Use existing tests and builds with local or synthetic inputs. Confirm that integration tests point to a disposable database before running them. Record blocked checks with the exact dependency or error. Distinguish verified behavior, source-level findings, and hosting assumptions. Cite file and line evidence for each finding and explain the practical outcome and smallest correction. Apply the severity definitions in AGENTS.md to the single-admin site.

Report findings by severity, followed by coverage, validation results, and remaining verification. Keep product fixes outside an audit-only request. Never use production student data, credentials, or backups for verification.
