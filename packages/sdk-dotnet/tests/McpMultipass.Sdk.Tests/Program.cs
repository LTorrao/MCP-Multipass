using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using McpMultipass;

namespace McpMultipass.Tests;

internal static class Check
{
    public static void True(bool condition, string message)
    {
        if (!condition)
        {
            throw new Exception(message);
        }
    }

    public static void Equal<T>(T expected, T actual, string message)
    {
        if (!EqualityComparer<T>.Default.Equals(expected, actual))
        {
            throw new Exception($"{message}: expected '{expected}', got '{actual}'");
        }
    }

    public static async Task<TException> ThrowsAsync<TException>(
        Func<Task> action,
        string? messageContains = null) where TException : Exception
    {
        try
        {
            await action();
        }
        catch (TException error)
        {
            if (messageContains is not null &&
                !error.Message.Contains(messageContains, StringComparison.OrdinalIgnoreCase))
            {
                throw new Exception(
                    $"Expected {typeof(TException).Name} message to contain '{messageContains}', got '{error.Message}'");
            }
            return error;
        }
        catch (Exception error)
        {
            throw new Exception(
                $"Expected {typeof(TException).Name}, got {error.GetType().Name}: {error.Message}");
        }
        throw new Exception($"Expected {typeof(TException).Name}, but no exception was thrown");
    }

    public static TException Throws<TException>(Action action, string? messageContains = null)
        where TException : Exception
    {
        try
        {
            action();
        }
        catch (TException error)
        {
            if (messageContains is not null &&
                !error.Message.Contains(messageContains, StringComparison.OrdinalIgnoreCase))
            {
                throw new Exception(
                    $"Expected {typeof(TException).Name} message to contain '{messageContains}', got '{error.Message}'");
            }
            return error;
        }
        catch (Exception error)
        {
            throw new Exception(
                $"Expected {typeof(TException).Name}, got {error.GetType().Name}: {error.Message}");
        }
        throw new Exception($"Expected {typeof(TException).Name}, but no exception was thrown");
    }
}

internal sealed class TempDirectory : IDisposable
{
    public string Path { get; }

    public TempDirectory()
    {
        Path = System.IO.Path.Combine(
            System.IO.Path.GetTempPath(),
            "mcp-multipass-dotnet-tests-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(Path);
    }

    public void Dispose()
    {
        try
        {
            if (Directory.Exists(Path))
            {
                Directory.Delete(Path, recursive: true);
            }
        }
        catch
        {
            // Best effort scratch cleanup.
        }
    }
}

internal static class TestEnvironment
{
    public static string FindRepoRoot()
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null)
        {
            if (File.Exists(Path.Combine(directory.FullName, "examples", "custom-mcp-server", "src", "server.ts")))
            {
                return directory.FullName;
            }
            directory = directory.Parent;
        }
        throw new Exception("Could not locate repository root from test output directory");
    }

    public static int FreePort()
    {
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        listener.Stop();
        return port;
    }

    public static Dictionary<string, string> ParseQuery(Uri uri)
    {
        var result = new Dictionary<string, string>(StringComparer.Ordinal);
        var query = uri.Query.StartsWith('?') ? uri.Query[1..] : uri.Query;
        if (query.Length == 0)
        {
            return result;
        }
        foreach (var segment in query.Split('&'))
        {
            if (segment.Length == 0)
            {
                continue;
            }
            var equals = segment.IndexOf('=');
            var rawKey = equals < 0 ? segment : segment[..equals];
            var rawValue = equals < 0 ? "" : segment[(equals + 1)..];
            result[Uri.UnescapeDataString(rawKey.Replace('+', ' '))] =
                Uri.UnescapeDataString(rawValue.Replace('+', ' '));
        }
        return result;
    }

    public static async Task WaitForHealthAsync(string baseUrl, Process? process = null, Func<string>? stderr = null)
    {
        using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(2) };
        var deadline = DateTime.UtcNow.AddSeconds(10);
        Exception? lastError = null;
        while (DateTime.UtcNow < deadline)
        {
            if (process is not null && process.HasExited)
            {
                var details = stderr?.Invoke() ?? "";
                throw new Exception($"Fixture process exited early ({process.ExitCode}): {details}");
            }
            try
            {
                using var response = await http.GetAsync($"{baseUrl}/health");
                if (response.IsSuccessStatusCode)
                {
                    return;
                }
            }
            catch (Exception error)
            {
                lastError = error;
            }
            await Task.Delay(100);
        }
        throw new Exception($"Server at {baseUrl} did not become healthy: {lastError?.Message}");
    }
}

internal sealed class NodeServer : IAsyncDisposable
{
    private readonly Process _process;
    private readonly Task<string> _stdout;
    private readonly Task<string> _stderr;
    public string BaseUrl { get; }

    private NodeServer(Process process, Task<string> stdout, Task<string> stderr, string baseUrl)
    {
        _process = process;
        _stdout = stdout;
        _stderr = stderr;
        BaseUrl = baseUrl;
    }

    public static async Task<NodeServer> StartAsync(string repoRoot, string relativeScript, string portEnvName)
    {
        var port = TestEnvironment.FreePort();
        var scriptPath = Path.Combine(repoRoot, relativeScript);
        var info = new ProcessStartInfo("node")
        {
            WorkingDirectory = repoRoot,
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        info.ArgumentList.Add(scriptPath);
        info.Environment["PORT"] = port.ToString();
        info.Environment[portEnvName] = port.ToString();
        var process = Process.Start(info) ?? throw new Exception($"Could not start node fixture {relativeScript}");
        var stdout = process.StandardOutput.ReadToEndAsync();
        var stderr = process.StandardError.ReadToEndAsync();
        var baseUrl = $"http://127.0.0.1:{port}";
        try
        {
            await TestEnvironment.WaitForHealthAsync(
                baseUrl,
                process,
                () => stderr.IsCompleted ? stderr.Result : "");
        }
        catch
        {
            try
            {
                if (!process.HasExited)
                {
                    process.Kill(entireProcessTree: true);
                }
            }
            catch
            {
                // Ignore cleanup failure.
            }
            throw;
        }
        return new NodeServer(process, stdout, stderr, baseUrl);
    }

    public async ValueTask DisposeAsync()
    {
        try
        {
            if (!_process.HasExited)
            {
                _process.Kill(entireProcessTree: true);
                await _process.WaitForExitAsync();
            }
        }
        catch
        {
            // Best effort process cleanup.
        }
        _process.Dispose();
        await Task.WhenAny(Task.WhenAll(_stdout, _stderr), Task.Delay(500));
    }
}

internal sealed class MiniHttpServer : IAsyncDisposable
{
    public sealed record Request(
        string Method,
        string Path,
        string Query,
        Dictionary<string, string> Headers,
        string Body);

    public sealed record Response(int Status, Dictionary<string, string> Headers, string Body);

    private readonly TcpListener _listener;
    private readonly CancellationTokenSource _cts = new();
    private readonly Func<Request, Response> _handler;
    private readonly Task _acceptLoop;
    public int Port { get; }
    public string BaseUrl { get; }

    public MiniHttpServer(Func<Request, Response> handler)
    {
        _handler = handler;
        _listener = new TcpListener(IPAddress.Loopback, 0);
        _listener.Start();
        Port = ((IPEndPoint)_listener.LocalEndpoint).Port;
        BaseUrl = $"http://127.0.0.1:{Port}";
        _acceptLoop = Task.Run(AcceptLoopAsync);
    }

    private async Task AcceptLoopAsync()
    {
        while (!_cts.IsCancellationRequested)
        {
            TcpClient client;
            try
            {
                client = await _listener.AcceptTcpClientAsync(_cts.Token);
            }
            catch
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
                var request = await ReadRequestAsync(stream, _cts.Token);
                if (request is null)
                {
                    return;
                }
                Response response;
                try
                {
                    response = _handler(request);
                }
                catch (Exception error)
                {
                    response = new Response(
                        500,
                        new Dictionary<string, string>(),
                        JsonSerializer.Serialize(new { error = "server_error", message = error.Message }));
                }
                await WriteResponseAsync(stream, response, _cts.Token);
            }
            catch
            {
                // Ignore aborted client connections.
            }
        }
    }

    private static async Task<Request?> ReadRequestAsync(NetworkStream stream, CancellationToken cancellationToken)
    {
        var headerBytes = new List<byte>();
        var single = new byte[1];
        var match = 0;
        while (true)
        {
            var read = await stream.ReadAsync(single.AsMemory(0, 1), cancellationToken);
            if (read == 0)
            {
                return null;
            }
            var value = single[0];
            headerBytes.Add(value);
            if ((match == 0 && value == '\r') ||
                (match == 1 && value == '\n') ||
                (match == 2 && value == '\r') ||
                (match == 3 && value == '\n'))
            {
                match++;
            }
            else
            {
                match = value == '\r' ? 1 : 0;
            }
            if (match == 4)
            {
                break;
            }
            if (headerBytes.Count > 65536)
            {
                return null;
            }
        }
        var headerText = Encoding.ASCII.GetString(headerBytes.ToArray());
        var lines = headerText.Split("\r\n", StringSplitOptions.RemoveEmptyEntries);
        if (lines.Length == 0)
        {
            return null;
        }
        var parts = lines[0].Split(' ');
        if (parts.Length < 2)
        {
            return null;
        }
        var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        for (var i = 1; i < lines.Length; i++)
        {
            var colon = lines[i].IndexOf(':');
            if (colon > 0)
            {
                headers[lines[i][..colon].Trim()] = lines[i][(colon + 1)..].Trim();
            }
        }
        var contentLength = 0;
        if (headers.TryGetValue("content-length", out var lengthText))
        {
            int.TryParse(lengthText, out contentLength);
        }
        var bodyBytes = new byte[contentLength];
        var offset = 0;
        while (offset < contentLength)
        {
            var read = await stream.ReadAsync(bodyBytes.AsMemory(offset, contentLength - offset), cancellationToken);
            if (read == 0)
            {
                break;
            }
            offset += read;
        }
        var target = parts[1];
        var question = target.IndexOf('?');
        var path = question < 0 ? target : target[..question];
        var query = question < 0 ? "" : target[(question + 1)..];
        return new Request(
            parts[0],
            path,
            query,
            headers,
            Encoding.UTF8.GetString(bodyBytes, 0, offset));
    }

    private static async Task WriteResponseAsync(
        NetworkStream stream,
        Response response,
        CancellationToken cancellationToken)
    {
        var bodyBytes = Encoding.UTF8.GetBytes(response.Body);
        var builder = new StringBuilder();
        builder.Append($"HTTP/1.1 {response.Status} {ReasonPhrase(response.Status)}\r\n");
        var hasContentType = false;
        foreach (var header in response.Headers)
        {
            if (string.Equals(header.Key, "Content-Type", StringComparison.OrdinalIgnoreCase))
            {
                hasContentType = true;
            }
            builder.Append($"{header.Key}: {header.Value}\r\n");
        }
        if (!hasContentType)
        {
            builder.Append("Content-Type: application/json; charset=utf-8\r\n");
        }
        builder.Append($"Content-Length: {bodyBytes.Length}\r\n");
        builder.Append("Connection: close\r\n\r\n");
        var headerBytes = Encoding.ASCII.GetBytes(builder.ToString());
        await stream.WriteAsync(headerBytes, cancellationToken);
        if (bodyBytes.Length > 0)
        {
            await stream.WriteAsync(bodyBytes, cancellationToken);
        }
        await stream.FlushAsync(cancellationToken);
    }

    private static string ReasonPhrase(int status) => status switch
    {
        200 => "OK",
        202 => "Accepted",
        302 => "Found",
        400 => "Bad Request",
        401 => "Unauthorized",
        404 => "Not Found",
        500 => "Internal Server Error",
        _ => "Status",
    };

    public async ValueTask DisposeAsync()
    {
        _cts.Cancel();
        try
        {
            _listener.Stop();
        }
        catch
        {
            // Best effort listener shutdown.
        }
        try
        {
            await _acceptLoop;
        }
        catch
        {
            // Best effort accept-loop shutdown.
        }
        _cts.Dispose();
    }
}

internal sealed class AuthGatedMcpServer : IAsyncDisposable
{
    private readonly MiniHttpServer _server;
    private readonly string _fixtureBaseUrl;
    private readonly object _lock = new();
    private readonly List<string> _seenTokens = new();
    private string _baseUrl = "";
    public bool FailNextAuthenticatedRequestOnce { get; set; }
    public string BaseUrl => _server.BaseUrl;

    public AuthGatedMcpServer(string fixtureBaseUrl)
    {
        _fixtureBaseUrl = fixtureBaseUrl;
        _server = new MiniHttpServer(HandleRequest);
        _baseUrl = _server.BaseUrl;
    }

    public List<string> SeenTokensSnapshot()
    {
        lock (_lock)
        {
            return _seenTokens.ToList();
        }
    }

    private MiniHttpServer.Response HandleRequest(MiniHttpServer.Request request)
    {
        if (request.Method == "GET" && request.Path == "/.well-known/oauth-protected-resource/mcp")
        {
            var metadata = new JsonObject
            {
                ["resource"] = $"{_baseUrl}/mcp",
                ["authorization_servers"] = new JsonArray(_fixtureBaseUrl),
                ["scopes_supported"] = new JsonArray("mcp:tools"),
            };
            return new MiniHttpServer.Response(
                200,
                new Dictionary<string, string> { ["Content-Type"] = "application/json" },
                metadata.ToJsonString());
        }
        if (request.Path != "/mcp" || request.Method != "POST")
        {
            return new MiniHttpServer.Response(
                404,
                new Dictionary<string, string>(),
                JsonSerializer.Serialize(new { error = "not_found" }));
        }
        if (!request.Headers.TryGetValue("authorization", out var authorization) ||
            !authorization.StartsWith("Bearer ", StringComparison.Ordinal))
        {
            return Unauthorized();
        }
        var token = authorization["Bearer ".Length..];
        lock (_lock)
        {
            _seenTokens.Add(token);
        }
        if (FailNextAuthenticatedRequestOnce)
        {
            FailNextAuthenticatedRequestOnce = false;
            return new MiniHttpServer.Response(
                401,
                new Dictionary<string, string> { ["WWW-Authenticate"] = "Bearer" },
                JsonSerializer.Serialize(new { error = "unauthorized" }));
        }
        JsonObject message;
        try
        {
            message = JsonNode.Parse(request.Body) as JsonObject
                ?? throw new Exception("Invalid request body");
        }
        catch
        {
            return new MiniHttpServer.Response(
                400,
                new Dictionary<string, string>(),
                JsonSerializer.Serialize(new { error = "invalid_request" }));
        }
        if (!message.ContainsKey("id"))
        {
            return new MiniHttpServer.Response(202, new Dictionary<string, string>(), "");
        }
        var id = message["id"]!.DeepClone();
        var method = message["method"]?.GetValue<string>() ?? "";
        if (method == "initialize")
        {
            var result = new JsonObject
            {
                ["protocolVersion"] = "2025-03-26",
                ["capabilities"] = new JsonObject
                {
                    ["tools"] = new JsonObject { ["listChanged"] = false },
                },
                ["serverInfo"] = new JsonObject
                {
                    ["name"] = "auth-mcp-test",
                    ["version"] = "1.0.0",
                },
            };
            return JsonResponse(new JsonObject
            {
                ["jsonrpc"] = "2.0",
                ["id"] = id,
                ["result"] = result,
            });
        }
        if (method == "tools/list")
        {
            var tool = new JsonObject
            {
                ["name"] = "echo",
                ["description"] = "Echo a message.",
                ["inputSchema"] = new JsonObject
                {
                    ["type"] = "object",
                    ["properties"] = new JsonObject
                    {
                        ["message"] = new JsonObject { ["type"] = "string" },
                    },
                },
            };
            return JsonResponse(new JsonObject
            {
                ["jsonrpc"] = "2.0",
                ["id"] = id,
                ["result"] = new JsonObject
                {
                    ["tools"] = new JsonArray(tool),
                },
            });
        }
        if (method == "tools/call")
        {
            var parameters = message["params"] as JsonObject;
            var toolName = parameters?["name"]?.GetValue<string>() ?? "";
            var arguments = parameters?["arguments"] as JsonObject;
            var messageText = arguments?["message"]?.GetValue<string>() ?? "";
            if (toolName != "echo")
            {
                return JsonResponse(new JsonObject
                {
                    ["jsonrpc"] = "2.0",
                    ["id"] = id,
                    ["error"] = new JsonObject
                    {
                        ["code"] = -32602,
                        ["message"] = $"Unknown tool: {toolName}",
                    },
                });
            }
            var content = new JsonArray();
            content.Add(new JsonObject
            {
                ["type"] = "text",
                ["text"] = messageText,
            });
            var result = new JsonObject { ["content"] = content };
            var responsePayload = new JsonObject
            {
                ["jsonrpc"] = "2.0",
                ["id"] = id,
                ["result"] = result,
            }.ToJsonString();
            var sse =
                "event: message\n" +
                "data: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\",\"params\":{}}\n\n" +
                "event: message\n" +
                $"data: {responsePayload}\n\n";
            return new MiniHttpServer.Response(
                200,
                new Dictionary<string, string>
                {
                    ["Content-Type"] = "text/event-stream",
                    ["Cache-Control"] = "no-store",
                },
                sse);
        }
        return JsonResponse(new JsonObject
        {
            ["jsonrpc"] = "2.0",
            ["id"] = id,
            ["error"] = new JsonObject
            {
                ["code"] = -32601,
                ["message"] = $"Method not found: {method}",
            },
        });
    }

    private MiniHttpServer.Response Unauthorized()
    {
        return new MiniHttpServer.Response(
            401,
            new Dictionary<string, string>
            {
                ["WWW-Authenticate"] =
                    $"Bearer resource_metadata=\"{_baseUrl}/.well-known/oauth-protected-resource/mcp\"",
            },
            JsonSerializer.Serialize(new { error = "unauthorized" }));
    }

    private static MiniHttpServer.Response JsonResponse(JsonObject payload)
    {
        return new MiniHttpServer.Response(
            200,
            new Dictionary<string, string> { ["Content-Type"] = "application/json" },
            payload.ToJsonString());
    }

    public async ValueTask DisposeAsync()
    {
        await _server.DisposeAsync();
    }
}

internal static class Program
{
    private static async Task<int> Main()
    {
        var tests = new List<(string Name, Func<Task> Run)>
        {
            ("PKCE S256 and authorization URL", TestPkceAndAuthorizationUrlAsync),
            ("Authorization callback validation", TestCallbackValidationAsync),
            ("Endpoint policy and WWW-Authenticate parsing", TestEndpointPolicyAsync),
            ("Token vault encryption, isolation, and refresh persistence", TestTokenVaultAsync),
            ("No-auth custom MCP server connect, tools/list, tools/call", TestNoAuthMcpAsync),
            ("OAuth discovery, PKCE, vault, refresh, and SSE tools/call", TestOAuthMcpAsync),
            ("Clear errors for unavailable metadata and unsupported registration", TestErrorsAsync),
            ("Dynamic client registration and authorization flow", TestDynamicRegistrationAsync),
            ("Device authorization grant request and polling", TestDeviceFlowAsync),
        };

        var passed = 0;
        var failed = 0;
        foreach (var test in tests)
        {
            try
            {
                await test.Run();
                passed++;
                Console.WriteLine($"PASS: {test.Name}");
            }
            catch (Exception error)
            {
                failed++;
                Console.Error.WriteLine($"FAIL: {test.Name}: {error.Message}");
                if (error.InnerException is not null)
                {
                    Console.Error.WriteLine($"  Inner: {error.InnerException.Message}");
                }
            }
        }
        Console.WriteLine($"{passed}/{tests.Count} tests passed");
        return failed == 0 ? 0 : 1;
    }

    private static Task TestPkceAndAuthorizationUrlAsync()
    {
        var known = OAuthPkceKnownVector();
        Check.Equal("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", known.Challenge, "RFC 7636 S256 vector");
        Check.Equal("S256", known.Method, "PKCE method");

        var generated = OAuth.GeneratePkce();
        Check.Equal(43, generated.Verifier.Length, "Verifier length for 32 random bytes");
        Check.Equal(OAuth.ComputeS256Challenge(generated.Verifier), generated.Challenge, "Generated challenge matches verifier");
        Check.True(OAuth.GenerateState().Length >= 32, "State is random and non-empty");

        var url = OAuth.BuildAuthorizationUrl(new AuthorizationUrlParams
        {
            AuthorizationEndpoint = "http://127.0.0.1:9999/authorize?existing=1",
            ClientId = "client-id",
            RedirectUri = "http://127.0.0.1:1234/callback",
            State = "state-value",
            CodeChallenge = generated.Challenge,
            Scope = "mcp:tools read:user",
            Resource = "http://127.0.0.1:9999/mcp",
            ExtraParams = new Dictionary<string, string> { ["prompt"] = "consent" },
        });
        var parsed = new Uri(url);
        var query = TestEnvironment.ParseQuery(parsed);
        Check.Equal("1", query["existing"], "Existing query preserved");
        Check.Equal("code", query["response_type"], "response_type");
        Check.Equal("client-id", query["client_id"], "client_id");
        Check.Equal("http://127.0.0.1:1234/callback", query["redirect_uri"], "redirect_uri");
        Check.Equal("state-value", query["state"], "state");
        Check.Equal(generated.Challenge, query["code_challenge"], "code_challenge");
        Check.Equal("S256", query["code_challenge_method"], "code_challenge_method");
        Check.Equal("mcp:tools read:user", query["scope"], "scope");
        Check.Equal("http://127.0.0.1:9999/mcp", query["resource"], "resource");
        Check.Equal("consent", query["prompt"], "extra param");
        return Task.CompletedTask;
    }

    private static PkcePair OAuthPkceKnownVector()
    {
        return OAuth.GeneratePkce("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk");
    }

    private static Task TestCallbackValidationAsync()
    {
        var valid = new Dictionary<string, string>
        {
            ["code"] = "abc",
            ["state"] = "expected",
            ["iss"] = "http://issuer.example",
        };
        var validated = OAuth.ValidateAuthorizationResponse(valid, "expected", "http://issuer.example");
        Check.Equal("abc", validated.Code, "Validated code");
        Check.Equal("expected", validated.State, "Validated state");
        Check.Equal("http://issuer.example", validated.Issuer, "Validated issuer");

        var error = Check.Throws<OAuthException>(
            () => OAuth.ValidateAuthorizationResponse(
                new Dictionary<string, string> { ["error"] = "access_denied", ["error_description"] = "denied" },
                "expected"),
            "Authorization failed: access_denied (denied)");
        Check.Equal("access_denied", error.Code, "OAuth error code");

        var stateMismatch = Check.Throws<OAuthException>(
            () => OAuth.ValidateAuthorizationResponse(
                new Dictionary<string, string> { ["code"] = "abc", ["state"] = "wrong" },
                "expected"),
            "state mismatch");
        Check.Equal("invalid_state", stateMismatch.Code, "State mismatch code");

        Check.Throws<OAuthException>(
            () => OAuth.ValidateAuthorizationResponse(
                new Dictionary<string, string> { ["code"] = "abc" },
                "expected"),
            "state mismatch");

        Check.Throws<OAuthException>(
            () => OAuth.ValidateAuthorizationResponse(
                new Dictionary<string, string> { ["state"] = "expected" },
                "expected"),
            "missing the code");

        var issuerMismatch = Check.Throws<OAuthException>(
            () => OAuth.ValidateAuthorizationResponse(
                new Dictionary<string, string>
                {
                    ["code"] = "abc",
                    ["state"] = "expected",
                    ["iss"] = "http://other.example",
                },
                "expected",
                "http://issuer.example"),
            "issuer mismatch");
        Check.Equal("invalid_issuer", issuerMismatch.Code, "Issuer mismatch code");

        var missingIssuer = Check.Throws<OAuthException>(
            () => OAuth.ValidateAuthorizationResponse(
                new Dictionary<string, string> { ["code"] = "abc", ["state"] = "expected" },
                "expected",
                "http://issuer.example",
                requireIssuer: true),
            "missing the required issuer");
        Check.Equal("missing_issuer", missingIssuer.Code, "Missing issuer code");
        return Task.CompletedTask;
    }

    private static Task TestEndpointPolicyAsync()
    {
        Check.Equal(
            "http://127.0.0.1:8786/mcp",
            Discovery.AssertAllowedEndpoint("http://127.0.0.1:8786/mcp").ToString(),
            "Loopback http allowed");
        Check.Throws<DiscoveryException>(
            () => Discovery.AssertAllowedEndpoint("http://example.com/mcp"),
            "Only https endpoints");
        Check.Equal("https://example.com/mcp", Discovery.AssertAllowedEndpoint("https://example.com/mcp").ToString(), "Public https allowed");
        Check.Throws<DiscoveryException>(
            () => Discovery.AssertAllowedEndpoint("http://localhost:8786/mcp", allowLoopback: false),
            "Loopback endpoint is disallowed");
        Check.Throws<DiscoveryException>(
            () => Discovery.AssertAllowedEndpoint("https://10.0.0.5/mcp"),
            "private or disallowed");
        Check.Throws<DiscoveryException>(
            () => Discovery.AssertAllowedEndpoint("https://169.254.169.254/latest"),
            "private or disallowed");
        Check.Throws<DiscoveryException>(
            () => Discovery.AssertAllowedEndpoint("https://user:pass@example.com/mcp"),
            "embedded credentials");
        Check.Throws<DiscoveryException>(
            () => Discovery.AssertAllowedEndpoint("https://example.com/mcp#frag"),
            "fragment");
        Check.Equal(
            "http://127.0.0.1:8786/.well-known/oauth-protected-resource/mcp",
            Discovery.BuildProtectedResourceMetadataUrl("http://127.0.0.1:8786/mcp"),
            "Protected-resource metadata URL");

        const string header = "Bearer realm=\"mcp\", resource_metadata=\"http://127.0.0.1:8786/.well-known/oauth-protected-resource/mcp\", scope=\"mcp:tools\"";
        Check.Equal(
            "http://127.0.0.1:8786/.well-known/oauth-protected-resource/mcp",
            Discovery.ExtractResourceMetadataUrl(header),
            "Extracted resource_metadata");
        var parsed = Discovery.ParseWwwAuthenticate(header);
        Check.Equal("Bearer", parsed.Scheme, "WWW-Authenticate scheme");
        Check.Equal("mcp:tools", parsed.Scope, "WWW-Authenticate scope");
        Check.Equal(
            "http://127.0.0.1:8786/.well-known/oauth-protected-resource/mcp",
            parsed.ResourceMetadataUrl,
            "Parsed resource_metadata URL");
        return Task.CompletedTask;
    }

    private static async Task TestTokenVaultAsync()
    {
        using var temp = new TempDirectory();
        var keyFile = Path.Combine(temp.Path, "vault.key");
        var vaultFile = Path.Combine(temp.Path, "vault.json");
        var options = new TokenVaultOptions
        {
            KeyFilePath = keyFile,
            VaultFilePath = vaultFile,
            Env = new Dictionary<string, string?>(),
        };
        var vault = new TokenVault(options);
        await vault.SetTokensAsync("conn-a", new TokenSet
        {
            AccessToken = "secret-access-a",
            RefreshToken = "secret-refresh-a",
            TokenType = "Bearer",
            ExpiresIn = 3600,
        });
        await vault.SetTokensAsync("conn-b", new TokenSet
        {
            AccessToken = "secret-access-b",
            TokenType = "Bearer",
        });

        var storedA = await vault.GetTokensAsync("conn-a");
        Check.True(storedA is not null, "Stored conn-a tokens");
        Check.Equal("secret-access-a", storedA!.AccessToken, "Stored access token");
        Check.Equal("secret-refresh-a", storedA.RefreshToken, "Stored refresh token");
        var storedB = await vault.GetTokensAsync("conn-b");
        Check.Equal("secret-access-b", storedB?.AccessToken, "Connection isolation");
        Check.True((await vault.ListConnectionIdsAsync()).Contains("conn-a"), "List includes conn-a");
        Check.True((await vault.ListConnectionIdsAsync()).Contains("conn-b"), "List includes conn-b");

        var raw = await File.ReadAllTextAsync(vaultFile);
        Check.True(!raw.Contains("secret-access-a", StringComparison.Ordinal), "Vault file must not leak access token");
        Check.True(!raw.Contains("secret-refresh-a", StringComparison.Ordinal), "Vault file must not leak refresh token");
        Check.True(!raw.Contains("secret-access-b", StringComparison.Ordinal), "Vault file must not leak other token");
        Check.True(File.Exists(keyFile), "Key file generated");
        if (!OperatingSystem.IsWindows())
        {
            Check.Equal(
                UnixFileMode.UserRead | UnixFileMode.UserWrite,
                File.GetUnixFileMode(keyFile),
                "Key file mode is 0600");
            Check.Equal(
                UnixFileMode.UserRead | UnixFileMode.UserWrite,
                File.GetUnixFileMode(vaultFile),
                "Vault file mode is 0600");
        }

        var preserved = await vault.RefreshAsync(
            "conn-a",
            _ => Task.FromResult(new TokenSet { AccessToken = "rotated-access-1", TokenType = "Bearer" }));
        Check.Equal("rotated-access-1", preserved.AccessToken, "Refresh updated access token");
        Check.Equal("secret-refresh-a", preserved.RefreshToken, "Refresh preserves existing refresh token when omitted");

        var rotated = await vault.RefreshAsync(
            "conn-a",
            _ => Task.FromResult(new TokenSet
            {
                AccessToken = "rotated-access-2",
                RefreshToken = "rotated-refresh-2",
                TokenType = "Bearer",
                ExpiresIn = 3600,
            }));
        Check.Equal("rotated-refresh-2", rotated.RefreshToken, "Refresh persisted rotated refresh token");
        var reloadedVault = new TokenVault(options);
        var reloaded = await reloadedVault.GetTokensAsync("conn-a");
        Check.Equal("rotated-access-2", reloaded?.AccessToken, "Reloaded vault has rotated access token");
        Check.Equal("rotated-refresh-2", reloaded?.RefreshToken, "Reloaded vault has rotated refresh token");

        await reloadedVault.DeleteTokensAsync("conn-b");
        Check.True(await reloadedVault.GetTokensAsync("conn-b") is null, "Deleted connection token is gone");
        Check.True(await reloadedVault.GetTokensAsync("conn-a") is not null, "Other connection remains after delete");

        // Tampering with ciphertext must fail authentication rather than return data.
        var vaultJson = JsonNode.Parse(await File.ReadAllTextAsync(vaultFile)) as JsonObject;
        var entries = vaultJson?["entries"] as JsonObject;
        var entry = entries?["conn-a"] as JsonObject;
        Check.True(entry is not null, "Vault JSON has conn-a entry");
        entry!["data"] = Convert.ToBase64String(new byte[16]);
        await File.WriteAllTextAsync(vaultFile, vaultJson!.ToJsonString());
        await Check.ThrowsAsync<TokenVaultException>(
            () => new TokenVault(options).GetTokensAsync("conn-a"),
            "Failed to decrypt");

        // Environment-supplied key avoids creating a key file.
        var envKey = Convert.ToBase64String(Enumerable.Range(0, 32).Select(i => (byte)i).ToArray());
        var envKeyFile = Path.Combine(temp.Path, "env-vault.key");
        var envVaultFile = Path.Combine(temp.Path, "env-vault.json");
        var envVault = new TokenVault(new TokenVaultOptions
        {
            KeyFilePath = envKeyFile,
            VaultFilePath = envVaultFile,
            Env = new Dictionary<string, string?> { ["MCP_MULTIPASS_VAULT_KEY"] = envKey },
        });
        await envVault.SetTokensAsync("env-conn", new TokenSet { AccessToken = "env-access", TokenType = "Bearer" });
        Check.True(!File.Exists(envKeyFile), "Env key does not create a key file");
        Check.Equal("env-access", (await envVault.GetTokensAsync("env-conn"))?.AccessToken, "Env-key vault roundtrip");
        Check.True(!(await File.ReadAllTextAsync(envVaultFile)).Contains("env-access", StringComparison.Ordinal),
            "Env-key vault file does not leak token");
    }

    private static async Task TestNoAuthMcpAsync()
    {
        var repoRoot = TestEnvironment.FindRepoRoot();
        await using var custom = await NodeServer.StartAsync(
            repoRoot,
            Path.Combine("examples", "custom-mcp-server", "src", "server.ts"),
            "MCP_PORT");
        await using var secondCustom = await NodeServer.StartAsync(
            repoRoot,
            Path.Combine("examples", "custom-mcp-server", "src", "server.ts"),
            "MCP_PORT");
        using var temp = new TempDirectory();
        var vault = new TokenVault(new TokenVaultOptions
        {
            KeyFilePath = Path.Combine(temp.Path, "vault.key"),
            VaultFilePath = Path.Combine(temp.Path, "vault.json"),
            Env = new Dictionary<string, string?>(),
        });
        var multipass = new Multipass(new MultipassOptions
        {
            AppName = "NoAuth Test",
            Vault = vault,
            Env = new Dictionary<string, string?>(),
        });
        var connectionId = await multipass.ConnectAsync(new ConnectionTarget { Url = $"{custom.BaseUrl}/mcp" });
        Check.Equal($"{custom.BaseUrl}/mcp", connectionId, "Connection id defaults to URL");

        var tools = await multipass.Tools.ListAsync(connectionId);
        var names = tools.Select(tool => tool.Name).OrderBy(name => name, StringComparer.Ordinal).ToList();
        Check.Equal("echo,list_files,posts_get,posts_list,tasks_create,tasks_delete,tasks_list,tasks_update,time", string.Join(",", names), "Custom server tool names");

        var echo = await multipass.Tools.CallAsync(connectionId, "echo", new JsonObject { ["message"] = "hello from dotnet sdk" });
        Check.True(echo.IsError != true, "Echo is not an error");
        Check.Equal("hello from dotnet sdk", echo.Content?.FirstOrDefault()?.Text, "Echo text");

        var files = await multipass.Tools.CallAsync(connectionId, "list_files", new JsonObject { ["path"] = "." });
        Check.True(files.Content?.FirstOrDefault()?.Text?.Contains("hello.txt", StringComparison.Ordinal) == true,
            "list_files includes hello.txt");

        // Two independent servers remain usable in one SDK session with isolated connection ids.
        var secondId = await multipass.ConnectAsync(new ConnectionTarget { Url = $"{secondCustom.BaseUrl}/mcp" });
        Check.True(secondId != connectionId, "Second server has distinct connection id");
        Check.True((await multipass.Tools.ListAsync(secondId)).Any(tool => tool.Name == "echo"),
            "Second server tools list works independently");
        Check.True((await multipass.Tools.ListAsync(connectionId)).Any(tool => tool.Name == "echo"),
            "First server remains usable after connecting second");

        await Check.ThrowsAsync<MultipassException>(
            () => multipass.Tools.ListAsync("unknown-connection"),
            "not connected");
        await multipass.DisconnectAsync(connectionId);
        await Check.ThrowsAsync<MultipassException>(
            () => multipass.Tools.ListAsync(connectionId),
            "not connected");
        Check.True((await multipass.Tools.ListAsync(secondId)).Any(tool => tool.Name == "echo"),
            "Disconnecting one server keeps the other connected");
        await multipass.DisconnectAsync(secondId);
    }

    private static async Task TestOAuthMcpAsync()
    {
        var repoRoot = TestEnvironment.FindRepoRoot();
        await using var oauthFixture = await NodeServer.StartAsync(
            repoRoot,
            Path.Combine("tests", "fixtures", "oauth-test-server", "src", "server.ts"),
            "OAUTH_TEST_PORT");
        await using var authServer = new AuthGatedMcpServer(oauthFixture.BaseUrl);
        using var temp = new TempDirectory();
        var vaultOptions = new TokenVaultOptions
        {
            KeyFilePath = Path.Combine(temp.Path, "vault.key"),
            VaultFilePath = Path.Combine(temp.Path, "vault.json"),
            Env = new Dictionary<string, string?>(),
        };
        var vault = new TokenVault(vaultOptions);
        using var http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false })
        {
            Timeout = TimeSpan.FromSeconds(15),
        };
        var authorizationUrls = new List<string>();
        var multipass = new Multipass(new MultipassOptions
        {
            AppName = "OAuth Test",
            Vault = vault,
            HttpClient = http,
            Env = new Dictionary<string, string?>(),
            Authorize = async authorizationUrl =>
            {
                authorizationUrls.Add(authorizationUrl);
                using var authorizeResponse = await http.GetAsync(authorizationUrl);
                Check.Equal(HttpStatusCode.Found, authorizeResponse.StatusCode, "Authorize endpoint returns 302");
                var location = authorizeResponse.Headers.Location?.ToString();
                Check.True(!string.IsNullOrEmpty(location), "Authorize response has Location header");
                using var callbackResponse = await http.GetAsync(location);
                Check.Equal(HttpStatusCode.OK, callbackResponse.StatusCode, "Loopback callback returns 200");
            },
        });

        var serverUrl = $"{authServer.BaseUrl}/mcp";
        await Check.ThrowsAsync<MultipassException>(
            () => multipass.ConnectAsync(new ConnectionTarget { Url = serverUrl }),
            "No supported OAuth client registration method");

        var connectionId = await multipass.ConnectAsync(
            new ConnectionTarget { Url = serverUrl },
            new ConnectOptions
            {
                Client = new ClientConfig { ClientId = "mcp-multipass-test-client" },
                Scopes = new List<string> { "mcp:tools" },
            });
        Check.Equal(serverUrl, connectionId, "OAuth connection id");
        Check.Equal(1, authorizationUrls.Count, "Authorization hook invoked once");
        var authorizeUri = new Uri(authorizationUrls[0]);
        var authorizeQuery = TestEnvironment.ParseQuery(authorizeUri);
        Check.Equal("S256", authorizeQuery["code_challenge_method"], "PKCE S256 in authorize URL");
        Check.True(!string.IsNullOrEmpty(authorizeQuery["code_challenge"]), "code_challenge present");
        Check.True(!string.IsNullOrEmpty(authorizeQuery["state"]), "state present");
        Check.Equal(serverUrl, authorizeQuery["resource"], "resource parameter present");
        Check.Equal("mcp:tools", authorizeQuery["scope"], "scope parameter present");

        var tools = await multipass.Tools.ListAsync(connectionId);
        Check.True(tools.Any(tool => tool.Name == "echo"), "OAuth server exposes echo");

        var echo = await multipass.Tools.CallAsync(connectionId, "echo", new JsonObject { ["message"] = "authorized hello" });
        Check.True(echo.IsError != true, "Authorized echo is not an error");
        Check.Equal("authorized hello", echo.Content?.FirstOrDefault()?.Text, "Authorized SSE echo text");

        var stored = await vault.GetTokensAsync(connectionId);
        Check.True(stored is not null, "Tokens stored in vault");
        Check.True(!string.IsNullOrEmpty(stored!.AccessToken), "Stored access token");
        Check.True(!string.IsNullOrEmpty(stored.RefreshToken), "Stored refresh token");
        Check.True(stored.ExpiresAt.HasValue, "Stored token has expiry");
        Check.True(authServer.SeenTokensSnapshot().Contains(stored.AccessToken), "MCP server saw stored access token");
        var rawVault = await File.ReadAllTextAsync(vaultOptions.VaultFilePath!);
        Check.True(!rawVault.Contains(stored.AccessToken, StringComparison.Ordinal), "Vault file does not leak access token");
        Check.True(!rawVault.Contains(stored.RefreshToken!, StringComparison.Ordinal), "Vault file does not leak refresh token");

        // A 401 drives refresh using the stored refresh token, rotates it, retries, and persists it.
        var oldAccess = stored.AccessToken;
        var oldRefresh = stored.RefreshToken!;
        authServer.FailNextAuthenticatedRequestOnce = true;
        var afterRetry = await multipass.Tools.CallAsync(connectionId, "echo", new JsonObject { ["message"] = "after refresh" });
        Check.Equal("after refresh", afterRetry.Content?.FirstOrDefault()?.Text, "Retried call after refresh");
        var rotated = await new TokenVault(vaultOptions).GetTokensAsync(connectionId);
        Check.True(rotated is not null, "Reloaded vault after refresh");
        Check.True(rotated!.AccessToken != oldAccess, "Access token rotated after 401 retry");
        Check.True(rotated.RefreshToken != oldRefresh, "Refresh token rotated after 401 retry");
        Check.True(rotated.ExpiresAt.HasValue, "Rotated token has expiry");
        Check.True(authServer.SeenTokensSnapshot().Contains(rotated.AccessToken), "Retry used new access token");
        Check.True(authServer.SeenTokensSnapshot().Contains(oldAccess), "Old access token was previously used");

        // Explicit refresh also rotates and persists.
        await multipass.RefreshAsync(connectionId);
        var refreshed = await new TokenVault(vaultOptions).GetTokensAsync(connectionId);
        Check.True(refreshed!.AccessToken != rotated.AccessToken, "Explicit refresh rotates access token");
        Check.True(refreshed.RefreshToken != rotated.RefreshToken, "Explicit refresh rotates refresh token");
    }

    private static async Task TestErrorsAsync()
    {
        var noMetadataBaseUrl = "";
        await using var noMetadataServer = new MiniHttpServer(request =>
        {
            if (request.Path == "/mcp" && request.Method == "POST")
            {
                return new MiniHttpServer.Response(
                    401,
                    new Dictionary<string, string>
                    {
                        ["WWW-Authenticate"] = $"Bearer resource_metadata=\"{noMetadataBaseUrl}/.well-known/oauth-protected-resource/mcp\"",
                    },
                    JsonSerializer.Serialize(new { error = "unauthorized" }));
            }
            return new MiniHttpServer.Response(
                404,
                new Dictionary<string, string>(),
                JsonSerializer.Serialize(new { error = "not_found" }));
        });
        noMetadataBaseUrl = noMetadataServer.BaseUrl;
        using var temp = new TempDirectory();
        var vault = new TokenVault(new TokenVaultOptions
        {
            KeyFilePath = Path.Combine(temp.Path, "vault.key"),
            VaultFilePath = Path.Combine(temp.Path, "vault.json"),
            Env = new Dictionary<string, string?>(),
        });
        var multipass = new Multipass(new MultipassOptions
        {
            AppName = "Errors Test",
            Vault = vault,
            Env = new Dictionary<string, string?>(),
        });
        var error = await Check.ThrowsAsync<DiscoveryException>(
            () => multipass.ConnectAsync(new ConnectionTarget { Url = $"{noMetadataServer.BaseUrl}/mcp" }),
            "Protected-resource metadata request failed");
        Check.Equal("protected_resource_metadata_unavailable", error.Code, "Discovery error code");

        await Check.ThrowsAsync<MultipassException>(
            () => multipass.ConnectAsync("not-a-known-profile"),
            "Unknown connection profile");
    }

    private static async Task TestDynamicRegistrationAsync()
    {
        var baseUrl = "";
        var registrationCount = 0;
        var tokenCount = 0;
        await using var authServer = new MiniHttpServer(request =>
        {
            if (request.Method == "GET" && request.Path == "/.well-known/oauth-authorization-server")
            {
                var metadata = new JsonObject
                {
                    ["issuer"] = baseUrl,
                    ["authorization_endpoint"] = $"{baseUrl}/authorize",
                    ["token_endpoint"] = $"{baseUrl}/token",
                    ["registration_endpoint"] = $"{baseUrl}/register",
                    ["response_types_supported"] = new JsonArray("code"),
                    ["grant_types_supported"] = new JsonArray("authorization_code", "refresh_token"),
                    ["code_challenge_methods_supported"] = new JsonArray("S256"),
                };
                return new MiniHttpServer.Response(
                    200,
                    new Dictionary<string, string> { ["Content-Type"] = "application/json" },
                    metadata.ToJsonString());
            }
            if (request.Method == "POST" && request.Path == "/register")
            {
                registrationCount++;
                var payload = new JsonObject
                {
                    ["client_id"] = "registered-client",
                    ["client_secret"] = "registered-secret",
                    ["redirect_uris"] = new JsonArray(),
                };
                return new MiniHttpServer.Response(
                    201,
                    new Dictionary<string, string> { ["Content-Type"] = "application/json" },
                    payload.ToJsonString());
            }
            if (request.Method == "GET" && request.Path == "/authorize")
            {
                var query = TestEnvironment.ParseQuery(new Uri($"http://127.0.0.1{request.Path}?{request.Query}"));
                var redirect = query["redirect_uri"];
                var state = query["state"];
                var location = $"{redirect}?code=dynamic-code&state={Uri.EscapeDataString(state)}";
                return new MiniHttpServer.Response(
                    302,
                    new Dictionary<string, string> { ["Location"] = location },
                    "");
            }
            if (request.Method == "POST" && request.Path == "/token")
            {
                tokenCount++;
                var form = TestEnvironment.ParseQuery(new Uri($"http://127.0.0.1/?{request.Body}"));
                var grant = form.GetValueOrDefault("grant_type", "");
                Check.True(grant is "authorization_code" or "refresh_token", $"Unexpected grant type: {grant}");
                var payload = new JsonObject
                {
                    ["access_token"] = $"dynamic-access-{tokenCount}",
                    ["refresh_token"] = $"dynamic-refresh-{tokenCount}",
                    ["token_type"] = "Bearer",
                    ["expires_in"] = 3600,
                };
                return new MiniHttpServer.Response(
                    200,
                    new Dictionary<string, string> { ["Content-Type"] = "application/json" },
                    payload.ToJsonString());
            }
            return new MiniHttpServer.Response(
                404,
                new Dictionary<string, string>(),
                JsonSerializer.Serialize(new { error = "not_found" }));
        });
        baseUrl = authServer.BaseUrl;
        await using var mcpServer = new AuthGatedMcpServer(baseUrl);
        using var temp = new TempDirectory();
        var vault = new TokenVault(new TokenVaultOptions
        {
            KeyFilePath = Path.Combine(temp.Path, "vault.key"),
            VaultFilePath = Path.Combine(temp.Path, "vault.json"),
            Env = new Dictionary<string, string?>(),
        });
        using var http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false })
        {
            Timeout = TimeSpan.FromSeconds(15),
        };
        string? authorizationUrl = null;
        var multipass = new Multipass(new MultipassOptions
        {
            AppName = "DCR Test",
            Vault = vault,
            HttpClient = http,
            Env = new Dictionary<string, string?>(),
            Authorize = async url =>
            {
                authorizationUrl = url;
                using var authorizeResponse = await http.GetAsync(url);
                Check.Equal(HttpStatusCode.Found, authorizeResponse.StatusCode, "Dynamic authorize returns 302");
                var location = authorizeResponse.Headers.Location?.ToString();
                Check.True(!string.IsNullOrEmpty(location), "Dynamic authorize has Location header");
                using var callbackResponse = await http.GetAsync(location);
                Check.Equal(HttpStatusCode.OK, callbackResponse.StatusCode, "Dynamic callback returns 200");
            },
        });
        var connectionId = await multipass.ConnectAsync(
            new ConnectionTarget { Url = $"{mcpServer.BaseUrl}/mcp" },
            new ConnectOptions { Scopes = new List<string> { "mcp:tools" } });
        Check.Equal(1, registrationCount, "Dynamic registration called once");
        Check.True(authorizationUrl is not null, "Authorization URL generated");
        var query = TestEnvironment.ParseQuery(new Uri(authorizationUrl!));
        Check.Equal("registered-client", query["client_id"], "Authorize uses dynamically registered client id");
        Check.Equal("S256", query["code_challenge_method"], "Dynamic flow uses PKCE S256");
        var echo = await multipass.Tools.CallAsync(connectionId, "echo", new JsonObject { ["message"] = "dynamic hello" });
        Check.Equal("dynamic hello", echo.Content?.FirstOrDefault()?.Text, "Dynamic flow tool call works");
        var stored = await vault.GetTokensAsync(connectionId);
        Check.Equal("dynamic-access-1", stored?.AccessToken, "Dynamic flow stored access token");
        await multipass.RefreshAsync(connectionId);
        Check.Equal(2, tokenCount, "Refresh used token endpoint");
        var refreshed = await new TokenVault(new TokenVaultOptions
        {
            KeyFilePath = Path.Combine(temp.Path, "vault.key"),
            VaultFilePath = Path.Combine(temp.Path, "vault.json"),
            Env = new Dictionary<string, string?>(),
        }).GetTokensAsync(connectionId);
        Check.Equal("dynamic-access-2", refreshed?.AccessToken, "Dynamic refresh updated access token");
        Check.Equal("dynamic-refresh-2", refreshed?.RefreshToken, "Dynamic refresh rotated refresh token");
    }

    private static async Task TestDeviceFlowAsync()
    {
        var tokenAttempts = 0;
        var deviceRequests = new List<Dictionary<string, string>>();
        var tokenRequests = new List<Dictionary<string, string>>();
        await using var server = new MiniHttpServer(request =>
        {
            if (request.Method == "POST" && request.Path == "/device/code")
            {
                deviceRequests.Add(TestEnvironment.ParseQuery(new Uri($"http://127.0.0.1/?{request.Body}")));
                var payload = new JsonObject
                {
                    ["device_code"] = "device-code-123",
                    ["user_code"] = "WDJB-MJHT",
                    ["verification_uri"] = "http://127.0.0.1/device",
                    ["expires_in"] = 900,
                    ["interval"] = 0,
                };
                return new MiniHttpServer.Response(
                    200,
                    new Dictionary<string, string> { ["Content-Type"] = "application/json" },
                    payload.ToJsonString());
            }
            if (request.Method == "POST" && request.Path == "/token")
            {
                tokenRequests.Add(TestEnvironment.ParseQuery(new Uri($"http://127.0.0.1/?{request.Body}")));
                tokenAttempts++;
                if (tokenAttempts == 1)
                {
                    // GitHub reports pending device authorization with HTTP 200.
                    return new MiniHttpServer.Response(
                        200,
                        new Dictionary<string, string> { ["Content-Type"] = "application/json" },
                        JsonSerializer.Serialize(new { error = "authorization_pending" }));
                }
                if (tokenAttempts == 2)
                {
                    return new MiniHttpServer.Response(
                        400,
                        new Dictionary<string, string> { ["Content-Type"] = "application/json" },
                        JsonSerializer.Serialize(new { error = "slow_down" }));
                }
                var payload = new JsonObject
                {
                    ["access_token"] = "gho_device_token",
                    ["scope"] = "repo",
                    ["token_type"] = "bearer",
                };
                return new MiniHttpServer.Response(
                    200,
                    new Dictionary<string, string> { ["Content-Type"] = "application/json" },
                    payload.ToJsonString());
            }
            return new MiniHttpServer.Response(
                404,
                new Dictionary<string, string>(),
                JsonSerializer.Serialize(new { error = "not_found" }));
        });
        using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(15) };
        var deviceCode = await OAuth.RequestDeviceCodeAsync(new DeviceCodeRequestParams
        {
            DeviceAuthorizationEndpoint = $"{server.BaseUrl}/device/code",
            ClientId = "device-client",
            Scope = "repo read:user offline_access",
        }, http);
        Check.Equal("device-code-123", deviceCode.DeviceCode, "Device code response device_code");
        Check.Equal("WDJB-MJHT", deviceCode.UserCode, "Device code response user_code");
        Check.Equal("http://127.0.0.1/device", deviceCode.VerificationUri, "Device code response verification_uri");
        Check.Equal(0d, deviceCode.IntervalSeconds, "Device code response interval");
        Check.Equal("device-client", deviceRequests[0].GetValueOrDefault("client_id"), "Device request client_id");
        Check.Equal("repo read:user offline_access", deviceRequests[0].GetValueOrDefault("scope"), "Device request scope");
        Check.True(!deviceRequests[0].ContainsKey("client_secret"), "Device request sends no client secret");

        var tokens = await OAuth.PollDeviceTokenAsync(new DeviceTokenPollParams
        {
            TokenEndpoint = $"{server.BaseUrl}/token",
            ClientId = "device-client",
            DeviceCode = "device-code-123",
            IntervalSeconds = 0,
            Timeout = TimeSpan.FromSeconds(10),
        }, http);
        Check.Equal("gho_device_token", tokens.AccessToken, "Polled access token");
        Check.Equal(3, tokenAttempts, "Poll retried through authorization_pending and slow_down");
        Check.Equal("urn:ietf:params:oauth:grant-type:device_code", tokenRequests[0].GetValueOrDefault("grant_type"), "Device token grant_type");
        Check.Equal("device-code-123", tokenRequests[0].GetValueOrDefault("device_code"), "Device token device_code");
        Check.Equal("device-client", tokenRequests[0].GetValueOrDefault("client_id"), "Device token client_id");
        Check.True(!tokenRequests[0].ContainsKey("client_secret"), "Device token poll sends no client secret");

        var deniedAttempts = 0;
        await using var deniedServer = new MiniHttpServer(request =>
        {
            deniedAttempts++;
            return new MiniHttpServer.Response(
                400,
                new Dictionary<string, string> { ["Content-Type"] = "application/json" },
                JsonSerializer.Serialize(new { error = "access_denied" }));
        });
        await Check.ThrowsAsync<OAuthException>(
            () => OAuth.PollDeviceTokenAsync(new DeviceTokenPollParams
            {
                TokenEndpoint = $"{deniedServer.BaseUrl}/token",
                ClientId = "device-client",
                DeviceCode = "denied-device-code",
                IntervalSeconds = 0,
                Timeout = TimeSpan.FromSeconds(5),
            }, http),
            "access_denied");
        Check.Equal(1, deniedAttempts, "access_denied stops polling");
    }
}
