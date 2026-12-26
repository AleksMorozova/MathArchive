using MathArchive.Application.Ai;
using System.Security.Cryptography;
using System.Text;
using MathArchive.Application.Assistant;
using MathArchive.Domain.Assistant;
using MathArchive.Infrastructure.Auth;
using MathArchive.Infrastructure.Assistant;
using MathArchive.Infrastructure.Persistence;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace MathArchive.Api.Controllers;

[ApiController]
[Route("api/assistant")]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
public sealed class AssistantController(AssistantOrchestrator orchestrator, IAssistantStore store, IOptions<JwtOptions> jwt, ILogger<AssistantController> logger) : ControllerBase
{
    [HttpGet("status")]
    public async Task<object> Status(CancellationToken ct)
    {
        var settings = await store.GetSettingsAsync(ct);
        return new { settings.Enabled, settings.MaxPromptLength };
    }
    [HttpPost("query")]
    [RequestSizeLimit(32768)]
    public async Task<AssistantResult> Query(AssistantQuery query, CancellationToken ct)
    {
        var actor = User.FindFirst(System.Security.Claims.ClaimTypes.NameIdentifier)?.Value ??
            (User.Identity?.IsAuthenticated == true ? User.Identity.Name : null) ??
            HttpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown";
        // Daily pseudonym; never persist or expose a raw address. JWT secret remains server-side.
        var key = Encoding.UTF8.GetBytes(jwt.Value.SigningKey);
        var hash = Convert.ToHexString(HMACSHA256.HashData(key, Encoding.UTF8.GetBytes($"{DateTime.UtcNow:yyyy-MM-dd}:{actor}")));
        using var scope = logger.BeginScope(new Dictionary<string, object> { ["HttpTraceId"] = HttpContext.TraceIdentifier });
        var result = await orchestrator.QueryAsync(query, hash, ct);
        var response = Response;
        response.OnCompleted(async () =>
        {
            var delivered = !ct.IsCancellationRequested && response.StatusCode is >= 200 and < 300;
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
            try { await store.RecordDeliveryAsync(result.RequestId, delivered ? "ResponseCompleted" : "NotSent", timeout.Token); }
            catch (Exception ex) { logger.LogError(ex, "Assistant delivery record failed for {AssistantRequestId}", result.RequestId); }
        });
        return result;
    }
}

[ApiController]
[Authorize(Policy = "AdminOnly")]
[Route("api/admin/assistant")]
public sealed class AdminAssistantController(IAssistantStore store, IRagIndexer indexer, MathArchiveDbContext db,
    IOpenAiUsageCostCalculator pricing, IOptions<OpenAiOptions> openAi, AiUsageService usage, IAiBudgetRepository budgets,
    ILogger<AdminAssistantController> logger, IAiObservabilityRepository observability) : ControllerBase
{
    [HttpGet("settings")]
    public Task<AssistantOptions> Settings(CancellationToken ct) => store.GetSettingsAsync(ct);
    [HttpPut("settings")]
    public async Task<IActionResult> Settings(AssistantOptions settings, CancellationToken ct)
    {
        var previous = await store.GetSettingsAsync(ct);
        await store.SaveSettingsAsync(settings, ct);
        if (previous.DailyBudgetUsd != settings.DailyBudgetUsd || previous.MaxRequestCostUsd != settings.MaxRequestCostUsd ||
            !previous.Spending.Policies.SequenceEqual(settings.Spending.Policies) ||
            !previous.Spending.WarningThresholds.SequenceEqual(settings.Spending.WarningThresholds) ||
            previous.Spending.OutstandingWarningPercent != settings.Spending.OutstandingWarningPercent ||
            previous.Spending.StaleMinutes != settings.Spending.StaleMinutes)
            logger.LogInformation("AI budget settings updated by {Administrator}. Previous {PreviousBudget}; current {CurrentBudget}",
                User.Identity?.Name,
                System.Text.Json.JsonSerializer.Serialize(new { previous.DailyBudgetUsd, previous.MaxRequestCostUsd, previous.Spending }),
                System.Text.Json.JsonSerializer.Serialize(new { settings.DailyBudgetUsd, settings.MaxRequestCostUsd, settings.Spending }));
        return NoContent();
    }
    [HttpGet("daily-budget")]
    public async Task<object> Daily(CancellationToken ct)
    {
        var settings = await store.GetSettingsAsync(ct);
        var spend = await store.DailySpendAsync(DateOnly.FromDateTime(DateTime.UtcNow), ct);
        return new { budgetUsd = settings.DailyBudgetUsd, estimatedCommittedUsd = spend,
            remainingUsd = Math.Max(0, settings.DailyBudgetUsd - spend), exhausted = spend >= settings.DailyBudgetUsd,
            percentConsumed = settings.DailyBudgetUsd > 0 ? Math.Min(100, spend / settings.DailyBudgetUsd * 100) : 100,
            dayBoundary = "UTC", pricing = OpenAiPricingReadiness.Check(settings, openAi.Value, pricing, DateTimeOffset.UtcNow) };
    }
    [HttpGet("budgets")]
    public async Task<object> Budgets(DateOnly? day, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;
        var selected = day ?? AiBudgetSettings.UtcDay(now);
        if (selected.Year is < 2000 or > 9998 || selected > AiBudgetSettings.UtcDay(now))
            throw new AssistantException("Validation", "Обери поточну або минулу дату UTC.", 400);
        var settings = await store.GetSettingsAsync(ct);
        var views = await budgets.BudgetViewsAsync(selected, settings.Spending, now, ct);
        if (selected == AiBudgetSettings.UtcDay(now)) AiTelemetry.ObserveBudgets(views, now);
        return new { asOf = now, day = selected, thresholds = settings.Spending.WarningThresholds,
            staleMinutes = settings.Spending.StaleMinutes,
            materialEnvelope = openAi.Value.MaterialBudgetEnvelope?.IsValid() == true,
            posterEnvelope = openAi.Value.PosterBudgetEnvelope?.IsValid() == true,
            scopes = views };
    }

    [HttpGet("budgets/commitments")]
    public async Task<object> Commitments(int page = 1, bool resolved = false, CancellationToken ct = default)
    {
        var settings = await store.GetSettingsAsync(ct);
        return new { asOf = DateTimeOffset.UtcNow, staleMinutes = settings.Spending.StaleMinutes,
            items = await budgets.CommitmentsAsync(page, resolved, ct) };
    }

    [HttpPost("budgets/commitments/{id:guid}/resolve")]
    [RequestSizeLimit(8192)]
    public async Task<IActionResult> ResolveCommitment(Guid id, AiBudgetResolutionInput input, CancellationToken ct)
    {
        if (!input.IsValid())
            throw new AssistantException("Validation", "Вкажи підставу та потрібні докази для рішення.", 400);
        var actor = User.FindFirst(System.Security.Claims.ClaimTypes.NameIdentifier)?.Value ?? User.Identity?.Name;
        if (string.IsNullOrWhiteSpace(actor)) return Forbid();
        var settings = await store.GetSettingsAsync(ct);
        if (!await budgets.ResolveAsync(id, input, actor, DateTimeOffset.UtcNow, settings.Spending, ct))
            throw new AssistantException("Conflict", "Рішення недоступне для цієї спроби або її вже опрацьовано.", 409);
        logger.LogInformation("AI budget attempt {AttemptId} resolved by {Administrator} with {Action}", id, actor, input.Action);
        return NoContent();
    }

    [HttpPost("budgets/commitments/{id:guid}/accept-late-evidence")]
    [RequestSizeLimit(4096)]
    public async Task<IActionResult> AcceptLateEvidence(Guid id, AiLateAdjustmentInput input, CancellationToken ct)
    {
        if (!input.IsValid())
            throw new AssistantException("Validation", "Вкажи підставу та докази для коригування.", 400);
        var actor = User.FindFirst(System.Security.Claims.ClaimTypes.NameIdentifier)?.Value ?? User.Identity?.Name;
        if (string.IsNullOrWhiteSpace(actor)) return Forbid();
        if (!await budgets.ApplyLateAdjustmentAsync(id, input, actor, DateTimeOffset.UtcNow, ct))
            throw new AssistantException("Conflict", "Пізні дані не мають розрахунку або коригування вже виконано.", 409);
        logger.LogInformation("AI budget late evidence accepted for {AttemptId} by {Administrator}", id, actor);
        return NoContent();
    }

    [HttpGet("statistics")]
    public async Task<AssistantStatistics> Statistics(DateTimeOffset from, DateTimeOffset to, CancellationToken ct)
    {
        ValidateRange(from, to);
        using var timing = AiTelemetry.Measure("assistant_dashboard");
        var stats = await store.StatisticsAsync(from.ToUniversalTime(), to.ToUniversalTime(), ct);
        var start = from.ToUniversalTime();
        var end = to.ToUniversalTime();
        var operations = db.AiUsageRecords.Where(x => x.StartedAt >= start && x.StartedAt < end &&
            (x.Operation == "Embedding" || x.Operation == "RouterAgent" || x.Operation == "TutorAgent" ||
             x.Operation == "ExerciseAgent" || x.Operation == "VerifierAgent"));
        var settings = await store.GetSettingsAsync(ct);
        return stats with
        {
            Accounting = await AiUsageRepository.GetAccountingAsync(operations, ct, settings.Spending.StaleMinutes),
            Economics = await observability.AnalyzeRequestsAsync(start, end, settings.Spending.StaleMinutes, ct)
        };
    }
    [HttpGet("requests")]
    public async Task<object> Requests(DateTimeOffset from, DateTimeOffset to, int page = 1, CancellationToken ct = default)
    {
        ValidateRange(from, to);
        var rows = await store.RequestsAsync(from.ToUniversalTime(), to.ToUniversalTime(), page, ct);
        return rows.Select(x => new { x.Id, x.CreatedAt, queryPreview = x.Query.Length > 120 ? x.Query[..120] : x.Query,
            x.Grade, x.Intent, x.Status, x.InputTokens, x.OutputTokens, x.CostUsd, x.DurationMs });
    }
    [HttpGet("requests/{id:guid}")]
    public async Task<IActionResult> RequestDetails(Guid id, CancellationToken ct)
    {
        using var timing = AiTelemetry.Measure("request_detail", correlation: id);
        var row = await store.RequestAsync(id, ct);
        if (row is null) return NotFound(new ProblemDetails { Status = 404, Title = "Запит не знайдено" });
        var attempts = await usage.GetHistoryAsync(new(null, null, null, null, null, PageSize: 100, RequestId: id.ToString()), ct);
        return Ok(new
        {
            row.Id, row.CreatedAt, row.ActorHash, row.Query, row.Answer, row.Grade, row.Topic, row.Intent, row.Status,
            row.InputTokens, row.OutputTokens, row.CostUsd, row.DurationMs, row.ExecutionsJson,
            row.SourcesJson, row.Retries, row.RetrievedChunks, row.DeliveryOutcome, pricingAttempts = attempts.Items
        });
    }
    [HttpGet("rag/status")]
    public async Task<object> RagStatus(CancellationToken ct)
    {
        var states = db.Set<RagIndexState>();
        var settings = await store.GetSettingsAsync(ct);
        var staleBefore = DateTimeOffset.UtcNow.AddMinutes(-settings.Spending.StaleMinutes);
        var uncertain = RagPendingIndexer.UncertainIndexCalls(db);
        var rows = await (from d in db.Documents.AsNoTracking()
                          join s in states.AsNoTracking() on d.Id equals s.MaterialId into joined
                          from s in joined.DefaultIfEmpty()
                          orderby d.Title
                          select new { materialId = d.Id, d.Title, d.OriginalFileName, d.FileSize,
                              status = s == null || s.Status == RagIndexState.PendingVision ? "Pending" :
                                  s.Status == RagIndexState.IndexingVision ? "Indexing" : s.Status,
                              extractionMethod = s == null ? "" : s.ExtractionMethod,
                              extractionStatus = s == null ? "Pending" : s.ExtractionStatus,
                              extractedAt = s == null ? null : s.ExtractedAt,
                              extractionError = s == null ? null : s.ExtractionError,
                              accountingReview = s != null && s.Status != "Indexed" && uncertain.Any(call => call.MaterialId == d.Id &&
                                  (call.CompletedAt != null || call.StartedAt <= staleBefore) &&
                                  (s.PaidRetryApprovedAt == null || call.StartedAt >= s.PaidRetryApprovedAt)),
                              approved = s != null && s.ApprovedText != null }).ToArrayAsync(ct);
        var materials = rows.Select(x => new { x.materialId, x.Title, status = x.accountingReview ? "AccountingReview" : x.status, x.accountingReview, extractionMethod = x.approved ? "Teacher Approved" : x.extractionMethod, x.extractionStatus, x.extractedAt, x.extractionError,
            fileType = Path.GetExtension(x.OriginalFileName).ToLowerInvariant(),
            visionEligible = !x.approved && x.extractionStatus is not ("Extracted" or "NeedsReview" or "Approved") &&
                x.status is "NeedsText" or "Failed" && x.FileSize <= 10 * 1024 * 1024 &&
                Path.GetExtension(x.OriginalFileName).ToLowerInvariant() is ".pdf" or ".png" or ".jpg" or ".jpeg" or ".webp" or ".docx" or ".pptx" }).ToArray();
        var distribution = materials.GroupBy(x => x.fileType).Select(g => new { fileType = g.Key, total = g.Count(),
            nativeExtracted = g.Count(x => x.extractionStatus == "Extracted" && x.extractionMethod != "Vision/OCR"), indexed = g.Count(x => x.status == "Indexed"),
            needsText = g.Count(x => x.status == "NeedsText"), needsReview = g.Count(x => x.status == "NeedsReview"),
            failed = g.Count(x => x.status == "Failed"), pending = g.Count(x => x.status == "Pending"), visionCandidates = g.Count(x => x.visionEligible) }).ToArray();
        var pending = materials.Where(x => x.status != "Indexed").ToArray();
        var embedding = await db.AiUsageRecords.Where(x => x.Operation == "IndexEmbedding").GroupBy(x => 1)
            .Select(g => new { calls = g.Count(), tokens = g.Sum(x => (long)(x.InputTokens ?? 0)), costUsd = g.Sum(x => x.EstimatedCostUsd ?? 0) }).SingleOrDefaultAsync(ct);
        var accounting = await AiUsageRepository.GetAccountingAsync(
            db.AiUsageRecords.Where(x => x.Operation == "IndexEmbedding" || x.Operation == "IndexVision"), ct, settings.Spending.StaleMinutes);
        return new { accounting, indexedMaterials = await states.CountAsync(x => x.Status == "Indexed", ct),
            totalChunks = await db.Set<RagChunk>().CountAsync(ct), failedMaterials = await states.CountAsync(x => x.Status == "Failed", ct),
            lastIndexingTime = await states.MaxAsync(x => x.IndexedAt, ct),
            lastFullReindex = await db.Set<AssistantSetting>().Select(x => x.LastFullReindex).SingleOrDefaultAsync(ct), embedding, pending,
            totalMaterials = materials.Length, needsTextMaterials = materials.Count(x => x.status == "NeedsText"),
            needsReviewMaterials = materials.Count(x => x.status == "NeedsReview"), pendingMaterials = materials.Count(x => x.status == "Pending"),
            visionCandidates = materials.Count(x => x.visionEligible), distribution, materials };
    }
    [HttpPost("rag/reindex")]
    public async Task<IActionResult> Reindex(CancellationToken ct)
    {
        await indexer.ReindexAsync(RagExtractionMode.NativeOnly, ct);
        return NoContent();
    }
    [HttpPost("rag/pending")]
    public async Task<IActionResult> ScheduleMissing(CancellationToken ct)
    {
        await indexer.ScheduleMissingAsync(null, ct);
        return Accepted();
    }
    [HttpPost("rag/materials/{id:guid}/retry")]
    public async Task<IActionResult> Retry(Guid id, CancellationToken ct)
    {
        if (!await db.Documents.AnyAsync(x => x.Id == id, ct)) return NotFound();
        await indexer.ScheduleMissingAsync(id, ct);
        return Accepted();
    }
    [HttpPost("rag/vision")]
    public async Task<IActionResult> Vision(CancellationToken ct)
    {
        await indexer.ReindexAsync(RagExtractionMode.AllowVision, ct);
        return NoContent();
    }
    [HttpPost("rag/materials/{id:guid}/vision")]
    public async Task<IActionResult> Vision(Guid id, CancellationToken ct)
    {
        if (!await db.Documents.AnyAsync(x => x.Id == id, ct)) return NotFound();
        await indexer.ExtractVisionAsync(id, ct);
        return NoContent();
    }
    [HttpGet("rag/materials/{id:guid}/text")]
    public async Task<IActionResult> Text(Guid id, CancellationToken ct)
    {
        if (!await db.Documents.AnyAsync(x => x.Id == id, ct)) return NotFound();
        var state = await db.Set<RagIndexState>().AsNoTracking().SingleOrDefaultAsync(x => x.MaterialId == id, ct);
        var attempts = await usage.GetHistoryAsync(new(null, null, null, null, null, PageSize: 10, IndexedMaterialId: id), ct);
        return Ok(new { pricingAttempts = attempts.Items, text = state?.ApprovedText ?? state?.ExtractedText ?? "", state?.ApprovedText, state?.ExtractedText,
            extractionMethod = state?.ApprovedText is not null ? "Teacher Approved" : state?.ExtractionMethod,
            originalExtractionMethod = state?.ExtractionMethod, state?.ExtractionStatus, state?.ExtractedAt, state?.ExtractionError });
    }
    public sealed record ApprovedText(string Text);
    [HttpPut("rag/materials/{id:guid}/text")]
    public async Task<IActionResult> Text(Guid id, ApprovedText input, CancellationToken ct)
    {
        var settings = await store.GetSettingsAsync(ct);
        if (string.IsNullOrWhiteSpace(input.Text) || input.Text.Length > settings.MaxDocumentCharacters)
            throw new AssistantException("Validation", "Уведи текст у межах ліміту документа.", 400);
        await using (var tx = await db.Database.BeginTransactionAsync(ct))
        {
            // Match the indexer's document-then-state order, including the first approval of a legacy row.
            var document = await db.Documents.FromSqlInterpolated($"SELECT * FROM documents WHERE id = {id} FOR UPDATE")
                .AsNoTracking().SingleOrDefaultAsync(ct);
            if (document is null) return NotFound();
            var state = await db.Set<RagIndexState>().FindAsync([id], ct);
            if (state is null) db.Add(state = new RagIndexState { MaterialId = id });
            state.ApprovedText = input.Text.Trim();
            state.Status = "Pending";
            if (state.ExtractionMethod.Length == 0) state.ExtractionMethod = "Teacher Approved";
            state.ExtractionStatus = "Approved";
            state.ExtractionError = null;
            await db.SaveChangesAsync(ct);
            await tx.CommitAsync(ct);
        }
        await indexer.IndexAsync(id, false, ct);
        return NoContent();
    }
    private static void ValidateRange(DateTimeOffset from, DateTimeOffset to)
    {
        if (to <= from || to - from > TimeSpan.FromDays(366))
            throw new AssistantException("Validation", "Укажи коректний період до одного року.", 400);
    }
}
