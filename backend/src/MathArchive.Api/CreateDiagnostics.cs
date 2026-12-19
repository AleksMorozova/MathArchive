using System.Diagnostics;
using MathArchive.Application.Documents;
using Microsoft.AspNetCore.Mvc.Controllers;

namespace MathArchive.Api;

public sealed class CreateDiagnostics(ILogger<CreateDiagnostics> logger) : ICreateDiagnostics
{
    private readonly Stopwatch elapsed = Stopwatch.StartNew();
    private CancellationToken aborted;
    private string? trace;
    private CreateCheckpoint selected;
    private int milliseconds;

    public static bool Enabled(IHostEnvironment environment, IConfiguration config) =>
        environment.IsDevelopment() && config.GetValue<bool>("CreateDiagnostics:Enabled");

    public static async Task InvokeAsync(HttpContext context, RequestDelegate next)
    {
        var action = context.GetEndpoint()?.Metadata.GetMetadata<ControllerActionDescriptor>();
        if (action is not { ControllerName: "AdminDocuments", ActionName: "Create" } ||
            !context.User.IsInRole("Admin") ||
            (context.Connection.RemoteIpAddress is { } address && !System.Net.IPAddress.IsLoopback(address)) ||
            !context.Request.Headers.TryGetValue("X-Create-Checkpoint", out var header))
        {
            await next(context);
            return;
        }

        var probe = (CreateDiagnostics)context.RequestServices.GetRequiredService<ICreateDiagnostics>();
        var duration = context.RequestServices.GetRequiredService<IConfiguration>()["CreateDiagnostics:PauseMs"];
        if (!int.TryParse(duration ?? "2000", out probe.milliseconds) ||
            probe.milliseconds is < 1 or > 5000 ||
            !Enum.GetNames<CreateCheckpoint>().Contains(header.ToString()) ||
            !Enum.TryParse(header.ToString(), out probe.selected))
        {
            await Results.Problem(statusCode: 400, detail: "Invalid create checkpoint or diagnostic duration.")
                .ExecuteAsync(context);
            return;
        }

        probe.trace = context.TraceIdentifier;
        probe.aborted = context.RequestAborted;
        probe.Record("RequestReceived");
        using var registration = probe.aborted.Register(() => probe.Record("RequestAborted"));
        try
        {
            await next(context);
        }
        catch (Exception error)
        {
            probe.Record(error is OperationCanceledException ? "OperationCanceledException" : error.GetType().Name);
            throw;
        }
        finally
        {
            probe.Record("RequestFinished");
        }
    }

    public void Record(string stage, Guid? id = null, string? storedName = null, long? bytes = null)
    {
        if (trace is null) return;
        try
        {
            logger.LogInformation(
                "Create {TraceId} {Stage} {Utc:O} elapsedMs={ElapsedMs:F3} aborted={Aborted} checkpoint={Checkpoint} id={Id} stored={StoredName} bytes={Bytes}",
                trace, stage, DateTimeOffset.UtcNow, elapsed.Elapsed.TotalMilliseconds,
                aborted.IsCancellationRequested, selected, id, storedName, bytes);
        }
        catch (Exception)
        {
            // A failing diagnostic sink must never trigger rollback, skip cleanup or fail an abort callback.
        }
    }

    public async Task PauseAsync(CreateCheckpoint checkpoint)
    {
        if (trace is null || selected != checkpoint) return;
        Record("PauseStarted");
        await Task.Delay(milliseconds, CancellationToken.None);
        Record("PauseFinished");
    }
}
