using System.Net;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace McpMultipass;

public sealed class ParsedWwwAuthenticate
{
    public string Scheme { get; set; } = "";
    public Dictionary<string, string> Params { get; set; } = new();
    public string? ResourceMetadataUrl { get; set; }
    public string? Scope { get; set; }
}

public static class Discovery
{
    private static readonly Regex WwwParamPattern = new(
        "([A-Za-z0-9_.-]+)\\s*=\\s*(?:\"((?:[^\"\\\\]|\\\\.)*)\"|([^,\\s]+))",
        RegexOptions.Compiled);

    private static readonly Regex QuotedResourceMetadata = new(
        "resource_metadata\\s*=\\s*\"((?:[^\"\\\\]|\\\\.)*)\"",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    private static readonly Regex BareResourceMetadata = new(
        "resource_metadata\\s*=\\s*([^,\\s]+)",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    public static string? ExtractResourceMetadataUrl(string header)
    {
        var quoted = QuotedResourceMetadata.Match(header);
        if (quoted.Success && quoted.Groups[1].Value.Length > 0)
        {
            return Regex.Replace(quoted.Groups[1].Value, "\\\\(.)", "$1");
        }
        var bare = BareResourceMetadata.Match(header);
        if (bare.Success && bare.Groups[1].Value.Length > 0)
        {
            return bare.Groups[1].Value;
        }
        return null;
    }

    public static ParsedWwwAuthenticate ParseWwwAuthenticate(string header)
    {
        var trimmed = header.Trim();
        var spaceIndex = trimmed.IndexOf(' ');
        var scheme = spaceIndex == -1 ? trimmed : trimmed[..spaceIndex];
        var rest = spaceIndex == -1 ? "" : trimmed[(spaceIndex + 1)..];
        var parameters = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (Match match in WwwParamPattern.Matches(rest))
        {
            var key = match.Groups[1].Value.ToLowerInvariant();
            var quoted = match.Groups[2];
            var raw = quoted.Success
                ? Regex.Replace(quoted.Value, "\\\\(.)", "$1")
                : match.Groups[3].Value;
            if (key.Length > 0)
            {
                parameters[key] = raw;
            }
        }
        parameters.TryGetValue("resource_metadata", out var resourceMetadataUrl);
        parameters.TryGetValue("scope", out var scope);
        return new ParsedWwwAuthenticate
        {
            Scheme = scheme,
            Params = parameters,
            ResourceMetadataUrl = resourceMetadataUrl,
            Scope = scope,
        };
    }

    private static string NormalizeHostname(string hostname)
    {
        return hostname.StartsWith('[') && hostname.EndsWith(']') ? hostname[1..^1] : hostname;
    }

    private static bool IsLoopbackHostname(string hostname)
    {
        var host = NormalizeHostname(hostname).ToLowerInvariant();
        if (host == "localhost")
        {
            return true;
        }
        return IPAddress.TryParse(host, out var address) && IPAddress.IsLoopback(address);
    }

    private static bool IsPrivateIpv4(string hostname)
    {
        var parts = hostname.Split('.');
        if (parts.Length != 4)
        {
            return false;
        }
        var octets = new int[4];
        for (var i = 0; i < 4; i++)
        {
            if (!int.TryParse(parts[i], out var value) || value < 0 || value > 255)
            {
                return false;
            }
            octets[i] = value;
        }
        var a = octets[0];
        var b = octets[1];
        if (a == 10 || a == 127 || a == 0)
        {
            return true;
        }
        if (a == 169 && b == 254)
        {
            return true;
        }
        if (a == 172 && b >= 16 && b <= 31)
        {
            return true;
        }
        if (a == 192 && b == 168)
        {
            return true;
        }
        if (a == 100 && b >= 64 && b <= 127)
        {
            return true;
        }
        return false;
    }

    public static Uri AssertAllowedEndpoint(string input, bool allowLoopback = true)
    {
        if (!Uri.TryCreate(input, UriKind.Absolute, out var url))
        {
            throw new DiscoveryException($"Invalid endpoint URL: {input}", "invalid_url");
        }
        if (!string.IsNullOrEmpty(url.UserInfo))
        {
            throw new DiscoveryException("Endpoint URL must not contain embedded credentials", "invalid_url");
        }
        if (!string.IsNullOrEmpty(url.Fragment))
        {
            throw new DiscoveryException("Endpoint URL must not contain a fragment", "invalid_url");
        }
        var host = NormalizeHostname(url.Host).ToLowerInvariant();
        var loopback = IsLoopbackHostname(url.Host);
        if (loopback && !allowLoopback)
        {
            throw new DiscoveryException($"Loopback endpoint is disallowed: {Origin(url)}", "loopback_disallowed");
        }
        if (url.Scheme == Uri.UriSchemeHttp)
        {
            if (!loopback)
            {
                throw new DiscoveryException("Only https endpoints are allowed (except loopback http)", "insecure_endpoint");
            }
            return url;
        }
        if (url.Scheme != Uri.UriSchemeHttps)
        {
            throw new DiscoveryException($"Unsupported endpoint protocol: {url.Scheme}", "invalid_url");
        }
        if (IsPrivateIpv4(host) && !loopback)
        {
            throw new DiscoveryException($"Endpoint resolves to a private or disallowed address: {host}", "private_address");
        }
        if (host == "::" || host.StartsWith("fe80:", StringComparison.Ordinal) ||
            host.StartsWith("fc", StringComparison.Ordinal) || host.StartsWith("fd", StringComparison.Ordinal))
        {
            throw new DiscoveryException($"Endpoint resolves to a private or disallowed address: {host}", "private_address");
        }
        return url;
    }

    private static string Origin(Uri url)
    {
        return url.GetLeftPart(UriPartial.Authority);
    }

    public static string BuildProtectedResourceMetadataUrl(string serverUrl)
    {
        var url = AssertAllowedEndpoint(serverUrl);
        var path = url.AbsolutePath.TrimEnd('/');
        return $"{Origin(url)}/.well-known/oauth-protected-resource{path}";
    }

    public static async Task<ProtectedResourceMetadata> DiscoverProtectedResourceMetadataAsync(
        string serverUrl,
        HttpClient httpClient,
        string? wwwAuthenticate = null,
        bool allowLoopback = true,
        CancellationToken cancellationToken = default)
    {
        var server = AssertAllowedEndpoint(serverUrl, allowLoopback);
        string metadataUrl;
        if (!string.IsNullOrEmpty(wwwAuthenticate))
        {
            var parsed = ParseWwwAuthenticate(wwwAuthenticate);
            if (!string.IsNullOrEmpty(parsed.ResourceMetadataUrl))
            {
                var resolved = new Uri(server, parsed.ResourceMetadataUrl).ToString();
                metadataUrl = AssertAllowedEndpoint(resolved, allowLoopback).ToString();
            }
            else
            {
                metadataUrl = BuildProtectedResourceMetadataUrl(server.ToString());
            }
        }
        else
        {
            metadataUrl = BuildProtectedResourceMetadataUrl(server.ToString());
        }

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(15));
        using var request = new HttpRequestMessage(HttpMethod.Get, metadataUrl);
        request.Headers.Accept.ParseAdd("application/json");
        using var response = await httpClient.SendAsync(request, timeout.Token).ConfigureAwait(false);
        if (!response.IsSuccessStatusCode)
        {
            throw new DiscoveryException(
                $"Protected-resource metadata request failed with HTTP {(int)response.StatusCode}",
                "protected_resource_metadata_unavailable");
        }
        var text = await response.Content.ReadAsStringAsync(timeout.Token).ConfigureAwait(false);
        JsonDocument document;
        try
        {
            document = JsonDocument.Parse(text);
        }
        catch (JsonException)
        {
            throw new DiscoveryException("Protected-resource metadata is not valid JSON", "invalid_metadata");
        }
        using (document)
        {
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object)
            {
                throw new DiscoveryException("Protected-resource metadata is not a JSON object", "invalid_metadata");
            }
            if (!root.TryGetProperty("resource", out var resourceElement) ||
                resourceElement.ValueKind != JsonValueKind.String ||
                string.IsNullOrEmpty(resourceElement.GetString()))
            {
                throw new DiscoveryException("Protected-resource metadata is missing resource", "invalid_metadata");
            }
            if (!root.TryGetProperty("authorization_servers", out var serversElement) ||
                serversElement.ValueKind != JsonValueKind.Array)
            {
                throw new DiscoveryException("Protected-resource metadata is missing authorization_servers", "invalid_metadata");
            }
            var servers = new List<string>();
            foreach (var element in serversElement.EnumerateArray())
            {
                if (element.ValueKind != JsonValueKind.String || string.IsNullOrEmpty(element.GetString()))
                {
                    throw new DiscoveryException("Protected-resource metadata is missing authorization_servers", "invalid_metadata");
                }
                servers.Add(element.GetString()!);
            }
            foreach (var issuer in servers)
            {
                AssertAllowedEndpoint(issuer, allowLoopback);
            }
            try
            {
                return JsonSerializer.Deserialize<ProtectedResourceMetadata>(root.GetRawText(), JsonDefaults.ReadOptions)
                    ?? throw new DiscoveryException("Protected-resource metadata is not a JSON object", "invalid_metadata");
            }
            catch (JsonException)
            {
                throw new DiscoveryException("Protected-resource metadata is malformed", "invalid_metadata");
            }
        }
    }

    public static List<string> AuthorizationServerMetadataUrls(string issuerUrl)
    {
        var issuer = AssertAllowedEndpoint(issuerUrl);
        var path = issuer.AbsolutePath.TrimEnd('/');
        var origin = Origin(issuer);
        var candidates = new List<string>();
        if (path.Length == 0)
        {
            candidates.Add($"{origin}/.well-known/oauth-authorization-server");
        }
        else
        {
            var first = $"{origin}{path}/.well-known/oauth-authorization-server";
            var second = $"{origin}/.well-known/oauth-authorization-server{path}";
            candidates.Add(first);
            if (second != first)
            {
                candidates.Add(second);
            }
        }
        return candidates;
    }

    public static async Task<AuthorizationServerMetadata> DiscoverAuthorizationServerMetadataAsync(
        string issuerUrl,
        HttpClient httpClient,
        bool allowLoopback = true,
        CancellationToken cancellationToken = default)
    {
        var candidates = AuthorizationServerMetadataUrls(issuerUrl);
        var attempted = new List<string>();
        foreach (var candidate in candidates)
        {
            AssertAllowedEndpoint(candidate, allowLoopback);
            attempted.Add(candidate);
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            timeout.CancelAfter(TimeSpan.FromSeconds(15));
            try
            {
                using var request = new HttpRequestMessage(HttpMethod.Get, candidate);
                request.Headers.Accept.ParseAdd("application/json");
                using var response = await httpClient.SendAsync(request, timeout.Token).ConfigureAwait(false);
                if (!response.IsSuccessStatusCode)
                {
                    continue;
                }
                var text = await response.Content.ReadAsStringAsync(timeout.Token).ConfigureAwait(false);
                using var document = JsonDocument.Parse(text);
                var root = document.RootElement;
                if (root.ValueKind != JsonValueKind.Object)
                {
                    continue;
                }
                if (!root.TryGetProperty("issuer", out var issuerElement) || issuerElement.ValueKind != JsonValueKind.String ||
                    !root.TryGetProperty("authorization_endpoint", out var authElement) || authElement.ValueKind != JsonValueKind.String ||
                    !root.TryGetProperty("token_endpoint", out var tokenElement) || tokenElement.ValueKind != JsonValueKind.String)
                {
                    continue;
                }
                AssertAllowedEndpoint(authElement.GetString()!, allowLoopback);
                AssertAllowedEndpoint(tokenElement.GetString()!, allowLoopback);
                if (root.TryGetProperty("registration_endpoint", out var registrationElement) &&
                    registrationElement.ValueKind == JsonValueKind.String)
                {
                    AssertAllowedEndpoint(registrationElement.GetString()!, allowLoopback);
                }
                var metadata = JsonSerializer.Deserialize<AuthorizationServerMetadata>(root.GetRawText(), JsonDefaults.ReadOptions);
                if (metadata is not null)
                {
                    return metadata;
                }
            }
            catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
            {
                continue;
            }
            catch (HttpRequestException)
            {
                continue;
            }
            catch (JsonException)
            {
                continue;
            }
        }
        throw new DiscoveryException(
            $"Authorization server metadata unavailable for issuer {issuerUrl} (tried: {string.Join(", ", attempted)})",
            "authorization_server_metadata_unavailable");
    }

    public static string DetectRegistrationMethod(
        AuthorizationServerMetadata? metadata,
        ClientConfig? preRegisteredClient)
    {
        if (metadata is not null && !string.IsNullOrEmpty(metadata.RegistrationEndpoint))
        {
            return "dynamic";
        }
        if (preRegisteredClient is not null && !string.IsNullOrEmpty(preRegisteredClient.ClientId))
        {
            return "pre-registered";
        }
        return "none";
    }
}
