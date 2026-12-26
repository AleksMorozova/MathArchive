using MathArchive.Domain.Documents;
using Microsoft.EntityFrameworkCore;

namespace MathArchive.Infrastructure.Persistence;

public sealed class MathArchiveDbContext(DbContextOptions<MathArchiveDbContext> options) : DbContext(options)
{
    public DbSet<Document> Documents => Set<Document>();
    public DbSet<MathArchive.Domain.Analytics.AnalyticsEvent> AnalyticsEvents => Set<MathArchive.Domain.Analytics.AnalyticsEvent>();
    public DbSet<MathArchive.Domain.AiUsage.AiUsageRecord> AiUsageRecords => Set<MathArchive.Domain.AiUsage.AiUsageRecord>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.ApplyConfiguration(new DocumentConfiguration());
        MathArchive.Infrastructure.Testing.TestingModel.Configure(modelBuilder);
        MathArchive.Infrastructure.Assistant.AssistantModel.Configure(modelBuilder);
        modelBuilder.ApplyConfiguration(new AnalyticsEventConfiguration());
        modelBuilder.ApplyConfiguration(new AiUsageRecordConfiguration());
        AiReconciliationModel.Configure(modelBuilder);
        var nora = modelBuilder.Entity<MathArchive.Domain.Nora.NoraSettings>();
        nora.ToTable("nora_settings");
        nora.Property(x => x.Id).ValueGeneratedNever();
        nora.Property(x => x.AppearanceMode).HasMaxLength(12);
        nora.Property(x => x.SelectedAppearance).HasMaxLength(12);
        nora.Property(x => x.BehaviorMode).HasMaxLength(8);
    }
}
