namespace MathArchive.Domain.AiUsage;

public enum AiRequestStatus
{
    Succeeded = 1,
    Failed = 2,
    TimedOut = 3,
    Cancelled = 4,
    Prepared = 5,
    Dispatched = 6
}
