# Document persistence and retries

## Upload policy

Ordinary uploads permit repeated titles, filenames, and file content. Reviewed uploads send `expectedContentHash` to confirm that the server stored the reviewed bytes. PostgreSQL transaction-scoped locks serialize the check and insert against other reviewed uploads sharing the server hash or normalized filename. A collision only adds waiting. The existing duplicate check applies within overlapping grades, including general materials and multi-grade trainers. A legacy row without a hash and with the same size still blocks a reviewed upload pending reconciliation. An intentional ordinary upload or replacement retains its existing policy.

The optional multipart field `uploadId` accepts a non-empty UUID on create. Supply a new UUID for each intended document and reuse it on retry. The existing PostgreSQL document primary key allows only one committed document for that UUID. First success returns 201 with that UUID as the document ID. Reuse while the document exists returns 409, including if the retry body differs. After an ambiguous response, check the document with that ID or retry using the same ID. This key is scoped to the document lifetime. Deleting the document frees the ID. The admin forms keep the key for the lifetime of the draft. Clients that omit it retain existing behavior.

For updates, the multipart field `expectedUpdatedAt` is optional for legacy clients. Send the exact timestamp from the original read to protect edits across requests. The database write and delete compare the version that the request read, and competing writes return 409. The version advances at PostgreSQL's microsecond precision. Download counts use an atomic increment independently of the edit version.

## Storage and recovery

1. Validate and write a request-owned object under a random name using exclusive creation. Compute SHA-256 from the bytes written and close the file before beginning the database transaction.
2. Acquire a PostgreSQL transaction-scoped lock for that object name and verify that it opens. Insert or update metadata and commit. Reviewed creates also acquire hash and filename locks in a stable order before checking for existing rows.
3. After a definite rollback or cancellation before commit, attempt to delete the request's new object. If the commit outcome is uncertain, retain the object. Replacement and deletion remove old objects only after the logical write and only when no row references them.
4. Run the admin storage audit and confirmed orphan cleanup after an interruption or failed cleanup. Cleanup takes the same per-object lock and rechecks database references before deleting. If it deletes a staged object before the uploader acquires the lock, the upload fails and can be retried. The database receives no reference to the missing object.

PostgreSQL and file storage have separate durability guarantees. A crash, a commit acknowledgement lost in transit, or a failed cleanup can leave an orphan. Storage loss, external deletion, and disk rollback can leave missing files and require recovery from the owner's backup. Database coordination works across API hosts sharing the same PostgreSQL database. All hosts that serve documents must also see the same storage objects and use this protocol. The Render deployment remains single-instance with its mounted disk.

## Deployment and rollback

Deploy the backend before serving the updated frontend. During a deployment with overlapping backend versions, pause reviewed uploads and orphan cleanup until all writers use the new protocol. The release uses the existing primary key, hash index, and timestamp column. It requires no migration, data rewrite, or duplicate removal. Rollback is an application redeploy. Roll the frontend back with the backend so its retry protection matches server behavior.

These read-only diagnostics surface existing shared file references and reviewed-upload overlaps. Results may include intentional duplicates. No data changes are required to deploy.

```sql
SELECT lower(stored_file_name) AS object_name, count(*) AS references
FROM documents
GROUP BY lower(stored_file_name)
HAVING count(*) > 1;

WITH grade_scope AS (
    SELECT d.id, g.grade, d.content_hash, upper(d.original_file_name) AS file_name
    FROM documents AS d
    CROSS JOIN LATERAL (
        SELECT DISTINCT unnest(ARRAY[d.grade] || d.trainer_grades) AS grade
    ) AS g
), identities AS (
    SELECT id, grade, 'hash' AS kind, content_hash AS value
    FROM grade_scope WHERE content_hash IS NOT NULL
    UNION ALL
    SELECT id, grade, 'filename', file_name FROM grade_scope
)
SELECT grade, kind, value, count(*) AS documents
FROM identities
GROUP BY grade, kind, value
HAVING count(*) > 1;

SELECT file_size, count(*) AS rows_without_hash
FROM documents
WHERE content_hash IS NULL
GROUP BY file_size;
```

## Verification

The [HTTP integration tests](../backend/tests/MathArchive.Application.Tests/Integration/DocumentConcurrencyIntegrationTests.cs) use a real PostgreSQL database and coordinate the requests at persistence barriers. The 50-request barrier needs at least 50 free database connections for test requests.

```powershell
docker compose up -d postgres
dotnet test backend/MathArchive.sln --filter FullyQualifiedName~DocumentConcurrencyIntegrationTests
```
