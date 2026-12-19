# MathArchive — распределённая конкурентность и горизонтальное масштабирование

Локальный профиль запускает три независимых процесса ASP.NET Core за Nginx. Все три работают с одной PostgreSQL и одним томом документов. Первичный ключ защищает `uploadId`, reviewed upload проверяет содержимое, а optimistic concurrency token защищает изменения документа.

**Как читать отчёт.** Разделы об устройстве системы описывают проверенные исходники рабочего дерева. Раздел 7 отдельно фиксирует наблюдения RaceLab из задания и результаты предыдущих локальных проверок. Сценарии на sequence diagrams иллюстративны. Риски и рекомендации выделены в разделах 8–10. Тесты в рамках подготовки отчёта повторно не запускались.

## 1. Локальная инфраструктура

```mermaid
flowchart LR
    Client["Frontend / RaceLab / curl"]
    Direct["Прямые порты 8181–8183"]
    Proxy["Nginx :8180"]
    subgraph Network["Docker Compose · matharchive-local-scale_default"]
        N["proxy :80"]
        A["api-1 :8080"]
        B["api-2 :8080"]
        C["api-3 :8080"]
        M["migrate · one-shot"]
        P[("PostgreSQL :5432")]
        F[("Том documents<br/>Файлы и .session-keys")]
        N --> A
        N --> B
        N --> C
        A --> P
        B --> P
        C --> P
        A --> F
        B --> F
        C --> F
        M -->|"Миграции"| P
        M -->|"Первичный key ring"| F
    end
    Client --> Proxy --> N
    Client --> Direct
    Direct --> A
    Direct --> B
    Direct --> C
```

- **Процессы и сеть.** `api-1`, `api-2` и `api-3` объявлены отдельными Compose services. Они используют один образ, но каждый запускает свой Kestrel на `:8080`, свой DI container и свой Npgsql connection pool. В сети проекта имена сервисов разрешаются через Docker DNS. Контейнеры обращаются к PostgreSQL по `postgres:5432`. Только соединения с хоста используют публикацию `127.0.0.1:55433`. [Compose](../../compose.local-scale.yml#L18), [регистрация DbContext](../../backend/src/MathArchive.Infrastructure/DependencyInjection.cs#L28).
- **Общее состояние.** Все реплики используют БД `matharchive_local_scale`. Connection string задаёт предел пула `Maximum Pool Size=20` на процесс, поэтому три пула потенциально используют до 60 соединений, плюс другие клиенты PostgreSQL. Том `postgres-data` хранит данные БД. Том `documents` монтируется в `/app/local-documents` у всех API и у migrator. В БД находятся metadata и ссылки на объекты, а в томе — bytes, тестовые изображения в подкаталоге и ключи Data Protection. [Compose](../../compose.local-scale.yml#L3), [настройка storage](../../backend/src/MathArchive.Infrastructure/DependencyInjection.cs#L63).
- **Локальное состояние.** DI singletons, memory cache Google flow, rate-limit buckets, локальные semaphore и пул соединений существуют отдельно в каждом процессе. Запросы получают scoped `MathArchiveDbContext`. Само наличие singleton не означает общий объект на весь Compose-проект. [DI](../../backend/src/MathArchive.Infrastructure/DependencyInjection.cs#L28), [Google flow](../../backend/src/MathArchive.Api/Auth/GoogleStudentFlowStore.cs#L8), [rate limiting](../../backend/src/MathArchive.Api/Program.cs#L182).
- **Упорядоченный старт.** PostgreSQL сначала проходит `pg_isready`. Сервис `migrate` выполняет `migrate-local-database`, стартовый retry-wrapper вызывает `Database.MigrateAsync`, затем вызов `IDataProtector.Protect("startup")` инициализирует общий key ring. Ветка освобождает `app` и делает `return` до `app.Run()`, поэтому migrator завершается с кодом 0 при успехе. Реплики в `LocalReplicas` пропускают startup migrations и ждут `service_completed_successfully`. Nginx стартует после трёх `service_healthy`. При ошибке миграции эта зависимость не позволяет репликам успешно стартовать через Compose. [Compose](../../compose.local-scale.yml#L27), [migrator](../../compose.local-scale.yml#L65), [Program.cs](../../backend/src/MathArchive.Api/Program.cs#L254), [MigrateDatabaseAsync](../../backend/src/MathArchive.Api/Program.cs#L345).
- **Аутентификация.** Для admin JWT общими являются signing key, issuer и audience. Каждая реплика проверяет подпись, issuer, audience и срок действия токена. Student PIN session использует общие файлы `.session-keys` с одинаковым application name. При запросе с cookie приложение сверяет в PostgreSQL состояние аккаунта и `session-version`. Смена версии при logout действует для всех реплик. [Compose](../../compose.local-scale.yml#L3), [JWT validation](../../backend/src/MathArchive.Api/Program.cs#L136), [StudentAuthentication](../../backend/src/MathArchive.Api/Auth/StudentAuthentication.cs#L13), [logout](../../backend/src/MathArchive.Api/Controllers/StudentsController.cs#L18).
- **Изоляция.** Отдельный Compose project, свои сеть и именованные тома, синтетические credentials, loopback-публикация портов и окружение `LocalReplicas` отделяют эксперимент от обычной разработки и production. Опубликованные порты доступны локальному клиенту. Сеть Compose сама по себе не является запретом исходящих соединений. Для production репозиторий описывает один backend на Render с Persistent Disk в `/app/storage`. [Compose](../../compose.local-scale.yml#L1), [локальный профиль](../local-scale.md), [описание production storage](../../README.md#L108).

Пример локального запуска и проверки, без вывода конфигурационных секретов.

```powershell
docker compose -f compose.local-scale.yml --profile local-scale up --build -d --wait
node local-scale/verify.mjs
curl.exe -i http://127.0.0.1:8180/health
curl.exe -i http://127.0.0.1:8182/health
docker compose -f compose.local-scale.yml --profile local-scale down
```

В Compose окружение реплик наследуется через YAML anchor. Ниже фрагмент настройки `api-2`. [Compose](../../compose.local-scale.yml#L79).

```yaml
api-2:
  <<: *replica
  environment:
    <<: *api-environment
    LocalReplicas__InstanceId: api-2
  ports: ["127.0.0.1:8182:8080"]
```

## 2. Nginx и распределение HTTP-запросов

| Вопрос | Поведение текущей конфигурации |
| --- | --- |
| Как выбирается реплика? | Группа `matharchive_api` содержит три `server` с одинаковым весом по умолчанию. Nginx выбирает доступный upstream по weighted round-robin. Состояние группы разделяется между workers через `zone`. Порядок ответов при конкурентных запросах может отличаться от порядка выбора реплик. |
| Влияет ли keep-alive? | Клиент может посылать несколько запросов через одно соединение с Nginx. Для каждого запроса производится отдельный выбор upstream. Sticky session, `ip_hash` и привязка по cookie в профиле отсутствуют. |
| Что происходит с upstream TCP? | У Nginx `1.28` при отсутствии переопределения проксирование использует HTTP/1.0 и стандартный `Connection: close`. В группе отсутствует директива `keepalive`, поэтому профиль не настраивает upstream pool повторно используемых idle-соединений. |
| Что происходит при отказе? | Docker DNS `127.0.0.11`, `resolve` и `valid=5s` позволяют обновить адрес после пересоздания контейнера. `proxy_connect_timeout 2s` ограничивает установление соединения с выбранным backend. Nginx учитывает отказы пассивно, с обычными `max_fails=1` и `fail_timeout=10s`. Compose healthchecks проверяют каждый API отдельно и задают стартовый порядок. Их состояние автоматически не управляет runtime-маршрутизацией Nginx. |
| Какие запросы могут перейти к следующему upstream? | `proxy_next_upstream error timeout http_502 http_503 http_504` задаёт причины перехода. Он возможен до начала ответа клиенту. Профиль не включает `non_idempotent`, поэтому уже отправленный upstream `POST` Nginx штатно не повторяет. При сбое до отправки POST переход возможен. `409` передаётся клиенту. Две секунды ограничивают connect, а не полное время запроса. |
| Что происходит с заголовками? | В запросе proxy устанавливает `Host` из `$http_host`, `X-Forwarded-For` из `$remote_addr`, `X-Forwarded-Proto` из `$scheme`. В ответе обычные upstream headers передаются по правилам proxy module. `X-Instance-Id` попадает к клиенту, поскольку конфигурация его не скрывает и не подменяет. Ответ, сгенерированный самим proxy без ответа приложения, такого ID не содержит. |

[Конфигурация Nginx](../../local-scale/nginx.conf#L1), [версия образа](../../compose.local-scale.yml#L92), [upstream module](https://nginx.org/en/docs/http/ngx_http_upstream_module.html#server), [HTTP version](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_http_version), [retry policy](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_next_upstream), [proxy headers](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_set_header).

`8180` проверяет проксирование, выбор реплики, обработку upstream failures и forwarded headers. `8181`, `8182` и `8183` детерминированно выбирают `api-1`, `api-2` и `api-3` соответственно. Прямые порты удобны для проверки, что конкретная пара независимых процессов видит одну версию документа и одни и те же bytes. [Порты в Compose](../../compose.local-scale.yml#L73), [smoke test](../../local-scale/verify.mjs#L4).

## 3. Как работает `X-Instance-Id`

1. Compose передаёт значения `api-1`, `api-2`, `api-3` через `LocalReplicas__InstanceId`. ASP.NET Core отображает `__` в разделитель ключа, поэтому `Program.cs` читает `LocalReplicas:InstanceId`. Значение обязательно для API процесса в `LocalReplicas`, а migrator освобождён от требования. В других окружениях `instanceId` равен `null`. [Compose](../../compose.local-scale.yml#L73), [Program.cs](../../backend/src/MathArchive.Api/Program.cs#L31).
2. Middleware регистрируется после `UseForwardedHeaders` и перед `UseExceptionHandler`, CORS, authentication и authorization. Он ставит callback `Response.OnStarting`, который присваивает header непосредственно перед отправкой ответа. При обработке исключения внутренний middleware может очистить заголовки и записать ProblemDetails, после чего callback добавит ID к финальным заголовкам. [Порядок middleware](../../backend/src/MathArchive.Api/Program.cs#L277).
3. Таким образом ID ожидается в сформированных приложением `201`, `400`, `401`, `403`, `404`, `409`, `500` и health responses, если запрос дошёл до этого middleware и ответ начал отправляться. Ошибка протокола до pipeline, обрыв без HTTP-ответа и proxy-generated response лежат вне этой гарантии. Local CORS отдельно включает ID в `Access-Control-Expose-Headers`, чтобы browser JavaScript мог прочитать его у разрешённого cross-origin ответа. [CORS](../../backend/src/MathArchive.Api/Program.cs#L103), [ProblemDetails](../../backend/src/MathArchive.Api/Errors/GlobalExceptionHandler.cs#L16).

RaceLab может сохранять к каждому запросу endpoint, status, длительность и значение `X-Instance-Id`. Группировка по ID показывает, какой процесс сформировал каждый полученный ответ. Для выяснения причины конкретного `409` также нужны параметры запроса и correlating logs, поскольку header не передаёт причину конфликта. В ProblemDetails доступен `traceId`. [GlobalExceptionHandler](../../backend/src/MathArchive.Api/Errors/GlobalExceptionHandler.cs#L89).

## 4. Создание документа от HTTP до commit

```mermaid
sequenceDiagram
    participant C as Клиент
    participant N as Nginx
    participant A as AdminDocumentsController
    participant S as DocumentService
    participant F as LocalFileStorage
    participant R as DocumentRepository
    participant P as PostgreSQL

    C->>N: POST multipart, JWT
    N->>A: Выбор реплики
    A->>S: CreateAsync и CancellationToken
    S->>S: Проверить uploadId, metadata и файл
    S->>F: SaveAsync, CreateNew, потоковый SHA-256
    F-->>S: Имя объекта, размер, hash
    S->>R: WithStoredFileLockAsync
    R->>P: BEGIN READ COMMITTED и lock 12001
    R->>S: Выполнить callback под lock
    S->>F: Проверить, что новый объект открывается
    opt expectedContentHash присутствует
        S->>S: Сверить hash с ожидаемым
        S->>R: LockReviewedUploadAsync и поиск кандидатов
        R->>P: Взять lock keys 12002, затем SELECT
    end
    S->>R: Add и SaveChangesAsync
    R->>P: Записать Document и RAG state Pending
    alt Проверки и запись прошли
        R->>P: COMMIT
        P-->>R: Commit подтверждён
        S-->>A: DocumentDto
        A-->>N: 201, Location, X-Instance-Id
        N-->>C: 201 Created
    else Отказ до commit
        R->>P: Завершить транзакцию без commit
        S->>F: Попытаться удалить свой новый объект
        A-->>N: ProblemDetails от exception handler
        N-->>C: HTTP-ошибка
    else Ошибка после начала commit
        R-->>S: DocumentCommitUnknownException
        S->>S: Сохранить объект до выяснения ссылок
        A-->>N: 500 от exception handler, если ответ возможен
        N-->>C: HTTP 500
    end
```

Последовательность показывает ветки кода. Если validation падает до записи файла, ни lock, ни компенсация нового объекта не требуются.

| Шаг | Точная привязка к коду |
| --- | --- |
| Приём | `AdminDocumentsController.Create` принимает multipart под `AdminOnly`, проверяет обязательный файл, открывает stream и собирает `CreateDocumentCommand`. Hash имеет формат 64 hex-символов, ID передаётся как nullable `Guid`. [Controller, строки 11–29](../../backend/src/MathArchive.Api/Controllers/AdminDocumentsController.cs#L11), [форма, строки 15–18](../../backend/src/MathArchive.Api/Contracts/Documents/DocumentFormRequest.cs#L15). |
| Подготовка | `DocumentService.CreateAsync` отвергает `Guid.Empty`, валидирует metadata и upload, отдельно валидирует HTML trainer. После `SaveAsync` конструирует `Document` с именем физического объекта и hash. Обычный путь создаёт ID на сервере, если клиент его опустил. [Service, строки 95–120](../../backend/src/MathArchive.Application/Documents/DocumentService.cs#L95), [Document, строка 21](../../backend/src/MathArchive.Domain/Documents/Document.cs#L21). |
| File staging | `LocalFileStorage.SaveAsync` генерирует имя с GUID и расширением. `FileMode.CreateNew` завершится ошибкой при занятом имени. `FileShare.None` применяется при открытии для записи. SHA-256 считается по записанным блокам, результат возвращается в uppercase hex. [Storage, строки 15–62](../../backend/src/MathArchive.Infrastructure/Storage/LocalFileStorage.cs#L15). |
| Проверки под lock | `PersistNewFileAsync` проверяет, что объект ещё открывается, после взятия file lock. В reviewed ветке `EnsureExpectedHash` сравнивает фактический hash с ожидаемым, затем `LockReviewedUploadAsync` блокирует обе identity. Replicas читают кандидатов только после захвата locks. [Service, строки 120–139](../../backend/src/MathArchive.Application/Documents/DocumentService.cs#L120), [PersistNewFileAsync, строки 284–311](../../backend/src/MathArchive.Application/Documents/DocumentService.cs#L284), [Repository, строки 140–148](../../backend/src/MathArchive.Infrastructure/Persistence/DocumentRepository.cs#L140). |
| EF и commit | `SaveChangesAsync` вызывает `DetectChanges`, ставит связанный `RagIndexState` в `Pending` и вызывает EF `SaveChangesAsync` внутри открытой транзакции. После callback внешний метод проверяет cancellation и вызывает `CommitAsync`. Только после успешного возврата controller отвечает `CreatedAtAction` с `Location`. [Repository, строки 220–253](../../backend/src/MathArchive.Infrastructure/Persistence/DocumentRepository.cs#L220), [транзакция, строки 167–184](../../backend/src/MathArchive.Infrastructure/Persistence/DocumentRepository.cs#L167), [ответ, строка 29](../../backend/src/MathArchive.Api/Controllers/AdminDocumentsController.cs#L29). |
| Ошибки | Constraint `pk_documents` с PostgreSQL unique-violation при `Added` приводит к `MaterialChangedException`. Handler возвращает тот же `409` для неё и `DbUpdateConcurrencyException`. Неожиданные ошибки дают общий `500`. Если handler может отправить ответ на `OperationCanceledException`, он формирует `499`. Компенсация выполняется после выхода из транзакционного scope, попытка удаления использует `CancellationToken.None`. [Repository, строки 247–253](../../backend/src/MathArchive.Infrastructure/Persistence/DocumentRepository.cs#L247), [handler, строки 74–91](../../backend/src/MathArchive.Api/Errors/GlobalExceptionHandler.cs#L74), [компенсация, строки 299–311](../../backend/src/MathArchive.Application/Documents/DocumentService.cs#L299). |

## 5. Почему PostgreSQL координирует независимые процессы

В исходной версии `AdminDocumentsController` содержал `static SemaphoreSlim ReconciliationUploadSlot = new(1)`. Reviewed requests захватывали его через `WaitAsync` перед `CreateAsync` и освобождали в `finally`. Это сериализовало reviewed uploads внутри одного процесса, даже с разными файлами. У второго процесса был свой semaphore, поэтому два процесса могли одновременно пройти проверку отсутствия дубликата. Старую реализацию можно проверить локально командой `git show 8e75685:backend/src/MathArchive.Api/Controllers/AdminDocumentsController.cs`.

Сейчас правила блокировки задаёт приложение, а владельцев и очередь ожидания хранит lock manager одной PostgreSQL. `pg_advisory_xact_lock(int, int)` использует составной ключ и действует в пределах одной БД. Две реплики на разных соединениях конкурируют за один и тот же ключ, если обе вычислили его в этой БД. Такой lock добровольный. SQL-операция, обходящая протокол, сама по себе с ним не конфликтует. [Код locks](../../backend/src/MathArchive.Infrastructure/Persistence/DocumentRepository.cs#L167), [PostgreSQL advisory locks](https://www.postgresql.org/docs/16/explicit-locking.html#ADVISORY-LOCKS), [функции advisory lock](https://www.postgresql.org/docs/16/functions-admin.html#FUNCTIONS-ADVISORY-LOCKS).

| Этап | Ключ и назначение |
| --- | --- |
| 1. File lock | `(12001, hashtext(storedFileName.ToUpperInvariant()))`. Транзакция создания или замены захватывает его для нового физического объекта. Orphan cleanup и удаление прежнего объекта используют тот же namespace. Это координация конкретного имени объекта. |
| 2. Reviewed identities | Внутри той же транзакции `(12002, hashtext('hash:' || hash))` и `(12002, hashtext('name:' || fileName))`. Hash взят из bytes, имя приведено к uppercase invariant. SQL удаляет одинаковые lock IDs через `DISTINCT` и упорядочивает вычисленные ключи по `lock_id`. После обоих locks выполняется запрос кандидатов. |
| 3. Сохранение и завершение | Транзакция имеет isolation level `ReadCommitted`. После ожидания lock следующий SELECT видит уже подтверждённую работу победителя. EF пишет изменения в текущей транзакции, а внешний метод подтверждает её. Locks живут до окончания транзакции и освобождаются автоматически. |

[WithStoredFileLockAsync и LockReviewedUploadAsync](../../backend/src/MathArchive.Infrastructure/Persistence/DocumentRepository.cs#L167), [reviewed upload callback](../../backend/src/MathArchive.Application/Documents/DocumentService.cs#L120), [PostgreSQL Read Committed](https://www.postgresql.org/docs/16/transaction-iso.html#XACT-READ-COMMITTED).

- **Отказ и cancellation.** До начала commit cancellation передаётся чтению, lock, EF и отдельной проверке `ThrowIfCancellationRequested`. На ошибке транзакция освобождается через `await using`, незавершённая работа откатывается. EF Core при `SaveChanges` внутри транзакции поддерживает savepoint. В предыдущей диагностике отказа по PK зафиксированы rollback к savepoint и последующее освобождение транзакции. На границе commit код намеренно использует `CancellationToken.None`, поэтому обрыв клиентского запроса не отменяет уже начатую попытку commit. Ошибка после установки `commitStarted` классифицируется консервативно как неизвестный исход. [Транзакция](../../backend/src/MathArchive.Infrastructure/Persistence/DocumentRepository.cs#L167), [EF Core savepoints](https://learn.microsoft.com/en-us/ef/core/saving/transactions#savepoints).
- **Падение процесса.** При завершении сессии PostgreSQL незавершённая транзакция откатывается и освобождает locks. При сетевом разрыве удержание возможно до обнаружения разрыва или завершения транзакции сервером. Если сервер уже сделал commit, данные остаются. В обоих случаях файловые эффекты рассматриваются отдельно. [PostgreSQL explicit locking](https://www.postgresql.org/docs/16/explicit-locking.html#ADVISORY-LOCKS), [обработка исхода commit](../../backend/src/MathArchive.Infrastructure/Persistence/DocumentRepository.cs#L178).
- **Contention.** Совпадающий hash или filename может заставить reviewed uploads ждать друг друга даже для разных классов. Решение о дубликате принимает проверка области, а lock задаёт порядок. Коллизия `hashtext` тоже может создать лишнее ожидание. Равенство контента всё равно проверяется по сохранённому SHA-256. Длительные ожидания занимают соединения в локальных пулах. В конфигурации DbContext отсутствует вызов `EnableRetryOnFailure`. [Ключи](../../backend/src/MathArchive.Infrastructure/Persistence/DocumentRepository.cs#L188), [параметры БД](../../compose.local-scale.yml#L6), [Npgsql DI](../../backend/src/MathArchive.Infrastructure/DependencyInjection.cs#L28).
- **Deadlocks.** Порядок «файл → отсортированные reviewed keys» снижает риск циклов между участниками этого протокола. Очистка берёт один file key за транзакцию, а удаление старого объекта после замены начинается после завершения транзакции нового объекта. Сочетания с row locks и другими write paths всё ещё требуют обычного анализа порядка блокировок. PostgreSQL обнаруживает циклы и прерывает один из участников. В этом коде `40P01` не относится к обработке ожидаемого конфликта PK. [Cleanup](../../backend/src/MathArchive.Application/StorageAudit/StorageAuditService.cs#L21), [замена](../../backend/src/MathArchive.Application/Documents/DocumentService.cs#L194), [обработка SQL ошибок](../../backend/src/MathArchive.Infrastructure/Persistence/DocumentRepository.cs#L243), [PostgreSQL deadlocks](https://www.postgresql.org/docs/16/explicit-locking.html#LOCKING-DEADLOCKS).

## 6. Три механизма согласованности

| Механизм | Инвариант | Когда срабатывает |
| --- | --- | --- |
| `uploadId` / PK | Один существующий документ на заданный UUID | Два create используют один UUID, даже при разных bytes |
| `contentHash` и reviewed policy | Проверяемый reviewed create сверяет содержимое и filename со своей областью | Один и тот же файл или filename может конфликтовать даже при независимых UUID |
| `UpdatedAt` | Запись с устаревшей версией документа не перезаписывает более новую | Конкурентные update, replace или delete одного существующего документа |

### Upload ID и граница idempotency

Обычная форма и AI draft вызывают `crypto.randomUUID()` при первой отправке и хранят ID в `useRef`. AI-form сбрасывает его при переходе к следующему документу. Reconciliation dialog генерирует отдельный UUID на каждый draft и использует его при повторной отправке. Все три передают multipart field `uploadId`. Backend использует UUID как `Document.Id`, а при его отсутствии генерирует свой ID. Отдельной таблицы idempotency records нет. [Обычная форма](../../frontend/math-archive-web/src/pages/admin/DocumentFormPage.tsx#L85), [AI draft](../../frontend/math-archive-web/src/pages/admin/AiMaterialFormPage.tsx#L70), [reconciliation draft](../../frontend/math-archive-web/src/pages/admin/ReconciliationUploadDialog.tsx#L15), [reconciliation request](../../frontend/math-archive-web/src/pages/admin/ReconciliationUploadDialog.tsx#L65), [Document.Id](../../backend/src/MathArchive.Domain/Documents/Document.cs#L21).

PostgreSQL первичным ключом `pk_documents` разрешает одну вставку. При повторе с тем же ID и существующей строке SQLSTATE `23505` попадает в специальную ветку репозитория, которая бросает `MaterialChangedException`. Handler отдаёт `409`. При reviewed retry более ранняя проверка содержимого также может вернуть `409` до SQL insert. Воспроизведение одинакового multipart и то же поле ID с другим содержимым сохраняют одну строку. Ответ успешного запроса не воспроизводится, fingerprint запроса к ID не хранится. После delete идентификатор освобождается, а при потере клиентского draft повтор может получить новый UUID. Это защита от повторного создания в пределах жизни строки. [Миграция PK](../../backend/src/MathArchive.Infrastructure/Migrations/20260711175920_InitialCreate.cs#L32), [трансляция ошибки](../../backend/src/MathArchive.Infrastructure/Persistence/DocumentRepository.cs#L247), [HTTP contract](../document-persistence.md).

### Content hash и область дубликатов

`LocalFileStorage` рассчитывает SHA-256 из записываемых bytes при любом upload. Content hash хранится как nullable `content_hash` с обычным индексом. Наличие `expectedContentHash` включает reviewed create. Сначала сервис сравнивает его с вычисленным hash без учёта регистра. Затем под locks ищет совпадение фактического hash либо исходного имени файла без учёта регистра среди кандидатов. Обычный материал использует выбранный grade, `null` означает общие материалы, trainer использует набор классов. Запрос учитывает `Grade` и пересечения `TrainerGrades`. Для legacy-строк с отсутствующим hash действует дополнительное консервативное правило одинакового размера, в том числе вне выбранного grade. [Расчёт](../../backend/src/MathArchive.Infrastructure/Storage/LocalFileStorage.cs#L29), [схема](../../backend/src/MathArchive.Infrastructure/Persistence/DocumentConfiguration.cs#L26), [предикат конфликта](../../backend/src/MathArchive.Application/Documents/DocumentService.cs#L122), [область кандидатов](../../backend/src/MathArchive.Infrastructure/Persistence/DocumentRepository.cs#L140).

Обычный create с разными UUID может намеренно сохранить одинаковые bytes, даже в одном классе. Для него сохраняются SHA-256 и file lock, а reviewed veto отсутствует. В update при переданном `expectedContentHash` проверяются bytes замены. Запрос кандидатов для reviewed create в этом пути отсутствует. [CreateAsync](../../backend/src/MathArchive.Application/Documents/DocumentService.cs#L120), [UpdateAsync](../../backend/src/MathArchive.Application/Documents/DocumentService.cs#L174).

### Версия документа и конкурентное редактирование

`DocumentConfiguration` помечает `UpdatedAt` как `IsConcurrencyToken()`. `UpdateAsync` загружает tracked entity, а при переданном `expectedUpdatedAt` дополнительно сравнивает его с прочитанной версией до staging. Обычная форма отправляет исходный timestamp загруженного draft, а reconciliation edit может передать timestamp снимка сверки. Затем сервис округляет время до микросекунды и при необходимости сдвигает версию на 10 .NET ticks, чтобы значение строго выросло. [EF configuration](../../backend/src/MathArchive.Infrastructure/Persistence/DocumentConfiguration.cs#L30), [проверка и обновление](../../backend/src/MathArchive.Application/Documents/DocumentService.cs#L155), [точность](../../backend/src/MathArchive.Application/Documents/DocumentService.cs#L333), [форма](../../frontend/math-archive-web/src/pages/admin/DocumentFormPage.tsx#L58).

EF включает исходный token в условие `UPDATE` или `DELETE`. При несовпадении и нуле изменённых строк он бросает `DbUpdateConcurrencyException`, которая становится `409`. Версию конкурентного delete EF берёт из только что прочитанной строки. Если документ отсутствовал уже при чтении, controller возвращает `404`. Устаревший клиент без `expectedUpdatedAt` может начать новый запрос после чужого commit, прочитать свежую версию и обновить её по старым данным своей формы. Поэтому внешний token защищает период между загрузкой формы и её отправкой, а EF token защищает период между чтением и записью в рамках запроса. При проигрыше replace удаляется только его новый файл. Старый объект удаляется после успешного commit замены или delete и повторной проверки ссылок. [UpdateAsync и DeleteAsync](../../backend/src/MathArchive.Application/Documents/DocumentService.cs#L147), [409 и 404 на HTTP-границе](../../backend/src/MathArchive.Api/Controllers/AdminDocumentsController.cs#L35), [EF Core concurrency](https://learn.microsoft.com/en-us/ef/core/saving/concurrency).

Таким образом, PK отвечает за идентичность create, hash за предметное правило reviewed upload, версия за изменения уже существующей строки. Один и тот же UUID может конфликтовать при различном содержимом, одинаковый hash может встречаться у нескольких допустимых обычных документов, а версия меняется даже при редактировании только metadata.

Граница этой модели проходит по write paths. `UpdatedAt` продвигается при `UpdateAsync`. Счётчик скачиваний изменяется отдельным атомарным SQL-инкрементом, а `ReorderForGradeAsync` меняет `DisplayOrder` без продвижения `UpdatedAt`. По одному timestamp нельзя определить, изменился ли счётчик или порядок списка. [ReorderForGradeAsync](../../backend/src/MathArchive.Application/Documents/DocumentService.cs#L57), [RecordDownloadAsync](../../backend/src/MathArchive.Infrastructure/Persistence/DocumentRepository.cs#L204).

## 7. Что показывают результаты RaceLab

**Наблюдение из задания.** Пять uploads через Nginx дали один `201`, четыре `409`, ноль timeout, ноль неожиданных ошибок и успешные business assertions. В ответах присутствовали разные `X-Instance-Id`. Это подтверждает участие нескольких процессов и успешное завершение заданных проверок. Сами multipart payloads, SQL logs и полный trace RaceLab к заданию не приложены.

**Что можно заключить о причинах.**

| Payload | Путь отказа по коду |
| --- | --- |
| Обычные uploads с одним `uploadId` | Проигравшие вставки сталкиваются с `pk_documents`, SQLSTATE `23505`. |
| Reviewed uploads с разными ID, одинаковым содержимым и пересекающимся grade | Проигравшие после ожидания hash lock видят строку победителя и возвращают `409` на проверке кандидатов. Такое же правило срабатывает для совпадающего filename в области. |
| Reviewed uploads с одинаковыми ID и одинаковыми bytes | Reviewed check может завершить запрос до проверки PK. Если reviewed predicate не отвергает запрос, например при различном содержимом и имени, конфликт возможен на PK. |
| Перечислены только statuses и instance IDs | Для четырёх отдельных запросов причина не устанавливается. Что именно выиграло или проиграло, следует определять по payload и trace. |

[Review check](../../backend/src/MathArchive.Application/Documents/DocumentService.cs#L120), [PK translation](../../backend/src/MathArchive.Infrastructure/Persistence/DocumentRepository.cs#L247), [единый ProblemDetails](../../backend/src/MathArchive.Api/Errors/GlobalExceptionHandler.cs#L112).

**Иллюстративный сценарий.** Ниже пять обычных POST с одним UUID и с независимыми физическими именами. В этом сценарии все четыре отказа вызваны PK. Диаграмма выбирает `api-1` победителем только для примера. Реальные времена, порядок и причина каждого запроса в RaceLab из агрегата не следуют.

```mermaid
sequenceDiagram
    participant C as RaceLab
    participant N as Nginx
    participant A as api-1
    participant B as api-2
    participant D as api-3
    participant P as PostgreSQL
    C->>N: 5 POST с одним uploadId
    N->>A: Request 1
    N->>B: Requests 2 и 4
    N->>D: Requests 3 и 5
    A->>P: INSERT id X
    B->>P: Конкурирующие INSERT id X
    D->>P: Конкурирующие INSERT id X
    A->>P: COMMIT
    P-->>A: Commit подтверждён
    P-->>B: 23505 для каждой проигравшей вставки
    P-->>D: 23505 для каждой проигравшей вставки
    B->>B: Rollback и удаление своих staged files
    D->>D: Rollback и удаление своих staged files
    B-->>N: Два 409, X-Instance-Id api-2
    D-->>N: Два 409, X-Instance-Id api-3
    A-->>N: 201, X-Instance-Id api-1
    N-->>C: 1 Created и 4 Conflict
```

**Отдельно проверенные локальные результаты.** В предыдущем прогоне трёх Compose-контейнеров 12 reviewed uploads с одинаковым hash и отдельными UUID дали `1 × 201` и `11 × 409`, победившие bytes скачались с каждой реплики. В другом диагностическом прогоне двух Kestrel-процессов повтор одного ID воспроизвёл `23505` на `pk_documents`. Эти результаты подтверждают обе ветки отдельно. Они не являются логом RaceLab. Репозиторные HTTP integration tests синхронизируют конкурентов через `CommandGate`, проверяют коды, число строк и файлов, hash и bytes при скачивании. [Reviewed race](../../backend/tests/MathArchive.Application.Tests/Integration/DocumentConcurrencyIntegrationTests.cs#L27), [same-ID race](../../backend/tests/MathArchive.Application.Tests/Integration/DocumentConcurrencyIntegrationTests.cs#L127), [проверки целостности](../../backend/tests/MathArchive.Application.Tests/Integration/DocumentConcurrencyIntegrationTests.cs#L291), [barrier](../../backend/tests/MathArchive.Application.Tests/Integration/DocumentConcurrencyIntegrationTests.cs#L345).

## 8. PostgreSQL и файловое хранилище

К моменту `BEGIN` новый файл уже записан и закрыт. PostgreSQL фиксирует строки и освобождает locks, а команды файловой системы проходят через отдельный ресурс. Компенсация удаляет принадлежащий запросу новый объект после определённого отказа. При сомнительном исходе сохранение bytes защищает потенциально подтверждённую ссылку. При replace приложение держит старый файл доступным, пока новый не записан и ссылка на него не подтверждена. Удаление строки также предшествует попытке удаления файла. [Запись и сохранение](../../backend/src/MathArchive.Application/Documents/DocumentService.cs#L95), [update/delete](../../backend/src/MathArchive.Application/Documents/DocumentService.cs#L174), [компенсация](../../backend/src/MathArchive.Application/Documents/DocumentService.cs#L284).

| Точка сбоя | PostgreSQL | Файлы | Восстановление | Оставшийся риск |
| --- | --- | --- | --- | --- |
| Валидация перед записью | Строка отсутствует | Новый объект отсутствует | Исправить запрос | Клиенту нужен повтор |
| Копирование или SHA-256 прерываются | Строка отсутствует | Может существовать частичный объект | `SaveAsync` удаляет свой объект при ошибке, если это возможно | Hard crash или ошибка удаления оставят orphan |
| Файл закрыт, транзакция ещё не подтверждена и процесс погиб | После завершения сессии строка отсутствует или остаётся прежней при replace | Новый файл может быть полным. Прежний файл сохранён | Storage audit и подтверждённая orphan cleanup | Orphan остаётся до сверки |
| Отказ валидации hash, PK или EF concurrency до commit | Новая запись отсутствует, победитель сохраняет свою строку | У проигравшего своё уникальное имя | Rollback и best-effort удаление нового объекта | Ошибка cleanup оставит orphan |
| Ответ commit потерян или ошибка возникла после начала commit | Ссылка могла быть подтверждена | Новый файл сохраняется. При replace старый файл может остаться | Проверить ресурс по ID, затем storage audit | Клиенту неизвестен исход. Повтор без сохранённого ID способен создать дубль |
| Commit replace/delete успешен, удаление прежнего файла не удалось | Строка ссылается на новый файл или удалена | Прежний объект может остаться | Структурированный warning, затем orphan cleanup | Дополнительный расход места |
| Orphan cleanup опередила upload на новом file key | Upload при проверке отсутствия файла не сохраняет новую ссылку | Новый объект уже удалён либо cleanup не смогла его удалить | Компенсация и повтор upload при ошибке | Редкое прерывание in-flight загрузки при ручной очистке |
| Повреждение тома, внешнее удаление или независимый rollback одного хранилища | Строка может остаться | Bytes отсутствуют или имеют другой размер | Audit выявит missing/size mismatch, восстановление из резервной копии | Два ресурса восстанавливаются отдельно. Audit выявляет расхождения |

[LocalFileStorage, строки 21–66](../../backend/src/MathArchive.Infrastructure/Storage/LocalFileStorage.cs#L21), [File lock и commit](../../backend/src/MathArchive.Infrastructure/Persistence/DocumentRepository.cs#L167), [UpdateAsync](../../backend/src/MathArchive.Application/Documents/DocumentService.cs#L194), [компенсация и удаление](../../backend/src/MathArchive.Application/Documents/DocumentService.cs#L284), [сценарий неизвестного commit в тесте](../../backend/tests/MathArchive.Application.Tests/Integration/DocumentConcurrencyIntegrationTests.cs#L239).

`StorageAuditService.AuditAsync` сравнивает списки строк и файлов и классифицирует missing, orphaned и size mismatch. Два списка читаются отдельно, поэтому audit может временно показать in-flight объект как orphan. Для фактического удаления `DeleteOrphansAsync` берёт тот же file lock и повторно проверяет ссылки. Если upload подтвердился первым, cleanup увидит ссылку и пропустит файл. Если cleanup опередила upload, повторная проверка открытия объекта в `PersistNewFileAsync` не даст записать ссылку на удалённый файл. Команда очистки доступна через `AdminOnly` и требует подтверждения. [Audit и cleanup](../../backend/src/MathArchive.Application/StorageAudit/StorageAuditService.cs#L14), [Admin endpoint](../../backend/src/MathArchive.Api/Controllers/AdminStorageController.cs#L9), [проверка открытия](../../backend/src/MathArchive.Application/Documents/DocumentService.cs#L284), [recovery guide](../document-persistence.md).

## 9. Готовность компонентов к горизонтальному масштабированию

**Проверено в локальном профиле.** Три контейнера были healthy, миграционный контейнер завершился с кодом 0, а Nginx отдавал ID всех трёх реплик. При остановленном `api-2` все 12 проверочных GET завершились успешно через оставшиеся реплики, после запуска вернулась маршрутизация на все три. Сквозная проверка подтвердила JWT, student cookie, logout, создание и скачивание документа между процессами. Предыдущий Release-прогон на изолированной PostgreSQL дал 368 passed. Production deployment и отказ целого Docker host в этих проверках не участвовали. [Сценарий smoke test](../../local-scale/verify.mjs), [инструкции локального профиля](../local-scale.md).

| Компонент | Классификация | Основание и граница |
| --- | --- | --- |
| Admin JWT | **Требует общей конфигурации** | Реплики проверяют одинаковые signing key, issuer и audience. Для проверки токена память процесса-эмитента не нужна. [Program.cs](../../backend/src/MathArchive.Api/Program.cs#L136). |
| Student PIN session | **Требует общей инфраструктуры** | Cookie защищается общим Data Protection key ring, статус аккаунта и session version читаются из общей БД. В локальном прогоне проверен logout через другую реплику. [StudentAuthentication](../../backend/src/MathArchive.Api/Auth/StudentAuthentication.cs#L13), [logout](../../backend/src/MathArchive.Api/Controllers/StudentsController.cs#L18). |
| Google sign-in | **Сейчас небезопасен для произвольного распределения запросов между репликами** | `GoogleStudentFlowStore` использует bounded `MemoryCache` и локальный `lock` вокруг read/consume. Redirect или следующий шаг на другой реплике может потерять flow. Нужна общая запись с атомарным consume или маршрутизация всего flow на один процесс. [GoogleStudentFlowStore](../../backend/src/MathArchive.Api/Auth/GoogleStudentFlowStore.cs#L8). |
| EF Core и documents | **Горизонтально масштабируется в проверенной схеме** | Scoped DbContexts, PK, PostgreSQL locks и EF concurrency token обеспечивают разделение процессов. `RecordDownloadAsync` увеличивает значение выражением `DownloadCount + 1` в БД. Отдельное ограничение — общий бюджет соединений. [DbContext](../../backend/src/MathArchive.Infrastructure/DependencyInjection.cs#L28), [repository](../../backend/src/MathArchive.Infrastructure/Persistence/DocumentRepository.cs#L167), [atomic increment](../../backend/src/MathArchive.Infrastructure/Persistence/DocumentRepository.cs#L204). |
| File storage и cleanup | **Требует общей инфраструктуры** | Общий Docker volume обеспечивает один вид объекта на одном хосте. Процесс на другом хосте должен видеть ту же файловую систему с подходящей семантикой имён, exclusive create и удаления. Самостоятельный диск каждой реплики оставит часть DB-ссылок недоступной. [Общий том](../../compose.local-scale.yml#L18), [LocalFileStorage](../../backend/src/MathArchive.Infrastructure/Storage/LocalFileStorage.cs#L15). |
| Rate limiting и assistant admission | **Требует координации для глобальных лимитов** | ASP.NET policies и `AssistantAdmission` ведут счётчики в текущем процессе. Общий ключ partition, одинаковый IP или cookie уже сами по себе не делают общий счётчик. Максимальная общая нагрузка может отличаться от лимита одной реплики. [Rate limiter](../../backend/src/MathArchive.Api/Program.cs#L182), [AssistantAdmission](../../backend/src/MathArchive.Application/Assistant/AssistantOrchestrator.cs#L8). |
| Singleton dependencies | **Горизонтально масштабируется при отсутствии значимого локального состояния** | `AssistantStore` создаёт свежий scope для DB-операций, а `AdminPasswordHasher` получает переданные данные. `GoogleStudentFlowStore` и `AssistantAdmission` — примеры singleton с локальным состоянием. Классификация определяется поведением объекта, а не lifetime сам по себе. [DI](../../backend/src/MathArchive.Infrastructure/DependencyInjection.cs#L32), [AssistantStore](../../backend/src/MathArchive.Infrastructure/Assistant/AssistantStore.cs#L14), [hasher](../../backend/src/MathArchive.Infrastructure/Auth/AdminPasswordHasher.cs). |
| Application-local locks | **Требует координации** | `RagIndexLock.Gate` и `BackfillSlot` действуют только в одном процессе. Операции, требующие одного исполнителя на deployment, нуждаются в общем claim/lock или выделенном исполнителе. [RagIndexer](../../backend/src/MathArchive.Infrastructure/Assistant/RagIndexer.cs#L19), [reconciliation controller](../../backend/src/MathArchive.Api/Controllers/AdminLocalReconciliationController.cs#L15). |
| Background и scheduled work | **Требует координации** | `LocalReplicas` отключает RAG pending indexer, assistant audit retention, startup AI cost backfill и dev seeder. Pending RAG хранится в БД, но scheduler loop и локальный gate принадлежат процессу. Hourly retention и startup backfill также потребовали бы явного решения о числе исполнителей. Внешний GitHub Actions database backup живёт вне процессов API и не размножается с ними. [Регистрация jobs](../../backend/src/MathArchive.Infrastructure/DependencyInjection.cs#L79), [RAG poller](../../backend/src/MathArchive.Infrastructure/Assistant/RagPendingIndexer.cs#L13), [retention](../../backend/src/MathArchive.Infrastructure/Assistant/AssistantAuditRetention.cs#L13), [startup backfill](../../backend/src/MathArchive.Infrastructure/Ai/AiUsageCostBackfillService.cs#L8), [backup workflow](../../.github/workflows/database-backup.yml#L4). |
| Health checks | **Горизонтально масштабируется как проверка реплики** | Каждый `/health` независимо проверяет PostgreSQL и запись/чтение временного файла. Сбой общего ресурса может сделать unhealthy все три API. Nginx применяет passive health assessment отдельно от Compose. [Регистрация проверок](../../backend/src/MathArchive.Api/Program.cs#L217), [FileStorageHealthCheck](../../backend/src/MathArchive.Api/Health/FileStorageHealthCheck.cs), [Compose](../../compose.local-scale.yml#L32). |
| Logging и observability | **Недостаточно свидетельств для production-wide tracing** | В локальном HTTP есть instance ID, ProblemDetails содержит `traceId`, cleanup пишет structured warnings. Этих данных хватает для локальной корреляции с Docker logs. Проверенная конфигурация не демонстрирует общий tracing backend или панель метрик lock wait. [Header](../../backend/src/MathArchive.Api/Program.cs#L277), [traceId](../../backend/src/MathArchive.Api/Errors/GlobalExceptionHandler.cs#L89), [cleanup logs](../../backend/src/MathArchive.Application/Documents/DocumentService.cs#L305). |

**Граница готовности.** Локальный профиль доказывает горизонтальное масштабирование основного HTTP document path при одной PostgreSQL и едином томе. Это масштабирование процессов на одном Docker host. Общий Docker host, БД, том и proxy остаются общими точками отказа. Production топология репозитория сохраняет один backend на Render и Neon PostgreSQL с отдельным от БД диском файлов. Проверенного multi-host storage, общего Google flow state и контракта выполнения фоновых задач для нескольких production-реплик в этой схеме нет. [Локальная топология](../../compose.local-scale.yml), [production storage](../../README.md#L108), [production database](../../README.md#L240).

## 10. Решения, альтернативы и рекомендации

**Подтверждённый выбор.** Репозиторий использует existing PostgreSQL primary key, advisory locks в короткой `ReadCommitted` транзакции и EF optimistic token. Источники фиксируют реализацию. Обоснования ниже — аналитические выводы из write paths и правил продукта, а не реконструкция обсуждений команды. [DocumentRepository](../../backend/src/MathArchive.Infrastructure/Persistence/DocumentRepository.cs#L167), [DocumentConfiguration](../../backend/src/MathArchive.Infrastructure/Persistence/DocumentConfiguration.cs#L26), [правила persistence](../document-persistence.md).

| Альтернатива | Компромисс для MathArchive |
| --- | --- |
| `SemaphoreSlim` | Асинхронно ждёт внутри процесса. Подходил для прежнего одноинстансного reviewed path, но каждый API имел бы свою очередь. Глобальное исключение требует общего владельца состояния. |
| C# `lock` | Подходит для коротких синхронных операций локальной памяти, например consume Google flow. Для async DB section потребовалась бы другая организация ожидания. Межпроцессной гарантии у монитора нет. |
| Redis distributed lock | Дал бы общий coordination service, но добавил бы отдельный сетевой ресурс, lifecycle lease и отдельный от SQL момент отказа. Для этих write paths PostgreSQL уже является общей точкой и удерживает lock до конца той же транзакции. |
| Только unique constraints | PK является подходящим механизмом именно для `uploadId`. Глобальный unique hash лишил бы ordinary uploads разрешённых повторов. Reviewed predicate также учитывает grade overlap, filename и legacy rows без hash. Модель с отдельными identity records и constraints возможна, но меняет схему и способ представления политики. |
| `Serializable` | Может обнаруживать конфликт чтения предиката и записи при корректной изоляции всех участвующих операций. PostgreSQL может потребовать целиком повторить транзакцию после serialization failure. При наличии внешней записи файла нужно явно определить границы retry и компенсации. Такой вариант сложнее наблюдать и тестировать для текущей политики. |
| Глобальная сериализация create | Один общий ключ упростил бы очередность проверки, но задерживал бы независимые документы за одним медленным запросом. Текущий file key и reviewed identities оставляют независимым операциям параллелизм. |

[Локальный consume в коде](../../backend/src/MathArchive.Api/Auth/GoogleStudentFlowStore.cs#L19), [PostgreSQL Serializable](https://www.postgresql.org/docs/16/transaction-iso.html#XACT-SERIALIZABLE), [область блокировок](../../backend/src/MathArchive.Infrastructure/Persistence/DocumentRepository.cs#L167), [reviewed predicate](../../backend/src/MathArchive.Application/Documents/DocumentService.cs#L122).

**Рекомендации при расширении.**

- Использовать текущий профиль для регрессионных проверок и сохранять результаты по запросам вместе со status, instance ID, trace ID и безопасным признаком типа сценария. Проверять число строк и файлов, bytes и hash после гонок. При расследовании `409` одного response body недостаточно для классификации причины. [Тесты инвариантов](../../backend/tests/MathArchive.Application.Tests/Integration/DocumentConcurrencyIntegrationTests.cs#L291), [ProblemDetails](../../backend/src/MathArchive.Api/Errors/GlobalExceptionHandler.cs#L112).
- Перед production scale-out отдельно определить общий storage contract, маршрутизацию Google flow, владельца background jobs и требуемую область rate limits. Измерить lock wait и соединения только при появлении соответствующей нагрузки. Изоляция отказов хоста потребует отдельного инфраструктурного решения. [Ограничения профиля](../local-scale.md#scaling-limitations).
- Сохранять различие между retry с тем же UUID и новым намеренным create. Если бизнес потребует воспроизведения исходного результата по ключу, потребуется отдельный idempotency contract с fingerprint, результатом и сроком жизни ключа. Текущая защита PK соответствует проверенному сценарию предотвращения дубля. [Контракт retry](../document-persistence.md#upload-policy).

## 11. Учебная карта по реальному коду

| Концепция | Пример и урок |
| --- | --- |
| Horizontal scaling | [Три Compose services](../../compose.local-scale.yml#L73) запускают одинаковый API в трёх процессах. Общие зависимости ограничивают, какую часть системы масштабирует добавление API. |
| Load balancing | [Nginx upstream](../../local-scale/nginx.conf#L1) распределяет HTTP-запросы. Routing failover и бизнес-конфликт имеют разные правила. |
| Stateless services | [JWT validation](../../backend/src/MathArchive.Api/Program.cs#L136) и [student cookie](../../backend/src/MathArchive.Api/Auth/StudentAuthentication.cs#L13) позволяют менять реплику между запросами. OAuth flow показывает исключение с локальным состоянием. |
| Distributed synchronization | [Два namespace advisory locks](../../backend/src/MathArchive.Infrastructure/Persistence/DocumentRepository.cs#L167) координируют разные backend-сессии в одной PostgreSQL. |
| Race conditions | [Reviewed race test](../../backend/tests/MathArchive.Application.Tests/Integration/DocumentConcurrencyIntegrationTests.cs#L27) выставляет barrier перед lock. Единый lock закрывает окно между чтением кандидатов и insert у конкурирующих reviewed requests. |
| Idempotency | [Document.Id](../../backend/src/MathArchive.Domain/Documents/Document.cs#L21) показывает, как клиентский ID предотвращает повторное создание. Сохранение предыдущего ответа — отдельное свойство. |
| Optimistic concurrency | [UpdatedAt token](../../backend/src/MathArchive.Infrastructure/Persistence/DocumentConfiguration.cs#L30) позволяет EF обнаружить запись с прежней версией. |
| Database transactions | [WithStoredFileLockAsync](../../backend/src/MathArchive.Infrastructure/Persistence/DocumentRepository.cs#L167) связывает lock, DB writes и commit. Потоковая запись файла предшествует транзакции. |
| Shared storage | [Документный том](../../compose.local-scale.yml#L24) делает одинаковые bytes видимыми трём процессам, которые читают один DB reference. |
| Eventual consistency | [RAG state Pending](../../backend/src/MathArchive.Infrastructure/Persistence/DocumentRepository.cs#L227) сохраняется с документом, а обработка отложена до включённого worker. Для orphan files сходимость зависит от последующей успешной ручной очистки. |
| Compensating operations | [PersistNewFileAsync](../../backend/src/MathArchive.Application/Documents/DocumentService.cs#L284) удаляет новый объект после подтверждённого отказа записи в БД. |
| Ambiguous commits | [LostCommitAcknowledgement test](../../backend/tests/MathArchive.Application.Tests/Integration/DocumentConcurrencyIntegrationTests.cs#L239) моделирует состояние, когда клиент не получил подтверждение, а документ уже существует. |
| Observability | [Instance header](../../backend/src/MathArchive.Api/Program.cs#L277) и [traceId](../../backend/src/MathArchive.Api/Errors/GlobalExceptionHandler.cs#L89) связывают HTTP-ответ с процессом и запросом. Причину конфликта устанавливают дополнительные данные. |
| Business invariant testing | [AssertCountsAsync и AssertDownloadAsync](../../backend/tests/MathArchive.Application.Tests/Integration/DocumentConcurrencyIntegrationTests.cs#L291) проверяют единственную строку, ожидаемый объект и доступные bytes вместе с HTTP status. |

## 12. Подготовка к интервью

### Обзор на 60 секунд

У MathArchive есть локальный профиль из трёх ASP.NET Core API за Nginx. Все API используют одну PostgreSQL и один Docker volume, поэтому авторизация и скачивание работают при смене реплики. При загрузке API сначала пишет уникальный объект и считает SHA-256. Для reviewed upload оно берёт в PostgreSQL transaction-scoped locks по hash и filename и проверяет дубликаты в нужной области классов. Повторный create с тем же `uploadId` защищён primary key, а update и delete используют `UpdatedAt` как optimistic concurrency token. Файловая запись и DB commit имеют отдельные гарантии. При определённом отказе новый файл удаляется, при неизвестном исходе сохраняется до сверки. Локальные тесты подтверждают этот путь, а production остаётся одноинстансным. Для дальнейшего scale-out отдельно решаются storage, Google flow state и background workers.

### Техническое объяснение на пять минут

1. **Около минуты. Топология и старт.** Покажите три контейнера с независимыми scope и общий PostgreSQL, затем объясните, зачем `migrate` завершается до старта реплик. Сопоставьте порты 8180 и 8181–8183. Скажите, что `X-Instance-Id` описывает реплику, отправившую ответ, и что downstream keep-alive не даёт session affinity. [Разделы 1–3](#1-локальная-инфраструктура).
2. **Около минуты. Путь записи.** Ведите по `AdminDocumentsController.Create` → `DocumentService.CreateAsync` → `LocalFileStorage.SaveAsync` → `DocumentRepository.WithStoredFileLockAsync`. Укажите, где уже существует файл, когда начинается транзакция и почему после ожидания reviewed lock SELECT видит commit победителя. Отделите `SaveChangesAsync` от финального commit. [Разделы 4–5](#4-создание-документа-от-http-до-commit).
3. **Около минуты. Конфликты.** Разберите три коротких примера: один UUID с разными bytes, два UUID с одинаковыми bytes и два PUT со старым `UpdatedAt`. Объясните, когда `409` появляется до INSERT и когда он приходит из PostgreSQL или EF. Уточните, что повтор с тем же ID не воспроизводит прежний успешный ответ. [Раздел 6](#6-три-механизма-согласованности).
4. **Около минуты. Failure semantics.** Воспроизведите два состояния после write: определённый rollback и потерянное подтверждение commit. В первом случае безопасно удалить свой staged object. Во втором существующая ссылка может уже обслуживаться, поэтому объект сохраняется. Покажите, как manual audit проверяет ссылки под тем же lock. [Раздел 8](#8-postgresql-и-файловое-хранилище).
5. **Около минуты. Доказательства и границы.** Назовите результаты RaceLab как наблюдаемый агрегат и отделите их от проверок источника `409` в контролируемых сценариях. Обсудите health checks, отказ одной реплики, общий volume на одном Docker host и локальные counters и workers. [Раздел 7](#7-что-показывают-результаты-racelab), [разделы 9–10](#9-готовность-компонентов-к-горизонтальному-масштабированию).

### 15 вопросов и ответов

1. **Почему `static SemaphoreSlim` перестал подходить для reviewed uploads?** `static` действует в процессе. У двух Kestrel были бы две очереди, поэтому одна и та же проверка отсутствия строки могла пройти одновременно. Advisory lock координируется PostgreSQL. [Locks](../../backend/src/MathArchive.Infrastructure/Persistence/DocumentRepository.cs#L167).
2. **Какой компонент определяет, кто будет обслуживать запрос?** Nginx выбирает upstream по round-robin при одинаковом весе. Прямой порт выбирает реплику заранее. [nginx.conf](../../local-scale/nginx.conf#L1), [Compose ports](../../compose.local-scale.yml#L73).
3. **Может ли Nginx повторить POST после потери ответа?** После отправки запроса upstream для POST профиль не включает разрешение `non_idempotent`. До передачи запроса переход к следующему backend возможен. [Настройка](../../local-scale/nginx.conf#L18), [retry semantics](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_next_upstream).
4. **Как по HTTP определить реплику?** Считать `X-Instance-Id` и коррелировать её с `traceId` при ошибке. Header выдаёт приложение в `LocalReplicas`. [Program.cs](../../backend/src/MathArchive.Api/Program.cs#L277).
5. **Как устроено владение lock?** Транзакция PostgreSQL владеет lock по паре integer keys. Lock освобождается при завершении транзакции, без явного unlock. [Repository](../../backend/src/MathArchive.Infrastructure/Persistence/DocumentRepository.cs#L167).
6. **Почему reviewed locks два и зачем сортировка?** Возможен конфликт как по hash, так и по filename. Общая сортировка lock IDs делает порядок захвата одинаковым для всех клиентов и уменьшает риск циклов. [LockReviewedUploadAsync](../../backend/src/MathArchive.Infrastructure/Persistence/DocumentRepository.cs#L188).
7. **Почему проверка после lock видит ранее сохранённую запись?** В `ReadCommitted` следующий SELECT использует снимок на начало этого SQL statement. Если предыдущий владелец lock успешно сделал commit, строка уже видна. [Транзакция и SELECT](../../backend/src/MathArchive.Infrastructure/Persistence/DocumentRepository.cs#L140), [PostgreSQL](https://www.postgresql.org/docs/16/transaction-iso.html#XACT-READ-COMMITTED).
8. **Можно ли поставить unique index на hash?** Глобальная уникальность меняет бизнес-правило ordinary uploads. Doc PK уже обеспечивает уникальность UUID, а reviewed predicate учитывает grade, имя и legacy size. [DocumentConfiguration](../../backend/src/MathArchive.Infrastructure/Persistence/DocumentConfiguration.cs#L26), [predicate](../../backend/src/MathArchive.Application/Documents/DocumentService.cs#L122).
9. **Даёт ли `uploadId` exactly-once?** Он предотвращает повторный insert существующего ID. Клиент может получить неоднозначный результат при обрыве, а повтор возвращает конфликт вместо сохранённого успешного ответа. [Контракт retries](../document-persistence.md#upload-policy).
10. **Как update защищается от stale form?** Форма отправляет исходный `expectedUpdatedAt`. EF дополнительно проверяет версию, прочитанную текущим запросом, при самой записи. [Форма](../../frontend/math-archive-web/src/pages/admin/DocumentFormPage.tsx#L85), [сервис](../../backend/src/MathArchive.Application/Documents/DocumentService.cs#L155).
11. **Что остаётся доступным при проигравшем replace?** Текущая DB-ссылка не меняется из-за проигравшего write. Компенсация относится к его новому объекту. Удаление прежнего объекта выполняется после успешной замены и проверки ссылок. [UpdateAsync](../../backend/src/MathArchive.Application/Documents/DocumentService.cs#L194), [cleanup](../../backend/src/MathArchive.Application/Documents/DocumentService.cs#L315).
12. **Почему при неизвестном исходе commit сохраняется файл?** PostgreSQL мог завершить commit до сетевой ошибки. Удаление нового объекта могло бы создать битую DB-ссылку. Сохранение допускает orphan, который позже проверяет audit. [CommitUnknown](../../backend/src/MathArchive.Infrastructure/Persistence/DocumentRepository.cs#L178), [catch-фильтр](../../backend/src/MathArchive.Application/Documents/DocumentService.cs#L299).
13. **Как два API принимают одну student cookie?** У них одинаковый key ring и application name, а проверка session version обращается к PostgreSQL. Отзыв в одном процессе виден остальным. [StudentAuthentication](../../backend/src/MathArchive.Api/Auth/StudentAuthentication.cs#L13).
14. **Почему фоновые jobs отключены в локальном профиле?** Например, RAG gate локален, а persisted pending rows видят все процессы. Без общего claim или отдельного worker запуск трёх одинаковых job loops добавил бы конкурентных исполнителей. [Локальный gate](../../backend/src/MathArchive.Infrastructure/Assistant/RagIndexer.cs#L19), [ограничение регистрации](../../backend/src/MathArchive.Infrastructure/DependencyInjection.cs#L79).
15. **Что на самом деле доказывает результат RaceLab «один 201 и четыре 409»?** Предоставленный агрегат показывает один успех и четыре ожидаемых отказа на нескольких репликах. Причину каждого `409` устанавливают multipart fields и trace. Контролируемые тесты отдельно показывают checked duplicates и PK collisions, а также проверяют состояние БД и bytes. [Reviewed test](../../backend/tests/MathArchive.Application.Tests/Integration/DocumentConcurrencyIntegrationTests.cs#L27), [same-ID test](../../backend/tests/MathArchive.Application.Tests/Integration/DocumentConcurrencyIntegrationTests.cs#L127).
