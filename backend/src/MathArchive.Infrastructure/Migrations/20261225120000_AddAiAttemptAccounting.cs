using MathArchive.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace MathArchive.Infrastructure.Migrations;

[DbContext(typeof(MathArchiveDbContext))]
[Migration("20261225120000_AddAiAttemptAccounting")]
public sealed class AddAiAttemptAccounting : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<int>("AttemptNumber", "ai_usage_records", type: "integer", nullable: true);
        migrationBuilder.AddColumn<DateTimeOffset>("CompletedAt", "ai_usage_records", type: "timestamp with time zone", nullable: true);
        migrationBuilder.AddColumn<DateTimeOffset>("DispatchedAt", "ai_usage_records", type: "timestamp with time zone", nullable: true);
        migrationBuilder.AddColumn<decimal>("InputRateUsd", "ai_usage_records", type: "numeric", nullable: true);
        migrationBuilder.AddColumn<Guid>("MaterialId", "ai_usage_records", type: "uuid", nullable: true);
        migrationBuilder.AddColumn<decimal>("OutputRateUsd", "ai_usage_records", type: "numeric", nullable: true);
        migrationBuilder.AddColumn<string>("Provider", "ai_usage_records", type: "character varying(32)", nullable: true);
        migrationBuilder.AddColumn<string>("ProviderRequestId", "ai_usage_records", type: "text", nullable: true);
        migrationBuilder.AddColumn<DateOnly>("ReservationDay", "ai_usage_records", type: "date", nullable: true);
        migrationBuilder.AddColumn<decimal>("ReservationUsd", "ai_usage_records", type: "numeric(18,8)", nullable: true);
        migrationBuilder.AddColumn<string>("ReturnedModel", "ai_usage_records", type: "text", nullable: true);
        migrationBuilder.AddColumn<DateTimeOffset>("IndexClaimUntil", "rag_index_states", nullable: true);
        migrationBuilder.AddColumn<DateTimeOffset>("PaidRetryApprovedAt", "rag_index_states", nullable: true);
        migrationBuilder.CreateIndex("IX_ai_usage_records_request_id", "ai_usage_records", "request_id");
        migrationBuilder.CreateIndex("IX_ai_usage_records_MaterialId", "ai_usage_records", "MaterialId");
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropColumn("IndexClaimUntil", "rag_index_states");
        migrationBuilder.DropColumn("PaidRetryApprovedAt", "rag_index_states");
        migrationBuilder.DropIndex("IX_ai_usage_records_request_id", "ai_usage_records");
        migrationBuilder.DropIndex("IX_ai_usage_records_MaterialId", "ai_usage_records");
        migrationBuilder.DropColumn("AttemptNumber", "ai_usage_records");
        migrationBuilder.DropColumn("CompletedAt", "ai_usage_records");
        migrationBuilder.DropColumn("DispatchedAt", "ai_usage_records");
        migrationBuilder.DropColumn("InputRateUsd", "ai_usage_records");
        migrationBuilder.DropColumn("MaterialId", "ai_usage_records");
        migrationBuilder.DropColumn("OutputRateUsd", "ai_usage_records");
        migrationBuilder.DropColumn("Provider", "ai_usage_records");
        migrationBuilder.DropColumn("ProviderRequestId", "ai_usage_records");
        migrationBuilder.DropColumn("ReservationDay", "ai_usage_records");
        migrationBuilder.DropColumn("ReservationUsd", "ai_usage_records");
        migrationBuilder.DropColumn("ReturnedModel", "ai_usage_records");
    }
}
