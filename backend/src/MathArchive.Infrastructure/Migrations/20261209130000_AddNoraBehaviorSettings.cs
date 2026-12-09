using MathArchive.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace MathArchive.Infrastructure.Migrations;

[DbContext(typeof(MathArchiveDbContext))]
[Migration("20261209130000_AddNoraBehaviorSettings")]
public sealed class AddNoraBehaviorSettings : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<string>("BehaviorMode", "nora_settings", type: "character varying(8)",
            maxLength: 8, nullable: false, defaultValue: "calm");
        migrationBuilder.AddColumn<bool>("AutonomousExploration", "nora_settings", nullable: false, defaultValue: true);
        migrationBuilder.AddColumn<bool>("HoverReaction", "nora_settings", nullable: false, defaultValue: true);
        migrationBuilder.AddColumn<bool>("SearchReaction", "nora_settings", nullable: false, defaultValue: true);
        migrationBuilder.AddColumn<bool>("DownloadReaction", "nora_settings", nullable: false, defaultValue: true);
        migrationBuilder.AddColumn<bool>("IdleSleep", "nora_settings", nullable: false, defaultValue: true);
        migrationBuilder.AddColumn<bool>("RecentMaterialsHint", "nora_settings", nullable: false, defaultValue: false);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropColumn("BehaviorMode", "nora_settings");
        migrationBuilder.DropColumn("AutonomousExploration", "nora_settings");
        migrationBuilder.DropColumn("HoverReaction", "nora_settings");
        migrationBuilder.DropColumn("SearchReaction", "nora_settings");
        migrationBuilder.DropColumn("DownloadReaction", "nora_settings");
        migrationBuilder.DropColumn("IdleSleep", "nora_settings");
        migrationBuilder.DropColumn("RecentMaterialsHint", "nora_settings");
    }
}
