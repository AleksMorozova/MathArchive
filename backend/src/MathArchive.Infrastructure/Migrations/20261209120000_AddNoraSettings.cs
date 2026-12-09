using MathArchive.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace MathArchive.Infrastructure.Migrations;

[DbContext(typeof(MathArchiveDbContext))]
[Migration("20261209120000_AddNoraSettings")]
public sealed class AddNoraSettings : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateTable(
            name: "nora_settings",
            columns: table => new
            {
                Id = table.Column<int>(type: "integer", nullable: false),
                IsEnabled = table.Column<bool>(type: "boolean", nullable: false),
                AppearanceMode = table.Column<string>(type: "character varying(12)", maxLength: 12, nullable: false),
                SelectedAppearance = table.Column<string>(type: "character varying(12)", maxLength: 12, nullable: false),
                SeasonalEffectsEnabled = table.Column<bool>(type: "boolean", nullable: false),
                UpdatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true)
            },
            constraints: table => table.PrimaryKey("PK_nora_settings", row => row.Id));

        migrationBuilder.InsertData("nora_settings",
            ["Id", "IsEnabled", "AppearanceMode", "SelectedAppearance", "SeasonalEffectsEnabled"],
            ["integer", "boolean", "character varying(12)", "character varying(12)", "boolean"],
            [1, true, "automatic", "default", true]);
    }

    protected override void Down(MigrationBuilder migrationBuilder) => migrationBuilder.DropTable("nora_settings");
}
