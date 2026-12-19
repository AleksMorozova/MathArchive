using MathArchive.Domain.Documents;

namespace MathArchive.Application.Documents;

public sealed record DocumentDto(
    Guid Id,
    string Title,
    string? Description,
    int? Grade,
    string Topic,
    DocumentType DocumentType,
    string OriginalFileName,
    string ContentType,
    long FileSize,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt,
    int DownloadCount,
    int DisplayOrder, int[]? TrainerGrades = null, bool TrainerPublished = true, bool IsActive = true);

public sealed record PublicDocumentSitemapEntry(Guid Id, DateTimeOffset UpdatedAt);
