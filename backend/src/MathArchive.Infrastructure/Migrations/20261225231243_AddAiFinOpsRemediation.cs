using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace MathArchive.Infrastructure.Migrations
{
    /// <inheritdoc />
    public partial class AddAiFinOpsRemediation : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "LateEvidenceAmendmentJson",
                table: "ai_usage_records",
                type: "jsonb",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "LateEvidenceConflictJson",
                table: "ai_usage_records",
                type: "jsonb",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "LegacyEstimateJson",
                table: "ai_usage_records",
                type: "jsonb",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "PendingCompletionJson",
                table: "ai_usage_records",
                type: "jsonb",
                nullable: true);

            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "PendingCompletionRetryAt",
                table: "ai_usage_records",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<Guid>(
                name: "SettlementEvidenceId",
                table: "ai_usage_records",
                type: "uuid",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_ai_usage_records_PendingCompletionRetryAt",
                table: "ai_usage_records",
                column: "PendingCompletionRetryAt",
                filter: "\"PendingCompletionJson\" IS NOT NULL");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_ai_usage_records_PendingCompletionRetryAt",
                table: "ai_usage_records");

            migrationBuilder.DropColumn(
                name: "LateEvidenceAmendmentJson",
                table: "ai_usage_records");

            migrationBuilder.DropColumn(
                name: "LateEvidenceConflictJson",
                table: "ai_usage_records");

            migrationBuilder.DropColumn(
                name: "LegacyEstimateJson",
                table: "ai_usage_records");

            migrationBuilder.DropColumn(
                name: "PendingCompletionJson",
                table: "ai_usage_records");

            migrationBuilder.DropColumn(
                name: "PendingCompletionRetryAt",
                table: "ai_usage_records");

            migrationBuilder.DropColumn(
                name: "SettlementEvidenceId",
                table: "ai_usage_records");
        }
    }
}
