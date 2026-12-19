using MathArchive.Api.Contracts.Documents;
using MathArchive.Application.Common;
using System.ComponentModel.DataAnnotations;
using MathArchive.Application.Documents;
using MathArchive.Application.Files;
using MathArchive.Domain.Documents;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace MathArchive.Api.Controllers;

[ApiController]
[Authorize(Policy = "AdminOnly")]
[Route("api/admin/documents")]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
public sealed class AdminDocumentsController(DocumentService documentService, ICreateDiagnostics? diagnostics = null) : ControllerBase
{
    [HttpGet]
    public Task<PagedResult<DocumentDto>> Search([FromQuery] DocumentQueryParameters parameters, CancellationToken ct) =>
        documentService.SearchAsync(parameters with { IncludeNonPublic = true }, ct);

    [HttpGet("topics")]
    public Task<IReadOnlyList<string>> GetTopics(CancellationToken ct) => documentService.GetTopicsAsync(ct, admin: true);

    [HttpGet("activation-counts")]
    public Task<DocumentActivationCounts> GetActivationCounts(CancellationToken ct) =>
        documentService.GetActivationCountsAsync(ct);

    [HttpGet("{id:guid}")]
    public async Task<ActionResult<DocumentDto>> GetDocument(Guid id, CancellationToken ct)
    {
        var document = await documentService.GetByIdAsync(id, ct, includeNonPublic: true);
        return document is null ? MaterialNotFound() : Ok(document);
    }

    [HttpGet("{id:guid}/preview")]
    public async Task<IActionResult> Preview(Guid id, CancellationToken ct)
    {
        var preview = await documentService.PreparePreviewAsync(id, ct, includeNonPublic: true);
        if (preview is null) return MaterialNotFound();
        Response.Headers.ContentSecurityPolicy = "sandbox; default-src 'none'";
        Response.Headers.XContentTypeOptions = "nosniff";
        return File(preview.Stream, preview.ContentType);
    }

    [HttpGet("{id:guid}/download")]
    public async Task<IActionResult> Download(Guid id, CancellationToken ct)
    {
        var download = await documentService.PrepareDownloadAsync(id, ct, includeNonPublic: true);
        if (download is null) return MaterialNotFound();
        Response.Headers.ContentSecurityPolicy = "sandbox; default-src 'none'";
        Response.Headers.XContentTypeOptions = "nosniff";
        var contentType = download.ContentType.StartsWith("text/html", StringComparison.OrdinalIgnoreCase)
            ? "application/octet-stream" : download.ContentType;
        return File(download.Stream, contentType, download.FileName);
    }

    [HttpPatch("{id:guid}/activation")]
    public async Task<IActionResult> SetActivation(Guid id, ActivationRequest request, CancellationToken ct) =>
        await documentService.SetActivationAsync(id, request.IsActive!.Value, ct) ? NoContent() : MaterialNotFound();

    public sealed record ActivationRequest([Required] bool? IsActive);

    [HttpPost]
    [RequestSizeLimit(FileValidationRules.MaximumFileSize + 1024 * 1024)]
    public async Task<ActionResult<DocumentDto>> Create([FromForm] DocumentFormRequest request, CancellationToken cancellationToken)
    {
        diagnostics?.Record("ControllerEntered", request.UploadId);
        if (request.File is null)
        {
            ModelState.AddModelError("file", "File is required.");
            return ValidationProblem(ModelState);
        }

        using var stream = request.File.OpenReadStream();
        var document = await documentService.CreateAsync(
            new CreateDocumentCommand(ToMetadata(request), ToUploadedFile(request.File, stream), request.ExpectedContentHash, request.UploadId),
            cancellationToken);
        if (diagnostics is not null) await diagnostics.PauseAsync(CreateCheckpoint.BeforeResponse);
        diagnostics?.Record("ResponseConstruction", document.Id);
        return CreatedAtAction(nameof(DocumentsController.GetDocument), "Documents", new { id = document.Id }, document);
    }

    [HttpPut("{id:guid}")]
    [RequestSizeLimit(FileValidationRules.MaximumFileSize + 1024 * 1024)]
    public async Task<ActionResult<DocumentDto>> Update(Guid id, [FromForm] DocumentFormRequest request, CancellationToken cancellationToken)
    {
        using var stream = request.File?.OpenReadStream();
        var document = await documentService.UpdateAsync(
            id,
            new UpdateDocumentCommand(ToMetadata(request), request.File is null ? null : ToUploadedFile(request.File, stream!), request.ExpectedUpdatedAt, request.ExpectedContentHash),
            cancellationToken);

        return document is null ? MaterialNotFound() : Ok(document);
    }

    [HttpDelete("{id:guid}")]
    public async Task<IActionResult> Delete(Guid id, CancellationToken cancellationToken)
    {
        var deleted = await documentService.DeleteAsync(id, cancellationToken);
        return deleted ? NoContent() : MaterialNotFound();
    }

    private static DocumentMetadata ToMetadata(DocumentFormRequest request)
    {
        return new DocumentMetadata(request.Title, request.Description, request.Grade, request.Topic, request.DocumentType, request.TrainerGrades, request.TrainerPublished);
    }

    private static UploadedFile ToUploadedFile(IFormFile file, Stream stream)
    {
        return new UploadedFile(stream, file.FileName, file.ContentType, file.Length);
    }

    private ObjectResult MaterialNotFound()
    {
        return Problem(
            title: "Material not found",
            detail: "The requested material was not found.",
            statusCode: StatusCodes.Status404NotFound);
    }
}
