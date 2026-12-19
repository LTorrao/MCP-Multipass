using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace McpMultipass;

public sealed class AuthorizationUrlParams
{
    public string AuthorizationEndpoint { get; set; } = "";
    public string ClientId { get; set; } = "";
    public string RedirectUri { get; set; } = "";
    public string State { get; set; } = "";
    public string CodeChallenge { get; set; } = "";
    public string? Scope { get; set; }
    public string? Resource { get; set; }
    public Dictionary<string, string>? ExtraParams { get; set; }
}

public sealed class ExchangeCodeParams
{
    public string TokenEndpoint { get; set; } = "";
    public string ClientId { get; set; } = "";
    public string? ClientSecret { get; set; }
    public string Code { get; set; } = "";
    public string RedirectUri { get; set; } = "";
    public string CodeVerifier { get; set; } = "";
    public string? Resource { get; set; }
}

public sealed class RefreshTokenParams
{
    public string TokenEndpoint { get; set; } = "";
    public string ClientId { get; set; } = "";
    public string? ClientSecret { get; set; }
    public string RefreshToken { get; set; } = "";
    public string? Resource { get; set; }
    public string? Scope { get; set; }
}

public sealed class DeviceCodeRequestParams
{
    public string DeviceAuthorizationEndpoint { get; set; } = "";
    public string ClientId { get; set; } = "";
    public string? Scope { get; set; }
}

public sealed class DeviceCodeResponse
{
    public string DeviceCode { get; set; } = "";
    public string UserCode { get; set; } = "";
    public string VerificationUri { get; set; } = "";
    public string? VerificationUriComplete { get; set; }
    public double? ExpiresInSeconds { get; set; }
    public double IntervalSeconds { get; set; } = 5;
}

public sealed class DeviceTokenPollParams
{
    public string TokenEndpoint { get; set; } = "";
    public string ClientId { get; set; } = "";
    public string DeviceCode { get; set; } = "";
    public double IntervalSeconds { get; set; } = 5;
    public TimeSpan? Timeout { get; set; }
}

public sealed class DynamicClientRegistrationParams
{
    public string RegistrationEndpoint { get; set; } = "";
    public List<string> RedirectUris { get; set; } = new();
    public string ClientName { get; set; } = "";
    public string? Scope { get; set; }
    public string? Resource { get; set; }
}

public static class OAuth
{
    public static string Base64UrlEncode(byte[] bytes)
    {
        return Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
    }

    public static string ComputeS256Challenge(string verifier)
    {
        var hash = SHA256.HashData(Encoding.UTF8.GetBytes(verifier));
        return Base64UrlEncode(hash);
    }

    public static PkcePair GeneratePkce(string? verifier = null)
    {
        var value = verifier ?? Base64UrlEncode(RandomNumberGenerator.GetBytes(32));
        return new PkcePair
        {
            Verifier = value,
            Challenge = ComputeS256Challenge(value),
            Method = "S256",
        };
    }

    public static string GenerateState(int byteLength = 32)
    {
        return Base64UrlEncode(RandomNumberGenerator.GetBytes(byteLength));
    }

    public static string BuildAuthorizationUrl(AuthorizationUrlParams parameters)
    {
        var endpoint = new Uri(parameters.AuthorizationEndpoint);
        var parts = new List<string>();
        var existing = endpoint.Query.TrimStart('?');
        if (existing.Length > 0)
        {
            parts.Add(existing);
        }
        void Add(string key, string value)
        {
            parts.Add($"{Uri.EscapeDataString(key)}={Uri.EscapeDataString(value)}");
        }

        Add("response_type", "code");
        Add("client_id", parameters.ClientId);
        Add("redirect_uri", parameters.RedirectUri);
        Add("state", parameters.State);
        Add("code_challenge", parameters.CodeChallenge);
        Add("code_challenge_method", "S256");
        if (!string.IsNullOrEmpty(parameters.Scope))
        {
            Add("scope", parameters.Scope);
        }
        if (!string.IsNullOrEmpty(parameters.Resource))
        {
            Add("resource", parameters.Resource);
        }
        if (parameters.ExtraParams is not null)
        {
            foreach (var pair in parameters.ExtraParams)
            {
                Add(pair.Key, pair.Value);
            }
        }
        return $"{endpoint.GetLeftPart(UriPartial.Path)}?{string.Join("&", parts)}";
    }

    public static ValidatedCallback ValidateAuthorizationResponse(
        IReadOnlyDictionary<string, string> parameters,
        string expectedState,
        string? expectedIssuer = null,
        bool requireIssuer = false)
    {
        if (parameters.TryGetValue("error", out var error) && !string.IsNullOrEmpty(error))
        {
            parameters.TryGetValue("error_description", out var errorDescription);
            var message = string.IsNullOrEmpty(errorDescription)
                ? $"Authorization failed: {error}"
                : $"Authorization failed: {error} ({errorDescription})";
            throw new OAuthException(message, error, description: errorDescription);
        }
        if (!parameters.TryGetValue("state", out var state) ||
            string.IsNullOrEmpty(state) ||
            !string.Equals(state, expectedState, StringComparison.Ordinal))
        {
            throw new OAuthException("Authorization response state mismatch", "invalid_state");
        }
        parameters.TryGetValue("iss", out var issuer);
        if (expectedIssuer is not null)
        {
            if (!string.IsNullOrEmpty(issuer))
            {
                if (!string.Equals(issuer, expectedIssuer, StringComparison.Ordinal))
                {
                    throw new OAuthException(
                        $"Authorization response issuer mismatch: expected {expectedIssuer}, got {issuer}",
                        "invalid_issuer");
                }
            }
            else if (requireIssuer)
            {
                throw new OAuthException("Authorization response is missing the required issuer (iss) parameter", "missing_issuer");
            }
        }
        if (!parameters.TryGetValue("code", out var code) || string.IsNullOrEmpty(code))
        {
            throw new OAuthException("Authorization response is missing the code parameter", "missing_code");
        }
        return new ValidatedCallback
        {
            Code = code,
            State = state,
            Issuer = string.IsNullOrEmpty(issuer) ? null : issuer,
        };
    }

    private static async Task<TokenSet> ParseTokenResponseAsync(
        HttpResponseMessage response,
        CancellationToken cancellationToken)
    {
        var status = (int)response.StatusCode;
        var text = await response.Content.ReadAsStringAsync(cancellationToken).ConfigureAwait(false);
        JsonDocument document;
        try
        {
            document = JsonDocument.Parse(text.Length > 0 ? text : "{}");
        }
        catch (JsonException)
        {
            throw new OAuthException(
                $"Token endpoint returned non-JSON response (HTTP {status})",
                "invalid_token_response",
                status);
        }
        using (document)
        {
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object)
            {
                throw new OAuthException("Token endpoint returned an invalid JSON payload", "invalid_token_response", status);
            }
            var hasError = root.TryGetProperty("error", out var errorElement) && errorElement.ValueKind == JsonValueKind.String;
            if (!response.IsSuccessStatusCode || hasError)
            {
                var errorCode = hasError ? errorElement.GetString()! : "token_request_failed";
                string? description = null;
                if (root.TryGetProperty("error_description", out var descriptionElement) &&
                    descriptionElement.ValueKind == JsonValueKind.String)
                {
                    description = descriptionElement.GetString();
                }
                var message = string.IsNullOrEmpty(description)
                    ? $"Token request failed: {errorCode}"
                    : $"Token request failed: {errorCode} ({description})";
                throw new OAuthException(message, errorCode, status, description);
            }
            if (!root.TryGetProperty("access_token", out var accessTokenElement) ||
                accessTokenElement.ValueKind != JsonValueKind.String ||
                string.IsNullOrEmpty(accessTokenElement.GetString()))
            {
                throw new OAuthException("Token response is missing access_token", "invalid_token_response", status);
            }
            TokenSet? tokenSet;
            try
            {
                tokenSet = JsonSerializer.Deserialize<TokenSet>(root.GetRawText(), JsonDefaults.ReadOptions);
            }
            catch (JsonException)
            {
                throw new OAuthException("Token endpoint returned an invalid JSON payload", "invalid_token_response", status);
            }
            if (tokenSet is null)
            {
                throw new OAuthException("Token endpoint returned an invalid JSON payload", "invalid_token_response", status);
            }
            tokenSet.AccessToken = accessTokenElement.GetString()!;
            if (string.IsNullOrEmpty(tokenSet.TokenType))
            {
                tokenSet.TokenType = "Bearer";
            }
            return tokenSet;
        }
    }

    public static async Task<TokenSet> ExchangeAuthorizationCodeAsync(
        ExchangeCodeParams parameters,
        HttpClient httpClient,
        CancellationToken cancellationToken = default)
    {
        var form = new List<KeyValuePair<string, string>>
        {
            new("grant_type", "authorization_code"),
            new("code", parameters.Code),
            new("redirect_uri", parameters.RedirectUri),
            new("client_id", parameters.ClientId),
            new("code_verifier", parameters.CodeVerifier),
        };
        if (parameters.ClientSecret is not null)
        {
            form.Add(new("client_secret", parameters.ClientSecret));
        }
        if (parameters.Resource is not null)
        {
            form.Add(new("resource", parameters.Resource));
        }
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(15));
        using var request = new HttpRequestMessage(HttpMethod.Post, parameters.TokenEndpoint)
        {
            Content = new FormUrlEncodedContent(form),
        };
        request.Headers.Accept.ParseAdd("application/json");
        using var response = await httpClient.SendAsync(request, timeout.Token).ConfigureAwait(false);
        return await ParseTokenResponseAsync(response, timeout.Token).ConfigureAwait(false);
    }

    public static async Task<TokenSet> RefreshAccessTokenAsync(
        RefreshTokenParams parameters,
        HttpClient httpClient,
        CancellationToken cancellationToken = default)
    {
        var form = new List<KeyValuePair<string, string>>
        {
            new("grant_type", "refresh_token"),
            new("refresh_token", parameters.RefreshToken),
            new("client_id", parameters.ClientId),
        };
        if (parameters.ClientSecret is not null)
        {
            form.Add(new("client_secret", parameters.ClientSecret));
        }
        if (parameters.Resource is not null)
        {
            form.Add(new("resource", parameters.Resource));
        }
        if (!string.IsNullOrEmpty(parameters.Scope))
        {
            form.Add(new("scope", parameters.Scope));
        }
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(15));
        using var request = new HttpRequestMessage(HttpMethod.Post, parameters.TokenEndpoint)
        {
            Content = new FormUrlEncodedContent(form),
        };
        request.Headers.Accept.ParseAdd("application/json");
        using var response = await httpClient.SendAsync(request, timeout.Token).ConfigureAwait(false);
        return await ParseTokenResponseAsync(response, timeout.Token).ConfigureAwait(false);
    }

    /// <summary>
    /// RFC 8628 device authorization request. No client secret is involved; the
    /// authorization server endpoints are supplied by the caller.
    /// </summary>
    public static async Task<DeviceCodeResponse> RequestDeviceCodeAsync(
        DeviceCodeRequestParams parameters,
        HttpClient httpClient,
        CancellationToken cancellationToken = default)
    {
        var form = new List<KeyValuePair<string, string>>
        {
            new("client_id", parameters.ClientId),
        };
        if (!string.IsNullOrEmpty(parameters.Scope))
        {
            form.Add(new("scope", parameters.Scope));
        }
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(15));
        using var request = new HttpRequestMessage(HttpMethod.Post, parameters.DeviceAuthorizationEndpoint)
        {
            Content = new FormUrlEncodedContent(form),
        };
        request.Headers.Accept.ParseAdd("application/json");
        using var response = await httpClient.SendAsync(request, timeout.Token).ConfigureAwait(false);
        var status = (int)response.StatusCode;
        var text = await response.Content.ReadAsStringAsync(timeout.Token).ConfigureAwait(false);
        JsonDocument document;
        try
        {
            document = JsonDocument.Parse(text.Length > 0 ? text : "{}");
        }
        catch (JsonException)
        {
            throw new OAuthException(
                $"Device authorization endpoint returned non-JSON response (HTTP {status})",
                "invalid_device_response",
                status);
        }
        using (document)
        {
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object || !response.IsSuccessStatusCode)
            {
                var errorCode = root.ValueKind == JsonValueKind.Object &&
                    root.TryGetProperty("error", out var errorElement) &&
                    errorElement.ValueKind == JsonValueKind.String
                        ? errorElement.GetString()!
                        : "device_request_failed";
                throw new OAuthException($"Device authorization request failed: {errorCode}", errorCode, status);
            }
            string ReadString(string name)
            {
                if (root.TryGetProperty(name, out var element) && element.ValueKind == JsonValueKind.String)
                {
                    return element.GetString() ?? "";
                }
                return "";
            }
            var deviceCode = ReadString("device_code");
            var userCode = ReadString("user_code");
            var verificationUri = ReadString("verification_uri");
            if (string.IsNullOrEmpty(deviceCode) || string.IsNullOrEmpty(userCode) || string.IsNullOrEmpty(verificationUri))
            {
                throw new OAuthException(
                    "Device authorization response is missing device_code, user_code or verification_uri",
                    "invalid_device_response",
                    status);
            }
            var result = new DeviceCodeResponse
            {
                DeviceCode = deviceCode,
                UserCode = userCode,
                VerificationUri = verificationUri,
                VerificationUriComplete = string.IsNullOrEmpty(ReadString("verification_uri_complete"))
                    ? null
                    : ReadString("verification_uri_complete"),
            };
            if (root.TryGetProperty("expires_in", out var expiresInElement) &&
                expiresInElement.TryGetInt64(out var expiresIn))
            {
                result.ExpiresInSeconds = expiresIn;
            }
            if (root.TryGetProperty("interval", out var intervalElement) &&
                intervalElement.TryGetInt64(out var interval) && interval >= 0)
            {
                result.IntervalSeconds = interval;
            }
            return result;
        }
    }

    /// <summary>
    /// RFC 8628 device access-token polling. Retries through authorization_pending
    /// and slow_down responses until the user approves, denies, or the timeout fires.
    /// No client secret is involved.
    /// </summary>
    public static async Task<TokenSet> PollDeviceTokenAsync(
        DeviceTokenPollParams parameters,
        HttpClient httpClient,
        CancellationToken cancellationToken = default)
    {
        var interval = TimeSpan.FromSeconds(Math.Max(0, parameters.IntervalSeconds));
        var timeout = parameters.Timeout ?? TimeSpan.FromMinutes(10);
        var deadline = DateTimeOffset.UtcNow + timeout;
        while (true)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (DateTimeOffset.UtcNow >= deadline)
            {
                throw new OAuthException("Timed out waiting for device authorization", "device_timeout");
            }
            var form = new List<KeyValuePair<string, string>>
            {
                new("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
                new("device_code", parameters.DeviceCode),
                new("client_id", parameters.ClientId),
            };
            using var request = new HttpRequestMessage(HttpMethod.Post, parameters.TokenEndpoint)
            {
                Content = new FormUrlEncodedContent(form),
            };
            request.Headers.Accept.ParseAdd("application/json");
            using var response = await httpClient.SendAsync(request, cancellationToken).ConfigureAwait(false);
            var status = (int)response.StatusCode;
            var text = await response.Content.ReadAsStringAsync(cancellationToken).ConfigureAwait(false);
            string? errorCode = null;
            // RFC 8628 servers (and GitHub) may report pending/slow_down errors
            // with HTTP 200, so inspect the payload regardless of status code.
            try
            {
                using var errorDocument = JsonDocument.Parse(text.Length > 0 ? text : "{}");
                if (errorDocument.RootElement.ValueKind == JsonValueKind.Object &&
                    errorDocument.RootElement.TryGetProperty("error", out var errorElement) &&
                    errorElement.ValueKind == JsonValueKind.String)
                {
                    errorCode = errorElement.GetString();
                }
            }
            catch (JsonException)
            {
                // Fall through to a failed token request below.
            }
            if (errorCode == "authorization_pending")
            {
                await Task.Delay(interval, cancellationToken).ConfigureAwait(false);
                continue;
            }
            if (errorCode == "slow_down")
            {
                interval = TimeSpan.FromSeconds(interval.TotalSeconds + 5);
                await Task.Delay(interval, cancellationToken).ConfigureAwait(false);
                continue;
            }
            if (errorCode is not null)
            {
                throw new OAuthException($"Device authorization failed: {errorCode}", errorCode, status);
            }
            if (!response.IsSuccessStatusCode)
            {
                throw new OAuthException(
                    $"Device token endpoint returned HTTP {status}",
                    "token_request_failed",
                    status);
            }
            // Successful response: reuse the shared token-response parser by replaying
            // the payload through a synthetic response.
            using var replay = new HttpResponseMessage(response.StatusCode)
            {
                Content = new StringContent(text, Encoding.UTF8, "application/json"),
            };
            return await ParseTokenResponseAsync(replay, cancellationToken).ConfigureAwait(false);
        }
    }

    public static async Task<DynamicClientRegistrationResult> RegisterDynamicClientAsync(
        DynamicClientRegistrationParams parameters,
        HttpClient httpClient,
        CancellationToken cancellationToken = default)
    {
        var payload = new Dictionary<string, object?>
        {
            ["client_name"] = parameters.ClientName,
            ["redirect_uris"] = parameters.RedirectUris,
            ["grant_types"] = new[] { "authorization_code", "refresh_token" },
            ["response_types"] = new[] { "code" },
            ["token_endpoint_auth_method"] = "none",
        };
        if (parameters.Scope is not null)
        {
            payload["scope"] = parameters.Scope;
        }
        if (parameters.Resource is not null)
        {
            payload["resource"] = parameters.Resource;
        }
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(15));
        using var request = new HttpRequestMessage(HttpMethod.Post, parameters.RegistrationEndpoint)
        {
            Content = new StringContent(
                JsonSerializer.Serialize(payload, JsonDefaults.CompactWriteOptions),
                Encoding.UTF8,
                "application/json"),
        };
        request.Headers.Accept.ParseAdd("application/json");
        using var response = await httpClient.SendAsync(request, timeout.Token).ConfigureAwait(false);
        var status = (int)response.StatusCode;
        var text = await response.Content.ReadAsStringAsync(timeout.Token).ConfigureAwait(false);
        JsonDocument document;
        try
        {
            document = JsonDocument.Parse(text.Length > 0 ? text : "{}");
        }
        catch (JsonException)
        {
            throw new OAuthException(
                $"Registration endpoint returned non-JSON response (HTTP {status})",
                "invalid_registration_response",
                status);
        }
        using (document)
        {
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object)
            {
                throw new OAuthException(
                    "Registration endpoint returned an invalid JSON payload",
                    "invalid_registration_response",
                    status);
            }
            if (!response.IsSuccessStatusCode)
            {
                var errorCode = root.TryGetProperty("error", out var errorElement) && errorElement.ValueKind == JsonValueKind.String
                    ? errorElement.GetString()!
                    : "registration_failed";
                throw new OAuthException($"Dynamic client registration failed: {errorCode}", errorCode, status);
            }
            if (!root.TryGetProperty("client_id", out var clientIdElement) ||
                clientIdElement.ValueKind != JsonValueKind.String ||
                string.IsNullOrEmpty(clientIdElement.GetString()))
            {
                throw new OAuthException("Registration response is missing client_id", "invalid_registration_response", status);
            }
            string? clientSecret = null;
            if (root.TryGetProperty("client_secret", out var secretElement) && secretElement.ValueKind == JsonValueKind.String)
            {
                clientSecret = secretElement.GetString();
            }
            return new DynamicClientRegistrationResult
            {
                ClientId = clientIdElement.GetString()!,
                ClientSecret = clientSecret,
                RegistrationResponse = root.Clone(),
            };
        }
    }
}

public sealed class LoopbackCallbackServer : IAsyncDisposable
{
    private readonly TcpListener _listener;
    private readonly string _path;
    private readonly CancellationTokenSource _disposeCts = new();
    private readonly TaskCompletionSource<Dictionary<string, string>> _callbackTcs =
        new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly Task _acceptLoop;
    private bool _disposed;

    public string RedirectUri { get; }

    private LoopbackCallbackServer(TcpListener listener, string path)
    {
        _listener = listener;
        _path = path;
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        RedirectUri = $"http://127.0.0.1:{port}{path}";
        _ = _callbackTcs.Task.ContinueWith(t => _ = t.Exception, TaskContinuationOptions.OnlyOnFaulted);
        _acceptLoop = Task.Run(AcceptLoopAsync);
    }

    public static Task<LoopbackCallbackServer> StartAsync(
        string host = "127.0.0.1",
        int port = 0,
        string path = "/callback",
        CancellationToken cancellationToken = default)
    {
        var address = host == "localhost" ? IPAddress.Loopback : IPAddress.Parse(host);
        var listener = new TcpListener(address, port);
        listener.Start();
        return Task.FromResult(new LoopbackCallbackServer(listener, path));
    }

    private async Task AcceptLoopAsync()
    {
        while (!_disposeCts.IsCancellationRequested)
        {
            TcpClient client;
            try
            {
                client = await _listener.AcceptTcpClientAsync(_disposeCts.Token).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                break;
            }
            catch (ObjectDisposedException)
            {
                break;
            }
            catch (SocketException)
            {
                break;
            }
            _ = Task.Run(() => HandleClientAsync(client));
        }
    }

    private async Task HandleClientAsync(TcpClient client)
    {
        using (client)
        {
            try
            {
                using var stream = client.GetStream();
                using var reader = new StreamReader(stream, Encoding.ASCII, false, 1024, leaveOpen: true);
                var requestLine = await reader.ReadLineAsync().ConfigureAwait(false);
                if (string.IsNullOrEmpty(requestLine))
                {
                    return;
                }
                string? line;
                while (!string.IsNullOrEmpty(line = await reader.ReadLineAsync().ConfigureAwait(false)))
                {
                    // Consume headers.
                }
                var parts = requestLine.Split(' ');
                if (parts.Length < 2 || parts[0] != "GET")
                {
                    await WriteResponseAsync(stream, 404, "Not Found", "text/plain; charset=utf-8", "Not found").ConfigureAwait(false);
                    return;
                }
                var target = parts[1];
                if (!target.StartsWith('/'))
                {
                    target = "/" + target;
                }
                if (!Uri.TryCreate($"http://127.0.0.1{target}", UriKind.Absolute, out var requestUri) ||
                    requestUri.AbsolutePath != _path)
                {
                    await WriteResponseAsync(stream, 404, "Not Found", "text/plain; charset=utf-8", "Not found").ConfigureAwait(false);
                    return;
                }
                var parameters = ParseQuery(requestUri.Query);
                await WriteResponseAsync(
                    stream,
                    200,
                    "OK",
                    "text/html; charset=utf-8",
                    "<!doctype html><html><body><p>Authorization complete. You may close this window.</p></body></html>").ConfigureAwait(false);
                _callbackTcs.TrySetResult(parameters);
            }
            catch
            {
                // Ignore malformed or aborted loopback connections.
            }
        }
    }

    private static async Task WriteResponseAsync(
        NetworkStream stream,
        int status,
        string reason,
        string contentType,
        string body)
    {
        var bodyBytes = Encoding.UTF8.GetBytes(body);
        var header = $"HTTP/1.1 {status} {reason}\r\n" +
                     $"Content-Type: {contentType}\r\n" +
                     $"Content-Length: {bodyBytes.Length}\r\n" +
                     "Cache-Control: no-store\r\n" +
                     "Connection: close\r\n\r\n";
        var headerBytes = Encoding.ASCII.GetBytes(header);
        await stream.WriteAsync(headerBytes).ConfigureAwait(false);
        await stream.WriteAsync(bodyBytes).ConfigureAwait(false);
        await stream.FlushAsync().ConfigureAwait(false);
    }

    private static Dictionary<string, string> ParseQuery(string query)
    {
        var result = new Dictionary<string, string>(StringComparer.Ordinal);
        var trimmed = query.StartsWith('?') ? query[1..] : query;
        if (trimmed.Length == 0)
        {
            return result;
        }
        foreach (var segment in trimmed.Split('&'))
        {
            if (segment.Length == 0)
            {
                continue;
            }
            var equals = segment.IndexOf('=');
            var rawKey = equals < 0 ? segment : segment[..equals];
            var rawValue = equals < 0 ? "" : segment[(equals + 1)..];
            try
            {
                var key = Uri.UnescapeDataString(rawKey.Replace('+', ' '));
                var value = Uri.UnescapeDataString(rawValue.Replace('+', ' '));
                result[key] = value;
            }
            catch
            {
                // Skip malformed query components.
            }
        }
        return result;
    }

    public async Task<Dictionary<string, string>> WaitForCallbackAsync(
        TimeSpan? timeout = null,
        CancellationToken cancellationToken = default)
    {
        var effectiveTimeout = timeout ?? TimeSpan.FromSeconds(120);
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(_disposeCts.Token, cancellationToken);
        linked.CancelAfter(effectiveTimeout);
        var delay = Task.Delay(effectiveTimeout, linked.Token);
        var completed = await Task.WhenAny(_callbackTcs.Task, delay).ConfigureAwait(false);
        if (completed == _callbackTcs.Task)
        {
            return await _callbackTcs.Task.ConfigureAwait(false);
        }
        if (_disposeCts.IsCancellationRequested)
        {
            throw new OAuthException("Loopback callback server closed before receiving a callback", "callback_closed");
        }
        throw new OAuthException("Timed out waiting for the authorization callback", "callback_timeout");
    }

    public async ValueTask DisposeAsync()
    {
        if (_disposed)
        {
            return;
        }
        _disposed = true;
        _disposeCts.Cancel();
        try
        {
            _listener.Stop();
        }
        catch
        {
            // Best effort listener shutdown.
        }
        _callbackTcs.TrySetException(new OAuthException(
            "Loopback callback server closed before receiving a callback",
            "callback_closed"));
        try
        {
            await _acceptLoop.ConfigureAwait(false);
        }
        catch
        {
            // Best effort accept-loop shutdown.
        }
        _disposeCts.Dispose();
    }
}
