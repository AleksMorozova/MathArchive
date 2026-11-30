using Microsoft.EntityFrameworkCore.Migrations;

namespace MathArchive.Infrastructure.Migrations;

public partial class AddDocumentContentHash : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<string>("content_hash", "documents", type: "character varying(64)",
            maxLength: 64, nullable: true);
        migrationBuilder.CreateIndex("ix_documents_content_hash", "documents", "content_hash");
        migrationBuilder.Sql("""
            CREATE INDEX ix_documents_lower_original_file_name ON documents (lower(original_file_name));
            CREATE INDEX ix_documents_unhashed_size ON documents (file_size) WHERE content_hash IS NULL;
            """);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("DROP INDEX ix_documents_lower_original_file_name; DROP INDEX ix_documents_unhashed_size;");
        migrationBuilder.DropIndex("ix_documents_content_hash", "documents");
        migrationBuilder.DropColumn("content_hash", "documents");
    }
}
