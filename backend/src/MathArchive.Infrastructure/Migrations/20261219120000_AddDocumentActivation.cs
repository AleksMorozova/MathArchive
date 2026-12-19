using MathArchive.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace MathArchive.Infrastructure.Migrations;

[DbContext(typeof(MathArchiveDbContext))]
[Migration("20261219120000_AddDocumentActivation")]
public sealed class AddDocumentActivation : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<bool>("is_active", "documents", nullable: false, defaultValue: true);
        migrationBuilder.AddColumn<DateTimeOffset>("deactivated_at_utc", "documents", nullable: true);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropColumn("deactivated_at_utc", "documents");
        migrationBuilder.DropColumn("is_active", "documents");
    }
}
