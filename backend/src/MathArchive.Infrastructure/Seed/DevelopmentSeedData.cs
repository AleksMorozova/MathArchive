using System.Security.Cryptography;
using Microsoft.Extensions.Configuration;
using MathArchive.Domain.Documents;
using MathArchive.Infrastructure.Persistence;
using MathArchive.Infrastructure.Storage;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;

namespace MathArchive.Infrastructure.Seed;

public sealed class DevelopmentSeedData(
    IServiceProvider serviceProvider,
    IHostEnvironment environment,
    IConfiguration configuration,
    IOptions<LocalStorageOptions> storageOptions) : IHostedService
{
    public async Task StartAsync(CancellationToken cancellationToken)
    {
        if (!environment.IsDevelopment())
        {
            return;
        }

        using var scope = serviceProvider.CreateScope();
        var dbContext = scope.ServiceProvider.GetRequiredService<MathArchiveDbContext>();

        await dbContext.Database.MigrateAsync(cancellationToken);

        var initialize = !await dbContext.Documents.AnyAsync(cancellationToken);
        if (!initialize && !configuration.GetValue<bool>("DevelopmentSeed:ReconcileMetadata"))
        {
            return;
        }

        var storageRoot = Path.GetFullPath(storageOptions.Value.RootPath);
        Directory.CreateDirectory(storageRoot);

        var createdAt = DateTimeOffset.UtcNow.AddDays(-14);
        var seeds = new[]
        {
            new Seed("Формули скороченого множення", "Коротка добірка формул для повторення алгебри.", 7, "Алгебра", DocumentType.Formula, "formulas.pdf", "seed-formulas.pdf", createdAt),
            new Seed("Контрольна робота з алгебри", "Завдання для тематичного оцінювання.", 8, "Алгебра", DocumentType.Test, "algebra-test.pdf", "seed-algebra-test.pdf", createdAt.AddDays(2)),
            new Seed("Самостійна робота: лінійні рівняння", "Варіанти самостійної роботи з відповідями.", 7, "Лінійні рівняння", DocumentType.IndependentWork, "linear-equations.pdf", "seed-linear-equations.pdf", createdAt.AddDays(5)),
            new Seed("Основні властивості трикутників", "Теоретичний матеріал з геометрії.", 8, "Геометрія", DocumentType.Theory, "triangles.pdf", "seed-triangles.pdf", createdAt.AddDays(8)),
            new Seed("Підсумкова контрольна робота", "Підсумкові завдання за навчальний рік.", 9, "Повторення", DocumentType.Test, "final-test.pdf", "seed-final-test.pdf", createdAt.AddDays(10))
        };

        var names = seeds.Select(seed => seed.StoredFileName).ToArray();
        var existing = initialize ? Array.Empty<Document>() : await dbContext.Documents
            .Where(d => names.Contains(d.StoredFileName)).ToArrayAsync(cancellationToken);

        foreach (var seed in seeds)
        {
            var matches = existing.Where(d => d.StoredFileName == seed.StoredFileName).ToArray();
            if (matches.Length > 1) continue;
            var document = matches.SingleOrDefault();
            if (!initialize && (document is null || !seed.IsLegacyDocument(document)))
                continue;

            var path = Path.Combine(storageRoot, seed.StoredFileName);
            var expected = MinimalPdfBytes(seed.Title);
            if (initialize && !File.Exists(path))
                await File.WriteAllBytesAsync(path, expected, cancellationToken);

            // Never adopt an unrelated file or disguise missing or modified seed content.
            var file = new FileInfo(path);
            if (!file.Exists) continue;
            // Raw string literals can differ between LF and CRLF checkouts.
            if (file.Length != expected.Length)
                expected = MinimalPdfBytes(seed.Title, alternateLineEndings: true);
            if (file.Length != expected.Length)
                continue;

            var bytes = await File.ReadAllBytesAsync(path, cancellationToken);
            if (!bytes.AsSpan().SequenceEqual(expected))
                continue;

            var hash = Convert.ToHexString(SHA256.HashData(bytes));
            if (document is null)
            {
                dbContext.Documents.Add(new Document(seed.Title, seed.Description, seed.Grade, seed.Topic,
                    seed.Type, seed.OriginalFileName, seed.StoredFileName, "application/pdf",
                    bytes.LongLength, seed.CreatedAt, hash));
            }
            else if (document.ContentHash is null || document.ContentHash == hash)
            {
                document.ReplaceFile(document.OriginalFileName, document.StoredFileName,
                    document.ContentType, bytes.LongLength, document.UpdatedAt, hash);
            }
        }

        await dbContext.SaveChangesAsync(cancellationToken);
    }

    public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;

    private sealed record Seed(string Title, string Description, int Grade, string Topic, DocumentType Type,
        string OriginalFileName, string StoredFileName, DateTimeOffset CreatedAt)
    {
        public bool IsLegacyDocument(Document document) =>
            document.FileSize == 256 && document.OriginalFileName == OriginalFileName &&
            document.ContentType == "application/pdf" && document.Title == Title &&
            document.Description == Description && document.Grade == Grade &&
            document.Topic == Topic && document.DocumentType == Type;
    }

    private static byte[] MinimalPdfBytes(string title, bool alternateLineEndings = false)
    {
        var escapedTitle = title.Replace("(", "\\(", StringComparison.Ordinal).Replace(")", "\\)", StringComparison.Ordinal);
        var content = $"""
            %PDF-1.4
            1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
            2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
            3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >> endobj
            4 0 obj << /Length 64 >> stream
            BT /F1 18 Tf 72 720 Td ({escapedTitle}) Tj ET
            endstream endobj
            trailer << /Root 1 0 R >>
            %%EOF
            """;
        if (alternateLineEndings)
            content = content.ReplaceLineEndings(content.Contains("\r\n") ? "\n" : "\r\n");
        return System.Text.Encoding.UTF8.GetBytes(content);
    }
}
