using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace MathArchive.Infrastructure.Migrations
{
    /// <inheritdoc />
    public partial class AddAiProviderReconciliation : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ai_billing_imports",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    Provider = table.Column<string>(type: "text", nullable: false),
                    Organization = table.Column<string>(type: "text", nullable: false),
                    ProjectKey = table.Column<string>(type: "text", nullable: false),
                    From = table.Column<DateOnly>(type: "date", nullable: false),
                    ToExclusive = table.Column<DateOnly>(type: "date", nullable: false),
                    Checksum = table.Column<string>(type: "text", nullable: false),
                    SourceChecksum = table.Column<string>(type: "text", nullable: false),
                    Supersedes = table.Column<Guid>(type: "uuid", nullable: true),
                    Active = table.Column<bool>(type: "boolean", nullable: false),
                    Actor = table.Column<string>(type: "text", nullable: false),
                    ImportedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    SummaryJson = table.Column<string>(type: "jsonb", nullable: false),
                    RowsJson = table.Column<string>(type: "jsonb", nullable: false),
                    RowCount = table.Column<int>(type: "integer", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ai_billing_imports", x => x.Id);
                    table.ForeignKey(
                        name: "FK_ai_billing_imports_ai_billing_imports_Supersedes",
                        column: x => x.Supersedes,
                        principalTable: "ai_billing_imports",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateTable(
                name: "ai_reconciliation_runs",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    Provider = table.Column<string>(type: "text", nullable: false),
                    Organization = table.Column<string>(type: "text", nullable: false),
                    Project = table.Column<string>(type: "text", nullable: true),
                    From = table.Column<DateOnly>(type: "date", nullable: false),
                    ToExclusive = table.Column<DateOnly>(type: "date", nullable: false),
                    Model = table.Column<string>(type: "text", nullable: true),
                    Operation = table.Column<string>(type: "text", nullable: true),
                    CreatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    Actor = table.Column<string>(type: "text", nullable: false),
                    Status = table.Column<string>(type: "text", nullable: false),
                    ResultJson = table.Column<string>(type: "jsonb", nullable: false),
                    ReviewState = table.Column<string>(type: "text", nullable: false),
                    LastReviewId = table.Column<Guid>(type: "uuid", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ai_reconciliation_runs", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "ai_reconciliation_reviews",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    RunId = table.Column<Guid>(type: "uuid", nullable: false),
                    PreviousReviewId = table.Column<Guid>(type: "uuid", nullable: true),
                    CreatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    Actor = table.Column<string>(type: "text", nullable: false),
                    Previous = table.Column<string>(type: "text", nullable: false),
                    State = table.Column<string>(type: "text", nullable: false),
                    Cause = table.Column<string>(type: "text", nullable: false),
                    Confirmed = table.Column<bool>(type: "boolean", nullable: false),
                    Reason = table.Column<string>(type: "text", nullable: false),
                    Evidence = table.Column<string>(type: "text", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ai_reconciliation_reviews", x => x.Id);
                    table.ForeignKey(
                        name: "FK_ai_reconciliation_reviews_ai_reconciliation_reviews_Previou~",
                        column: x => x.PreviousReviewId,
                        principalTable: "ai_reconciliation_reviews",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ai_reconciliation_reviews_ai_reconciliation_runs_RunId",
                        column: x => x.RunId,
                        principalTable: "ai_reconciliation_runs",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_ai_billing_imports_Checksum",
                table: "ai_billing_imports",
                column: "Checksum",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_ai_billing_imports_Provider_Organization_ProjectKey_From_To~",
                table: "ai_billing_imports",
                columns: new[] { "Provider", "Organization", "ProjectKey", "From", "ToExclusive" },
                unique: true,
                filter: "\"Active\"");

            migrationBuilder.CreateIndex(
                name: "IX_ai_billing_imports_Supersedes",
                table: "ai_billing_imports",
                column: "Supersedes");

            migrationBuilder.CreateIndex(
                name: "IX_ai_reconciliation_reviews_PreviousReviewId",
                table: "ai_reconciliation_reviews",
                column: "PreviousReviewId");

            migrationBuilder.CreateIndex(
                name: "IX_ai_reconciliation_reviews_RunId",
                table: "ai_reconciliation_reviews",
                column: "RunId");

            migrationBuilder.CreateIndex(
                name: "IX_ai_reconciliation_runs_CreatedAt",
                table: "ai_reconciliation_runs",
                column: "CreatedAt");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "ai_billing_imports");

            migrationBuilder.DropTable(
                name: "ai_reconciliation_reviews");

            migrationBuilder.DropTable(
                name: "ai_reconciliation_runs");
        }
    }
}
