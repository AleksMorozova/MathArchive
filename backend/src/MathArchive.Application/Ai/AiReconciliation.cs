using System.Globalization;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace MathArchive.Application.Ai;

public sealed class AiReconciliationOptions
{
    public string? Organization { get; set; }
    public string? Project { get; set; }
    public DateOnly? From { get; set; }
    public DateOnly? ToExclusive { get; set; }
    public decimal AbsoluteToleranceUsd { get; set; } = 0.01m;
    public decimal RelativeTolerancePercent { get; set; } = 2m;

    public bool Confirms(AiReconciliationQuery query) =>
        query.Organization == Organization && query.Project is not null && query.Project == Project &&
        From <= query.From && ToExclusive >= query.ToExclusive;

    public AiReconciliationOptions Checked() =>
        AbsoluteToleranceUsd >= 0 && RelativeTolerancePercent is >= 0 and <= 100
            ? this : throw new InvalidOperationException("Invalid AI reconciliation tolerances.");
}

public sealed record AiBillingRow(DateOnly Day, string LineItem, string? Model, string? Operation,
    decimal Amount, decimal? Quantity, string? Unit);
public sealed record AiBillingReport(int Version, string Provider, string Organization, string? Project,
    DateOnly From, DateOnly ToExclusive, string Currency, string SourceReference, bool Complete,
    AiBillingRow[] Rows);
public enum AiImportState { Ready, Revision, Duplicate, Overlap, Invalid }
public sealed record AiBillingIssue(int? Row, string Code);
public sealed record AiImportPreview(AiImportState State, int ValidRows, int InvalidRows, int DuplicateRows,
    AiBillingIssue[] Issues, string? Checksum = null, string? SourceChecksum = null, Guid? CurrentRevisionId = null,
    Guid? ReportId = null, AiBillingSummary? Report = null);
public sealed record AiBillingSummary(string Provider, string Organization, string? Project, DateOnly From,
    DateOnly ToExclusive, string Currency, string SourceReference, bool Complete, decimal Amount, string[] Models, string[] Operations);
public sealed record AiParsedBilling(AiImportPreview Preview, AiBillingReport? Report);

public static partial class AiBillingImport
{
    public const int MaxBytes = 1_048_576;
    public const int MaxRows = 4000;
    public const int MaxRowsPerDay = 250;
    public const int MaxDays = 92;
    public const string Provider = "OpenAI";
    public static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        PropertyNameCaseInsensitive = false,
        MaxDepth = 8,
        Converters = { new JsonStringEnumConverter() }
    };

    [GeneratedRegex(@"^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$", RegexOptions.CultureInvariant)]
    private static partial Regex IdentifierPattern();
    [GeneratedRegex(@"(?:\bsk-(?:proj-|admin-)?[A-Za-z0-9_-]{12,}|\bBearer\s+)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex SecretPattern();

    public static bool Identifier(string? value) => value is not null && IdentifierPattern().IsMatch(value) && !SecretPattern().IsMatch(value);
    public static bool Label(string? value, int limit) => value is not null && value.Length <= limit &&
        value.Trim().Length > 0 && value == value.Trim() && !value.Any(char.IsControl) && !SecretPattern().IsMatch(value);
    public static bool Period(DateOnly from, DateOnly to) => from.Year >= 2000 && to.Year < 9999 &&
        to.DayNumber - from.DayNumber is > 0 and <= MaxDays;

    public static AiParsedBilling Parse(byte[] bytes)
    {
        if (bytes.Length is 0 or > MaxBytes) return Invalid("FileSize");
        AiBillingReport? report;
        AiBillingRow?[] rows;
        try
        {
            ReadOnlyMemory<byte> json = bytes;
            if (bytes.AsSpan().StartsWith(new byte[] { 239, 187, 191 })) json = json[3..];
            using var document = JsonDocument.Parse(json, new JsonDocumentOptions { MaxDepth = 8 });
            if (!UniqueProperties(document.RootElement)) return Invalid("DuplicateProperty");
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("complete", out _)
                || !root.TryGetProperty("rows", out var inputRows) || inputRows.ValueKind != JsonValueKind.Array)
                return Invalid("Format");
            if (inputRows.GetArrayLength() is 0 or > MaxRows) return Invalid("RowLimit");
            rows = inputRows.EnumerateArray().Select(ParseRow).ToArray();
            var header = JsonNode.Parse(root.GetRawText())!.AsObject();
            header.Remove("rows");
            report = header.Deserialize<AiBillingReport>(Json);
        }
        catch (JsonException) { return Invalid("Format"); }
        if (report is null || report.Version != 1 || report.Provider != Provider ||
            !Identifier(report.Organization) || (report.Project is not null && !Identifier(report.Project)) ||
            !Period(report.From, report.ToExclusive) || !Label(report.SourceReference, 160))
            return Invalid("ReportFields");
        if (report.Currency is not ("USD" or "EUR" or "GBP" or "CAD" or "JPY" or "UAH" or "AUD" or "CHF"))
            return Invalid("Currency");

        var seen = new HashSet<(DateOnly, string, string?, string?)>();
        var days = new HashSet<DateOnly>();
        var issues = new List<AiBillingIssue>();
        var accepted = new List<AiBillingRow>(rows.Length);
        var invalid = 0;
        var duplicates = 0;
        for (var i = 0; i < rows.Length; i++)
        {
            var row = rows[i];
            if (row is null || row.Day < report.From || row.Day >= report.ToExclusive ||
                !Label(row.LineItem, 160) || (row.Model is not null && !Label(row.Model, 120)) ||
                (row.Operation is not null && !Label(row.Operation, 80)) || !Amount(row.Amount) ||
                ((row.Quantity is null) != (row.Unit is null)) ||
                (row.Quantity is { } quantity && (!Amount(quantity) || !Label(row.Unit, 40))))
            {
                invalid++;
                issues.Add(new(i + 1, "RowFields"));
                continue;
            }
            if (!seen.Add((row.Day, row.LineItem, row.Model, row.Operation)))
            {
                duplicates++;
                issues.Add(new(i + 1, "DuplicateRow"));
                continue;
            }
            days.Add(row.Day);
            accepted.Add(row);
        }
        if (report.Complete && days.Count != report.ToExclusive.DayNumber - report.From.DayNumber)
            issues.Add(new(null, "MissingDays"));
        if (rows.OfType<AiBillingRow>().GroupBy(r => r.Day).Any(g => g.Count() > MaxRowsPerDay))
            issues.Add(new(null, "DailyRowLimit"));
        var summary = new AiBillingSummary(report.Provider, report.Organization, report.Project, report.From, report.ToExclusive,
            report.Currency, report.SourceReference, report.Complete, accepted.Sum(r => r.Amount),
            accepted.Select(r => r.Model).OfType<string>().Distinct().Order().ToArray(),
            accepted.Select(r => r.Operation).OfType<string>().Distinct().Order().ToArray());
        if (issues.Count != 0)
            return new(new(AiImportState.Invalid, accepted.Count, invalid, duplicates, issues.Take(40).ToArray(), Report: summary), null);

        var normalized = report with
        {
            Rows = accepted
                .OrderBy(r => r.Day).ThenBy(r => r.LineItem, StringComparer.Ordinal)
                .ThenBy(r => r.Model, StringComparer.Ordinal).ThenBy(r => r.Operation, StringComparer.Ordinal)
                .Select(r => r with { Amount = Normalize(r.Amount), Quantity = r.Quantity is { } q ? Normalize(q) : null }).ToArray()
        };
        // Identity is insensitive to ordering, decimal scale, whitespace and source-reference renaming.
        var checksum = Hash(JsonSerializer.SerializeToUtf8Bytes(normalized with { SourceReference = "" }, Json));
        return new(new(AiImportState.Ready, accepted.Count, 0, 0, [], checksum, Hash(bytes), Report: summary), normalized);
    }

    private static AiBillingRow? ParseRow(JsonElement row)
    {
        if (row.ValueKind != JsonValueKind.Object || !row.TryGetProperty("amount", out var amount) || !PlainDecimal(amount) ||
            (row.TryGetProperty("quantity", out var quantity) && quantity.ValueKind != JsonValueKind.Null && !PlainDecimal(quantity)))
            return null;
        try { return row.Deserialize<AiBillingRow>(Json); }
        catch (JsonException) { return null; }
    }

    private static bool PlainDecimal(JsonElement element)
    {
        if (element.ValueKind != JsonValueKind.Number) return false;
        var raw = element.GetRawText();
        if (raw.Contains('e', StringComparison.OrdinalIgnoreCase)) return false;
        var point = raw.IndexOf('.');
        return point < 0 || raw.TrimEnd('0').Length - point - 1 <= 12;
    }

    private static bool UniqueProperties(JsonElement element) => element.ValueKind switch
    {
        JsonValueKind.Object => UniqueObject(element),
        JsonValueKind.Array => element.EnumerateArray().All(UniqueProperties),
        _ => true
    };

    private static bool UniqueObject(JsonElement element)
    {
        var names = new HashSet<string>(StringComparer.Ordinal);
        return element.EnumerateObject().All(p => names.Add(p.Name) && UniqueProperties(p.Value));
    }

    private static bool Amount(decimal value) => value is >= -1_000_000_000_000m and <= 1_000_000_000_000m &&
        decimal.Round(value, 12) == value;
    private static decimal Normalize(decimal value) => decimal.Parse(value.ToString("0.############", CultureInfo.InvariantCulture),
        CultureInfo.InvariantCulture);
    private static string Hash(byte[] value) => Convert.ToHexString(SHA256.HashData(value));
    private static AiParsedBilling Invalid(string code) => new(new(AiImportState.Invalid, 0, 0, 0, [new(null, code)]), null);
}

public enum AiComparisonStatus { AwaitingProviderData, Matched, WithinTolerance, DiscrepancyDetected, IncompleteCoverage, NotComparable }
public enum AiReviewState { Unreviewed, Reviewed, Resolved }
public enum AiDiscrepancyCause
{
    Unexplained, MissingUsage, UnresolvedAttempt, UnsupportedPricing, MissingTariff, TariffChange, ModelAlias,
    CacheBilling, ProviderAdjustment, PeriodMismatch, ExternalActivity, ReportingDelay, Overlap, BudgetAdjustment
}
public sealed record AiReconciliationQuery(DateOnly From, DateOnly ToExclusive, string Organization, string? Project,
    string Provider = AiBillingImport.Provider, string? Model = null, string? Operation = null);
public sealed record AiLocalReconciliation(decimal? KnownUsd, int Operations, int Unknown, int MissingUsage, int Unresolved,
    int Legacy, decimal ActiveReservationUsd, decimal UnresolvedReservationUsd, decimal AdministrativeDeltaUsd,
    int MissingTariff, int UnpricedWithUsage);
public sealed record AiExternalAmount(string Currency, decimal Amount);
public sealed record AiReconciliationResult(AiComparisonStatus Status, AiLocalReconciliation? Local, AiExternalAmount[] External,
    decimal? SignedDifferenceUsd, decimal? AbsoluteDifferenceUsd, decimal? RelativeDifferencePercent, decimal? CoveragePercent,
    int CoveredDays, int RequestedDays, decimal AbsoluteToleranceUsd, decimal RelativeTolerancePercent,
    string[] Signals, Guid[] ReportIds);
public sealed record AiReconciliationRun(Guid Id, DateTimeOffset CreatedAt, string Actor, AiReconciliationQuery Query,
    AiReconciliationResult Result, AiReviewState ReviewState);
public sealed record AiReconciliationReview(Guid Id, DateTimeOffset CreatedAt, string Actor, AiReviewState Previous,
    AiReviewState State, AiDiscrepancyCause Cause, bool Confirmed, string Reason, string? Evidence);
public sealed record AiReviewCommand(Guid? PreviousReviewId, AiReviewState State, AiDiscrepancyCause Cause,
    bool Confirmed, string Reason, string? Evidence);
public sealed record AiReconciliationDetail(AiReconciliationRun Run, AiReconciliationReview[] Reviews);
public sealed record AiImportedReport(Guid Id, Guid? Supersedes, bool Active, DateTimeOffset ImportedAt, string Actor,
    string Checksum, string SourceChecksum, AiBillingSummary Summary, int RowCount);
public sealed record AiBillingEvidence(AiImportedReport Import, AiBillingRow[] Rows);
public sealed record AiReconciliationListQuery(DateOnly? From, DateOnly? ToExclusive, string? Provider, string? Organization,
    string? Project, string? Model, string? Operation, AiComparisonStatus? Status, int Page = 1);
public sealed record AiImportConfirmation(string Checksum, string SourceChecksum, Guid? CurrentRevisionId);

public static class AiReconciliationComparison
{
    public static AiReconciliationResult Compare(AiReconciliationQuery query, AiReconciliationOptions options,
        AiLocalReconciliation? local, IReadOnlyList<(Guid Id, AiBillingReport Report)> imports, DateOnly today)
    {
        options.Checked();
        var signals = new List<string>();
        var requested = query.ToExclusive.DayNumber - query.From.DayNumber;
        var covered = imports.Where(x => x.Report.Complete).Sum(x =>
            Math.Min(x.Report.ToExclusive.DayNumber, query.ToExclusive.DayNumber) -
            Math.Max(x.Report.From.DayNumber, query.From.DayNumber));
        var rows = imports.SelectMany(x => x.Report.Rows
            .Where(r => r.Day >= query.From && r.Day < query.ToExclusive).Select(r => (x.Report.Currency, Row: r))).ToArray();
        var missingDimension = rows.Any(x => (x.Row.Amount != 0 || x.Row.Quantity is not null) &&
            ((query.Model is not null && x.Row.Model is null) || (query.Operation is not null && x.Row.Operation is null)));
        var external = rows.Where(x => (query.Model is null || query.Model == x.Row.Model) &&
            (query.Operation is null || query.Operation == x.Row.Operation)).GroupBy(x => x.Currency)
            .Select(g => new AiExternalAmount(g.Key, g.Sum(x => x.Row.Amount))).OrderBy(x => x.Currency).ToArray();
        // An explicit complete partition with no matching line has a known zero for that dimension.
        var currencies = imports.Select(x => x.Report.Currency).Distinct().ToArray();
        var missingSelectedGroup = external.Length == 0 && local?.Operations > 0 &&
            (query.Model is not null || query.Operation is not null);
        if (external.Length == 0 && covered == requested && !missingDimension && !missingSelectedGroup && currencies.Length == 1)
            external = [new(currencies[0], 0)];

        if (local is null) signals.Add("UnattributedScope");
        if (imports.Count == 0) signals.Add("MissingProviderData");
        else if (covered < requested) signals.Add("PartialPeriod");
        if (query.ToExclusive > today) signals.Add("OpenUtcDay");
        if (currencies.Any(x => x != "USD")) signals.Add("CurrencyMismatch");
        if (missingDimension) signals.Add("MissingDimension");
        if (missingSelectedGroup && imports.Count != 0) signals.Add("MissingSelectedGroup");
        if (rows.Any(x => x.Row.Amount < 0)) signals.Add("SignedProviderLine");
        if (local?.MissingUsage > 0) signals.Add("MissingLocalUsage");
        if (local?.Unresolved > 0) signals.Add("UnresolvedLocalUsage");
        if (local?.Legacy > 0) signals.Add("LegacyAttribution");
        if (local?.MissingTariff > 0) signals.Add("MissingTariff");
        if (local?.UnpricedWithUsage > 0) signals.Add("UnpricedWithUsage");
        if (local is { AdministrativeDeltaUsd: not 0 }) signals.Add("BudgetAdjustment");
        if (local?.Unknown > 0) signals.Add("UnknownCost");
        var hasExternalActivity = rows.Any(x => (query.Model is null || query.Model == x.Row.Model) &&
            (query.Operation is null || query.Operation == x.Row.Operation) &&
            (x.Row.Amount != 0 || x.Row.Quantity is < 0 or > 0));
        if (local?.Operations == 0 && hasExternalActivity) signals.Add("NoLocalOperations");

        var comparable = local is not null && !missingDimension && currencies.All(x => x == "USD");
        var complete = covered == requested && query.ToExclusive <= today &&
            local is { Unknown: 0, MissingUsage: 0, Unresolved: 0 } && !signals.Contains("NoLocalOperations");
        var internalCost = local?.KnownUsd;
        decimal? difference = comparable && complete && external.Length == 1 ? external[0].Amount - internalCost : null;
        var absolute = difference.HasValue ? Math.Abs(difference.Value) : (decimal?)null;
        decimal? relative = difference.HasValue && internalCost > 0 ? difference.Value / internalCost * 100 : null;
        var status = !comparable ? AiComparisonStatus.NotComparable
            : imports.Count == 0 ? AiComparisonStatus.AwaitingProviderData
            : !difference.HasValue ? AiComparisonStatus.IncompleteCoverage
            : difference == 0 ? AiComparisonStatus.Matched
            : absolute <= options.AbsoluteToleranceUsd && relative.HasValue && Math.Abs(relative.Value) <= options.RelativeTolerancePercent
                ? AiComparisonStatus.WithinTolerance : AiComparisonStatus.DiscrepancyDetected;

        return new(status, local, external, difference, absolute, relative,
            local is { Operations: > 0 } ? (local.Operations - local.Unknown) * 100m / local.Operations : null,
            covered, requested, options.AbsoluteToleranceUsd, options.RelativeTolerancePercent, signals.ToArray(),
            imports.Select(x => x.Id).Order().ToArray());
    }

    public static bool CanReview(AiComparisonStatus status) => status is AiComparisonStatus.DiscrepancyDetected
        or AiComparisonStatus.IncompleteCoverage or AiComparisonStatus.NotComparable or AiComparisonStatus.AwaitingProviderData;

    public static bool CanTransition(AiReviewState previous, AiReviewState next) => (previous, next) is
        (AiReviewState.Unreviewed, AiReviewState.Reviewed) or (AiReviewState.Reviewed, AiReviewState.Resolved) or
        (AiReviewState.Reviewed, AiReviewState.Unreviewed) or (AiReviewState.Resolved, AiReviewState.Unreviewed);
}

