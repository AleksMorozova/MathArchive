using System.Globalization;
using System.Security.Claims;
using System.Text;
using MathArchive.Application.Ai;
using MathArchive.Application.Assistant;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Options;

namespace MathArchive.Api.Controllers;

[ApiController]
[Authorize(Policy = "AdminOnly")]
[Route("api/admin/ai-usage/reconciliation")]
public sealed class AdminAiReconciliationController(IAiReconciliationStore store, IOptions<AiReconciliationOptions> options) : ControllerBase
{
    private const int RequestLimit = AiBillingImport.MaxBytes + 8192;

    [HttpGet("scope")]
    public AiReconciliationOptions Scope() => options.Value.Checked();

    [HttpPost("imports/preview")]
    [Consumes("multipart/form-data")]
    [RequestSizeLimit(RequestLimit)]
    [RequestFormLimits(MultipartBodyLengthLimit = AiBillingImport.MaxBytes, ValueCountLimit = 8, ValueLengthLimit = 256)]
    public async Task<AiImportPreview> Preview(IFormFile file, CancellationToken ct)
    {
        var preview = await store.PreviewAsync(await ParseAsync(file, ct), ct);
        if (preview.State == AiImportState.Invalid) AiTelemetry.Event("BillingImportInvalidPreview");
        if (preview.State == AiImportState.Duplicate) AiTelemetry.Event("BillingImportDuplicate");
        return preview;
    }

    [HttpPost("imports")]
    [Consumes("multipart/form-data")]
    [RequestSizeLimit(RequestLimit)]
    [RequestFormLimits(MultipartBodyLengthLimit = AiBillingImport.MaxBytes, ValueCountLimit = 8, ValueLengthLimit = 256)]
    public async Task<AiImportPreview> Import(IFormFile file, [FromForm] string checksum, [FromForm] string sourceChecksum,
        [FromForm] Guid? currentRevisionId, CancellationToken ct) =>
        await store.ImportAsync(await ParseAsync(file, ct), new(checksum, sourceChecksum, currentRevisionId), Actor(), ct);

    [HttpGet("imports")]
    public Task<AiImportedReport[]> Imports([FromQuery] AiReconciliationListQuery filter, CancellationToken ct) =>
        store.ReportsAsync(CheckFilter(filter), ct);

    [HttpGet("imports/{id:guid}")]
    public async Task<AiBillingEvidence> Evidence(Guid id, CancellationToken ct) =>
        await store.EvidenceAsync(id, ct) ?? throw Error("Імпортований звіт не знайдено.", 404);

    [HttpPost("runs")]
    [RequestSizeLimit(4096)]
    public Task<AiReconciliationRun> Run(AiReconciliationQuery query, CancellationToken ct)
    {
        if (query.Provider != AiBillingImport.Provider || !AiBillingImport.Identifier(query.Organization) ||
            (query.Project is not null && !AiBillingImport.Identifier(query.Project)) ||
            !AiBillingImport.Period(query.From, query.ToExclusive) ||
            (query.Model is not null && !AiBillingImport.Label(query.Model, 120)) ||
            (query.Operation is not null && !AiBillingImport.Label(query.Operation, 80)))
            throw Error("Перевірте постачальника, ідентифікатори, виміри та період звірки (до 92 днів).");
        return store.RunAsync(query, options.Value, Actor(), ct);
    }

    [HttpGet("runs")]
    public Task<AiReconciliationRun[]> Runs([FromQuery] AiReconciliationListQuery filter, CancellationToken ct) =>
        store.RunsAsync(CheckFilter(filter), ct);

    [HttpGet("runs/{id:guid}")]
    public async Task<AiReconciliationDetail> Detail(Guid id, CancellationToken ct) =>
        await store.DetailAsync(id, ct) ?? throw Error("Звірку не знайдено.", 404);

    [HttpPost("runs/{id:guid}/reviews")]
    [RequestSizeLimit(12288)]
    public Task<AiReconciliationReview> Review(Guid id, AiReviewCommand command, CancellationToken ct)
    {
        if (!Enum.IsDefined(command.State) || !Enum.IsDefined(command.Cause) ||
            !AiBillingImport.Label(command.Reason, 1000) ||
            (command.Evidence is not null && !AiBillingImport.Label(command.Evidence, 250)) ||
            (command.Confirmed && (command.Evidence is null || command.Cause == AiDiscrepancyCause.Unexplained)))
            throw Error("Додайте коректне пояснення. Для підтвердженої причини потрібне посилання на доказ.");
        return store.ReviewAsync(id, command, Actor(), ct);
    }

    [HttpGet("runs/{id:guid}/csv")]
    public async Task<FileContentResult> Export(Guid id, CancellationToken ct)
    {
        var run = (await Detail(id, ct)).Run;
        var q = run.Query;
        var r = run.Result;
        var lines = (r.External.Length == 0 ? new AiExternalAmount?[] { null } : r.External).Select(x => string.Join(",",
            Csv(q.Provider), Csv(q.Organization), Csv(q.Project), q.From.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
            q.ToExclusive.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture), Csv(q.Model), Csv(q.Operation), Csv(r.Status.ToString()),
            Csv(run.ReviewState.ToString()), Number(r.Local?.KnownUsd), Csv(x?.Currency), Number(x?.Amount),
            Number(r.SignedDifferenceUsd), Number(r.CoveragePercent)));
        const string header = "provider,organization,project,from_utc,to_utc_exclusive,model,operation,comparison,review," +
            "matharchive_usd,provider_currency,provider_amount,provider_minus_matharchive_usd,pricing_coverage_percent";
        return File(Encoding.UTF8.GetBytes(header + "\r\n" + string.Join("\r\n", lines) + "\r\n"),
            "text/csv; charset=utf-8", $"ai-reconciliation-{id:N}.csv");
    }

    internal static string Csv(string? value)
    {
        if (value is null) return "";
        var first = value.FirstOrDefault(character => !char.IsWhiteSpace(character) &&
            char.GetUnicodeCategory(character) != UnicodeCategory.Format);
        if (value.StartsWith('\t') || value.StartsWith('\r') || value.StartsWith('\n') ||
            "=+-@＝＋－＠".Contains(first))
            value = "'" + value;
        return "\"" + value.Replace("\"", "\"\"") + "\"";
    }

    private static string Number(decimal? value) => value?.ToString(CultureInfo.InvariantCulture) ?? "";

    private static async Task<AiParsedBilling> ParseAsync(IFormFile file, CancellationToken ct)
    {
        if (file.Length > AiBillingImport.MaxBytes) throw Error("Файл перевищує 1 МіБ.", 413);
        if (!string.Equals(Path.GetExtension(file.FileName), ".json", StringComparison.OrdinalIgnoreCase))
            throw Error("Підтримується лише нормалізований файл JSON.", 415);
        using var content = new MemoryStream((int)file.Length);
        await file.CopyToAsync(content, ct);
        return AiBillingImport.Parse(content.ToArray());
    }

    private static AiReconciliationListQuery CheckFilter(AiReconciliationListQuery filter)
    {
        if (filter.From >= filter.ToExclusive || filter.Page is < 1 or > 10000 ||
            (filter.Provider is not null && filter.Provider != AiBillingImport.Provider) ||
            (filter.Organization is not null && !AiBillingImport.Identifier(filter.Organization)) ||
            (filter.Project is not null && !AiBillingImport.Identifier(filter.Project)) ||
            (filter.Model is not null && !AiBillingImport.Label(filter.Model, 120)) ||
            (filter.Operation is not null && !AiBillingImport.Label(filter.Operation, 80)) ||
            (filter.Status.HasValue && !Enum.IsDefined(filter.Status.Value)))
            throw Error("Перевірте фільтри звірки.");
        return filter;
    }

    private string Actor() => User.FindFirstValue(ClaimTypes.NameIdentifier) ?? User.Identity?.Name ??
        throw Error("Не вдалося визначити адміністратора.", 403);
    private static AssistantException Error(string message, int status = 400) => new("AiReconciliation", message, status);
}

