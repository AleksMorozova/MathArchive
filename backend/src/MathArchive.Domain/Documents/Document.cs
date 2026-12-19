namespace MathArchive.Domain.Documents;

public sealed class Document
{
    private Document()
    {
    }

    public Document(
        string title,
        string? description,
        int? grade,
        string topic,
        DocumentType documentType,
        string originalFileName,
        string storedFileName,
        string contentType,
        long fileSize,
        DateTimeOffset createdAt, string? contentHash = null, Guid? id = null)
    {
        Id = id ?? Guid.NewGuid();
        Title = title.Trim();
        Description = string.IsNullOrWhiteSpace(description) ? null : description.Trim();
        Grade = grade;
        Topic = topic.Trim();
        DocumentType = documentType;
        OriginalFileName = originalFileName;
        StoredFileName = storedFileName;
        ContentType = contentType;
        FileSize = fileSize;
        ContentHash = contentHash;
        CreatedAt = createdAt;
        UpdatedAt = createdAt;
    }

    public Guid Id { get; private set; }
    public string Title { get; private set; } = string.Empty;
    public string? Description { get; private set; }
    public int? Grade { get; private set; }
    public string Topic { get; private set; } = string.Empty;
    public DocumentType DocumentType { get; private set; }
    public string OriginalFileName { get; private set; } = string.Empty;
    public string StoredFileName { get; private set; } = string.Empty;
    public string ContentType { get; private set; } = string.Empty;
    public string? ContentHash { get; private set; }
    public long FileSize { get; private set; }
    public DateTimeOffset CreatedAt { get; private set; }
    public DateTimeOffset UpdatedAt { get; private set; }
    public int DownloadCount { get; private set; }
    public bool IsActive { get; private set; } = true;
    public DateTimeOffset? DeactivatedAtUtc { get; private set; }

    public static System.Linq.Expressions.Expression<Func<Document, bool>> PublicVisibility { get; } =
        document => document.IsActive && (document.DocumentType != DocumentType.InteractiveTrainer || document.TrainerPublished);

    public bool TrainerPublished { get; private set; } = true;
    public void SetTrainerPublished(bool published) => TrainerPublished = DocumentType != DocumentType.InteractiveTrainer || published;
    public int[] TrainerGrades { get; private set; } = [];

    public void SetTrainerGrades(IEnumerable<int>? grades) => TrainerGrades = DocumentType == DocumentType.InteractiveTrainer
        ? (grades ?? []).Distinct().Order().ToArray() : [];

    public int DisplayOrder { get; private set; }

    public void UpdateMetadata(string title, string? description, int? grade, string topic, DocumentType documentType, DateTimeOffset updatedAt)
    {
        if (Grade != grade)
        {
            DisplayOrder = 0;
        }

        Title = title.Trim();
        Description = string.IsNullOrWhiteSpace(description) ? null : description.Trim();
        Grade = grade;
        Topic = topic.Trim();
        DocumentType = documentType;
        UpdatedAt = updatedAt;
    }

    public void ReplaceFile(string originalFileName, string storedFileName, string contentType, long fileSize, DateTimeOffset updatedAt, string? contentHash = null)
    {
        OriginalFileName = originalFileName;
        StoredFileName = storedFileName;
        ContentType = contentType;
        FileSize = fileSize;
        ContentHash = contentHash;
        UpdatedAt = updatedAt;
    }

    public void IncrementDownloadCount()
    {
        DownloadCount++;
    }

    public void SetDisplayOrder(int displayOrder)
    {
        if (displayOrder < 0)
        {
            throw new ArgumentOutOfRangeException(nameof(displayOrder));
        }

        DisplayOrder = displayOrder;
    }
}
