using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Text;
using McpMultipass;
using McpMultipass.WpfTodo;

namespace McpMultipass.WpfTodo.Tests;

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
            throw new Exception($"Expected {typeof(TException).Name}, got {error.GetType().Name}: {error.Message}");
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
            "mcp-multipass-wpftodo-tests-" + Guid.NewGuid().ToString("N"));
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
            if (File.Exists(System.IO.Path.Combine(directory.FullName, "examples", "custom-mcp-server", "src", "server.ts")))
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

    public static async Task<NodeServer> StartAsync(string repoRoot, int? requestedPort = null)
    {
        var port = requestedPort ?? TestEnvironment.FreePort();
        var scriptPath = System.IO.Path.Combine(repoRoot, "examples", "custom-mcp-server", "src", "server.ts");
        var info = new ProcessStartInfo("node")
        {
            WorkingDirectory = repoRoot,
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        info.ArgumentList.Add(scriptPath);
        info.Environment["PORT"] = port.ToString();
        info.Environment["MCP_PORT"] = port.ToString();
        var process = Process.Start(info) ?? throw new Exception("Could not start node fixture server");
        var stdout = process.StandardOutput.ReadToEndAsync();
        var stderr = process.StandardError.ReadToEndAsync();
        var baseUrl = $"http://127.0.0.1:{port}";
        try
        {
            using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(2) };
            var deadline = DateTime.UtcNow.AddSeconds(10);
            while (DateTime.UtcNow < deadline)
            {
                if (process.HasExited)
                {
                    throw new Exception($"Fixture process exited early ({process.ExitCode}): {await stderr}");
                }
                try
                {
                    using var response = await http.GetAsync($"{baseUrl}/health");
                    if (response.IsSuccessStatusCode)
                    {
                        return new NodeServer(process, stdout, stderr, baseUrl);
                    }
                }
                catch
                {
                    // Retry until the deadline.
                }
                await Task.Delay(100);
            }
            throw new Exception($"Fixture server at {baseUrl} did not become healthy");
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

internal static class Program
{
    private static async Task<int> Main()
    {
        var tests = new List<(string Name, Func<Task> Run)>
        {
            ("TaskStore persists tasks and pending remote deletes", TestTaskStorePersistenceAsync),
            ("Offline: sync fails without connection while local CRUD works", TestOfflineBehaviorAsync),
            ("Connect lists tasks tools from the custom MCP server", TestConnectListsToolsAsync),
            ("Sync pushes creates, edits, and deletes to the server", TestSyncPushAsync),
            ("Sync pulls remote tasks and removals into local stores", TestSyncPullAsync),
            ("Auto-starts the bundled local MCP server for the default URL and cleans it up", TestAutoStartAsync),
            ("Reuses an already-running local MCP server for the default URL", TestReuseExistingServerAsync),
            ("GitHub device-flow sign-in stores the token and reuses it", TestGitHubDeviceSignInAsync),
            ("GitHub repository listing uses the stored token", TestGitHubReposAsync),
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
            }
        }
        Console.WriteLine($"{passed}/{tests.Count} tests passed");
        return failed == 0 ? 0 : 1;
    }

    private static async Task<TaskSyncService> ConnectAsync(TaskStore store, string vaultDir, NodeServer server)
    {
        var service = new TaskSyncService(store, vaultDir);
        await service.ConnectAsync($"{server.BaseUrl}/mcp");
        return service;
    }

    private static async Task TestGitHubDeviceSignInAsync()
    {
        var tokenAttempts = 0;
        var deviceRequests = 0;
        await using var fake = new FakeHttpServer(request =>
        {
            if (request.Method == "POST" && request.Path == "/login/device/code")
            {
                deviceRequests++;
                Check.True(request.Body.Contains("client_id=device-client"), "Device request carries the client id");
                Check.True(request.Body.Contains("scope=repo"), "Device request carries the requested scope");
                Check.True(!request.Body.Contains("client_secret"), "Device request carries no client secret");
                return new FakeHttpServer.Response(
                    200,
                    "application/json",
                    "{\"device_code\":\"device-123\",\"user_code\":\"WDJB-MJHT\",\"verification_uri\":\"https://github.com/login/device\",\"expires_in\":900,\"interval\":0}");
            }
            if (request.Method == "POST" && request.Path == "/login/oauth/access_token")
            {
                tokenAttempts++;
                if (tokenAttempts == 1)
                {
                    return new FakeHttpServer.Response(200, "application/json", "{\"error\":\"authorization_pending\"}");
                }
                return new FakeHttpServer.Response(
                    200,
                    "application/json",
                    "{\"access_token\":\"gho_device_token\",\"scope\":\"repo\",\"token_type\":\"bearer\"}");
            }
            return new FakeHttpServer.Response(404, "application/json", "{\"error\":\"not_found\"}");
        });
        using var temp = new TempDirectory();
        using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(15) };
        var service = new GitHubSignInService(
            temp.Path,
            new GitHubSignInOptions
            {
                DeviceCodeEndpoint = $"{fake.BaseUrl}/login/device/code",
                TokenEndpoint = $"{fake.BaseUrl}/login/oauth/access_token",
                ClientId = "device-client",
                PollIntervalSeconds = 0,
            },
            http);
        Check.True(!await service.HasStoredTokenAsync(), "Fresh vault has no GitHub token");
        GitHubDevicePrompt? seenPrompt = null;
        string? openedUrl = null;
        var result = await service.SignInAsync(
            prompt => seenPrompt = prompt,
            url =>
            {
                openedUrl = url;
                return Task.CompletedTask;
            });
        Check.Equal("WDJB-MJHT", seenPrompt?.UserCode, "Prompt shows the user code");
        Check.Equal("https://github.com/login/device", seenPrompt?.VerificationUri, "Prompt shows the verification URL");
        Check.Equal("https://github.com/login/device", openedUrl, "Browser opened the verification URL");
        Check.True(!result.AlreadySignedIn, "First sign-in runs the device flow");
        Check.Equal(2, tokenAttempts, "Polling retried after authorization_pending");
        Check.Equal(1, deviceRequests, "Device code requested once");
        Check.True(await service.HasStoredTokenAsync(), "Token stored in the app vault");
        var vault = new TokenVault(new TokenVaultOptions
        {
            KeyFilePath = Path.Combine(temp.Path, "vault.key"),
            VaultFilePath = Path.Combine(temp.Path, "vault.json"),
        });
        var stored = await vault.GetTokensAsync("github");
        Check.Equal("gho_device_token", stored?.AccessToken, "Vault holds the device access token");

        var second = await service.SignInAsync(_ => { }, _ => Task.CompletedTask);
        Check.True(second.AlreadySignedIn, "Second sign-in reuses the stored token");
        Check.Equal(1, deviceRequests, "Second sign-in does not request a device code");

        await service.SignOutAsync();
        Check.True(!await service.HasStoredTokenAsync(), "Sign-out clears the stored token");
        Check.True(await vault.GetTokensAsync("github") is null, "Vault no longer holds the GitHub token");
    }

    private static async Task TestGitHubReposAsync()
    {
        string? authHeader = null;
        var repoRequests = 0;
        await using var fake = new FakeHttpServer(request =>
        {
            if (request.Method == "GET" && request.Path.StartsWith("/user/repos"))
            {
                repoRequests++;
                authHeader = request.Headers
                    .Split("\r\n")
                    .FirstOrDefault(line => line.StartsWith("Authorization:", StringComparison.OrdinalIgnoreCase));
                return new FakeHttpServer.Response(
                    200,
                    "application/json",
                    "[{\"full_name\":\"LTorrao/MCP-Multipass\",\"description\":\"MCP multiplexer\",\"language\":\"TypeScript\",\"private\":false,\"html_url\":\"https://github.com/LTorrao/MCP-Multipass\",\"stargazers_count\":7}," +
                    "{\"full_name\":\"LTorrao/secret-lab\",\"description\":null,\"language\":\"C#\",\"private\":true,\"html_url\":\"https://github.com/LTorrao/secret-lab\",\"stargazers_count\":0}]");
            }
            return new FakeHttpServer.Response(404, "application/json", "{\"error\":\"not_found\"}");
        });
        using var temp = new TempDirectory();
        var vault = new TokenVault(new TokenVaultOptions
        {
            KeyFilePath = Path.Combine(temp.Path, "vault.key"),
            VaultFilePath = Path.Combine(temp.Path, "vault.json"),
        });
        await vault.SetTokensAsync("github", new TokenSet { AccessToken = "gho_repos_token" });
        using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(15) };
        var service = new GitHubReposService(
            temp.Path,
            new GitHubReposOptions { ApiBaseUrl = fake.BaseUrl },
            http);

        var repos = await service.ListReposAsync();
        Check.Equal(2, repos.Count, "Repository listing returns every repo");
        Check.Equal("LTorrao/MCP-Multipass", repos[0].FullName, "Repo full name is mapped");
        Check.Equal("MCP multiplexer", repos[0].Description, "Repo description is mapped");
        Check.Equal("TypeScript", repos[0].Language, "Repo language is mapped");
        Check.True(!repos[0].IsPrivate, "Public repo is not flagged private");
        Check.Equal(7, repos[0].Stars, "Repo star count is mapped");
        Check.True(repos[1].IsPrivate, "Private repo is flagged private");
        Check.Equal("", repos[1].Description, "Missing description maps to empty text");
        Check.True(
            authHeader?.Contains("Bearer gho_repos_token", StringComparison.Ordinal) == true,
            "Repository request carries the stored token as a Bearer header");
        Check.Equal(1, repoRequests, "Repository listing requested once");

        using var empty = new TempDirectory();
        var unsigned = new GitHubReposService(
            empty.Path,
            new GitHubReposOptions { ApiBaseUrl = fake.BaseUrl },
            http);
        await Check.ThrowsAsync<InvalidOperationException>(
            () => unsigned.ListReposAsync(),
            "Not signed in");
        Check.Equal(1, repoRequests, "Unsigned listing issues no HTTP request");
    }

    private static Task TestTaskStorePersistenceAsync()
    {
        using var temp = new TempDirectory();
        var tasksPath = Path.Combine(temp.Path, "tasks.json");
        var store = new TaskStore(tasksPath);
        var buy = store.Add("Buy milk", "2% organic");
        var report = store.Add("Write report");
        store.SetDone(buy.Id, true);
        store.Update(report.Id, "Write quarterly report", "Due Friday");
        var synced = store.Add("Already synced");
        store.MarkPushed(store.FindById(synced.Id)!, "task-99");
        store.Delete(synced.Id);
        Check.True(store.PendingRemoteDeletes.Contains("task-99"), "Pending remote delete recorded");
        Check.True(store.FindById(synced.Id) is null, "Deleted task is gone locally");

        var reloaded = new TaskStore(tasksPath);
        Check.Equal(2, reloaded.Tasks.Count, "Reloaded task count");
        var reloadedBuy = reloaded.FindById(buy.Id);
        Check.True(reloadedBuy is not null, "Buy milk reloaded");
        Check.Equal("Buy milk", reloadedBuy!.Title, "Reloaded title");
        Check.Equal("2% organic", reloadedBuy.Notes, "Reloaded notes");
        Check.True(reloadedBuy.Done, "Reloaded done flag");
        Check.True(reloadedBuy.Dirty, "Done toggle stays dirty until synced");
        var reloadedReport = reloaded.FindById(report.Id);
        Check.True(reloadedReport is not null, "Report reloaded");
        Check.Equal("Write quarterly report", reloadedReport!.Title, "Reloaded edited title");
        Check.Equal("Due Friday", reloadedReport.Notes, "Reloaded edited notes");
        Check.Equal(1, reloaded.PendingRemoteDeletes.Count, "Pending remote delete reloaded");
        Check.Equal("task-99", reloaded.PendingRemoteDeletes[0], "Pending remote delete id reloaded");
        return Task.CompletedTask;
    }

    private static async Task TestOfflineBehaviorAsync()
    {
        using var temp = new TempDirectory();
        var store = new TaskStore(Path.Combine(temp.Path, "tasks.json"));
        var service = new TaskSyncService(store, Path.Combine(temp.Path, "vault"));
        Check.True(!service.IsConnected, "Service starts disconnected");

        await Check.ThrowsAsync<SyncException>(() => service.SyncAsync(), "Not connected");

        var task = store.Add("Works offline", "No connection required");
        store.SetDone(task.Id, true);
        store.Update(task.Id, "Still works offline", "");
        Check.Equal("Still works offline", store.FindById(task.Id)!.Title, "Offline edit applied");
        store.Delete(task.Id);
        Check.Equal(0, store.Tasks.Count, "Offline delete applied");
        var persisted = new TaskStore(Path.Combine(temp.Path, "tasks.json"));
        Check.Equal(0, persisted.Tasks.Count, "Offline state persisted");
    }

    private static async Task TestConnectListsToolsAsync()
    {
        var repoRoot = TestEnvironment.FindRepoRoot();
        await using var server = await NodeServer.StartAsync(repoRoot);
        using var temp = new TempDirectory();
        var store = new TaskStore(Path.Combine(temp.Path, "tasks.json"));
        var service = await ConnectAsync(store, Path.Combine(temp.Path, "vault"), server);
        Check.True(service.IsConnected, "Connected after ConnectAsync");
        Check.Equal($"{server.BaseUrl}/mcp", service.ServerUrl, "Server URL recorded");

        var tools = await service.ListToolsAsync();
        var names = tools.Select(tool => tool.Name).ToList();
        Check.True(names.Contains("tasks_list"), "tasks_list exposed");
        Check.True(names.Contains("tasks_create"), "tasks_create exposed");
        Check.True(names.Contains("tasks_update"), "tasks_update exposed");
        Check.True(names.Contains("tasks_delete"), "tasks_delete exposed");
        await service.DisconnectAsync();
        Check.True(!service.IsConnected, "Disconnected after DisconnectAsync");
    }

    private static async Task TestSyncPushAsync()
    {
        var repoRoot = TestEnvironment.FindRepoRoot();
        await using var server = await NodeServer.StartAsync(repoRoot);
        using var temp = new TempDirectory();
        using var tempPeer = new TempDirectory();

        var storeA = new TaskStore(Path.Combine(temp.Path, "tasks.json"));
        var serviceA = await ConnectAsync(storeA, Path.Combine(temp.Path, "vault"), server);

        var milk = storeA.Add("Buy milk", "2% organic");
        var report = storeA.Add("Write report");
        var scratch = storeA.Add("Scratch task");
        storeA.SetDone(scratch.Id, true);
        storeA.Update(scratch.Id, "Scratch task renamed", "throwaway");
        storeA.Delete(scratch.Id);

        var push = await serviceA.SyncAsync();
        Check.Equal(2, push.Pushed, "Two tasks created remotely");
        Check.Equal(0, push.Updated, "No remote updates in first sync");
        Check.Equal(0, push.Deleted, "No remote deletes in first sync");
        Check.Equal(0, push.Pulled, "Nothing pulled in first sync");

        // A second store pulls the same server and must see the pushed tasks.
        var storeB = new TaskStore(Path.Combine(tempPeer.Path, "tasks.json"));
        var serviceB = await ConnectAsync(storeB, Path.Combine(tempPeer.Path, "vault"), server);
        var pull = await serviceB.SyncAsync();
        Check.Equal(2, pull.Pulled, "Peer pulled both tasks");
        var milkB = storeB.FindByRemoteId(storeA.FindById(milk.Id)!.RemoteId!);
        Check.True(milkB is not null, "Peer has Buy milk");
        Check.Equal("Buy milk", milkB!.Title, "Peer Buy milk title");
        Check.Equal("2% organic", milkB.Notes, "Peer Buy milk notes");
        Check.True(!milkB.Done, "Peer Buy milk still open");
        Check.True(!milkB.Dirty, "Pulled task is not dirty");

        // Local edit + done toggle propagate on the next sync.
        storeA.SetDone(milk.Id, true);
        storeA.Update(report.Id, "Write quarterly report", "Due Friday");
        var edit = await serviceA.SyncAsync();
        Check.Equal(2, edit.Updated, "Two remote updates pushed");
        await serviceB.SyncAsync();
        Check.True(storeB.FindByRemoteId(milkB.RemoteId!)!.Done, "Peer sees done flag after sync");
        Check.Equal(
            "Write quarterly report",
            storeB.FindByRemoteId(storeA.FindById(report.Id)!.RemoteId!)!.Title,
            "Peer sees edited title after sync");

        // Local delete propagates as a remote delete.
        storeA.Delete(report.Id);
        var delete = await serviceA.SyncAsync();
        Check.Equal(1, delete.Deleted, "One remote delete pushed");
        await serviceB.SyncAsync();
        Check.Equal(1, storeB.Tasks.Count, "Peer lost the deleted task");
        await serviceA.DisconnectAsync();
        await serviceB.DisconnectAsync();
    }

    private static async Task WaitForPortClosedAsync(int port, int timeoutMs = 5000)
    {
        var deadline = DateTime.UtcNow.AddMilliseconds(timeoutMs);
        while (DateTime.UtcNow < deadline)
        {
            try
            {
                using var client = new TcpClient();
                var connect = client.ConnectAsync(IPAddress.Loopback, port);
                var completed = await Task.WhenAny(connect, Task.Delay(250));
                if (completed != connect)
                {
                    return;
                }
                await connect;
            }
            catch
            {
                return;
            }
            await Task.Delay(100);
        }
        throw new Exception($"Port {port} is still listening after the app released its local server");
    }

    private static async Task TestAutoStartAsync()
    {
        using var temp = new TempDirectory();
        var port = TestEnvironment.FreePort();
        var url = $"http://127.0.0.1:{port}/mcp";
        var store = new TaskStore(Path.Combine(temp.Path, "tasks.json"));
        var service = new TaskSyncService(store, Path.Combine(temp.Path, "vault"), url);
        try
        {
            await service.ConnectAsync(url);
            Check.True(service.AutoStartedLocalServer, "Service should own the auto-started server");
            Check.Equal(url, service.ServerUrl, "Default URL recorded");

            var tools = await service.ListToolsAsync();
            Check.True(tools.Any(tool => tool.Name == "tasks_list"), "Auto-started server exposes tasks_list");

            store.Add("Auto-start task", "spawned local server");
            var sync = await service.SyncAsync();
            Check.Equal(1, sync.Pushed, "Sync pushed task to auto-started server");

            service.Dispose();
            await WaitForPortClosedAsync(port);
        }
        finally
        {
            service.Dispose();
        }
    }

    private static async Task TestReuseExistingServerAsync()
    {
        var repoRoot = TestEnvironment.FindRepoRoot();
        var port = TestEnvironment.FreePort();
        await using var server = await NodeServer.StartAsync(repoRoot, port);
        using var temp = new TempDirectory();
        var url = $"{server.BaseUrl}/mcp";
        var store = new TaskStore(Path.Combine(temp.Path, "tasks.json"));
        var service = new TaskSyncService(store, Path.Combine(temp.Path, "vault"), url);
        try
        {
            await service.ConnectAsync(url);
            Check.True(!service.AutoStartedLocalServer, "Existing server must be reused, not spawned");
            Check.Equal(url, service.ServerUrl, "Server URL recorded");

            store.Add("Reuse task", "existing server");
            var sync = await service.SyncAsync();
            Check.Equal(1, sync.Pushed, "Sync pushed task to existing server");

            service.Dispose();
            using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(2) };
            using var response = await http.GetAsync($"{server.BaseUrl}/health");
            Check.True(response.IsSuccessStatusCode, "Existing server must stay alive after app exit");
        }
        finally
        {
            service.Dispose();
        }
    }

    private static async Task TestSyncPullAsync()
    {
        var repoRoot = TestEnvironment.FindRepoRoot();
        await using var server = await NodeServer.StartAsync(repoRoot);
        using var tempA = new TempDirectory();
        using var tempB = new TempDirectory();

        // Store A pushes one task; store B starts empty.
        var storeA = new TaskStore(Path.Combine(tempA.Path, "tasks.json"));
        var serviceA = await ConnectAsync(storeA, Path.Combine(tempA.Path, "vault"), server);
        storeA.Add("Shared task", "created by A");
        await serviceA.SyncAsync();

        var storeB = new TaskStore(Path.Combine(tempB.Path, "tasks.json"));
        var serviceB = await ConnectAsync(storeB, Path.Combine(tempB.Path, "vault"), server);
        var pull = await serviceB.SyncAsync();
        Check.Equal(1, pull.Pulled, "B pulled A's task");
        var pulled = storeB.Tasks.Single(task => task.Title == "Shared task");
        Check.Equal("created by A", pulled.Notes, "Pulled notes");
        Check.True(pulled.RemoteId is not null, "Pulled task has a remote id");
        Check.True(!pulled.Dirty, "Pulled task is not dirty");

        // B deletes remotely; A's next sync removes its local copy.
        storeB.Delete(pulled.Id);
        var delete = await serviceB.SyncAsync();
        Check.Equal(1, delete.Deleted, "B pushed a remote delete");
        await serviceA.SyncAsync();
        Check.Equal(0, storeA.Tasks.Count, "A removed the remotely deleted task locally");
        await serviceA.DisconnectAsync();
        await serviceB.DisconnectAsync();
    }
}

internal sealed class FakeHttpServer : IAsyncDisposable
{
    public sealed record Request(string Method, string Path, string Body, string Headers);

    public sealed record Response(int Status, string ContentType, string Body);

    private readonly TcpListener _listener;
    private readonly CancellationTokenSource _cts = new();
    private readonly Func<Request, Response> _handler;
    public string BaseUrl { get; }

    public FakeHttpServer(Func<Request, Response> handler)
    {
        _handler = handler;
        _listener = new TcpListener(IPAddress.Loopback, 0);
        _listener.Start();
        var port = ((IPEndPoint)_listener.LocalEndpoint).Port;
        BaseUrl = $"http://127.0.0.1:{port}";
        _ = Task.Run(AcceptLoopAsync);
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
                var headerText = new StringBuilder();
                var buffer = new byte[1];
                while (!headerText.ToString().EndsWith("\r\n\r\n", StringComparison.Ordinal))
                {
                    var read = await stream.ReadAsync(buffer.AsMemory(0, 1), _cts.Token);
                    if (read == 0)
                    {
                        return;
                    }
                    headerText.Append((char)buffer[0]);
                    if (headerText.Length > 65536)
                    {
                        return;
                    }
                }
                var lines = headerText.ToString().Split("\r\n", StringSplitOptions.RemoveEmptyEntries);
                var requestLine = lines[0].Split(' ');
                var contentLength = 0;
                foreach (var line in lines.Skip(1))
                {
                    var colon = line.IndexOf(':');
                    if (colon > 0 &&
                        line[..colon].Trim().Equals("Content-Length", StringComparison.OrdinalIgnoreCase) &&
                        int.TryParse(line[(colon + 1)..].Trim(), out var length))
                    {
                        contentLength = length;
                    }
                }
                var bodyBytes = new byte[contentLength];
                var offset = 0;
                while (offset < contentLength)
                {
                    var read = await stream.ReadAsync(bodyBytes.AsMemory(offset, contentLength - offset), _cts.Token);
                    if (read == 0)
                    {
                        break;
                    }
                    offset += read;
                }
                var request = new Request(requestLine[0], requestLine[1], Encoding.UTF8.GetString(bodyBytes), headerText.ToString());
                Response response;
                try
                {
                    response = _handler(request);
                }
                catch
                {
                    response = new Response(500, "application/json", "{\"error\":\"server_error\"}");
                }
                var body = Encoding.UTF8.GetBytes(response.Body);
                var head = Encoding.ASCII.GetBytes(
                    $"HTTP/1.1 {response.Status} {(response.Status == 200 ? "OK" : "Error")}\r\n" +
                    $"Content-Type: {response.ContentType}\r\n" +
                    $"Content-Length: {body.Length}\r\n" +
                    "Connection: close\r\n\r\n");
                await stream.WriteAsync(head, _cts.Token);
                await stream.WriteAsync(body, _cts.Token);
            }
            catch
            {
                // Ignore aborted client connections.
            }
        }
    }

    public ValueTask DisposeAsync()
    {
        _cts.Cancel();
        _listener.Stop();
        _cts.Dispose();
        return ValueTask.CompletedTask;
    }
}
