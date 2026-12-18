using System.Diagnostics;
using System.IO;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using McpMultipass;

namespace McpMultipass.WpfTodo;

public sealed class SyncException : Exception
{
    public SyncException(string message) : base(message) { }
    public SyncException(string message, Exception inner) : base(message, inner) { }
}

public sealed class SyncResult
{
    public int Pushed { get; set; }
    public int Updated { get; set; }
    public int Pulled { get; set; }
    public int Deleted { get; set; }
    public int RemovedLocally { get; set; }
}

/// <summary>
/// Non-UI sync engine: connects through the MCP Multipass C# SDK and synchronizes
/// tasks with an MCP server exposing the tasks_* tools.
/// </summary>
public sealed class TaskSyncService : IDisposable
{
    private sealed class RemoteTask
    {
        [JsonPropertyName("id")]
        public string Id { get; set; } = "";

        [JsonPropertyName("title")]
        public string Title { get; set; } = "";

        [JsonPropertyName("notes")]
        public string Notes { get; set; } = "";

        [JsonPropertyName("done")]
        public bool Done { get; set; }

        [JsonPropertyName("createdAt")]
        public string CreatedAt { get; set; } = "";
    }

    private static readonly JsonSerializerOptions RemoteJsonOptions = new()
    {
        PropertyNameCaseInsensitive = true,
    };

    private readonly TaskStore _store;
    private readonly string _vaultDirectory;
    private readonly Multipass _multipass;
    private readonly LocalMcpServer _localServer;
    private string? _connectionId;

    public string? ServerUrl { get; private set; }
    public bool IsConnected => _connectionId is not null;
    public bool AutoStartedLocalServer => _localServer.OwnsProcess;

    public static string DefaultVaultDirectory()
    {
        var root = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        return Path.Combine(root, "McpMultipass.WpfTodo", "vault");
    }

    public TaskSyncService(TaskStore store, string? vaultDirectory = null, string? defaultServerUrl = null)
    {
        _store = store;
        _vaultDirectory = vaultDirectory ?? DefaultVaultDirectory();
        _localServer = new LocalMcpServer(defaultServerUrl);
        var vault = new TokenVault(new TokenVaultOptions
        {
            KeyFilePath = Path.Combine(_vaultDirectory, "vault.key"),
            VaultFilePath = Path.Combine(_vaultDirectory, "vault.json"),
        });
        _multipass = new Multipass(new MultipassOptions
        {
            AppName = "MCP Multipass WPF Todo",
            Vault = vault,
        });
    }

    public async Task<string> ConnectAsync(string serverUrl, Func<string, Task>? authorize = null)
    {
        var url = serverUrl.Trim();
        if (!Uri.TryCreate(url, UriKind.Absolute, out var parsed) ||
            (parsed.Scheme != Uri.UriSchemeHttp && parsed.Scheme != Uri.UriSchemeHttps))
        {
            throw new SyncException($"Invalid MCP server URL: {serverUrl}");
        }
        if (_localServer.MatchesDefault(url))
        {
            await _localServer.EnsureStartedAsync();
        }
        try
        {
            var connectionId = await _multipass.ConnectAsync(
                new ConnectionTarget { Url = url },
                new ConnectOptions
                {
                    Authorize = authorize ?? OpenAuthorizationUrl,
                });
            _connectionId = connectionId;
            ServerUrl = url;
            return connectionId;
        }
        catch (Exception error) when (error is not SyncException)
        {
            _connectionId = null;
            ServerUrl = null;
            throw new SyncException($"Connection failed: {error.Message}", error);
        }
    }

    private static Task OpenAuthorizationUrl(string authorizationUrl)
    {
        try
        {
            Process.Start(new ProcessStartInfo(authorizationUrl) { UseShellExecute = true });
        }
        catch
        {
            // Best effort browser launch; callers can supply their own authorize hook.
        }
        return Task.CompletedTask;
    }

    public void Dispose()
    {
        _localServer.Dispose();
    }

    public async Task DisconnectAsync()
    {
        if (_connectionId is null)
        {
            return;
        }
        var connectionId = _connectionId;
        _connectionId = null;
        ServerUrl = null;
        await _multipass.DisconnectAsync(connectionId);
    }

    public async Task<List<McpTool>> ListToolsAsync()
    {
        var connectionId = RequireConnection();
        return await _multipass.Tools.ListAsync(connectionId);
    }

    public async Task<SyncResult> SyncAsync()
    {
        var connectionId = RequireConnection();
        var result = new SyncResult();

        // 1. Push pending remote deletes first so deleted tasks are not re-pulled.
        foreach (var remoteId in _store.PendingRemoteDeletes.ToList())
        {
            try
            {
                await CallToolTextAsync(connectionId, "tasks_delete", new JsonObject { ["id"] = remoteId });
            }
            catch (SyncException error) when (
                error.Message.Contains("Task not found", StringComparison.OrdinalIgnoreCase))
            {
                // Already deleted remotely; clear the pending marker.
            }
            _store.ClearPendingDelete(remoteId);
            result.Deleted++;
        }

        // 2. Push local dirty tasks (create or update).
        foreach (var task in _store.Tasks.Where(candidate => candidate.Dirty).ToList())
        {
            if (string.IsNullOrEmpty(task.RemoteId))
            {
                var created = ParseTask(await CallToolTextAsync(connectionId, "tasks_create", new JsonObject
                {
                    ["title"] = task.Title,
                    ["notes"] = task.Notes,
                }));
                _store.MarkPushed(task, created.Id);
                result.Pushed++;
                if (task.Done)
                {
                    await CallToolTextAsync(connectionId, "tasks_update", new JsonObject
                    {
                        ["id"] = created.Id,
                        ["done"] = true,
                    });
                    _store.MarkSynced(task);
                }
            }
            else
            {
                try
                {
                    await CallToolTextAsync(connectionId, "tasks_update", new JsonObject
                    {
                        ["id"] = task.RemoteId,
                        ["title"] = task.Title,
                        ["notes"] = task.Notes,
                        ["done"] = task.Done,
                    });
                    _store.MarkSynced(task);
                    result.Updated++;
                }
                catch (SyncException error) when (
                    error.Message.Contains("Task not found", StringComparison.OrdinalIgnoreCase))
                {
                    // The remote task disappeared; recreate it from the local edit.
                    var recreated = ParseTask(await CallToolTextAsync(connectionId, "tasks_create", new JsonObject
                    {
                        ["title"] = task.Title,
                        ["notes"] = task.Notes,
                    }));
                    _store.MarkPushed(task, recreated.Id);
                    result.Pushed++;
                    if (task.Done)
                    {
                        await CallToolTextAsync(connectionId, "tasks_update", new JsonObject
                        {
                            ["id"] = recreated.Id,
                            ["done"] = true,
                        });
                        _store.MarkSynced(task);
                    }
                }
            }
        }

        // 3. Pull remote tasks and merge them into the local store.
        var listText = await CallToolTextAsync(connectionId, "tasks_list", new JsonObject());
        var remoteTasks = JsonSerializer.Deserialize<List<RemoteTask>>(listText, RemoteJsonOptions) ?? new();
        var remoteIds = new HashSet<string>(remoteTasks.Select(remote => remote.Id), StringComparer.Ordinal);
        foreach (var remote in remoteTasks)
        {
            var existing = _store.FindByRemoteId(remote.Id);
            if (existing is null)
            {
                _store.ApplyRemoteSnapshot(remote.Id, remote.Title, remote.Notes, remote.Done, remote.CreatedAt);
                result.Pulled++;
            }
            else if (!existing.Dirty)
            {
                _store.ApplyRemoteSnapshot(remote.Id, remote.Title, remote.Notes, remote.Done, remote.CreatedAt);
            }
        }

        // 4. Drop local copies of tasks that were deleted on the server.
        foreach (var task in _store.Tasks
                     .Where(candidate => !candidate.Dirty &&
                                         !string.IsNullOrEmpty(candidate.RemoteId) &&
                                         !remoteIds.Contains(candidate.RemoteId!))
                     .ToList())
        {
            _store.RemoveLocal(task);
            result.RemovedLocally++;
        }

        _store.Save();
        return result;
    }

    private string RequireConnection()
    {
        if (_connectionId is null)
        {
            throw new SyncException("Not connected to an MCP server. Connect first.");
        }
        return _connectionId;
    }

    private async Task<string> CallToolTextAsync(string connectionId, string toolName, JsonObject arguments)
    {
        var result = await _multipass.Tools.CallAsync(connectionId, toolName, arguments);
        var text = result.Content?.FirstOrDefault(content => content.Type == "text")?.Text ?? "";
        if (result.IsError == true)
        {
            throw new SyncException(text.Length > 0 ? text : $"Tool call failed: {toolName}");
        }
        return text;
    }

    private static RemoteTask ParseTask(string text)
    {
        try
        {
            return JsonSerializer.Deserialize<RemoteTask>(text, RemoteJsonOptions)
                ?? throw new SyncException("MCP server returned an empty task payload");
        }
        catch (JsonException error)
        {
            throw new SyncException($"MCP server returned an invalid task payload: {error.Message}", error);
        }
    }
}
