using System.Text;
using System.Text.Json;
using MathArchive.Application.Ai;

namespace MathArchive.Application.Tests;

public sealed class AiReconciliationTests
{
    private static readonly DateOnly Day = new(2026, 7, 1);
    private static readonly AiBillingRow One = new(Day, "input", "model", "TutorAgent", .125m, 200, "tokens");
    private static readonly AiReconciliationQuery Query = new(Day, Day.AddDays(1), "org-example", "proj-example");
    private static readonly AiReconciliationOptions Scope = new()
    {
        Organization = Query.Organization, Project = Query.Project, From = Day, ToExclusive = Day.AddDays(1)
    };

    [Fact]
    public void Import_uses_logical_checksum_and_detects_duplicates_even_if_cost_changed()
    {
        var another = One with { LineItem = "output", Amount = .375m };
        var original = Parse(Report(One, another));
        var reordered = Parse(Report(another, One with { Amount = .1250m }) with { SourceReference = "renamed" });
        Assert.Equal(AiImportState.Ready, original.Preview.State);
        Assert.Equal(2, original.Preview.ValidRows);
        Assert.Equal(.5m, original.Preview.Report!.Amount);
        Assert.Equal(original.Preview.Checksum, reordered.Preview.Checksum);
        Assert.NotEqual(original.Preview.SourceChecksum, reordered.Preview.SourceChecksum);
        Assert.NotEqual(original.Preview.Checksum, Parse(Report(One, another with { Amount = .4m })).Preview.Checksum);
        var duplicate = Parse(Report(One, One with { Amount = 2 }));
        Assert.Equal(1, duplicate.Preview.DuplicateRows);
        Assert.Null(duplicate.Report);
    }

    [Fact]
    public void Import_validates_currency_utc_coverage_decimal_shape_and_row_fields()
    {
        Assert.Equal("Currency", Assert.Single(Parse(Report(One) with { Currency = "XZZ" }).Preview.Issues).Code);
        Assert.Equal("MissingDays", Assert.Single(Parse(Report(One) with { ToExclusive = Day.AddDays(2) }).Preview.Issues).Code);
        Assert.Equal("DuplicateProperty", Assert.Single(AiBillingImport.Parse("""{"version":1,"version":1}"""u8.ToArray()).Preview.Issues).Code);
        var original = JsonSerializer.Serialize(Report(One, One with { LineItem = "output" }), AiBillingImport.Json);
        var invalid = AiBillingImport.Parse(Encoding.UTF8.GetBytes(original.Replace(
            "\"lineItem\":\"output\",\"model\":\"model\",\"operation\":\"TutorAgent\",\"amount\":0.125",
            "\"lineItem\":\"output\",\"model\":\"model\",\"operation\":\"TutorAgent\",\"amount\":0.000000000000000000000000000001")));
        Assert.Equal(1, invalid.Preview.ValidRows);
        Assert.Equal(1, invalid.Preview.InvalidRows);
        Assert.Equal(2, Assert.Single(invalid.Preview.Issues).Row);
        Assert.Equal(1, Parse(Report(One with { LineItem = "sk-proj-12345678901234567" })).Preview.InvalidRows);
        Assert.Null(AiBillingImport.Parse(new byte[AiBillingImport.MaxBytes + 1]).Report);
    }

    [Theory]
    [InlineData("1", "1", AiComparisonStatus.Matched)]
    [InlineData("1", "1.01", AiComparisonStatus.WithinTolerance)]
    [InlineData("1", "0.985", AiComparisonStatus.DiscrepancyDetected)]
    [InlineData("0.01", "0.015", AiComparisonStatus.DiscrepancyDetected)]
    [InlineData("0", "0.001", AiComparisonStatus.DiscrepancyDetected)]
    [InlineData("1", "0", AiComparisonStatus.DiscrepancyDetected)]
    [InlineData("0", "0", AiComparisonStatus.Matched)]
    public void Comparison_requires_both_tolerances_and_keeps_signed_and_absolute_differences(
        string localText, string externalText, AiComparisonStatus expected)
    {
        var local = decimal.Parse(localText, System.Globalization.CultureInfo.InvariantCulture);
        var external = decimal.Parse(externalText, System.Globalization.CultureInfo.InvariantCulture);
        var result = Compare(Local(local), Report(One with { Amount = external }));
        Assert.Equal(expected, result.Status);
        Assert.Equal(external - local, result.SignedDifferenceUsd);
        Assert.Equal(Math.Abs(external - local), result.AbsoluteDifferenceUsd);
        Assert.Equal(local == 0 ? null : (external - local) / local * 100, result.RelativeDifferencePercent);
        Assert.Equal(100m, result.CoveragePercent);
    }

    [Fact]
    public void Incomplete_or_unattributed_inputs_do_not_yield_a_financial_match()
    {
        var report = Report(One);
        Assert.Equal(AiComparisonStatus.AwaitingProviderData, Compare(Local(.125m)).Status);
        var incomplete = Compare(Local(.125m) with { Operations = 2, Unknown = 1, MissingUsage = 1 }, report);
        Assert.Equal(AiComparisonStatus.IncompleteCoverage, incomplete.Status);
        Assert.Equal(50m, incomplete.CoveragePercent);
        Assert.Null(incomplete.SignedDifferenceUsd);
        Assert.Equal(AiComparisonStatus.NotComparable, Compare(null, report).Status);
        Assert.Equal(AiComparisonStatus.NotComparable, Compare(Local(.125m), report with { Currency = "EUR" }).Status);
        Assert.Equal(AiComparisonStatus.IncompleteCoverage, Compare(Local(.125m), report with { Complete = false }).Status);
        Assert.Equal(AiComparisonStatus.IncompleteCoverage, Compare(Local(0) with { Operations = 0 }, report).Status);
        Assert.False(Scope.Confirms(Query with { Project = null }));
        Assert.False(Scope.Confirms(Query with { ToExclusive = Day.AddDays(2) }));
        var missingDimensions = AiReconciliationComparison.Compare(Query with { Model = "model" }, Scope, Local(.125m),
            [(Guid.NewGuid(), Report(One with { Model = null }))], Day.AddDays(1));
        Assert.Equal(AiComparisonStatus.NotComparable, missingDimensions.Status);
        Assert.Contains("MissingDimension", missingDimensions.Signals);
    }

    [Fact]
    public void Review_lifecycle_requires_review_before_resolution_and_can_reopen()
    {
        Assert.False(AiReconciliationComparison.CanReview(AiComparisonStatus.Matched));
        Assert.True(AiReconciliationComparison.CanReview(AiComparisonStatus.DiscrepancyDetected));
        Assert.False(AiReconciliationComparison.CanTransition(AiReviewState.Unreviewed, AiReviewState.Resolved));
        Assert.True(AiReconciliationComparison.CanTransition(AiReviewState.Unreviewed, AiReviewState.Reviewed));
        Assert.True(AiReconciliationComparison.CanTransition(AiReviewState.Reviewed, AiReviewState.Resolved));
        Assert.True(AiReconciliationComparison.CanTransition(AiReviewState.Resolved, AiReviewState.Unreviewed));
    }

    private static AiLocalReconciliation Local(decimal cost) => new(cost, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0);
    private static AiBillingReport Report(params AiBillingRow[] rows) =>
        new(1, "OpenAI", Query.Organization, Query.Project, Day, Day.AddDays(1), "USD", "example", true, rows);
    private static AiParsedBilling Parse(AiBillingReport report) =>
        AiBillingImport.Parse(JsonSerializer.SerializeToUtf8Bytes(report, AiBillingImport.Json));
    private static AiReconciliationResult Compare(AiLocalReconciliation? local, params AiBillingReport[] reports) =>
        AiReconciliationComparison.Compare(Query, Scope, local, reports.Select(x => (Guid.NewGuid(), x)).ToArray(), Day.AddDays(1));
}

