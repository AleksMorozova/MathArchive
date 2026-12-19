# Local API replicas

The `local-scale` Compose profile runs three API processes, one PostgreSQL database, and an Nginx reverse proxy on a dedicated Compose network. It uses the `matharchive-local-scale` project, separate named volumes, synthetic credentials, and loopback-only host ports. The `LocalReplicas` ASP.NET Core environment loads the profile's settings independently of the ordinary Development profile.

## Start and stop

From the repository root, with Docker Compose v2 and Node.js 22 or later installed:

```powershell
docker compose -f compose.local-scale.yml --profile local-scale up --build -d --wait
docker compose -f compose.local-scale.yml --profile local-scale ps -a
node local-scale/verify.mjs
docker compose -f compose.local-scale.yml --profile local-scale down
```

The PostgreSQL and document volumes persist between runs. To reset this disposable profile, append `--volumes` to its `down` command. This removes its synthetic accounts, documents, and cookie keys. The smoke test deletes its uploaded document and leaves a synthetic student account in the local database.

| Service | Host address |
| --- | --- |
| Nginx, for the frontend and load-balanced API requests | `http://127.0.0.1:8180` |
| `api-1`, `api-2`, `api-3`, for direct requests and health checks | `http://127.0.0.1:8181`, `:8182`, `:8183` |
| PostgreSQL | `127.0.0.1:55433` |

Set `VITE_API_BASE_URL=http://localhost:8180` before starting the frontend. For interactive trainer previews, the profile configures `http://trainers.localhost:8180` as the separate trainer content origin. Use a browser that resolves `trainers.localhost` to loopback, or add a local hosts entry for that name.

Each replica returns its Compose service name in `X-Instance-Id`. Its `/health` endpoint checks PostgreSQL and a read/write probe on the document volume. Compose waits for PostgreSQL, runs migrations and initializes the student-cookie key ring in the one-shot `migrate` service, then starts the replicas. Nginx starts after all replicas pass their individual health checks. It uses round-robin routing and passive upstream failure handling. Compose health status is independent of Nginx's runtime routing decisions.

After changing migrations, run `down` before `up --build` so the migration step finishes before the new replicas start serving requests.

## Authentication and integration tests

The synthetic admin login is `local-admin` with password `matharchive-local-only`. All replicas use the same local JWT issuer, audience, and signing key. Student PIN sessions use the shared PostgreSQL account state and the shared Data Protection key ring under the document volume.

To run the existing PostgreSQL integration suite against the local instance, use the profile's synthetic database role. The fixture creates and drops its own separate databases.

```powershell
$env:MATHARCHIVE_TEST_CONNECTION_STRING = 'Host=127.0.0.1;Port=55433;Database=postgres;Username=matharchive_local;Password=local-scale-db'
dotnet test backend/MathArchive.sln -c Release -m:1
Remove-Item Env:MATHARCHIVE_TEST_CONNECTION_STRING
```

The smoke test checks the three instance IDs, all three health endpoints, proxy distribution, a JWT issued by one replica and used on all replicas, a document created on another replica and downloaded byte-for-byte everywhere, and a student cookie issued by the third replica and revoked through the proxy.

## Scaling limitations

| Component | Behavior with replicas |
| --- | --- |
| Document persistence | Each request gets a scoped EF Core context. PostgreSQL enforces upload IDs and optimistic concurrency. Reviewed uploads, file persistence, and orphan cleanup use transaction-scoped advisory locks. |
| File storage | Containers on the same Docker host share one document volume. PostgreSQL transactions and filesystem operations have separate durability guarantees. Multi-host deployment would require common storage with compatible filesystem semantics. |
| Authentication | Admin JWT and student PIN sessions work across replicas. Google sign-in handshake state lives in the initiating process's memory. Google sign-in needs affinity or shared flow state before it can work reliably through a load balancer. |
| Caches, throttles, and singletons | Request rate limits and assistant admission counters apply per replica. The assistant store singleton uses fresh database scopes. Reconciliation backfill and RAG synchronization gates apply only within a process. |
| Background work | The local profile leaves the RAG indexer, assistant retention job, AI cost backfill, and development seeder disabled. A wider multi-replica deployment would need an explicit worker or cross-replica coordination for those jobs. |

The Render deployment continues to use its existing single-instance disk model. Use only synthetic data and the fixture credentials with this local profile.
