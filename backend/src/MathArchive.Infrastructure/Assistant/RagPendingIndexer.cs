using MathArchive.Application.Assistant;
using MathArchive.Domain.Assistant;
using MathArchive.Domain.AiUsage;
using MathArchive.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace MathArchive.Infrastructure.Assistant;

// Single-instance, sequential processing of the existing persisted index states.
// Persisted pending and interrupted work survives restart.
public sealed class RagPendingIndexer(IServiceScopeFactory scopes, ILogger<RagPendingIndexer> logger) : BackgroundService
{
    private static readonly TimeSpan PollInterval = TimeSpan.FromSeconds(5);
    private static readonly TimeSpan DeferredInterval = TimeSpan.FromMinutes(1);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            var delay = PollInterval;
            try
            {
                await using var scope = scopes.CreateAsyncScope();
                delay = await ProcessPendingAsync(scope.ServiceProvider, stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { return; }
            catch (Exception ex) { logger.LogError(ex, "Pending RAG processing failed; persisted work will be retried"); }
            try { await Task.Delay(delay, stoppingToken); }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { return; }
        }
    }

    public static IQueryable<AiUsageRecord> UncertainIndexCalls(MathArchiveDbContext db) =>
        db.AiUsageRecords.Where(x => (x.Operation == "IndexVision" || x.Operation == "IndexEmbedding") &&
            x.DispatchedAt != null && (x.CompletedAt == null ||
                (x.Status != AiRequestStatus.Succeeded && (x.InputTokens == null || x.OutputTokens == null))));

    public static async Task<TimeSpan> ProcessPendingAsync(IServiceProvider services, CancellationToken ct)
    {
        var store = services.GetRequiredService<IAssistantStore>();
        var settings = await store.GetSettingsAsync(ct);
        if (!settings.RagEnabled || await store.DailySpendAsync(DateOnly.FromDateTime(DateTime.UtcNow), ct) >= settings.DailyBudgetUsd)
            return DeferredInterval;
        var db = services.GetRequiredService<MathArchiveDbContext>();
        var uncertainCalls = UncertainIndexCalls(db);
        var now = DateTimeOffset.UtcNow;
        var ids = await db.Set<RagIndexState>().AsNoTracking()
            .Where(state => state.IndexClaimUntil == null || state.IndexClaimUntil <= now)
            .Where(state => !uncertainCalls.Any(call => call.MaterialId == state.MaterialId &&
                (state.PaidRetryApprovedAt == null || call.StartedAt >= state.PaidRetryApprovedAt)))
            .Where(x => x.Status == "Pending" || x.Status == "Indexing" ||
                x.Status == RagIndexState.PendingVision || x.Status == RagIndexState.IndexingVision ||
                (x.Status == "Failed" && (x.ExtractionError == "DailyBudget" || x.ExtractionError == "Disabled")))
            .OrderBy(x => x.MaterialId).Select(x => x.MaterialId).Take(20).ToArrayAsync(ct);
        var indexer = services.GetRequiredService<IRagIndexer>();
        try
        {
            foreach (var id in ids) await indexer.IndexAsync(id, false, ct);
        }
        catch (AssistantException ex) when (ex.Category is "DailyBudget" or "Disabled")
        {
            // The next reservation can fail even when total spend is below the cap.
            return DeferredInterval;
        }
        return PollInterval;
    }
}
