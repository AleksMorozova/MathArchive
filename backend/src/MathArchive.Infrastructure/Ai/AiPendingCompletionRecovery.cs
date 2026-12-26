using MathArchive.Infrastructure.Persistence;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace MathArchive.Infrastructure.Ai;

internal sealed class AiPendingCompletionRecovery(IServiceScopeFactory scopes, ILogger<AiPendingCompletionRecovery> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var includeParked = true;
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                await using var scope = scopes.CreateAsyncScope();
                var repository = scope.ServiceProvider.GetRequiredService<AiUsageRepository>();
                await repository.RecoverPendingCompletionsAsync(includeParked, stoppingToken);
                includeParked = false;
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { break; }
            catch (Exception ex)
            {
                logger.LogWarning("Pending AI settlement scan failed ({ErrorType})", ex.GetType().Name);
            }
            await Task.Delay(TimeSpan.FromMinutes(1), stoppingToken);
        }
    }
}
