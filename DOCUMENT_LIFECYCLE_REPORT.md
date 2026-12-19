# Document activation lifecycle

## Architecture and data

Documents are PostgreSQL records with files on the Render persistent disk. The API serves files through `IFileStorage`. The trainer host serves isolated HTML through a separate API route. The assistant ranks PostgreSQL chunks against stored embeddings. Its request and indexing history are persisted separately.

Migration `20261219120000_AddDocumentActivation` adds `is_active boolean NOT NULL DEFAULT true` and nullable `deactivated_at_utc`. Existing rows and new uploads start active. The migration leaves document IDs, metadata, file references, hashes, historical events, and existing indexes intact. Current grade, date, topic, type, and order indexes still support catalog queries. The admin status aggregate scans the small document table without adding a boolean index.

The single administrator can reverse activation through a dedicated operation. PostgreSQL updates only the activation state and deactivation timestamp. The timestamp clears on reactivation. Structured logs record the document ID and resulting state for committed transitions. The application has one configured administrator and no persisted administrator identity relationship. Permanent deletion continues through the existing database-first file lifecycle.

## API and visibility

| Endpoint | Behavior |
| --- | --- |
| `PATCH /api/admin/documents/{id}/activation` | Requires `AdminOnly` and a boolean `isActive` property, for example `{"isActive": false}` to hide a document. Returns 204 for a successful transition or an already-matching state, 400 for invalid input, or 404 for a missing document. |
| `GET /api/admin/documents` | Returns all documents by default. Optional `isActive=true` or `false` combines with the catalog filters and pagination. |
| `GET /api/admin/documents/{id}` and its `/preview` and `/download` routes | Return protected details and file content for active and hidden documents. The existing file naming and preview/download counter distinction still apply. |
| `GET /api/admin/documents/topics` and `/activation-counts` | Return administrative topics and archive-wide total, active, and hidden counts. Historical analytics keep their existing date filters. |
| `GET /api/documents`, `/topics`, `/{id}`, `/{id}/preview`, `/{id}/download`, and `/{id}/trainer` | Apply public document eligibility. Public URLs continue to behave as public URLs when opened by an administrator. |
| `GET /api/trainer-content/{id}` | Checks current eligibility again when the isolated trainer URL is opened. The trainer publication flag remains an additional requirement. |
| `GET /api/documents/sitemap` | Supplies the current public sitemap. Vercel rewrites `/sitemap.xml` to this endpoint. |

Public search filters before counting, ordering, and pagination. Catalog rows and totals use the same PostgreSQL snapshot. Recently added materials consume the public catalog. Public test details omit links to ineligible documents. The analytics intake rejects new actions for ineligible document IDs while admin reporting retains historical counts. Duplicate checks, file audits, local reconciliation, and archive exports retain access to hidden records.

## Administrative and public UI

The Ukrainian admin catalog adds a status filter, status labels, counts, separate reversible and permanent actions, and a hide confirmation. It preserves search, topic, type, class, date, sorting and pagination, and moves to the last valid page if a row leaves the current result set. Hidden materials can be viewed, edited, replaced, downloaded, restored, or permanently deleted. Local reconciliation labels hidden matches and links to protected details.

Existing public links and QR codes retain the same identifier. A public API 404 shows the Ukrainian unavailable view with a link to the catalog. The frontend URL still serves the SPA shell. PDF and image previews use authenticated file requests in the admin area. The admin trainer preview displays a sandboxed static rendering. Interactive execution remains on the existing isolated public host for active, published trainers.

## RAG and caches

The vector query joins documents and applies activation and trainer publication before ordering and Top-K. The assistant then validates retrieved IDs before using their chunks, checks source eligibility during generation and verification, and checks again before returning the result. If a source becomes unavailable, the request returns a Ukrainian 409 response with no generated answer or citations. It uses no paid retry. There is no server-side retrieval cache or response cache to invalidate. Historical conversations, execution logs, and usage records are retained.

Changing activation does not delete embeddings or interrupt pending indexing. Hidden files and edits can finish the existing extraction and embedding pipeline within its current budgets. On restoration, a current index can serve eligible documents using its stored chunks. A missing state, missing chunks, or an outdated fingerprint schedules the existing worker. The indexer uses a per-document PostgreSQL advisory transaction lock on a separate connection so simultaneous workers do not perform the same job. The lock avoids holding document row locks during provider calls and is released when the job connection closes.

Document, trainer, assistant, and sitemap responses use `no-store`. The site builds stable SEO pages without embedding material metadata. The SPA sets material metadata after a successful current detail read and uses `noindex` on unavailable pages. React Query invalidates document lists, counts, details, trainer launch data, and topics after a successful activation response. Admin and public reads use separate cache entries.

## Concurrency, security, and limitations

- The activation update is conditional on the stored state, leaves the metadata concurrency token untouched, and joins the same row-lock ordering as edits, indexing commits, and deletion. The same transaction queues any index repair. Requests propagate cancellation. A cancelled request can be retried because a commit may have succeeded just before the response was lost.
- The API checks file visibility before opening storage and again before returning a public stream. PostgreSQL controls subsequent requests across instances. Already delivered bytes, browser blobs, an in-flight response past its final eligibility check, and historical text already shown on a device cannot be recalled. Open browser tabs refresh client state on navigation or ordinary query refetch.
- Existing storage has no public filesystem mount or signed file URLs. Legacy static SEO artifacts on retired deployments and independent browser or search-engine copies may outlive a deployment.
- The deployed disk architecture still requires one file-serving backend instance. Database consistency and indexing claims work across instances that share PostgreSQL. A multi-instance file-serving deployment additionally needs shared file storage.
- The checked-in duplicate policy remains scoped to reviewed uploads. Hidden originals remain visible to that check and to reconciliation. Existing ordinary upload semantics and hash indexes are retained.
- Admin trainer previews are static while the material is hidden or unpublished. The live trainer runtime remains isolated from the administrative application origin.

## Deployment and rollback

1. Apply the migration using the existing EF startup or deploy procedure. Verify that the catalog, both file routes, and assistant queries work with existing active rows.
2. Roll out the updated API to all instances before accepting activation writes. Deploy the new frontend, which replaces static material snapshots and rewrites the sitemap. Check the deployed sitemap and retire any publicly accessible prior frontend deployments that contain material snapshots.
3. In staging, hide a known material and check the original URL, QR navigation, direct preview/download, sitemap, assistant retrieval, and protected admin access. Restore it and verify the same ID and files.
4. Prefer rolling forward if hidden rows exist. Older backend code ignores visibility and would expose hidden documents even if the columns remain. If rollback is necessary, take public material and assistant access offline first and export the hidden IDs and their timestamps if they must be recovered. A migration downgrade to `20261209130000_AddNoraBehaviorSettings` drops activation state and preserves the underlying archives and histories. Reapplying the migration defaults every row to active.

## Verification

Local verification uses a disposable PostgreSQL 16 container and the repository's fake assistant providers.

- The .NET Release build and all 396 backend tests passed. PostgreSQL coverage included migration, denied access, file and hash preservation, idempotence, concurrent edits and deletion, cancellation, Top-K filtering, trainer URL revocation, indexing contention, and restoration with current or outdated embeddings.
- `npm test -- --maxWorkers=4 --reporter=dot` passed all 412 tests in 53 files.
- `npm run test:seo-generator` passed. The production frontend build passed with Vite's bundle size warning.
- The trainer preview UI was exercised through the authenticated API and frontend component tests. Live Vercel rewrites, a physical mobile device, and production rollout remain unverified.

## Modified files

### Backend

- [backend/src/MathArchive.Api/Controllers/AdminDocumentsController.cs](backend/src/MathArchive.Api/Controllers/AdminDocumentsController.cs)
- [backend/src/MathArchive.Api/Controllers/AssistantController.cs](backend/src/MathArchive.Api/Controllers/AssistantController.cs)
- [backend/src/MathArchive.Api/Controllers/DocumentsController.cs](backend/src/MathArchive.Api/Controllers/DocumentsController.cs)
- [backend/src/MathArchive.Api/Controllers/TrainerContentController.cs](backend/src/MathArchive.Api/Controllers/TrainerContentController.cs)
- [backend/src/MathArchive.Api/Program.cs](backend/src/MathArchive.Api/Program.cs)
- [backend/src/MathArchive.Application/Assistant/AssistantAgents.cs](backend/src/MathArchive.Application/Assistant/AssistantAgents.cs)
- [backend/src/MathArchive.Application/Assistant/AssistantContracts.cs](backend/src/MathArchive.Application/Assistant/AssistantContracts.cs)
- [backend/src/MathArchive.Application/Assistant/AssistantOrchestrator.cs](backend/src/MathArchive.Application/Assistant/AssistantOrchestrator.cs)
- [backend/src/MathArchive.Application/Documents/DocumentActivationCounts.cs](backend/src/MathArchive.Application/Documents/DocumentActivationCounts.cs)
- [backend/src/MathArchive.Application/Documents/DocumentDto.cs](backend/src/MathArchive.Application/Documents/DocumentDto.cs)
- [backend/src/MathArchive.Application/Documents/DocumentMapper.cs](backend/src/MathArchive.Application/Documents/DocumentMapper.cs)
- [backend/src/MathArchive.Application/Documents/DocumentQueryParameters.cs](backend/src/MathArchive.Application/Documents/DocumentQueryParameters.cs)
- [backend/src/MathArchive.Application/Documents/DocumentService.cs](backend/src/MathArchive.Application/Documents/DocumentService.cs)
- [backend/src/MathArchive.Application/Documents/IDocumentRepository.cs](backend/src/MathArchive.Application/Documents/IDocumentRepository.cs)
- [backend/src/MathArchive.Application/Documents/LocalReconciliationService.cs](backend/src/MathArchive.Application/Documents/LocalReconciliationService.cs)
- [backend/src/MathArchive.Application/Testing/TestingContracts.cs](backend/src/MathArchive.Application/Testing/TestingContracts.cs)
- [backend/src/MathArchive.Application/Testing/TestingService.cs](backend/src/MathArchive.Application/Testing/TestingService.cs)
- [backend/src/MathArchive.Domain/Documents/Document.cs](backend/src/MathArchive.Domain/Documents/Document.cs)
- [backend/src/MathArchive.Infrastructure/Assistant/AssistantStore.cs](backend/src/MathArchive.Infrastructure/Assistant/AssistantStore.cs)
- [backend/src/MathArchive.Infrastructure/Assistant/RagIndexer.cs](backend/src/MathArchive.Infrastructure/Assistant/RagIndexer.cs)
- [backend/src/MathArchive.Infrastructure/Migrations/20261219120000_AddDocumentActivation.cs](backend/src/MathArchive.Infrastructure/Migrations/20261219120000_AddDocumentActivation.cs)
- [backend/src/MathArchive.Infrastructure/Migrations/MathArchiveDbContextModelSnapshot.cs](backend/src/MathArchive.Infrastructure/Migrations/MathArchiveDbContextModelSnapshot.cs)
- [backend/src/MathArchive.Infrastructure/Persistence/AnalyticsRepository.cs](backend/src/MathArchive.Infrastructure/Persistence/AnalyticsRepository.cs)
- [backend/src/MathArchive.Infrastructure/Persistence/DocumentConfiguration.cs](backend/src/MathArchive.Infrastructure/Persistence/DocumentConfiguration.cs)
- [backend/src/MathArchive.Infrastructure/Persistence/DocumentRepository.cs](backend/src/MathArchive.Infrastructure/Persistence/DocumentRepository.cs)
- [backend/src/MathArchive.Infrastructure/Testing/TestingRepository.cs](backend/src/MathArchive.Infrastructure/Testing/TestingRepository.cs)

### Backend tests

- [backend/tests/MathArchive.Application.Tests/AssistantTests.cs](backend/tests/MathArchive.Application.Tests/AssistantTests.cs)
- [backend/tests/MathArchive.Application.Tests/DocumentServiceTests.cs](backend/tests/MathArchive.Application.Tests/DocumentServiceTests.cs)
- [backend/tests/MathArchive.Application.Tests/Integration/AssistantIntegrationTests.cs](backend/tests/MathArchive.Application.Tests/Integration/AssistantIntegrationTests.cs)
- [backend/tests/MathArchive.Application.Tests/Integration/DocumentApiIntegrationTests.cs](backend/tests/MathArchive.Application.Tests/Integration/DocumentApiIntegrationTests.cs)
- [backend/tests/MathArchive.Application.Tests/Integration/RagExtractionTests.cs](backend/tests/MathArchive.Application.Tests/Integration/RagExtractionTests.cs)
- [backend/tests/MathArchive.Application.Tests/Integration/TrainerApiIntegrationTests.cs](backend/tests/MathArchive.Application.Tests/Integration/TrainerApiIntegrationTests.cs)
- [backend/tests/MathArchive.Application.Tests/StorageAuditServiceTests.cs](backend/tests/MathArchive.Application.Tests/StorageAuditServiceTests.cs)
- [backend/tests/MathArchive.Application.Tests/TestingServiceTests.cs](backend/tests/MathArchive.Application.Tests/TestingServiceTests.cs)

### Frontend and hosting

- `frontend/math-archive-web/public/sitemap.xml` (removed)
- [frontend/math-archive-web/scripts/generate-seo-pages.mjs](frontend/math-archive-web/scripts/generate-seo-pages.mjs)
- `frontend/math-archive-web/scripts/seo-api.mjs` (removed)
- [frontend/math-archive-web/scripts/seo-api.node-tests.mjs](frontend/math-archive-web/scripts/seo-api.node-tests.mjs)
- [frontend/math-archive-web/src/api/documentsApi.ts](frontend/math-archive-web/src/api/documentsApi.ts)
- [frontend/math-archive-web/src/api/queryKeys.ts](frontend/math-archive-web/src/api/queryKeys.ts)
- [frontend/math-archive-web/src/App.tsx](frontend/math-archive-web/src/App.tsx)
- [frontend/math-archive-web/src/components/assistant/AssistantSession.tsx](frontend/math-archive-web/src/components/assistant/AssistantSession.tsx)
- [frontend/math-archive-web/src/components/FiltersBar.tsx](frontend/math-archive-web/src/components/FiltersBar.tsx)
- [frontend/math-archive-web/src/hooks/useDocuments.ts](frontend/math-archive-web/src/hooks/useDocuments.ts)
- [frontend/math-archive-web/src/pages/admin/AdminDocumentsPage.test.tsx](frontend/math-archive-web/src/pages/admin/AdminDocumentsPage.test.tsx)
- [frontend/math-archive-web/src/pages/admin/AdminDocumentsPage.tsx](frontend/math-archive-web/src/pages/admin/AdminDocumentsPage.tsx)
- [frontend/math-archive-web/src/pages/admin/AssistantAdminPage.test.tsx](frontend/math-archive-web/src/pages/admin/AssistantAdminPage.test.tsx)
- [frontend/math-archive-web/src/pages/admin/AssistantAdminPage.tsx](frontend/math-archive-web/src/pages/admin/AssistantAdminPage.tsx)
- [frontend/math-archive-web/src/pages/admin/DocumentFormPage.test.tsx](frontend/math-archive-web/src/pages/admin/DocumentFormPage.test.tsx)
- [frontend/math-archive-web/src/pages/admin/DocumentFormPage.tsx](frontend/math-archive-web/src/pages/admin/DocumentFormPage.tsx)
- [frontend/math-archive-web/src/pages/admin/localReconciliation.ts](frontend/math-archive-web/src/pages/admin/localReconciliation.ts)
- [frontend/math-archive-web/src/pages/admin/LocalReconciliationPage.tsx](frontend/math-archive-web/src/pages/admin/LocalReconciliationPage.tsx)
- [frontend/math-archive-web/src/pages/admin/ReconciliationResults.tsx](frontend/math-archive-web/src/pages/admin/ReconciliationResults.tsx)
- [frontend/math-archive-web/src/pages/DocumentDetailsPage.test.tsx](frontend/math-archive-web/src/pages/DocumentDetailsPage.test.tsx)
- [frontend/math-archive-web/src/pages/DocumentDetailsPage.tsx](frontend/math-archive-web/src/pages/DocumentDetailsPage.tsx)
- [frontend/math-archive-web/src/types/documents.ts](frontend/math-archive-web/src/types/documents.ts)
- [frontend/math-archive-web/vercel.json](frontend/math-archive-web/vercel.json)

### Documentation

- [docs/interactive-trainers.md](docs/interactive-trainers.md)
- [DOCUMENT_LIFECYCLE_REPORT.md](DOCUMENT_LIFECYCLE_REPORT.md)
- [README.md](README.md)

