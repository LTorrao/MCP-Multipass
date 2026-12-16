using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace McpMultipass;

public sealed class McpClientOptions
{
    public HttpClient? HttpClient { get; set; }
    public ClientInfo? ClientInfo { get; set; }
    public string? ProtocolVersion { get; set; }
    public string? AccessToken { get; set; }
    public int TimeoutMs { get; set; } = 30000;
}

public sealed class McpClient
{
    private static readonly Regex SseBlockSeparator = new(@"\r?\n\r?\n", RegexOptions.Compiled);

    private readonly HttpClient _httpClient;
    private readonly ClientInfo _clientInfo;
    private readonly string _requestedProtocolVersion;
    private readonly int _timeoutMs;
    private string? _accessToken;
    private string? _sessionId;
    private string? _protocolVersion;
    private long _nextId;

    public string Endpoint { get; }
    public string? SessionId => _sessionId;

    public McpClient(string endpoint, McpClientOptions? options = null)
    {
        options ??= new McpClientOptions();
        Endpoint = endpoint;
        _httpClient = options.HttpClient ?? HttpClientHelper.CreateDefault();
        _clientInfo = options.ClientInfo ?? new ClientInfo();
        _requestedProtocolVersion = options.ProtocolVersion ?? "2025-03-26";
        _accessToken = options.AccessToken;
        _timeoutMs = options.TimeoutMs;
    }

    public void SetAccessToken(string? token)
    {
        _accessToken = token;
    }

    private Dictionary<string, string> BuildHeaders()
    {
        var headers = new Dictionary<string, string>
        {
            ["content-type"] = "application/json",
            ["accept"] = "application/json, text/event-stream",
        };
        if (!string.IsNullOrEmpty(_accessToken))
        {
            headers["authorization"] = $"Bearer {_accessToken}";
        }
        if (!string.IsNullOrEmpty(_sessionId))
        {
            headers["mcp-session-id"] = _sessionId;
        }
        if (!string.IsNullOrEmpty(_protocolVersion))
        {
            headers["mcp-protocol-version"] = _protocolVersion;
        }
        return headers;
    }

    private static Dictionary<string, string> CollectHeaders(HttpResponseMessage response)
    {
        var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var header in response.Headers)
        {
            headers[header.Key] = string.Join(", ", header.Value);
        }
        foreach (var header in response.Content.Headers)
        {
            headers[header.Key] = string.Join(", ", header.Value);
        }
        return headers;
    }

    private async Task<JsonElement?> PostAsync(
        string method,
        JsonNode? parameters,
        bool notification,
        CancellationToken cancellationToken)
    {
        long? id = null;
        var payload = new JsonObject
        {
            ["jsonrpc"] = "2.0",
            ["method"] = method,
        };
        if (!notification)
        {
            id = Interlocked.Increment(ref _nextId);
            payload["id"] = id.Value;
        }
        if (parameters is not null)
        {
            payload["params"] = parameters.DeepClone();
        }

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(_timeoutMs);
        using var request = new HttpRequestMessage(HttpMethod.Post, Endpoint)
        {
            Content = new StringContent(payload.ToJsonString(), Encoding.UTF8, "application/json"),
        };
        foreach (var header in BuildHeaders())
        {
            if (header.Key == "content-type")
            {
                continue;
            }
            request.Headers.TryAddWithoutValidation(header.Key, header.Value);
        }
        using var response = await _httpClient.SendAsync(request, timeout.Token).ConfigureAwait(false);
        if (response.Headers.TryGetValues("mcp-session-id", out var sessionValues))
        {
            var sessionHeader = sessionValues.FirstOrDefault();
            if (!string.IsNullOrEmpty(sessionHeader))
            {
                _sessionId = sessionHeader;
            }
        }
        if ((int)response.StatusCode == 401)
        {
            response.Headers.TryGetValues("www-authenticate", out var wwwValues);
            var wwwAuthenticate = wwwValues?.FirstOrDefault();
            throw new AuthRequiredException(401, wwwAuthenticate, CollectHeaders(response));
        }
        if (notification)
        {
            if (!response.IsSuccessStatusCode)
            {
                var text = await response.Content.ReadAsStringAsync(timeout.Token).ConfigureAwait(false);
                var snippet = text.Length > 200 ? text[..200] : text;
                throw new MultipassException($"MCP notification {method} failed with HTTP {(int)response.StatusCode}: {snippet}");
            }
            return null;
        }
        if (!response.IsSuccessStatusCode)
        {
            var text = await response.Content.ReadAsStringAsync(timeout.Token).ConfigureAwait(false);
            try
            {
                using var document = JsonDocument.Parse(text);
                var root = document.RootElement;
                if (root.ValueKind == JsonValueKind.Object &&
                    root.TryGetProperty("error", out var errorElement) &&
                    errorElement.ValueKind == JsonValueKind.Object &&
                    errorElement.TryGetProperty("code", out var codeElement) &&
                    codeElement.ValueKind == JsonValueKind.Number)
                {
                    var message = errorElement.TryGetProperty("message", out var messageElement) &&
                                  messageElement.ValueKind == JsonValueKind.String
                        ? messageElement.GetString()!
                        : $"MCP request {method} failed";
                    JsonElement? data = null;
                    if (errorElement.TryGetProperty("data", out var dataElement))
                    {
                        data = dataElement.Clone();
                    }
                    throw new JsonRpcException(message, codeElement.GetInt32(), data);
                }
            }
            catch (JsonException)
            {
                // Ignore non-JSON error body.
            }
            var snippet = text.Length > 200 ? text[..200] : text;
            throw new MultipassException($"MCP request {method} failed with HTTP {(int)response.StatusCode}: {snippet}");
        }

        var contentType = response.Content.Headers.ContentType?.MediaType ?? "";
        if (contentType.Contains("text/event-stream", StringComparison.OrdinalIgnoreCase))
        {
            var text = await response.Content.ReadAsStringAsync(timeout.Token).ConfigureAwait(false);
            var messages = ParseSseMessages(text);
            var match = messages.FirstOrDefault(message => id.HasValue && IdMatches(message, id.Value));
            if (match.ValueKind == JsonValueKind.Undefined && messages.Count > 0)
            {
                match = messages[0];
            }
            if (match.ValueKind == JsonValueKind.Undefined)
            {
                throw new MultipassException($"MCP SSE response for {method} did not contain a JSON-RPC message");
            }
            return Unwrap(match, method);
        }

        var body = await response.Content.ReadAsStringAsync(timeout.Token).ConfigureAwait(false);
        if (body.Length == 0)
        {
            throw new MultipassException($"MCP request {method} returned an empty response body");
        }
        JsonDocument bodyDocument;
        try
        {
            bodyDocument = JsonDocument.Parse(body);
        }
        catch (JsonException)
        {
            throw new MultipassException($"MCP request {method} returned non-JSON response");
        }
        using (bodyDocument)
        {
            var root = bodyDocument.RootElement;
            if (root.ValueKind == JsonValueKind.Array)
            {
                JsonElement? matched = null;
                foreach (var item in root.EnumerateArray())
                {
                    if (id.HasValue && IdMatches(item, id.Value))
                    {
                        matched = item;
                        break;
                    }
                }
                if (matched is null && root.GetArrayLength() > 0)
                {
                    matched = root[0];
                }
                if (matched is null)
                {
                    throw new MultipassException($"MCP batch response for {method} did not contain a JSON-RPC message");
                }
                return Unwrap(matched.Value, method);
            }
            return Unwrap(root, method);
        }
    }

    private static bool IdMatches(JsonElement message, long id)
    {
        return message.ValueKind == JsonValueKind.Object &&
               message.TryGetProperty("id", out var idElement) &&
               idElement.ValueKind == JsonValueKind.Number &&
               idElement.TryGetInt64(out var value) &&
               value == id;
    }

    private static JsonElement? Unwrap(JsonElement message, string method)
    {
        if (message.ValueKind == JsonValueKind.Object &&
            message.TryGetProperty("error", out var errorElement) &&
            errorElement.ValueKind == JsonValueKind.Object)
        {
            var messageText = errorElement.TryGetProperty("message", out var messageProp) &&
                              messageProp.ValueKind == JsonValueKind.String
                ? messageProp.GetString()!
                : $"MCP request {method} failed";
            var code = -32603;
            if (errorElement.TryGetProperty("code", out var codeProp) &&
                codeProp.ValueKind == JsonValueKind.Number &&
                codeProp.TryGetInt32(out var parsedCode))
            {
                code = parsedCode;
            }
            JsonElement? data = null;
            if (errorElement.TryGetProperty("data", out var dataProp))
            {
                data = dataProp.Clone();
            }
            throw new JsonRpcException(messageText, code, data);
        }
        if (message.ValueKind == JsonValueKind.Object &&
            message.TryGetProperty("result", out var resultElement))
        {
            return resultElement.Clone();
        }
        return null;
    }

    private static List<JsonElement> ParseSseMessages(string text)
    {
        var messages = new List<JsonElement>();
        foreach (var block in SseBlockSeparator.Split(text))
        {
            var dataLines = new List<string>();
            foreach (var line in block.Split('\n'))
            {
                var normalized = line.TrimEnd('\r');
                if (normalized.StartsWith("data:", StringComparison.Ordinal))
                {
                    dataLines.Add(normalized[5..].TrimStart());
                }
            }
            if (dataLines.Count == 0)
            {
                continue;
            }
            var data = string.Join("\n", dataLines);
            try
            {
                using var document = JsonDocument.Parse(data);
                var root = document.RootElement;
                if (root.ValueKind == JsonValueKind.Array)
                {
                    foreach (var item in root.EnumerateArray())
                    {
                        if (item.ValueKind == JsonValueKind.Object)
                        {
                            messages.Add(item.Clone());
                        }
                    }
                }
                else if (root.ValueKind == JsonValueKind.Object)
                {
                    messages.Add(root.Clone());
                }
            }
            catch (JsonException)
            {
                // Ignore non-JSON SSE events.
            }
        }
        return messages;
    }

    public async Task<McpInitializeResult> InitializeAsync(CancellationToken cancellationToken = default)
    {
        var parameters = new JsonObject
        {
            ["protocolVersion"] = _requestedProtocolVersion,
            ["capabilities"] = new JsonObject(),
            ["clientInfo"] = new JsonObject
            {
                ["name"] = _clientInfo.Name,
                ["version"] = _clientInfo.Version,
            },
        };
        var result = await PostAsync("initialize", parameters, false, cancellationToken).ConfigureAwait(false);
        var protocolVersion = _requestedProtocolVersion;
        JsonElement capabilities = default;
        JsonElement? serverInfo = null;
        if (result.HasValue && result.Value.ValueKind == JsonValueKind.Object)
        {
            var root = result.Value;
            if (root.TryGetProperty("protocolVersion", out var protocolElement) &&
                protocolElement.ValueKind == JsonValueKind.String)
            {
                protocolVersion = protocolElement.GetString()!;
            }
            if (root.TryGetProperty("capabilities", out var capabilitiesElement) &&
                capabilitiesElement.ValueKind == JsonValueKind.Object)
            {
                capabilities = capabilitiesElement.Clone();
            }
            if (root.TryGetProperty("serverInfo", out var serverInfoElement))
            {
                serverInfo = serverInfoElement.Clone();
            }
        }
        if (capabilities.ValueKind == JsonValueKind.Undefined)
        {
            using var empty = JsonDocument.Parse("{}");
            capabilities = empty.RootElement.Clone();
        }
        _protocolVersion = protocolVersion;
        await PostAsync("notifications/initialized", null, true, cancellationToken).ConfigureAwait(false);
        return new McpInitializeResult
        {
            ProtocolVersion = protocolVersion,
            Capabilities = capabilities,
            ServerInfo = serverInfo,
        };
    }

    public async Task<List<McpTool>> ListToolsAsync(CancellationToken cancellationToken = default)
    {
        var result = await PostAsync("tools/list", new JsonObject(), false, cancellationToken).ConfigureAwait(false);
        if (result.HasValue && result.Value.ValueKind == JsonValueKind.Object &&
            result.Value.TryGetProperty("tools", out var toolsElement) &&
            toolsElement.ValueKind == JsonValueKind.Array)
        {
            try
            {
                return JsonSerializer.Deserialize<List<McpTool>>(toolsElement.GetRawText(), JsonDefaults.ReadOptions)
                       ?? new List<McpTool>();
            }
            catch (JsonException)
            {
                return new List<McpTool>();
            }
        }
        return new List<McpTool>();
    }

    public async Task<McpCallResult> CallToolAsync(
        string name,
        JsonObject? arguments = null,
        CancellationToken cancellationToken = default)
    {
        var parameters = new JsonObject
        {
            ["name"] = name,
            ["arguments"] = arguments?.DeepClone() ?? new JsonObject(),
        };
        var result = await PostAsync("tools/call", parameters, false, cancellationToken).ConfigureAwait(false);
        if (result.HasValue && result.Value.ValueKind == JsonValueKind.Object)
        {
            try
            {
                return JsonSerializer.Deserialize<McpCallResult>(result.Value.GetRawText(), JsonDefaults.ReadOptions)
                       ?? new McpCallResult();
            }
            catch (JsonException)
            {
                return new McpCallResult();
            }
        }
        return new McpCallResult();
    }

    public async Task<JsonElement> PingAsync(CancellationToken cancellationToken = default)
    {
        var result = await PostAsync("ping", new JsonObject(), false, cancellationToken).ConfigureAwait(false);
        if (result.HasValue)
        {
            return result.Value;
        }
        using var empty = JsonDocument.Parse("{}");
        return empty.RootElement.Clone();
    }

    public async Task CloseAsync()
    {
        if (string.IsNullOrEmpty(_sessionId))
        {
            return;
        }
        try
        {
            using var timeout = new CancellationTokenSource(_timeoutMs);
            using var request = new HttpRequestMessage(HttpMethod.Delete, Endpoint);
            foreach (var header in BuildHeaders())
            {
                if (header.Key == "content-type")
                {
                    continue;
                }
                request.Headers.TryAddWithoutValidation(header.Key, header.Value);
            }
            using var response = await _httpClient.SendAsync(request, timeout.Token).ConfigureAwait(false);
        }
        catch
        {
            // Best effort session termination.
        }
        finally
        {
            _sessionId = null;
        }
    }
}
