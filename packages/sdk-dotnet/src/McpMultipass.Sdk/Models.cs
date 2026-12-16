using System.Text.Json;
using System.Text.Json.Serialization;

namespace McpMultipass;

public sealed class ClientInfo
{
    public string Name { get; set; } = "mcp-multipass";
    public string Version { get; set; } = "0.1.0";
}

public sealed class ClientConfig
{
    [JsonPropertyName("client_id")]
    public string ClientId { get; set; } = "";

    [JsonPropertyName("client_secret")]
    public string? ClientSecret { get; set; }

    [JsonPropertyName("redirect_uri")]
    public string? RedirectUri { get; set; }

    [JsonPropertyName("token_endpoint_auth_method")]
    public string? TokenEndpointAuthMethod { get; set; }
}

public sealed class ConnectionProfile
{
    public string Id { get; set; } = "";
    public string Name { get; set; } = "";
    public string Url { get; set; } = "";
    public string? Resource { get; set; }
    public List<string>? Scopes { get; set; }
    public string Registration { get; set; } = "auto";
    public ClientConfig? Client { get; set; }
}

public sealed class ConnectionTarget
{
    public string Url { get; set; } = "";
    public string? Id { get; set; }
    public string? Name { get; set; }
    public List<string>? Scopes { get; set; }
    public ClientConfig? Client { get; set; }
    public string? Resource { get; set; }
    public string? Registration { get; set; }
}

public sealed class TokenSet
{
    [JsonPropertyName("access_token")]
    public string AccessToken { get; set; } = "";

    [JsonPropertyName("token_type")]
    public string TokenType { get; set; } = "Bearer";

    [JsonPropertyName("expires_in")]
    public long? ExpiresIn { get; set; }

    [JsonPropertyName("expires_at")]
    public long? ExpiresAt { get; set; }

    [JsonPropertyName("refresh_token")]
    public string? RefreshToken { get; set; }

    [JsonPropertyName("scope")]
    public string? Scope { get; set; }

    [JsonPropertyName("id_token")]
    public string? IdToken { get; set; }

    [JsonExtensionData]
    public Dictionary<string, JsonElement>? ExtensionData { get; set; }
}

public sealed class McpTool
{
    public string Name { get; set; } = "";
    public string? Description { get; set; }

    [JsonPropertyName("inputSchema")]
    public JsonElement? InputSchema { get; set; }

    [JsonExtensionData]
    public Dictionary<string, JsonElement>? ExtensionData { get; set; }
}

public sealed class McpContent
{
    public string Type { get; set; } = "";

    public string? Text { get; set; }

    [JsonExtensionData]
    public Dictionary<string, JsonElement>? ExtensionData { get; set; }
}

public sealed class McpCallResult
{
    public List<McpContent>? Content { get; set; }

    [JsonPropertyName("isError")]
    public bool? IsError { get; set; }

    [JsonExtensionData]
    public Dictionary<string, JsonElement>? ExtensionData { get; set; }
}

public sealed class McpInitializeResult
{
    public string ProtocolVersion { get; set; } = "";
    public JsonElement Capabilities { get; set; }
    public JsonElement? ServerInfo { get; set; }

    [JsonExtensionData]
    public Dictionary<string, JsonElement>? ExtensionData { get; set; }
}

public sealed class ProtectedResourceMetadata
{
    [JsonPropertyName("resource")]
    public string Resource { get; set; } = "";

    [JsonPropertyName("authorization_servers")]
    public List<string> AuthorizationServers { get; set; } = new();

    [JsonPropertyName("scopes_supported")]
    public List<string>? ScopesSupported { get; set; }

    [JsonPropertyName("bearer_methods_supported")]
    public List<string>? BearerMethodsSupported { get; set; }

    [JsonExtensionData]
    public Dictionary<string, JsonElement>? ExtensionData { get; set; }
}

public sealed class AuthorizationServerMetadata
{
    [JsonPropertyName("issuer")]
    public string Issuer { get; set; } = "";

    [JsonPropertyName("authorization_endpoint")]
    public string AuthorizationEndpoint { get; set; } = "";

    [JsonPropertyName("token_endpoint")]
    public string TokenEndpoint { get; set; } = "";

    [JsonPropertyName("registration_endpoint")]
    public string? RegistrationEndpoint { get; set; }

    [JsonPropertyName("response_types_supported")]
    public List<string>? ResponseTypesSupported { get; set; }

    [JsonPropertyName("grant_types_supported")]
    public List<string>? GrantTypesSupported { get; set; }

    [JsonPropertyName("code_challenge_methods_supported")]
    public List<string>? CodeChallengeMethodsSupported { get; set; }

    [JsonPropertyName("scopes_supported")]
    public List<string>? ScopesSupported { get; set; }

    [JsonPropertyName("token_endpoint_auth_methods_supported")]
    public List<string>? TokenEndpointAuthMethodsSupported { get; set; }

    [JsonExtensionData]
    public Dictionary<string, JsonElement>? ExtensionData { get; set; }
}

public sealed class PkcePair
{
    public string Verifier { get; set; } = "";
    public string Challenge { get; set; } = "";
    public string Method { get; set; } = "S256";
}

public sealed class ValidatedCallback
{
    public string Code { get; set; } = "";
    public string State { get; set; } = "";
    public string? Issuer { get; set; }
}

public sealed class DynamicClientRegistrationResult
{
    public string ClientId { get; set; } = "";
    public string? ClientSecret { get; set; }
    public JsonElement RegistrationResponse { get; set; }
}

internal static class JsonDefaults
{
    public static readonly JsonSerializerOptions ReadOptions = new()
    {
        PropertyNameCaseInsensitive = true,
    };

    public static readonly JsonSerializerOptions WriteOptions = new()
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        WriteIndented = true,
    };

    public static readonly JsonSerializerOptions CompactWriteOptions = new()
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };
}
