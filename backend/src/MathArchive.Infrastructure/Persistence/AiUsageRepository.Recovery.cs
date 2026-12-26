using System.Text.Json;
using System.Text.Json.Serialization;
using MathArchive.Application.Ai;
using MathArchive.Domain.AiUsage;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Npgsql;

namespace MathArchive.Infrastructure.Persistence;

public sealed partial class AiUsageRepository
{
    private static readonly JsonSerializerOptions EvidenceJson = new(JsonSerializerDefaults.Web)
    {
        Converters = { new JsonStringEnumConverter() }
    };
    private static readonly TimeSpan[] SettlementBackoff = [TimeSpan.FromMilliseconds(75), TimeSpan.FromMilliseconds(225)];

    public async Task<bool> PersistCompletionAsync(Guid id, AiAttemptCompletion completion)
    {
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        for (var attempt = 0; ; attempt++)
        {
            try
            {
                if (attempt != 0) await Task.Delay(SettlementBackoff[attempt - 1], deadline.Token);
                return await FinalizeAsync(id, completion, deadline.Token);
            }
            catch (Exception ex) when (attempt < SettlementBackoff.Length && !deadline.IsCancellationRequested && IsTransient(ex))
            {
                AiTelemetry.Event("settlement_retry");
            }
            catch (Exception ex)
            {
                logger.LogWarning("Settlement write failed for AI attempt {AttemptId} ({ErrorType})", id, ex.GetType().Name);
                break;
            }
        }

        // A fresh, bounded write can succeed when the ledger transition itself is rejected.
        // A complete PostgreSQL outage can still prevent both writes.
        using var stageDeadline = new CancellationTokenSource(TimeSpan.FromSeconds(2));
        try
        {
            await using var scope = scopes.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<MathArchiveDbContext>();
            var candidate = db.AiUsageRecords.Where(x => x.Id == id && x.DispatchedAt != null);
            if (await candidate.AnyAsync(x => x.SettlementEvidenceId == completion.EvidenceId &&
                    x.SettlementEvidenceId != null, stageDeadline.Token))
                return true;
            var payload = JsonSerializer.Serialize(completion, EvidenceJson);
            var updated = await candidate.Where(x => x.PendingCompletionJson == null &&
                    (completion.EvidenceId == null || x.SettlementEvidenceId != completion.EvidenceId))
                .ExecuteUpdateAsync(s => s.SetProperty(x => x.PendingCompletionJson, payload)
                    .SetProperty(x => x.PendingCompletionRetryAt, clock.UtcNow), stageDeadline.Token);
            AiTelemetry.Event(updated == 1 ? "settlement_evidence_staged" : "settlement_evidence_not_staged");
            if (updated == 0)
            {
                if (await candidate.AnyAsync(x => x.SettlementEvidenceId == completion.EvidenceId &&
                        x.SettlementEvidenceId != null, stageDeadline.Token))
                    return true;
                logger.LogWarning("No pending settlement slot was available for AI attempt {AttemptId}", id);
            }
        }
        catch (Exception ex)
        {
            AiTelemetry.Event("settlement_evidence_unavailable");
            logger.LogError("Could not preserve pending evidence for AI attempt {AttemptId} ({ErrorType})", id, ex.GetType().Name);
        }
        return false;
    }

    internal async Task RecoverPendingCompletionsAsync(bool includeParked, CancellationToken stoppingToken)
    {
        var pending = dbContext.AiUsageRecords.Where(x => x.PendingCompletionJson != null);
        if (includeParked)
            await pending.Where(x => x.PendingCompletionRetryAt == null).ExecuteUpdateAsync(
                s => s.SetProperty(x => x.PendingCompletionRetryAt, clock.UtcNow), stoppingToken);

        var now = clock.UtcNow;
        var batch = await pending.Where(x => x.PendingCompletionRetryAt <= now).OrderBy(x => x.PendingCompletionRetryAt)
            .ThenBy(x => x.Id).Select(x => new { x.Id, Payload = x.PendingCompletionJson! }).Take(10).ToArrayAsync(stoppingToken);
        foreach (var item in batch)
        {
            bool recovered = false;
            DateTimeOffset? retryAt = null;
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(stoppingToken);
            deadline.CancelAfter(TimeSpan.FromSeconds(5));
            try
            {
                var completion = JsonSerializer.Deserialize<AiAttemptCompletion>(item.Payload, EvidenceJson)!;
                recovered = await FinalizeAsync(item.Id, completion, deadline.Token) ||
                    await HasRecordedLateEvidenceAsync(item.Id, completion.EvidenceId, deadline.Token);
            }
            catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
            {
                if (IsTransient(ex) || deadline.IsCancellationRequested) retryAt = clock.UtcNow.AddMinutes(5);
                logger.LogWarning("Pending settlement replay failed for AI attempt {AttemptId} ({ErrorType})",
                    item.Id, ex.GetType().Name);
            }

            // The original completion may win concurrently. Clear only this staged payload
            // after confirming it reached the canonical or late-evidence audit.
            await pending.Where(x => x.Id == item.Id && x.PendingCompletionJson == item.Payload)
                .ExecuteUpdateAsync(s => s.SetProperty(x => x.PendingCompletionJson, recovered ? null : item.Payload)
                    .SetProperty(x => x.PendingCompletionRetryAt, retryAt), stoppingToken);
            AiTelemetry.Event(recovered ? "settlement_evidence_replayed" :
                retryAt.HasValue ? "settlement_evidence_deferred" : "settlement_evidence_parked");
        }
    }

    private async Task<bool> HasRecordedLateEvidenceAsync(Guid id, Guid? evidenceId, CancellationToken ct)
    {
        if (evidenceId is null) return false;
        var audit = await dbContext.AiUsageRecords.AsNoTracking().Where(x => x.Id == id)
            .Select(x => new { x.LateEvidenceJson, x.LateEvidenceAmendmentJson, x.LateEvidenceConflictJson })
            .SingleOrDefaultAsync(ct);
        return audit is not null && ((audit.LateEvidenceJson is not null &&
            ReadLateObservation(audit.LateEvidenceJson).EvidenceId == evidenceId) ||
            ReadLateObservations(audit.LateEvidenceAmendmentJson).Concat(ReadLateObservations(audit.LateEvidenceConflictJson))
                .Any(x => x.EvidenceId == evidenceId));
    }

    private static bool IsTransient(Exception ex) => ex switch
    {
        NpgsqlException error => error.IsTransient,
        TimeoutException => true,
        DbUpdateException { InnerException: { } inner } => IsTransient(inner),
        _ => false
    };
}

