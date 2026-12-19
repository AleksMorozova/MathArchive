namespace MathArchive.Application.Documents;

public enum CreateCheckpoint
{
    BeforeFileStorage,
    AfterFileStorage,
    BeforeDatabasePersistence,
    AfterDatabasePersistence,
    BeforeTransactionCommit,
    AfterTransactionCommit,
    BeforeResponse
}

public interface ICreateDiagnostics
{
    void Record(string stage, Guid? id = null, string? storedName = null, long? bytes = null);
    Task PauseAsync(CreateCheckpoint checkpoint);
}
