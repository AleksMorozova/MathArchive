namespace MathArchive.Application.Documents;

public sealed class DocumentCommitUnknownException(Exception innerException)
    : Exception("The document transaction outcome could not be confirmed.", innerException);
