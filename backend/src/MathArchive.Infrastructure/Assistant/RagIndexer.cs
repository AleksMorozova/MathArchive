using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Xml;
using System.Xml.Linq;
using MathArchive.Application.Assistant;
using MathArchive.Application.Ai;
using MathArchive.Application.Files;
using MathArchive.Domain.Assistant;
using MathArchive.Domain.Documents;
using MathArchive.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using UglyToad.PdfPig;
using UglyToad.PdfPig.DocumentLayoutAnalysis.TextExtractor;

namespace MathArchive.Infrastructure.Assistant;

public sealed class RagIndexLock
{
    public SemaphoreSlim Gate { get; } = new(1, 1);
}

public static class RagChunking
{
    public static IReadOnlyList<string> Split(string text, int size, int overlap)
    {
        if (size <= 0 || overlap < 0 || overlap >= size) throw new ArgumentOutOfRangeException(nameof(size));
        var chunks = new List<string>();
        for (var start = 0; start < text.Length;)
        {
            var end = Math.Min(start + size, text.Length);
            if (end < text.Length)
            {
                var boundary = text.LastIndexOf('\n', end - 1, end - start);
                if (boundary > start + size / 2) end = boundary + 1;
            }
            var content = text[start..end].Trim();
            if (content.Length > 0) chunks.Add(content);
            if (end == text.Length) break;
            start = Math.Max(start + 1, end - overlap);
        }
        return chunks;
    }
    public static string Hash(string text) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(text)));
}

public sealed class RagIndexer(MathArchiveDbContext db, IFileStorage files, IAssistantStore store,
    PaidAiService paid, RagIndexLock indexLock, ILogger<RagIndexer> logger) : IRagIndexer
{
    internal static string Fingerprint(Document document, RagIndexState state, AssistantOptions settings) =>
        RagChunking.Hash(JsonSerializer.Serialize(new { document.Title, document.Description, document.Grade,
            document.Topic, document.StoredFileName, state.ApprovedText, settings.EmbeddingModel, settings.ChunkCharacters, settings.ChunkOverlapCharacters }));

    public async Task ScheduleMissingAsync(Guid? materialId, CancellationToken ct)
    {
        var settings = await store.GetSettingsAsync(ct);
        var documents = await db.Documents.AsNoTracking().Where(x => materialId == null || x.Id == materialId).ToArrayAsync(ct);
        foreach (var document in documents)
        {
            var state = await db.Set<RagIndexState>().FindAsync([document.Id], ct);
            if (state is null) db.Add(state = new RagIndexState { MaterialId = document.Id });
            if (materialId is not null)
            {
                state.PaidRetryApprovedAt = DateTimeOffset.UtcNow;
                if (state.Status is RagIndexState.IndexingVision or RagIndexState.PendingVision) continue;
            }
            else if (state.Status is "Indexing" or RagIndexState.IndexingVision or RagIndexState.PendingVision) continue;
            if (materialId is null && state.Status == "Indexed" && state.Fingerprint == Fingerprint(document, state, settings)) continue;
            state.Status = "Pending";
            state.ExtractionError = null;
        }
        await db.SaveChangesAsync(ct);
    }
    public async Task ReindexAsync(RagExtractionMode mode, CancellationToken ct)
    {
        var settings = await store.GetSettingsAsync(ct);
        if (!settings.RagEnabled) throw new AssistantException("Disabled", "Увімкни RAG перед індексацією.");
        if (!await indexLock.Gate.WaitAsync(0, ct)) throw new AssistantException("ReindexRunning", "Індексація вже виконується.", 409);
        try
        {
            var page = 0;
            while (true)
            {
                var currentSettings = await store.GetSettingsAsync(ct);
                if (!currentSettings.RagEnabled) throw new AssistantException("Disabled", "Індексацію зупинено: RAG вимкнений.");
                var ids = await db.Documents.AsNoTracking().OrderBy(x => x.Id).Skip(page++ * 20).Take(20).Select(x => x.Id).ToArrayAsync(ct);
                if (ids.Length == 0)
                {
                    db.ChangeTracker.Clear();
                    var maintenance = await db.Set<AssistantSetting>().SingleOrDefaultAsync(x => x.Id == 1, ct);
                    if (maintenance is null) db.Add(maintenance = new AssistantSetting { Json = JsonSerializer.Serialize(settings) });
                    maintenance.LastFullReindex = DateTimeOffset.UtcNow;
                    await db.SaveChangesAsync(ct);
                    break;
                }
                foreach (var id in ids) await IndexCoreAsync(id, true, mode, ct);
            }
        }
        finally { indexLock.Gate.Release(); }
    }
    public async Task IndexAsync(Guid materialId, bool force, CancellationToken ct)
    {
        await indexLock.Gate.WaitAsync(ct);
        try { await IndexCoreAsync(materialId, force, requestedMode: null, ct); }
        finally { indexLock.Gate.Release(); }
    }
    public async Task ExtractVisionAsync(Guid materialId, CancellationToken ct)
    {
        if (!await indexLock.Gate.WaitAsync(0, ct)) throw new AssistantException("ReindexRunning", "Індексація вже виконується.", 409);
        try { await IndexCoreAsync(materialId, true, RagExtractionMode.AllowVision, ct); }
        finally { indexLock.Gate.Release(); }
    }
    private async Task IndexCoreAsync(Guid id, bool force, RagExtractionMode? requestedMode, CancellationToken ct)
    {
        using var indexTiming = AiTelemetry.Measure("indexing");
        db.ChangeTracker.Clear();
        var settings = await store.GetSettingsAsync(ct);
        if (!settings.RagEnabled) return;

        Document document;
        RagIndexState state;
        string fingerprint;
        string? approvedText;
        bool allowVision;
        string indexingStatus;
        string? repeatReason;
        DateTimeOffset claimUntil;
        await using (var tx = await db.Database.BeginTransactionAsync(ct))
        {
            var current = await LockDocumentAsync(id, ct);
            if (current is null) return;
            document = current;
            state = await LockState(id).SingleOrDefaultAsync(ct) ?? new RagIndexState { MaterialId = id };
            var now = DateTimeOffset.UtcNow;
            if (state.IndexClaimUntil > now)
            {
                if (force) throw new AssistantException("ReindexRunning", "Індексація вже виконується.", 409);
                return;
            }
            if (db.Entry(state).State == EntityState.Detached) db.Add(state);
            if (!force && requestedMode is null && await RagPendingIndexer.UncertainIndexCalls(db).AnyAsync(
                call => call.MaterialId == id && (state.PaidRetryApprovedAt == null || call.StartedAt >= state.PaidRetryApprovedAt), ct))
                return;
            fingerprint = Fingerprint(document, state, settings);
            if (!force && state.Fingerprint == fingerprint && state.Status == "Indexed" &&
                await db.Set<RagChunk>().AnyAsync(x => x.MaterialId == id, ct)) return;
            approvedText = state.ApprovedText;
            // Only a previously explicit OCR request can authorize Vision on a worker retry.
            allowVision = requestedMode == RagExtractionMode.AllowVision ||
                (requestedMode is null && state.Status is RagIndexState.PendingVision or RagIndexState.IndexingVision);
            repeatReason = state.Status is "Indexing" or RagIndexState.IndexingVision or "Failed" || state.ExtractionError is not null
                ? "IndexRetry" : force && state.IndexedAt.HasValue ? "Reindex" : null;
            indexingStatus = allowVision ? RagIndexState.IndexingVision : "Indexing";
            // Round to PostgreSQL timestamp precision so this claim can also fence later writes.
            var expiry = now.AddSeconds(settings.TimeoutSeconds + 60);
            claimUntil = new DateTimeOffset(expiry.Ticks - expiry.Ticks % 10, TimeSpan.Zero);
            state.IndexClaimUntil = claimUntil;
            if (force) state.PaidRetryApprovedAt = now;
            state.Status = indexingStatus;
            state.ExtractionError = null;
            await db.SaveChangesAsync(ct);
            await tx.CommitAsync(ct);
        }
        var audit = new AssistantRequest { Query = "Індексація матеріалу: " + document.Title, Intent = "Index", ActorHash = "admin-index" };
        var indexSettings = JsonSerializer.Deserialize<AssistantOptions>(JsonSerializer.Serialize(settings))!;
        indexSettings.MaxInputTokens = Math.Max(settings.MaxDocumentCharacters * 4 + 10000, 400000);
        var context = new AssistantContext(new AssistantQuery(audit.Query), indexSettings, audit.Id) { IsIndexing = true, MaterialId = id, CallerCancellation = ct, IndexRepeatReason = repeatReason };
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(settings.TimeoutSeconds));
        var token = timeout.Token;
        audit.ReusedEmbeddings = 0;
        audit.ReusedExtractedText = false;
        try
        {
            var sourceFingerprint = RagChunking.Hash($"native-v2:{document.StoredFileName}:{document.FileSize}");
            string? text = approvedText;
            if (text is null)
            {
                if (state.SourceFingerprint != sourceFingerprint || state.ExtractedText is null)
                {
                    var native = await ExtractAsync(document, settings.MaxDocumentCharacters, token);
                    state.ExtractedText = native.Text;
                    state.SourceFingerprint = sourceFingerprint;
                    state.ExtractionMethod = native.Method;
                    state.ExtractionStatus = native.Sufficient ? "Extracted" : "NeedsText";
                    state.ExtractedAt = DateTimeOffset.UtcNow;
                    state.ExtractionError = null;
                    if (allowVision && !native.Sufficient &&
                        !await SaveExtractionAsync(document, approvedText, indexingStatus, claimUntil, token))
                    {
                        audit.Status = "Superseded";
                        return;
                    }
                }
                else audit.ReusedExtractedText = IsUsableVisionText(state.ExtractedText);
                if (allowVision && state.ExtractionStatus is "NeedsText" or "Failed")
                {
                    var inputs = await VisionInputsAsync(document, token);
                    if (inputs.Count > 0)
                    {
                        audit.ReusedExtractedText = false;
                        var result = await paid.ExtractAsync(context, inputs, token);
                        if (result.Text.Length > settings.MaxDocumentCharacters) throw new IOException("Vision text exceeds character limit");
                        state.ExtractedText = result.Text.Trim();
                        state.ExtractionMethod = "Vision/OCR";
                        state.ExtractionStatus = IsUsableVisionText(state.ExtractedText) ? "Extracted" : "NeedsText";
                        state.ExtractedAt = DateTimeOffset.UtcNow;
                        state.ExtractionError = null;
                    }
                    else state.ExtractionError = "UnsupportedOrOverLimit";
                }
                // Previously cached OCR can be used without paying for extraction again.
                if (state.ExtractionStatus == "NeedsReview" && IsUsableVisionText(state.ExtractedText))
                    state.ExtractionStatus = "Extracted";
                // Save the text and its terminal state together, before requesting embeddings.
                var extracted = state.ExtractionStatus == "Extracted";
                if (!extracted)
                    state.Status = state.ExtractionStatus == "NeedsReview" ? "NeedsReview" : "NeedsText";
                if (!await SaveExtractionAsync(document, approvedText, indexingStatus, claimUntil, token))
                {
                    audit.Status = "Superseded";
                    return;
                }
                if (!extracted)
                {
                    audit.Status = state.Status;
                    return;
                }
                text = state.ExtractedText;
            }
            if (approvedText is not null)
            {
                if (state.ExtractionMethod.Length == 0) state.ExtractionMethod = "Teacher Approved";
                state.ExtractionStatus = "Approved";
            }
            if (string.IsNullOrWhiteSpace(text)) throw new IOException("Empty approved/extracted text");
            if (text.Length > settings.MaxDocumentCharacters) throw new IOException("Approved text exceeds document character limit");
            var prefix = $"{document.Title}\n{document.Topic}\nКлас: {document.Grade?.ToString() ?? "Загальні матеріали"}\n{document.Description}\n";
            var content = prefix + text;
            var existing = await db.Set<RagChunk>().Where(x => x.MaterialId == id).ToArrayAsync(token);
            var oldByHash = existing.Where(x => x.EmbeddingModel == settings.EmbeddingModel).GroupBy(x => x.ContentHash).ToDictionary(x => x.Key, x => x.First());
            var chunks = new List<RagChunk>();
            foreach (var chunk in RagChunking.Split(content, settings.ChunkCharacters, settings.ChunkOverlapCharacters))
            {
                var embeddingInput = prefix + chunk;
                var hash = RagChunking.Hash(embeddingInput);
                var reused = oldByHash.TryGetValue(hash, out var old);
                if (reused) audit.ReusedEmbeddings++;
                var vector = reused ? old!.Embedding : await paid.EmbedAsync(context, embeddingInput, token);
                chunks.Add(new RagChunk { MaterialId = id, Content = chunk, ContentHash = hash, ChunkIndex = chunks.Count,
                    Embedding = vector, EmbeddingModel = settings.EmbeddingModel, UpdatedAt = DateTimeOffset.UtcNow });
            }
            // Lock briefly only for committing index data; provider calls occur before this transaction.
            await using var tx = await db.Database.BeginTransactionAsync(token);
            if (await LockCurrentStateAsync(document, approvedText, indexingStatus, claimUntil, token) is null)
            {
                audit.Status = "Superseded";
                return;
            }
            await db.Set<RagChunk>().Where(x => x.MaterialId == id).ExecuteDeleteAsync(token);
            db.AddRange(chunks);
            state.Fingerprint = fingerprint; state.Status = "Indexed"; state.IndexedAt = DateTimeOffset.UtcNow;
            state.FullReindex = force;
            await db.SaveChangesAsync(token);
            await tx.CommitAsync(token);
            audit.Status = "Succeeded"; audit.RetrievedChunks = chunks.Count;
        }
        catch (Exception ex)
        {
            var deferred = ex is AssistantException { Category: "DailyBudget" or "Disabled" };
            var cancelled = ex is OperationCanceledException && ct.IsCancellationRequested;
            audit.Status = cancelled ? "Cancelled" : ex is AssistantException safe ? safe.Category :
                ex is OperationCanceledException && token.IsCancellationRequested ? "TimedOut" : "IndexFailed";
            if (deferred || cancelled)
                logger.LogDebug("RAG indexing paused for {MaterialId}: {Category}", id, audit.Status);
            else
                logger.LogWarning(ex, "RAG indexing failed for {MaterialId}", id);
            db.ChangeTracker.Clear();
            using var failureTimeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
            var recoveryToken = failureTimeout.Token;
            try
            {
                await using var tx = await db.Database.BeginTransactionAsync(recoveryToken);
                var current = await LockCurrentStateAsync(document, approvedText, indexingStatus, claimUntil, recoveryToken);
                if (current is null)
                    audit.Status = "Superseded";
                else
                {
                    db.Attach(current);
                    current.Status = deferred || cancelled
                        ? (allowVision ? RagIndexState.PendingVision : "Pending")
                        : "Failed";
                    current.ExtractionError = audit.Status;
                    await db.SaveChangesAsync(recoveryToken);
                    await tx.CommitAsync(recoveryToken);
                }
            }
            catch (Exception recoveryError)
            {
                logger.LogError(recoveryError, "Could not record RAG indexing outcome for {MaterialId}", id);
            }
            if (cancelled || deferred) throw;
        }
        finally
        {
            audit.ExecutionsJson = JsonSerializer.Serialize(context.Executions);
            audit.InputTokens = context.Executions.Sum(x => x.InputTokens) ?? 0;
            audit.CostUsd = context.Executions.Sum(x => x.CostUsd) ?? 0;
            audit.OutputTokens = context.Executions.Sum(x => x.OutputTokens) ?? 0;
            audit.DurationMs = indexTiming.ElapsedMilliseconds;
            using var auditTimeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
            try
            {
                await store.SaveRequestAsync(audit, auditTimeout.Token);
            }
            catch (Exception ex) { logger.LogError(ex, "Index audit persistence failed for {MaterialId}", id); }
            using var releaseTimeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
            try
            {
                await db.Set<RagIndexState>().Where(x => x.MaterialId == id && x.IndexClaimUntil == claimUntil)
                    .ExecuteUpdateAsync(update => update.SetProperty(x => x.IndexClaimUntil, (DateTimeOffset?)null), releaseTimeout.Token);
            }
            catch (Exception ex) { logger.LogError(ex, "Index claim release failed for {MaterialId}", id); }
        }
    }
    private static bool IsUsableVisionText(string? text) => !string.IsNullOrWhiteSpace(text) &&
        text.Count(char.IsLetterOrDigit) >= 20 && !text.Trim().Equals("[Нерозбірливо]", StringComparison.Ordinal);
    private Task<Document?> LockDocumentAsync(Guid id, CancellationToken ct) =>
        db.Documents.FromSqlInterpolated($"SELECT * FROM documents WHERE id = {id} FOR UPDATE")
            .AsNoTracking().SingleOrDefaultAsync(ct);

    private IQueryable<RagIndexState> LockState(Guid id) => db.Set<RagIndexState>()
        .FromSqlInterpolated($"""SELECT * FROM rag_index_states WHERE "MaterialId" = {id} FOR UPDATE""");

    private async Task<RagIndexState?> LockCurrentStateAsync(Document document, string? approved, string indexingStatus, DateTimeOffset claimUntil, CancellationToken ct)
    {
        // Keep both version checks and the subsequent write in the same short transaction.
        var current = await LockDocumentAsync(document.Id, ct);
        if (current is null || current.UpdatedAt != document.UpdatedAt || current.StoredFileName != document.StoredFileName)
            return null;
        var state = await LockState(document.Id).AsNoTracking().SingleOrDefaultAsync(ct);
        return state?.Status == indexingStatus && state.ApprovedText == approved && state.IndexClaimUntil == claimUntil ? state : null;
    }

    private async Task<bool> SaveExtractionAsync(Document document, string? approved, string indexingStatus, DateTimeOffset claimUntil, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        if (await LockCurrentStateAsync(document, approved, indexingStatus, claimUntil, ct) is null) return false;
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return true;
    }

    private sealed record NativeExtraction(string Text, string Method, bool Sufficient);
    private static bool SufficientText(string text) => text.Count(char.IsLetterOrDigit) >= 40 && !text.Contains('\uFFFD');
    private async Task<NativeExtraction> ExtractAsync(Document document, int maximum, CancellationToken ct)
    {
        await using var stream = await files.TryOpenReadAsync(document.StoredFileName, ct) ?? throw new IOException("Material file unavailable");
        if (document.FileSize > 30 * 1024 * 1024) throw new IOException("Material exceeds extraction size limit");
        using var buffer = new MemoryStream();
        await stream.CopyToAsync(buffer, ct); buffer.Position = 0;
        var text = new StringBuilder();
        var extension = Path.GetExtension(document.OriginalFileName).ToLowerInvariant();
        var sufficient = true;
        if (extension == ".pdf")
        {
            using var pdf = PdfDocument.Open(buffer);
            foreach (var page in pdf.GetPages())
            {
                ct.ThrowIfCancellationRequested();
                var pageText = ContentOrderTextExtractor.GetText(page);
                sufficient &= SufficientText(pageText);
                text.AppendLine(pageText);
                if (text.Length > maximum) throw new IOException("Extracted document exceeds character limit");
            }
        }
        else if (extension is ".docx" or ".pptx")
        {
            using var zip = new ZipArchive(buffer, ZipArchiveMode.Read);
            foreach (var entry in zip.Entries.Where(x => x.FullName == "word/document.xml" ||
                (x.FullName.StartsWith("ppt/slides/slide", StringComparison.Ordinal) && x.FullName.EndsWith(".xml", StringComparison.Ordinal))).OrderBy(x => x.FullName))
            {
                ct.ThrowIfCancellationRequested();
                using var reader = XmlReader.Create(entry.Open(), new XmlReaderSettings { DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null, MaxCharactersInDocument = 2000000 });
                var xml = XDocument.Load(reader);
                foreach (var paragraph in xml.Descendants().Where(x => x.Name.LocalName == "p"))
                    text.AppendLine(string.Concat(paragraph.Descendants().Where(x => x.Name.LocalName is "t" or "oMath").Select(x => x.Value)));
                if (text.Length > maximum) throw new IOException("Extracted document exceeds character limit");
            }
        }
        var method = extension switch { ".pdf" => "Native PDF", ".docx" => "DOCX", ".pptx" => "PPTX", _ => "Unsupported" };
        return new(text.ToString(), method, sufficient && SufficientText(text.ToString()));
    }
    private async Task<IReadOnlyList<VisionInput>> VisionInputsAsync(Document document, CancellationToken ct)
    {
        // Hard limits bound request size and reservation. Never silently truncate a document.
        if (document.FileSize > 10 * 1024 * 1024) return [];
        await using var stream = await files.TryOpenReadAsync(document.StoredFileName, ct) ?? throw new IOException("Material file unavailable");
        using var buffer = new MemoryStream();
        var block = new byte[81920];
        int read;
        while ((read = await stream.ReadAsync(block, ct)) > 0)
        {
            if (buffer.Length + read > 10 * 1024 * 1024) return [];
            await buffer.WriteAsync(block.AsMemory(0, read), ct);
        }
        var bytes = buffer.ToArray();
        var extension = Path.GetExtension(document.OriginalFileName).ToLowerInvariant();
        if (extension == ".pdf")
        {
            using var pdf = PdfDocument.Open(bytes);
            if (pdf.NumberOfPages is < 1 or > 5) return [];
            var textUpperTokens = pdf.GetPages().Sum(page => Encoding.UTF8.GetByteCount(ContentOrderTextExtractor.GetText(page)));
            return [new(bytes, "application/pdf", document.OriginalFileName, pdf.NumberOfPages, textUpperTokens)];
        }
        var mime = extension switch { ".png" => "image/png", ".jpg" or ".jpeg" => "image/jpeg", ".webp" => "image/webp", _ => "" };
        if (mime.Length > 0) return [new(bytes, mime, document.OriginalFileName, 1)];
        // Office vision inspects embedded images only; the native path handles textual content.
        if (extension is not (".docx" or ".pptx")) return [];
        buffer.Position = 0;
        using var zip = new ZipArchive(buffer, ZipArchiveMode.Read);
        var images = zip.Entries.Where(x => (x.FullName.StartsWith("word/media/", StringComparison.Ordinal) || x.FullName.StartsWith("ppt/media/", StringComparison.Ordinal)) &&
            Path.GetExtension(x.FullName).ToLowerInvariant() is ".png" or ".jpg" or ".jpeg" or ".webp").OrderBy(x => x.FullName).ToArray();
        if (images.Length is < 1 or > 5 || images.Sum(x => x.Length) > 10 * 1024 * 1024) return [];
        var inputs = new List<VisionInput>();
        foreach (var image in images)
        {
            using var imageBuffer = new MemoryStream();
            await using var imageStream = image.Open();
            await imageStream.CopyToAsync(imageBuffer, ct);
            var imageMime = Path.GetExtension(image.FullName).ToLowerInvariant() switch { ".png" => "image/png", ".webp" => "image/webp", _ => "image/jpeg" };
            inputs.Add(new(imageBuffer.ToArray(), imageMime, image.Name, 1));
        }
        return inputs;
    }
}
