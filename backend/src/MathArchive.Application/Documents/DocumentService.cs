using FluentValidation;
using FluentValidation.Results;
using MathArchive.Application.Common;
using MathArchive.Application.Files;
using MathArchive.Domain.Documents;
using Microsoft.Extensions.Logging;

namespace MathArchive.Application.Documents;

public sealed class DocumentService(
    IDocumentRepository documentRepository,
    IFileStorage fileStorage,
    IClock clock,
    IValidator<DocumentMetadata> metadataValidator,
    IValidator<UploadedFile> fileValidator,
    ILogger<DocumentService> logger,
    Microsoft.Extensions.Options.IOptions<TrainerOptions>? trainerOptions = null,
    ICreateDiagnostics? diagnostics = null)
{
    public async Task<PagedResult<DocumentDto>> SearchAsync(DocumentQueryParameters parameters, CancellationToken cancellationToken)
    {
        if (parameters.CreatedFrom.HasValue && parameters.CreatedTo.HasValue && parameters.CreatedFrom > parameters.CreatedTo)
        {
            throw new ValidationException([
                new FluentValidation.Results.ValidationFailure(nameof(parameters.CreatedTo),
                    "The end date must be on or after the start date.")
            ]);
        }

        var result = await documentRepository.SearchAsync(Normalize(parameters), cancellationToken);

        return new PagedResult<DocumentDto>(
            result.Items.Select(DocumentMapper.ToDto).ToList(),
            result.Page,
            result.PageSize,
            result.TotalCount,
            result.TotalPages);
    }

    public async Task<DocumentDto?> GetByIdAsync(Guid id, CancellationToken cancellationToken, bool includeNonPublic = false)
    {
        var document = await GetReadableDocumentAsync(id, includeNonPublic, cancellationToken);
        return document is null ? null : DocumentMapper.ToDto(document);
    }

    public Task<bool> SetActivationAsync(Guid id, bool isActive, CancellationToken ct) =>
        documentRepository.SetActivationAsync(id, isActive, clock.UtcNow, ct);

    public Task<IReadOnlyList<PublicDocumentSitemapEntry>> GetPublicSitemapAsync(CancellationToken ct) =>
        documentRepository.GetPublicSitemapAsync(ct);

    public Task<DocumentActivationCounts> GetActivationCountsAsync(CancellationToken ct) =>
        documentRepository.GetActivationCountsAsync(ct);

    private Task<Document?> GetReadableDocumentAsync(Guid id, bool admin, CancellationToken ct) =>
        admin ? documentRepository.GetByIdAsync(id, track: false, ct) : documentRepository.GetPublicByIdAsync(id, ct);

    public Task<IReadOnlyList<string>> GetTopicsAsync(CancellationToken cancellationToken, bool admin = false)
    {
        return documentRepository.GetTopicsAsync(cancellationToken, admin);
    }

    public async Task<IReadOnlyList<DocumentDto>> GetOrderForGradeAsync(int grade, CancellationToken cancellationToken)
    {
        ValidateOrderGrade(grade);
        var documents = await documentRepository.GetByGradeAsync(grade, track: false, cancellationToken);
        return documents.Select(DocumentMapper.ToDto).ToList();
    }

    public async Task<IReadOnlyList<DocumentDto>> ReorderForGradeAsync(
        int grade,
        IReadOnlyList<Guid>? documentIds,
        CancellationToken cancellationToken)
    {
        ValidateOrderGrade(grade);
        if (documentIds is null)
        {
            throw OrderValidation("documentIds", "Document IDs are required.");
        }

        if (documentIds.Count != documentIds.Distinct().Count())
        {
            throw OrderValidation("documentIds", "Document IDs must not contain duplicates.");
        }

        var documents = await documentRepository.GetByGradeAsync(grade, track: true, cancellationToken);
        var documentsById = documents.ToDictionary(document => document.Id);
        var invalidIds = documentIds.Where(id => !documentsById.ContainsKey(id)).ToList();
        if (invalidIds.Count > 0)
        {
            throw OrderValidation("documentIds", "Every document ID must exist and belong to the selected class.");
        }

        if (documentIds.Count != documents.Count)
        {
            throw OrderValidation("documentIds", "The order must include every document in the selected class exactly once.");
        }

        for (var index = 0; index < documentIds.Count; index++)
        {
            documentsById[documentIds[index]].SetDisplayOrder(index + 1);
        }

        await documentRepository.SaveChangesAsync(cancellationToken);
        return documentIds.Select(id => DocumentMapper.ToDto(documentsById[id])).ToList();
    }

    public async Task<DocumentDto> CreateAsync(CreateDocumentCommand command, CancellationToken cancellationToken)
    {
        if (command.UploadId == Guid.Empty)
            throw new ValidationException([new ValidationFailure("UploadId", "Upload ID must be a non-empty UUID.")]);

        await metadataValidator.ValidateAndThrowAsync(command.Metadata, cancellationToken);
        diagnostics?.Record("FileValidationStarted");
        await fileValidator.ValidateAndThrowAsync(command.File, cancellationToken);

        using var trainerFile = await TrainerHtml.ValidateAsync(command.Metadata.DocumentType, command.File, cancellationToken, trainerOptions?.Value.MaximumFileSize ?? TrainerHtml.MaximumSize);
        var file = trainerFile is null ? command.File : command.File with { Stream = trainerFile, ContentType = "text/html; charset=utf-8" };
        diagnostics?.Record("FileValidationCompleted");
        if (diagnostics is not null) await diagnostics.PauseAsync(CreateCheckpoint.BeforeFileStorage);
        diagnostics?.Record("StorageStarted");
        var storedFile = await fileStorage.SaveAsync(file.Stream, file.FileName, file.ContentType, cancellationToken);
        diagnostics?.Record("StorageCompleted", storedName: storedFile.StoredFileName, bytes: storedFile.FileSize);
        if (diagnostics is not null) await diagnostics.PauseAsync(CreateCheckpoint.AfterFileStorage);
        var document = new Document(
            command.Metadata.Title,
            command.Metadata.Description,
            command.Metadata.DocumentType == DocumentType.InteractiveTrainer ? command.Metadata.TrainerGrades!.Min() : command.Metadata.Grade,
            command.Metadata.Topic,
            command.Metadata.DocumentType,
            storedFile.OriginalFileName,
            storedFile.StoredFileName,
            storedFile.ContentType,
            storedFile.FileSize,
            AtDatabasePrecision(clock.UtcNow), storedFile.ContentHash, command.UploadId);

        document.SetTrainerGrades(command.Metadata.TrainerGrades);
        document.SetTrainerPublished(command.Metadata.TrainerPublished);
        diagnostics?.Record("DocumentPrepared", document.Id);
        await PersistNewFileAsync(storedFile, async () =>
        {
            if (command.ExpectedContentHash is { } expectedHash)
            {
                diagnostics?.Record("DuplicateCheckStarted");
                EnsureExpectedHash(storedFile, expectedHash);
                var name = storedFile.OriginalFileName.ToUpperInvariant();
                await documentRepository.LockReviewedUploadAsync(storedFile.ContentHash!, name, cancellationToken);
                var grades = command.Metadata.DocumentType == DocumentType.InteractiveTrainer
                    ? command.Metadata.TrainerGrades!.Select(x => (int?)x).ToArray() : [command.Metadata.Grade];
                var candidates = await documentRepository.GetReconciliationScopeAsync(
                    grades, cancellationToken, includeUnhashedSize: storedFile.FileSize);
                if (candidates.Any(candidate =>
                    (candidate.Hash is null && candidate.Size == storedFile.FileSize) ||
                    candidate.Hash == storedFile.ContentHash ||
                    string.Equals(candidate.FileName, storedFile.OriginalFileName, StringComparison.OrdinalIgnoreCase)))
                {
                    diagnostics?.Record("DuplicateFound");
                    throw new MaterialChangedException();
                }
                diagnostics?.Record("DuplicateCheckCompleted");
            }

            if (diagnostics is not null) await diagnostics.PauseAsync(CreateCheckpoint.BeforeDatabasePersistence);
            diagnostics?.Record("DatabasePersistenceStarted");
            documentRepository.Add(document);
            await documentRepository.SaveChangesAsync(cancellationToken);
            diagnostics?.Record("DatabasePersistenceCompleted");
            if (diagnostics is not null) await diagnostics.PauseAsync(CreateCheckpoint.AfterDatabasePersistence);
        }, cancellationToken);

        // The repository commits Pending together with the material. The hosted indexer
        // processes it independently, so paid AI work never delays or undoes an upload.
        return DocumentMapper.ToDto(document);
    }

    public async Task<DocumentDto?> UpdateAsync(Guid id, UpdateDocumentCommand command, CancellationToken cancellationToken)
    {
        await metadataValidator.ValidateAndThrowAsync(command.Metadata, cancellationToken);
        if (command.ReplacementFile is not null)
        {
            await fileValidator.ValidateAndThrowAsync(command.ReplacementFile, cancellationToken);
        }

        var document = await documentRepository.GetByIdAsync(id, track: true, cancellationToken);
        if (document is null)
        {
            return null;
        }

        if (command.ExpectedUpdatedAt is { } expected && document.UpdatedAt != expected)
            throw new MaterialChangedException();

        if (command.ReplacementFile is null && (document.DocumentType == DocumentType.InteractiveTrainer) != (command.Metadata.DocumentType == DocumentType.InteractiveTrainer))
            throw new ValidationException([new ValidationFailure("File", "Для зміни типу тренажера завантажте відповідний файл.")]);
        using var trainerFile = command.ReplacementFile is null ? null : await TrainerHtml.ValidateAsync(command.Metadata.DocumentType, command.ReplacementFile, cancellationToken, trainerOptions?.Value.MaximumFileSize ?? TrainerHtml.MaximumSize);
        var oldStoredFileName = document.StoredFileName;
        StoredFileResult? replacementFile = null;
        if (command.ReplacementFile is not null)
        {
            replacementFile = await fileStorage.SaveAsync(trainerFile ?? command.ReplacementFile.Stream, command.ReplacementFile.FileName, trainerFile is null ? command.ReplacementFile.ContentType : "text/html; charset=utf-8", cancellationToken);
        }

        async Task PersistUpdateAsync()
        {
            if (command.ExpectedContentHash is { } expectedHash)
                EnsureExpectedHash(replacementFile, expectedHash);

            var now = AtDatabasePrecision(clock.UtcNow);
            var updatedAt = now > document.UpdatedAt ? now : AtDatabasePrecision(document.UpdatedAt).AddTicks(10);
            document.UpdateMetadata(command.Metadata.Title, command.Metadata.Description, command.Metadata.DocumentType == DocumentType.InteractiveTrainer ? command.Metadata.TrainerGrades!.Min() : command.Metadata.Grade, command.Metadata.Topic, command.Metadata.DocumentType, updatedAt);
            document.SetTrainerGrades(command.Metadata.TrainerGrades);
            document.SetTrainerPublished(command.Metadata.TrainerPublished);

            if (replacementFile is not null)
            {
                document.ReplaceFile(replacementFile.OriginalFileName, replacementFile.StoredFileName, replacementFile.ContentType, replacementFile.FileSize, updatedAt, replacementFile.ContentHash);
            }

            await documentRepository.SaveChangesAsync(cancellationToken);
        }

        if (replacementFile is null)
            await PersistUpdateAsync();
        else
        {
            await PersistNewFileAsync(replacementFile, PersistUpdateAsync, cancellationToken);
            await TryDeleteUnreferencedAsync(oldStoredFileName, document.Id);
        }

        return DocumentMapper.ToDto(document);
    }

    public async Task<bool> DeleteAsync(Guid id, CancellationToken cancellationToken)
    {
        var document = await documentRepository.GetByIdAsync(id, track: true, cancellationToken);
        if (document is null)
        {
            return false;
        }

        var storedFileName = document.StoredFileName;
        documentRepository.Remove(document);
        await documentRepository.SaveChangesAsync(cancellationToken);

        await TryDeleteUnreferencedAsync(storedFileName, id);
        return true;
    }

    public async Task<DocumentDownload?> PrepareDownloadAsync(Guid id, CancellationToken cancellationToken, bool includeNonPublic = false)
    {
        return await PrepareFileAsync(id, incrementDownloadCount: true, cancellationToken, includeNonPublic);
    }

    public async Task<DocumentDownload?> PreparePreviewAsync(Guid id, CancellationToken cancellationToken, bool includeNonPublic = false)
    {
        return await PrepareFileAsync(id, incrementDownloadCount: false, cancellationToken, includeNonPublic);
    }

    private async Task<DocumentDownload?> PrepareFileAsync(Guid id, bool incrementDownloadCount, CancellationToken cancellationToken, bool includeNonPublic)
    {
        var document = await GetReadableDocumentAsync(id, includeNonPublic, cancellationToken);
        if (document is null)
        {
            return null;
        }

        var stream = await fileStorage.TryOpenReadAsync(document.StoredFileName, cancellationToken);
        if (stream is null)
        {
            // The file may have been replaced between reading metadata and opening it.
            var current = await GetReadableDocumentAsync(id, includeNonPublic, cancellationToken);
            if (current is null)
                return null;

            if (current.StoredFileName != document.StoredFileName)
            {
                document = current;
                stream = await fileStorage.TryOpenReadAsync(document.StoredFileName, cancellationToken);
            }
        }

        if (stream is null)
        {
            logger.LogWarning("Material file is missing for document {DocumentId}.", document.Id);
            throw new MaterialFileNotFoundException(document.Id);
        }

        try
        {
            if (!includeNonPublic && await documentRepository.GetPublicByIdAsync(id, cancellationToken) is null)
            {
                await stream.DisposeAsync();
                return null;
            }

            if (incrementDownloadCount)
            {
                await documentRepository.RecordDownloadAsync(document, cancellationToken);
            }

            var fileName = incrementDownloadCount
                ? DownloadFileName.Create(document.Title, document.OriginalFileName, clock.UtcNow)
                : document.OriginalFileName;
            return new DocumentDownload(stream, fileName, document.ContentType);
        }
        catch
        {
            await stream.DisposeAsync();
            throw;
        }
    }

    private static void EnsureExpectedHash(StoredFileResult? file, string expected)
    {
        if (file?.ContentHash is null || !string.Equals(file.ContentHash, expected, StringComparison.OrdinalIgnoreCase))
            throw new MaterialChangedException();
    }

    private async Task PersistNewFileAsync(StoredFileResult file, Func<Task> persist, CancellationToken ct)
    {
        try
        {
            await documentRepository.WithStoredFileLockAsync(file.StoredFileName, async () =>
            {
                // The audit may have removed an unreferenced object before we acquired its lock.
                await using (var stream = await fileStorage.TryOpenReadAsync(file.StoredFileName, ct))
                {
                    if (stream is null)
                        throw new IOException("The new material file is missing before persistence.");
                }

                await persist();
            }, ct);
        }
        catch (Exception exception) when (exception is not DocumentCommitUnknownException)
        {
            try
            {
                // The transaction could not have committed. This file belongs only to this request.
                diagnostics?.Record("CleanupStarted");
                await fileStorage.DeleteAsync(file.StoredFileName, CancellationToken.None);
                diagnostics?.Record("CleanupCompleted");
            }
            catch (Exception cleanupException)
            {
                logger.LogWarning(cleanupException, "Cleanup failed for uncommitted material file {StoredFileName}.", file.StoredFileName);
            }
            throw;
        }
    }

    private async Task TryDeleteUnreferencedAsync(string storedFileName, Guid documentId)
    {
        try
        {
            await documentRepository.WithStoredFileLockAsync(storedFileName, async () =>
            {
                if (!await documentRepository.IsStoredFileReferencedAsync(storedFileName, CancellationToken.None))
                    await fileStorage.DeleteAsync(storedFileName, CancellationToken.None);
            }, CancellationToken.None);
        }
        catch (Exception exception)
        {
            logger.LogWarning(exception, "Cleanup failed for material file {StoredFileName} (document {DocumentId}).",
                storedFileName, documentId);
        }
    }

    // PostgreSQL stores timestamptz at microsecond precision.
    private static DateTimeOffset AtDatabasePrecision(DateTimeOffset value) =>
        new(value.Ticks - value.Ticks % 10, value.Offset);

    private static DocumentQueryParameters Normalize(DocumentQueryParameters parameters)
    {
        return parameters with
        {
            Page = Math.Max(1, parameters.Page),
            PageSize = Math.Clamp(parameters.PageSize, 1, 60)
        };
    }

    private static void ValidateOrderGrade(int grade)
    {
        if (grade is < 5 or > 11)
        {
            throw OrderValidation("grade", "Class must be between 5 and 11.");
        }
    }

    private static ValidationException OrderValidation(string propertyName, string message)
    {
        return new ValidationException([new ValidationFailure(propertyName, message)]);
    }
}
