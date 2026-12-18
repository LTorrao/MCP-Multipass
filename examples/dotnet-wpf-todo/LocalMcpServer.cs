using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Net.Sockets;

namespace McpMultipass.WpfTodo;

/// <summary>
/// Starts the bundled local custom MCP server as a child process when the
/// default local URL is unreachable. Existing servers are reused and never
/// stopped by this class.
/// </summary>
public sealed class LocalMcpServer : IDisposable
{
    public const string DefaultServerUrl = "http://127.0.0.1:8786/mcp";

    private readonly string _serverUrl;
    private readonly object _gate = new();
    private Process? _process;
    private bool _disposed;

    public LocalMcpServer(string? defaultServerUrl = null)
    {
        _serverUrl = string.IsNullOrWhiteSpace(defaultServerUrl)
            ? DefaultServerUrl
            : defaultServerUrl.Trim();
        AppDomain.CurrentDomain.ProcessExit += OnProcessExit;
    }

    public string ServerUrl => _serverUrl;

    public bool OwnsProcess
    {
        get
        {
            lock (_gate)
            {
                return _process is not null;
            }
        }
    }

    public bool MatchesDefault(string url)
    {
        return string.Equals(
            url.Trim().TrimEnd('/'),
            _serverUrl.TrimEnd('/'),
            StringComparison.OrdinalIgnoreCase);
    }

    public async Task EnsureStartedAsync(CancellationToken cancellationToken = default)
    {
        lock (_gate)
        {
            if (_process is not null)
            {
                return;
            }
        }

        if (!Uri.TryCreate(_serverUrl, UriKind.Absolute, out var uri))
        {
            throw new SyncException($"Invalid default local MCP server URL: {_serverUrl}");
        }

        if (await IsListeningAsync(uri.Host, uri.Port, cancellationToken))
        {
            return;
        }

        var repoRoot = FindRepoRoot();
        var scriptPath = Path.Combine(repoRoot, "examples", "custom-mcp-server", "src", "server.ts");
        if (!File.Exists(scriptPath))
        {
            throw new SyncException(
                $"Cannot auto-start the local custom MCP server: missing {scriptPath}. " +
                "Run from a repository checkout or start the server manually.");
        }

        var info = new ProcessStartInfo("node")
        {
            WorkingDirectory = repoRoot,
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            CreateNoWindow = true,
        };
        info.ArgumentList.Add(scriptPath);
        info.Environment["PORT"] = uri.Port.ToString();
        info.Environment["MCP_PORT"] = uri.Port.ToString();
        info.Environment["MCP_HOST"] = uri.Host;

        Process process;
        try
        {
            process = Process.Start(info)
                ?? throw new SyncException("Cannot auto-start the local custom MCP server: node did not start.");
        }
        catch (Win32Exception error)
        {
            throw new SyncException(
                "Cannot auto-start the local custom MCP server because Node.js was not found. " +
                "Install Node.js or start the server manually with " +
                "`node examples/custom-mcp-server/src/server.ts`.",
                error);
        }

        var stdoutTask = process.StandardOutput.ReadToEndAsync(cancellationToken);
        var stderrTask = process.StandardError.ReadToEndAsync(cancellationToken);
        lock (_gate)
        {
            _process = process;
        }

        try
        {
            await WaitForHealthAsync(uri, process, stderrTask, cancellationToken);
        }
        catch
        {
            Dispose();
            throw;
        }
    }

    private static string FindRepoRoot()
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
        throw new SyncException(
            "Cannot locate the repository root containing examples/custom-mcp-server/src/server.ts " +
            "from the application directory.");
    }

    private static async Task<bool> IsListeningAsync(string host, int port, CancellationToken cancellationToken)
    {
        using var client = new TcpClient();
        try
        {
            var connectTask = client.ConnectAsync(host, port, cancellationToken).AsTask();
            var completed = await Task.WhenAny(connectTask, Task.Delay(500, cancellationToken));
            if (completed != connectTask)
            {
                return false;
            }
            await connectTask;
            return client.Connected;
        }
        catch
        {
            return false;
        }
    }

    private static async Task WaitForHealthAsync(
        Uri uri,
        Process process,
        Task<string> stderrTask,
        CancellationToken cancellationToken)
    {
        var baseUrl = $"{uri.Scheme}://{uri.Host}:{uri.Port}";
        using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(2) };
        var deadline = DateTime.UtcNow.AddSeconds(10);
        Exception? lastError = null;
        while (DateTime.UtcNow < deadline)
        {
            if (process.HasExited)
            {
                var stderr = "";
                try
                {
                    stderr = await Task.WhenAny(stderrTask, Task.Delay(500, cancellationToken)) == stderrTask
                        ? await stderrTask
                        : "";
                }
                catch
                {
                    // Best effort diagnostics.
                }
                throw new SyncException(
                    $"Local custom MCP server exited before becoming ready (exit code {process.ExitCode})" +
                    (stderr.Trim().Length > 0 ? $": {stderr.Trim()}" : ""));
            }
            try
            {
                using var response = await http.GetAsync($"{baseUrl}/health", cancellationToken);
                if (response.IsSuccessStatusCode)
                {
                    return;
                }
                lastError = new SyncException($"health returned {(int)response.StatusCode}");
            }
            catch (Exception error) when (error is not OperationCanceledException)
            {
                lastError = error;
            }
            await Task.Delay(100, cancellationToken);
        }
        throw new SyncException(
            $"Local custom MCP server at {baseUrl} did not become healthy: {lastError?.Message ?? "timeout"}");
    }

    private void OnProcessExit(object? sender, EventArgs e)
    {
        Dispose();
    }

    public void Dispose()
    {
        Process? process;
        lock (_gate)
        {
            if (_disposed)
            {
                return;
            }
            _disposed = true;
            process = _process;
            _process = null;
        }
        AppDomain.CurrentDomain.ProcessExit -= OnProcessExit;
        if (process is null)
        {
            return;
        }
        try
        {
            if (!process.HasExited)
            {
                process.Kill(entireProcessTree: true);
                process.WaitForExit(2000);
            }
        }
        catch
        {
            // Best effort cleanup.
        }
        finally
        {
            process.Dispose();
        }
    }
}
