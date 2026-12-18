using System.Diagnostics;
using System.Windows;
using McpMultipass;

namespace McpMultipass.WpfTodo;

public sealed class TaskRow
{
    public string Id { get; init; } = "";
    public string Title { get; init; } = "";
    public string Notes { get; init; } = "";
    public bool Done { get; init; }
    public bool HasNotes => !string.IsNullOrWhiteSpace(Notes);
}

public sealed class ToolRow
{
    public string Name { get; init; } = "";
    public string Description { get; init; } = "";
}

public partial class MainWindow : Window
{
    private readonly TaskStore _store;
    private readonly TaskSyncService _sync;

    public MainWindow()
    {
        InitializeComponent();
        _store = new TaskStore();
        _sync = new TaskSyncService(_store);
        RefreshTasks();
        StatusText.Text = "Ready — tasks are saved locally";
    }

    protected override void OnClosed(EventArgs e)
    {
        _sync.Dispose();
        base.OnClosed(e);
    }

    private void RefreshTasks()
    {
        var rows = _store.Tasks
            .OrderBy(task => task.Done)
            .ThenBy(task => task.CreatedAt, StringComparer.Ordinal)
            .Select(task => new TaskRow
            {
                Id = task.Id,
                Title = task.Title,
                Notes = task.Notes,
                Done = task.Done,
            })
            .ToList();
        TaskList.ItemsSource = rows;
        var open = _store.Tasks.Count(task => !task.Done);
        var done = _store.Tasks.Count(task => task.Done);
        CountsText.Text = $"{open} open · {done} done";
    }

    private void AddButton_Click(object sender, RoutedEventArgs e)
    {
        var title = TitleInput.Text.Trim();
        if (title.Length == 0)
        {
            StatusText.Text = "Enter a task title first";
            return;
        }
        _store.Add(title, NotesInput.Text.Trim());
        TitleInput.Text = "";
        NotesInput.Text = "";
        RefreshTasks();
        StatusText.Text = "Task added";
    }

    private void DoneCheckBox_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not System.Windows.Controls.CheckBox checkBox ||
            checkBox.Tag is not string id)
        {
            return;
        }
        _store.SetDone(id, checkBox.IsChecked == true);
        RefreshTasks();
        StatusText.Text = checkBox.IsChecked == true ? "Task marked done" : "Task reopened";
    }

    private void DeleteButton_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not System.Windows.Controls.Button button || button.Tag is not string id)
        {
            return;
        }
        _store.Delete(id);
        RefreshTasks();
        StatusText.Text = "Task deleted";
    }

    private async void ConnectButton_Click(object sender, RoutedEventArgs e)
    {
        var url = ServerUrlInput.Text.Trim();
        if (url.Length == 0)
        {
            ConnectionStateText.Text = "Enter an MCP server URL";
            return;
        }
        ConnectButton.IsEnabled = false;
        ConnectionStateText.Text = "Connecting...";
        StatusText.Text = $"Connecting to {url}";
        try
        {
            await _sync.ConnectAsync(url, authorizationUrl =>
            {
                try
                {
                    Process.Start(new ProcessStartInfo(authorizationUrl) { UseShellExecute = true });
                }
                catch
                {
                    // Best effort browser launch; the authorization URL is shown in the status bar.
                }
                return Task.CompletedTask;
            });
            ConnectionStateText.Text = $"Connected: {url}";
            var tools = await _sync.ListToolsAsync();
            ToolList.ItemsSource = tools
                .Select(tool => new ToolRow
                {
                    Name = tool.Name,
                    Description = tool.Description ?? "",
                })
                .ToList();
            SyncButton.IsEnabled = true;
            StatusText.Text = $"Connected — {tools.Count} tools available";
        }
        catch (Exception error)
        {
            ConnectionStateText.Text = $"Connection failed: {error.Message}";
            StatusText.Text = "Connection failed";
            SyncButton.IsEnabled = false;
        }
        finally
        {
            ConnectButton.IsEnabled = true;
        }
    }

    private async void SyncButton_Click(object sender, RoutedEventArgs e)
    {
        SyncButton.IsEnabled = false;
        StatusText.Text = "Syncing...";
        try
        {
            var result = await _sync.SyncAsync();
            RefreshTasks();
            StatusText.Text =
                $"Sync complete — pushed {result.Pushed}, updated {result.Updated}, " +
                $"pulled {result.Pulled}, deleted {result.Deleted}";
        }
        catch (Exception error)
        {
            StatusText.Text = $"Sync failed: {error.Message}";
        }
        finally
        {
            SyncButton.IsEnabled = _sync.IsConnected;
        }
    }
}
