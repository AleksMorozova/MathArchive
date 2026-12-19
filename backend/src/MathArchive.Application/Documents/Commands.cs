using MathArchive.Application.Files;

namespace MathArchive.Application.Documents;

public sealed record CreateDocumentCommand(DocumentMetadata Metadata, UploadedFile File, string? ExpectedContentHash = null, Guid? UploadId = null);

public sealed record UpdateDocumentCommand(DocumentMetadata Metadata, UploadedFile? ReplacementFile, DateTimeOffset? ExpectedUpdatedAt = null, string? ExpectedContentHash = null);
