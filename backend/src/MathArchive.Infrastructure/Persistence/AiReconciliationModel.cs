using MathArchive.Application.Ai;
using Microsoft.EntityFrameworkCore;

namespace MathArchive.Infrastructure.Persistence;

internal sealed class AiBillingImportRow
{
    public Guid Id { get; init; }
    public string Provider { get; init; } = "";
    public string Organization { get; init; } = "";
    public string ProjectKey { get; init; } = "";
    public DateOnly From { get; init; }
    public DateOnly ToExclusive { get; init; }
    public string Checksum { get; init; } = "";
    public string SourceChecksum { get; init; } = "";
    public Guid? Supersedes { get; init; }
    public bool Active { get; set; }
    public string Actor { get; init; } = "";
    public DateTimeOffset ImportedAt { get; init; }
    public string SummaryJson { get; init; } = "";
    public string RowsJson { get; init; } = "";
    public int RowCount { get; init; }
}

internal sealed class AiReconciliationRunRow
{
    public Guid Id { get; init; }
    public string Provider { get; init; } = "";
    public string Organization { get; init; } = "";
    public string? Project { get; init; }
    public DateOnly From { get; init; }
    public DateOnly ToExclusive { get; init; }
    public string? Model { get; init; }
    public string? Operation { get; init; }
    public DateTimeOffset CreatedAt { get; init; }
    public string Actor { get; init; } = "";
    public AiComparisonStatus Status { get; init; }
    public string ResultJson { get; init; } = "";
    public AiReviewState ReviewState { get; set; }
    public Guid? LastReviewId { get; set; }
}

internal sealed class AiReconciliationReviewRow
{
    public Guid Id { get; init; }
    public Guid RunId { get; init; }
    public Guid? PreviousReviewId { get; init; }
    public DateTimeOffset CreatedAt { get; init; }
    public string Actor { get; init; } = "";
    public AiReviewState Previous { get; init; }
    public AiReviewState State { get; init; }
    public AiDiscrepancyCause Cause { get; init; }
    public bool Confirmed { get; init; }
    public string Reason { get; init; } = "";
    public string? Evidence { get; init; }
}

internal static class AiReconciliationModel
{
    public static void Configure(ModelBuilder model)
    {
        var imports = model.Entity<AiBillingImportRow>();
        imports.ToTable("ai_billing_imports");
        imports.HasIndex(x => x.Checksum).IsUnique();
        imports.HasIndex(x => new { x.Provider, x.Organization, x.ProjectKey, x.From, x.ToExclusive })
            .IsUnique().HasFilter("\"Active\"");
        imports.HasOne<AiBillingImportRow>().WithMany().HasForeignKey(x => x.Supersedes).OnDelete(DeleteBehavior.Restrict);
        imports.Property(x => x.SummaryJson).HasColumnType("jsonb");
        imports.Property(x => x.RowsJson).HasColumnType("jsonb");

        var runs = model.Entity<AiReconciliationRunRow>();
        runs.ToTable("ai_reconciliation_runs");
        runs.HasIndex(x => x.CreatedAt);
        runs.Property(x => x.ResultJson).HasColumnType("jsonb");
        runs.Property(x => x.Status).HasConversion<string>();
        runs.Property(x => x.ReviewState).HasConversion<string>();

        var review = model.Entity<AiReconciliationReviewRow>();
        review.ToTable("ai_reconciliation_reviews");
        review.HasOne<AiReconciliationRunRow>().WithMany().HasForeignKey(x => x.RunId).OnDelete(DeleteBehavior.Restrict);
        review.HasOne<AiReconciliationReviewRow>().WithMany().HasForeignKey(x => x.PreviousReviewId).OnDelete(DeleteBehavior.Restrict);
        review.Property(x => x.Previous).HasConversion<string>();
        review.Property(x => x.State).HasConversion<string>();
        review.Property(x => x.Cause).HasConversion<string>();
    }
}

