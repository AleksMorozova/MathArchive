using Microsoft.Extensions.Options;
using MathArchive.Application.Assistant;
using MathArchive.Application.Ai;
using MathArchive.Application.Common;
using MathArchive.Domain.AiUsage;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace MathArchive.Api.Controllers;

[ApiController]
[Authorize(Policy = "AdminOnly")]
[Route("api/admin/ai-usage")]
public sealed class AdminAiUsageController(AiUsageService service,
    IAiObservabilityRepository observability, IOptions<AiObservationOptions> observations) : ControllerBase
{
    [HttpGet("summary")]
    public Task<AiUsageSummary> Summary([FromQuery] DateTimeOffset? from, [FromQuery] DateTimeOffset? to,
        [FromQuery] AiRequestStatus? status, [FromQuery] string? model, [FromQuery] string? operation,
        CancellationToken cancellationToken) =>
        service.GetSummaryAsync(new AiUsageQuery(from, to, status, model, operation), cancellationToken);

    [HttpGet("observability")]
    public Task<AiOperationalAnalysis> Observability(DateTimeOffset? from, DateTimeOffset? to,
        AiRequestStatus? status, string? model, string? operation, CancellationToken ct)
    {
        if (from?.Year < 2000 || to?.Year < 2000 || from >= to)
            throw new AssistantException("Validation", "Перевір період звіту.", 400);
        return observability.AnalyzeAsync(new(from, to, status, model, operation), observations.Value, ct);
    }

    [HttpPost("recalculate-costs")]
    public Task<AiCostRecalculationResult> RecalculateCosts(CancellationToken cancellationToken) =>
        service.RecalculateMissingCostsAsync(cancellationToken);

    [HttpGet("history")]
    public Task<PagedResult<AiUsageItem>> History([FromQuery] DateTimeOffset? from, [FromQuery] DateTimeOffset? to,
        [FromQuery] AiRequestStatus? status, [FromQuery] string? model, [FromQuery] string? operation,
        [FromQuery] int page = 1, [FromQuery] int pageSize = 20, CancellationToken cancellationToken = default) =>
        service.GetHistoryAsync(new AiUsageQuery(from, to, status, model, operation, page, pageSize), cancellationToken);
}
