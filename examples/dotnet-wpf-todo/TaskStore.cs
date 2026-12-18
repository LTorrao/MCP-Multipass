using System.IO;
using System.Text.Json;

namespace McpMultipass.WpfTodo;

/// <summary>
/// Local task store with JSON persistence under %LOCALAPPDATA%\McpMultipass.WpfTodo by default.
/// Tracks local edits (Dirty) and remote deletions (PendingRemoteDeletes) for sync.
/// </summary>
public sealed class TaskStore
{
    private sealed class StoreFile
    {
        public List<TodoTask> Tasks { get; set; } = new();
        public List<string> PendingRemoteDeletes { get; set; } = new();
    }

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
        WriteIndented = true,
    };

    private readonly List<TodoTask> _tasks = new();
    private readonly List<string> _pendingRemoteDeletes = new();

    public string FilePath { get; }
    public IReadOnlyList<TodoTask> Tasks => _tasks;
    public IReadOnlyList<string> PendingRemoteDeletes => _pendingRemoteDeletes;

    public static string DefaultFilePath()
    {
        var root = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        return Path.Combine(root, "McpMultipass.WpfTodo", "tasks.json");
    }

    public TaskStore(string? filePath = null)
    {
        FilePath = filePath ?? DefaultFilePath();
        Load();
    }

    private void Load()
    {
        if (!File.Exists(FilePath))
        {
            return;
        }
        try
        {
            var file = JsonSerializer.Deserialize<StoreFile>(File.ReadAllText(FilePath), JsonOptions);
            if (file is null)
            {
                return;
            }
            _tasks.Clear();
            _tasks.AddRange(file.Tasks ?? new List<TodoTask>());
            _pendingRemoteDeletes.Clear();
            _pendingRemoteDeletes.AddRange(file.PendingRemoteDeletes ?? new List<string>());
        }
        catch (JsonException)
        {
            // Start with an empty list when the local file is malformed.
        }
    }

    public TodoTask Add(string title, string notes = "")
    {
        var trimmed = title.Trim();
        if (trimmed.Length == 0)
        {
            throw new ArgumentException("Task title must not be empty", nameof(title));
        }
        var task = new TodoTask
        {
            Id = Guid.NewGuid().ToString("N"),
            Title = trimmed,
            Notes = notes.Trim(),
            Done = false,
            CreatedAt = DateTimeOffset.UtcNow.ToString("O"),
            Dirty = true,
        };
        _tasks.Add(task);
        Save();
        return task;
    }

    public TodoTask? FindById(string id)
    {
        return _tasks.FirstOrDefault(task => task.Id == id);
    }

    public TodoTask? FindByRemoteId(string remoteId)
    {
        return _tasks.FirstOrDefault(task => task.RemoteId == remoteId);
    }

    public TodoTask? Update(string id, string title, string notes)
    {
        var task = FindById(id);
        if (task is null)
        {
            return null;
        }
        var trimmed = title.Trim();
        if (trimmed.Length > 0)
        {
            task.Title = trimmed;
        }
        task.Notes = notes.Trim();
        task.Dirty = true;
        Save();
        return task;
    }

    public TodoTask? SetDone(string id, bool done)
    {
        var task = FindById(id);
        if (task is null)
        {
            return null;
        }
        task.Done = done;
        task.Dirty = true;
        Save();
        return task;
    }

    public bool Delete(string id)
    {
        var task = FindById(id);
        if (task is null)
        {
            return false;
        }
        _tasks.Remove(task);
        if (!string.IsNullOrEmpty(task.RemoteId) && !_pendingRemoteDeletes.Contains(task.RemoteId))
        {
            _pendingRemoteDeletes.Add(task.RemoteId);
        }
        Save();
        return true;
    }

    public void MarkPushed(TodoTask task, string remoteId)
    {
        task.RemoteId = remoteId;
        task.Dirty = false;
    }

    public void MarkSynced(TodoTask task)
    {
        task.Dirty = false;
    }

    public void ClearPendingDelete(string remoteId)
    {
        _pendingRemoteDeletes.Remove(remoteId);
    }

    public void ApplyRemoteSnapshot(string remoteId, string title, string notes, bool done, string createdAt)
    {
        var existing = FindByRemoteId(remoteId);
        if (existing is not null)
        {
            if (existing.Dirty)
            {
                return;
            }
            existing.Title = title;
            existing.Notes = notes;
            existing.Done = done;
            if (!string.IsNullOrEmpty(createdAt))
            {
                existing.CreatedAt = createdAt;
            }
            return;
        }
        _tasks.Add(new TodoTask
        {
            Id = Guid.NewGuid().ToString("N"),
            RemoteId = remoteId,
            Title = title,
            Notes = notes,
            Done = done,
            CreatedAt = string.IsNullOrEmpty(createdAt) ? DateTimeOffset.UtcNow.ToString("O") : createdAt,
            Dirty = false,
        });
    }

    public bool RemoveLocal(TodoTask task)
    {
        return _tasks.Remove(task);
    }

    public void Save()
    {
        var directory = Path.GetDirectoryName(FilePath);
        if (!string.IsNullOrEmpty(directory))
        {
            Directory.CreateDirectory(directory);
        }
        var payload = new StoreFile
        {
            Tasks = _tasks.ToList(),
            PendingRemoteDeletes = _pendingRemoteDeletes.ToList(),
        };
        var json = JsonSerializer.Serialize(payload, JsonOptions) + "\n";
        var tempPath = $"{FilePath}.{Guid.NewGuid():N}.tmp";
        try
        {
            File.WriteAllText(tempPath, json);
            File.Move(tempPath, FilePath, overwrite: true);
        }
        catch (IOException)
        {
            if (File.Exists(tempPath))
            {
                File.Delete(tempPath);
            }
            throw;
        }
    }
}
