using MathArchive.Application.Documents;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;

namespace MathArchive.Api.Controllers;

[ApiController]
[Authorize(Policy = "AdminOnly")]
[EnableRateLimiting("StorageReconciliation")]
[Route("api/admin/storage/reconciliation")]
public sealed class AdminLocalReconciliationController(LocalReconciliationService service) : ControllerBase
{
    // Bound disk work across requests on the single storage instance.
    private static readonly SemaphoreSlim BackfillSlot = new(1);

    [HttpPost("compare")]
    [RequestSizeLimit(256 * 1024)]
    public async Task<ActionResult<ReconciliationMatch[]>> Compare(LocalFileReference[] files, CancellationToken ct)
    {
        if (files.Length is < 1 or > LocalReconciliationService.BatchSize ||
            files.Any(file => !LocalReconciliationService.IsValid(file)) ||
            files.Select(file => file.Id).Distinct().Count() != files.Length)
        {
            ModelState.AddModelError(nameof(files), "Provide 1–100 valid files with distinct IDs.");
            return ValidationProblem(ModelState);
        }

        return Ok(await service.CompareAsync(files, ct));
    }

    [HttpPost("scope")]
    [RequestSizeLimit(1024)]
    public async Task<ActionResult<IReadOnlyList<ReconciliationMaterial>>> Scope(int?[] grades, CancellationToken ct)
    {
        if (grades.Length is < 1 or > 8 || grades.Any(grade => !LocalReconciliationService.IsGrade(grade)))
        {
            ModelState.AddModelError(nameof(grades), "Provide valid school grades or null for general materials.");
            return ValidationProblem(ModelState);
        }
        return Ok(await service.GetScopeAsync(grades.Distinct().ToArray(), ct));
    }

    [HttpPost("index")]
    [RequestSizeLimit(1024)]
    public async Task<ActionResult<HashBackfillResult>> Index([FromQuery] Guid? after, CancellationToken ct)
    {
        if (!await BackfillSlot.WaitAsync(0, ct))
            return Problem(statusCode: 409, detail: "Індексація файлів уже виконується.");
        try
        {
            return Ok(await service.BackfillAsync(after, ct));
        }
        finally
        {
            BackfillSlot.Release();
        }
    }
}
