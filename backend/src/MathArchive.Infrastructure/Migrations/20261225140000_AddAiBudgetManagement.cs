using MathArchive.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace MathArchive.Infrastructure.Migrations;

[DbContext(typeof(MathArchiveDbContext))]
[Migration("20261225140000_AddAiBudgetManagement")]
public sealed class AddAiBudgetManagement : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<string>("BudgetScope", "ai_usage_records", type: "character varying(32)", nullable: true);
        migrationBuilder.AddColumn<string>("BudgetResolutionAction", "ai_usage_records", type: "character varying(32)", nullable: true);
        migrationBuilder.AddColumn<string>("BudgetResolutionJson", "ai_usage_records", type: "jsonb", nullable: true);
        migrationBuilder.AddColumn<decimal>("BudgetAdjustmentUsd", "ai_usage_records", type: "numeric(18,8)", nullable: true);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropColumn("BudgetScope", "ai_usage_records");
        migrationBuilder.DropColumn("BudgetResolutionAction", "ai_usage_records");
        migrationBuilder.DropColumn("BudgetResolutionJson", "ai_usage_records");
        migrationBuilder.DropColumn("BudgetAdjustmentUsd", "ai_usage_records");
    }
}
