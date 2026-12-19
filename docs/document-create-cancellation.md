# Document creation cancellation baseline

Audited the working tree on 2026-12-15, including the existing upload UUID, reconciliation and transaction changes. Scope is POST /api/admin/documents. The external 1/10/20 ms runs found no rows and the two 50 ms runs returned 201. Those observations alone establish neither server cancellation nor disk state.

## Current sequence

```mermaid
sequenceDiagram
    participant C as Client
    participant M as ASP.NET Core / MVC
    participant S as AdminDocumentsController / DocumentService
    participant F as LocalFileStorage
    participant R as DocumentRepository / PostgreSQL
    C->>M: Admin JWT + multipart
    M->>M: Auth, request limit, form buffering and model validation
    M->>S: Create(form, RequestAborted)
    S->>S: Require file, open stream, validate UUID, metadata, file and optional trainer
    S->>F: SaveAsync
    F->>F: CreateNew, read/write chunks, SHA-256, token check, finalize, dispose
    alt Save fails
        F->>F: Attempt delete only owned target
        F-->>S: Rethrow
    else Saved
        F-->>S: Random stored name, size, digest
        S->>S: Construct document and set trainer fields
        S->>R: Begin READ COMMITTED, advisory lock by stored name
        S->>F: Reopen to verify presence, dispose
        opt ExpectedContentHash supplied
            S->>S: Match digest
            S->>R: Lock hash and uppercase original name, query candidates
            S->>S: Reject conflicts
        end
        S->>R: Add, find/stage Pending RAG state, SaveChangesAsync
        R->>R: Explicit cancellation check
        alt Failure before commit starts
            R->>R: Dispose uncommitted transaction
            S->>F: Best effort delete with None, rethrow
        else Commit attempted
            R->>R: CommitAsync(None), dispose
            alt Commit or disposal throws
                R-->>S: DocumentCommitUnknownException, retain file
            else Success
                S-->>M: Map DTO, CreatedAtAction
                M-->>C: 201 + Location + JSON if delivered
            end
        end
    end
```

## Token audit

RA means the MVC CancellationToken bound to HttpContext.RequestAborted. Every RA entry below forwards that token unchanged unless specified. Cooperative APIs may finish despite a signal. Framework internals are distinguished from calls visible in this repository.

|Component|Method and operation|Token source|Support and explicit checks|Risk|Future work|
|---|---|---|---|---|---|
|MVC|[FromForm] DocumentFormRequest, multipart buffering, UUID binding, 64-hex ExpectedContentHash validation|Framework-managed before action|No application token argument to binding. Transport reads can fail on disconnect. Exact internal token use unmeasured|Temporary buffers or early 400/size rejection before action|Trace real Kestrel body abort separately|
|AdminDocumentsController|Create, OpenReadStream, CreateAsync|RA forwarded to service|Open and using disposal synchronous, no explicit check|Missing file returns validation problem. Already buffered input can outlive client|Keep separate binding and action timings|
|DocumentService|CreateAsync, ValidateAndThrowAsync twice|RA to FluentValidation|Async API supports cancellation. Empty UUID check and metadata, length, extension and MIME rules are synchronous|Rules may finish after signal. JPEG contents are not decoded|Measure before adding checks|
|TrainerHtml|ValidateAsync for InteractiveTrainer only|RA to ReadAsync and MemoryStream.WriteAsync|Cooperative I/O, synchronous decoding and HTML checks. Catch disposes and rethrows|CPU work may finish|Test trainer separately|
|LocalFileStorage|SaveAsync directory and exclusive CreateNew|No token for synchronous setup|No check before creating target|Even pre-cancelled calls can touch disk|Evaluate an early check|
|LocalFileStorage|Stream.ReadAsync and FileStream.WriteAsync, up to 81920 bytes per call|RA to both|Cooperative, explicit ThrowIfCancellationRequested after EOF|Buffered work may finish, partial target possible|Exercise mid-copy with larger input|
|LocalFileStorage|IncrementalHash.AppendData after each write, GetHashAndReset, target.DisposeAsync|No hash or disposal token|Synchronous SHA-256, final check precedes digest. Async disposal can flush|Completion can race abort|Keep hashing in one pass|
|LocalFileStorage|SaveAsync catch, File.Delete|No token|Synchronous only after ownership, cleanup failure logged, original rethrown|Partial orphan if cleanup fails|Inspect disk after faults|
|DocumentService|Document constructor and setters before PersistNewFileAsync|None accepted|Synchronous, no check|Unexpected throw here falls outside compensation|Review only if reproducible|
|DocumentRepository|WithStoredFileLockAsync, BeginTransactionAsync and ExecuteSqlInterpolatedAsync for lock 12001|RA to both|EF/Npgsql cooperative, operation delegate captures RA|Abort during lock wait can unwind|Test contention separately|
|DocumentService / LocalFileStorage|TryOpenReadAsync, await using|RA explicit check, synchronous open via Task.FromResult, no disposal token|Missing file raises IOException before insert|Presence alone cannot prove integrity|Compare digest offline when needed|
|DocumentRepository|LockReviewedUploadAsync SQL lock 12002, GetReconciliationScopeAsync ToListAsync|RA forwarded to both|EF cooperative. Digest comparison and candidate Any synchronous|Only reviewed uploads check hash, same name ignoring case or unknown hash of same size in returned scope|Retain separate reviewed test|
|DocumentRepository|Add, DetectChanges, RAG FindAsync, stage Pending, DbContext.SaveChangesAsync|RA to FindAsync and save|Tracked operations synchronous, database calls cooperative|Save success still reversible. Added document PK collision becomes MaterialChangedException (409), other unique writes wrapped|Verify by UUID before retries|
|DocumentRepository|WithStoredFileLockAsync commit and transaction DisposeAsync|Explicit RA.ThrowIfCancellationRequested then CommitAsync(CancellationToken.None), disposal has no token|No request cancellation during commit. Uncommitted disposal rolls back|Signal after check may precede durable commit. Any exception once commitStarted becomes commit-unknown, including cancellation or disposal failure|Preserve ambiguous file until verified|
|DocumentService|PersistNewFileAsync catch and LocalFileStorage.DeleteAsync|CancellationToken.None|Delete checks independent token then synchronously checks/deletes. Secondary failures logged. Original rethrown|Orphan possible, unknown commit skips cleanup intentionally|Audit before manual intervention|
|MVC / GlobalExceptionHandler|DTO, CreatedAtAction, result execution, TryHandleAsync|Construction synchronous, response writing framework-managed. ProblemDetailsService.WriteAsync has no explicit token here|Disconnected writes may fail or be suppressed by framework. Handler maps OCE to 499 if reached, validation to 400, conflicts to 409, unexpected errors to 500|No assurance client received status|Record client outcome separately|

No remote object store or independent hash query participates. The hosted indexer runs separately after visibility. There is no business catch that converts a primary pre-commit OperationCanceledException (OCE) into success. Secondary cleanup exceptions can be swallowed with warnings and commit-time errors can mask the original type. A disposal failure can also replace an earlier error. The middleware records escaping exceptions and rethrows. It cannot see exceptions already handled internally.

## Start the local RaceLab server on Windows

From the repository root with Docker Desktop running Linux containers, PowerShell 5.1 or newer, a compatible .NET SDK and the ASP.NET Core 9 runtime, run

```powershell
.\scripts\start-racelab-diagnostics.ps1
.\scripts\copy-racelab-token.ps1
```

Paste the local admin JWT into the RaceLab Bearer token field, then clear the clipboard. If using a raw Authorization header, prefix the value with Bearer and a space. The helper sends the generated local credentials to POST /api/auth/login and copies only the token. Keep clipboard history and sync in mind. Refresh after expiry or restart. Use http://127.0.0.1:5299/health and http://127.0.0.1:5299/swagger/index.html to check the server. The API root has no landing page.

```powershell
Get-Content "$env:LOCALAPPDATA\MathArchive\RaceLab-5299\api.log" -Tail 40 -Wait
# Once requests finish, stop following logs with Ctrl+C, then run
.\scripts\stop-racelab-diagnostics.ps1
```

No manual database initialization is needed. The script bypasses the ordinary 5293/7292 launch profiles, builds into bin\RaceLab, creates a dedicated non-auto-removing postgres:16 container on first use and reuses it by ID. The container matharchive-racelab-pg-55440 exposes matharchive_racelab on 127.0.0.1:55440, separate from Compose 5433 and local-scale 55433. Startup uses Database:ApplyMigrationsOnStartup and the existing Development seeder. OpenAI credentials are disabled for this process. The scripts never need the ordinary administrator password.

%LOCALAPPDATA%\MathArchive\RaceLab-5299 holds documents\, api.log, error.log, timestamped previous logs, process and container identity, and DPAPI-protected XML credentials. Keep this folder private. Use the same Windows account and Docker context on each run. Start checks the recorded process and refuses an occupied port. Stop checks PID, start time and command line and stops only the managed API and its recorded persistent container. It retains data. Wait for RequestFinished before stopping. Do not remove the container or local state to restart.

## Direct Kestrel verification on 2026-12-15

The script-managed instance passed /health after a stop and restart. PostgreSQL showed 19 applied migrations through 20261209130000_AddNoraBehaviorSettings. Admin login succeeded. The ordinary 5293 process remained healthy. Tests used .NET HttpClient over real loopback HTTP, the same 631-byte JPEG as the integration suite, fresh UUIDs, Geometry and Formula. Both cancellation timers were set to 500 ms. Times below are elapsed server milliseconds for each trace, rounded to one decimal. These are independent of the earlier TestServer runs.

|Checkpoint and trace|Client|Ordered log events|Independent GET and file before manual cleanup|
|---|---|---|---|
|BeforeResponse, 0HNQQNDO946NP:00000001|201 in 2414 ms|CommitCompleted 366.5 → PauseStarted 366.9 → PauseFinished 2375.7 → RequestFinished 2399.8|200, one matching JPEG|
|AfterFileStorage, 0HNQQNDO946NV:00000001|Cancelled at 531 ms|PauseStarted 2.9 → RequestAborted 512.6 → PauseFinished 2011.4 → CleanupCompleted 2014.1 → OperationCanceledException 2014.6 → RequestFinished 2014.7|404, generated file absent|
|AfterTransactionCommit, 0HNQQNDO946O4:00000001|Cancelled at 518 ms|CommitCompleted 14.9 → PauseStarted 15.0 → RequestAborted 516.3 → PauseFinished 2025.9 → RequestFinished 2028.1|200, one matching JPEG, no compensation|

Verification waited for RequestFinished and used fresh GETs, the admin storage audit and the exact logged disk key. Both persisted files matched the input SHA-256. Both verified UUID/title pairs were deleted via the admin endpoint (204). Follow-up GETs returned 404 and the files were absent. No bulk cleanup ran.

**Historical seed issue.** Both audits in the original experiment reported five mismatches. The old seeder recorded 256 bytes per PDF regardless of the UTF-8 content. The imported RaceLab scenarios themselves were not executed.

### Current seed baseline

Fresh Development databases now use the length and SHA-256 of each stored seed PDF. For an existing RaceLab database, stop and start the managed instance once using the scripts above. The launcher sets DevelopmentSeed__ReconcileMetadata=true. The seeder runs only in Development. Ordinary launches leave existing rows alone by default.

Reconciliation requires a unique known stored name, matching original seed metadata, the legacy size, exact generated bytes (LF or CRLF) and either a missing or matching hash. It preserves IDs, timestamps and file contents. Missing, ambiguous or changed files require investigation. Do not run orphan cleanup to repair metadata.

The verified 5299 baseline after restart was five references, five files, 1895 bytes, zero reclaimable bytes, empty missingFiles, orphanedFiles and sizeMismatches, and isHealthy=true. Byte totals can differ by checkout line endings. Refresh the admin token after restarting.

## Checkpoints and RaceLab

The managed server sets CreateDiagnostics__Enabled=true and CreateDiagnostics__PauseMs=2000. Use the exact loopback URL above. Take an audit snapshot before each run. These diagnostics require Development, an authorized admin create request and a selected checkpoint. Production and requests without the header ignore the diagnostic mechanism. Unsupported names and durations outside 1–5000 ms return 400 on enabled diagnostic requests.

In the existing scenario use one request per run, no retries and a fresh nonempty UUID per row. Keep the working admin Bearer authorization, or obtain token via POST /api/auth/login with local username and password JSON. Set the request target to **POST http://127.0.0.1:5299/api/admin/documents**. Use multipart fields UploadId = UUID, Title = race-UUID, Topic = Geometry, DocumentType = Formula and File = the same valid JPEG with MIME image/jpeg. Let the client generate the multipart boundary. Omit Grade and ExpectedContentHash for this ordinary creation matrix. For reviewed runs supply the exact SHA-256 hex of the input and isolate each run from earlier matching content.

Set **X-Create-Checkpoint** to exactly one value below. Set cancellation to 500 ms from send and pause to 2000 ms. For the control disable cancellation with BeforeResponse. Use an independent verification client with a fresh timeout. These are HTTP scenario settings, independent of RaceLab version.

|Header value|Where the pause runs|State while paused|
|---|---|---|
|BeforeFileStorage|After all validation, before SaveAsync|No application file yet|
|AfterFileStorage|After SaveAsync returns, before constructing Document|Closed file, no transaction|
|BeforeDatabasePersistence|After lock, reopen and optional review, before Add|File and open transaction|
|AfterDatabasePersistence|Immediately after repository SaveChangesAsync returns|Uncommitted rows and file|
|BeforeTransactionCommit|After persistence callback returns, before existing RA check|Same reversible rows, locks held|
|AfterTransactionCommit|Immediately after CommitAsync returns before transaction disposal|Durable row and file|
|BeforeResponse|After DTO mapping before CreatedAtAction|Durable row and file|

Pauses use bounded Task.Delay independent of RA. They can extend lock duration. No pause is inserted between the final check and commit. RequestReceived means authorized middleware entry before binding. RequestFinished means downstream pipeline exit, possibly exceptional, before outer error handling. Correlate ControllerEntered UUID with TraceId, UTC, elapsed milliseconds, aborted flag and checkpoint. Only count a cancellation during PauseStarted → RequestAborted → PauseFinished on the same trace. If absent, warm up or adjust the client delay and repeat with a fresh UUID. Client Cancel time, transport disconnect and server callback time are different observations. RA alone cannot identify disconnect cause. Look for OCE, cleanup, commit or continued response construction separately.

### Independent verification and cleanup

At 3, 5, 10 and 30 seconds after cancellation or control completion issue both GETs below against the same host. If the request is still active, continue until RequestFinished and two stable samples. Keep a separate timestamp for each sample. Record errors as unknown and do not interpret failed verification as zero.

* GET /api/documents/{UploadId} with admin authorization. Match the UUID and unique title on 200. A 404 means no visible matching row at that instant for this published Formula. UploadId becomes the document primary key. Without it the server generates an ID, so use DocumentPrepared if available.
* GET /api/admin/storage/audit with admin authorization. This existing read-only report compares repository references to an independent top-level directory enumeration. Compare storedFileCount, storedBytes and referencedFileCount with the initial sample. Check orphanedFiles by storedFileName and fileSize, missingFiles by documentId and sizeMismatches by expectedFileSize and actualFileSize. The two reads are not atomic. A file awaiting commit can appear orphaned temporarily.

HashStarted records the random GUID plus normalized extension only **after** exclusive creation. StorageCompleted repeats it with byte count after disposal. Match that exact name via the trace, never by the original client filename, extension, timestamp or size alone. The path is FileStorage:RootPath plus that generated name. A committed document stores StoredFileName, FileSize and uppercase SHA-256 ContentHash. The UUID does not encode the storage key. The audit does not enumerate healthy names or calculate hashes. On the isolated host only, for a JPEG, inspect the verified logged key directly if necessary

```powershell
$key = Read-Host 'HashStarted stored name for this trace'
if ($key -cnotmatch '\A[0-9a-f]{32}\.jpg\z') { throw 'Unexpected generated key' }
$item = Get-Item -LiteralPath (Join-Path $env:FileStorage__RootPath $key) -ErrorAction Stop
$item.Length
Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256
```

Compare with the original JPEG byte length and digest. A short or mismatching file is suspect. A locked file may still be in progress. Without a trace-to-key match ownership is unknown. The existing admin audit covers the entire configured root, so use only an isolated host and keep its output private. No new file browsing or cleanup endpoint was added.

After final samples, only for a matching test UUID, title and trace, DELETE /api/admin/documents/{UploadId} with admin authorization and verify 204, then repeat both GETs. Never invoke bulk orphan cleanup. Preserve unexplained files and evidence for manual review. Disable diagnostics and restart after testing.

## Measured baseline

2026-12-15 UTC, ASP.NET Core TestServer + disposable PostgreSQL 16 + temporary local disk. A fresh UUID per run, identical 631-byte JPEG, general Formula, no review hash. The client called Cancel immediately after the captured PauseStarted event during a 500 ms pause. Times below share the 12:21 UTC minute and show seconds with fractions. Cancel is sampled immediately before the call. RA is the callback timestamp. All cancelled requests raised client OCE with no HTTP response. All reached the selected pause and finished it with aborted=true. Counts were checked after pipeline exit via a fresh EF scope, admin audit and directory inspection. The longer RaceLab polling schedule was not run.

|Checkpoint reached|Cancel|RA|Completed before signal|Observed after signal|Rows/files|Final state|
|---|---:|---:|---|---|---|---|
|BeforeFileStorage|14.7531994|14.7532343|Validation|Storage entered, owned target removed, OCE|0/0|Clean|
|AfterFileStorage|18.8590985|18.8591154|File closed|Document prepared, compensation completed, OCE|0/0|Clean|
|BeforeDatabasePersistence|13.9047225|13.9053865|Lock and reopen|Persistence entered, compensation completed, OCE|0/0|Clean|
|AfterDatabasePersistence|16.3985919|16.3986164|SaveChanges returned|Pre-commit check, rollback path, compensation completed, OCE|0/0|Clean|
|BeforeTransactionCommit|15.5542662|15.5542848|Persistence callback|Pre-commit check, rollback path, compensation completed, OCE|0/0|Clean|
|AfterTransactionCommit|18.0447459|18.0447687|Commit at 18.0447070|Response construction, no cleanup|1/1|Consistent, unconfirmed|
|BeforeResponse|17.1905619|17.1906092|Commit at 17.1904952 and DTO|Response construction, no cleanup|1/1|Consistent, unconfirmed|
|BeforeResponse control|—|—|All stages through response|No cancellation or cleanup, HTTP 201|1/1|Consistent, confirmed|

Reproduce with local PostgreSQL configured via MATHARCHIVE_TEST_CONNECTION_STRING for an account able to create disposable databases. Run from the repository root

```powershell
dotnet test backend/MathArchive.sln --filter FullyQualifiedName~CreateDiagnosticsTests --logger "console;verbosity=detailed"
```

The fixture removes development seed data in the disposable environment. Full backend run passed 383 tests including 15 diagnostic cases. A separate build output (-p:OutputPath=bin/Probe/) avoided locked Debug assemblies.

### Interpretation and next phase

**Confirmed.** A cancelled client can lose confirmation of a successful commit. The server can continue work after observing RA, including opening a target before existing cancellation handling cleans it up. SaveChanges completion alone did not make rows durable. All observed end states had consistent references and sizes. These runs establish application behavior under TestServer cancellation. They do not establish network disconnect timing, behavior through a proxy, or delayed persistence after an actual RaceLab disconnect.

**Possible, unobserved in this matrix.** A delayed signal, or one arriving after the final check, can allow a later commit. A crash or failed deletion can strand a partial or complete file. Unknown commit intentionally retains the file even if the transaction ultimately rolled back. No normal cancellation branch was found that deletes a known committed file. External loss or deletion outside the locking protocol could still leave a missing reference. A new or omitted UUID on ordinary retry can create another document. Reusing a committed UUID conflicts on the primary key while the row exists. This does not replay the original response.

**Next steps.** Reproduce over direct Kestrel with synchronized clocks, then compare proxy behavior. Test mid-upload and lock waits separately. Prioritize verifying by stable UUID before retries and evaluate an early cancellation check only if unnecessary disk work matters. Keep commit independent of disconnect and protect files on unknown outcomes. No change to business tokens, rollback, retry or duplicate policy in this phase.
