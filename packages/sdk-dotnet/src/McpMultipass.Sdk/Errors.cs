using System.Text.Json;

namespace McpMultipass;

public class MultipassException : Exception
{
    public MultipassException(string message) : base(message) { }
    public MultipassException(string message, Exception inner) : base(message, inner) { }
}

public sealed class JsonRpcException : MultipassException
{
    public int Code { get; }
    public JsonElement? ErrorData { get; }

    public JsonRpcException(string message, int code, JsonElement? data = null) : base(message)
    {
        Code = code;
        ErrorData = data;
    }
}

public sealed class AuthRequiredException : MultipassException
{
    public int Status { get; }
    public string? WwwAuthenticate { get; }
    public string? ResourceMetadataUrl { get; }
    public IReadOnlyDictionary<string, string> Headers { get; }

    public AuthRequiredException(
        int status,
        string? wwwAuthenticate,
        IReadOnlyDictionary<string, string> headers) : base("MCP server requires authorization (HTTP 401)")
    {
        Status = status;
        WwwAuthenticate = wwwAuthenticate;
        Headers = headers;
        ResourceMetadataUrl = wwwAuthenticate is null ? null : Discovery.ExtractResourceMetadataUrl(wwwAuthenticate);
    }
}

public sealed class OAuthException : MultipassException
{
    public string Code { get; }
    public int? Status { get; }
    public string? Description { get; }

    public OAuthException(
        string message,
        string code = "oauth_error",
        int? status = null,
        string? description = null) : base(message)
    {
        Code = code;
        Status = status;
        Description = description;
    }
}

public sealed class DiscoveryException : MultipassException
{
    public string Code { get; }

    public DiscoveryException(string message, string code = "discovery_error") : base(message)
    {
        Code = code;
    }
}

public sealed class TokenVaultException : MultipassException
{
    public TokenVaultException(string message) : base(message) { }
}
