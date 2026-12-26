using MathArchive.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace MathArchive.Infrastructure.Migrations;

[DbContext(typeof(MathArchiveDbContext))]
[Migration("20261225150000_AddAiObservability")]
public sealed class AddAiObservability : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<long>("ProviderDurationMs", "ai_usage_records", type: "bigint", nullable: true);
        migrationBuilder.AddColumn<string>("RepeatReason", "ai_usage_records", type: "character varying(32)", nullable: true);
        migrationBuilder.AddColumn<string>("LateAdjustmentJson", "ai_usage_records", type: "jsonb", nullable: true);
        migrationBuilder.AddColumn<decimal>("LateAdjustmentUsd", "ai_usage_records", type: "numeric(18,8)", nullable: true);
        migrationBuilder.AddColumn<string>("LateEvidenceJson", "ai_usage_records", type: "jsonb", nullable: true);
        migrationBuilder.AddColumn<string>("DeliveryOutcome", "assistant_requests", type: "text", nullable: true);
        migrationBuilder.AddColumn<int>("ReusedEmbeddings", "assistant_requests", type: "integer", nullable: true);
        migrationBuilder.AddColumn<bool>("ReusedExtractedText", "assistant_requests", type: "boolean", nullable: true);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropColumn("ProviderDurationMs", "ai_usage_records");
        migrationBuilder.DropColumn("RepeatReason", "ai_usage_records");
        migrationBuilder.DropColumn("LateAdjustmentJson", "ai_usage_records");
        migrationBuilder.DropColumn("LateAdjustmentUsd", "ai_usage_records");
        migrationBuilder.DropColumn("LateEvidenceJson", "ai_usage_records");
        migrationBuilder.DropColumn("DeliveryOutcome", "assistant_requests");
        migrationBuilder.DropColumn("ReusedEmbeddings", "assistant_requests");
        migrationBuilder.DropColumn("ReusedExtractedText", "assistant_requests");
    }
}
