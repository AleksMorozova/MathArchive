using MathArchive.Domain.Documents;

namespace MathArchive.Api.Contracts.Documents;

public sealed class DocumentFormRequest
{
    public string Title { get; init; } = string.Empty;
    public string? Description { get; init; }
    public bool TrainerPublished { get; init; } = true;
    public int[] TrainerGrades { get; init; } = [];
    public int? Grade { get; init; }
    public string Topic { get; init; } = string.Empty;
    public DocumentType DocumentType { get; init; }
    [System.ComponentModel.DataAnnotations.RegularExpression("^[a-fA-F0-9]{64}$")]
    public string? ExpectedContentHash { get; init; }
    public DateTimeOffset? ExpectedUpdatedAt { get; init; }
    public Guid? UploadId { get; init; }
    public IFormFile? File { get; init; }
}
