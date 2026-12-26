using MathArchive.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace MathArchive.Infrastructure.Migrations;

[DbContext(typeof(MathArchiveDbContext))]
[Migration("20261225130000_AddAiTariffSnapshots")]
public sealed class AddAiTariffSnapshots : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<string>("PricingQuoteJson", "ai_usage_records", type: "jsonb", nullable: true);
        migrationBuilder.AddColumn<string>("PricingResultJson", "ai_usage_records", type: "jsonb", nullable: true);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropColumn("PricingQuoteJson", "ai_usage_records");
        migrationBuilder.DropColumn("PricingResultJson", "ai_usage_records");
    }
}
