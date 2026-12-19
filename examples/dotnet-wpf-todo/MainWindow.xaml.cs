using System.Diagnostics;
using System.Windows;

namespace McpMultipass.WpfTodo;

public sealed class TaskRow
{
    public string Id { get; init; } = "";
    public string Title { get; init; } = "";
    public string Notes { get; init; } = "";
    public bool Done { get; init; }
    public bool HasNotes => !string.IsNullOrWhiteSpace(Notes);
}

public partial class MainWindow : Window
{
    private readonly TaskStore _store;
    private readonly GitHubSignInService _github;
    private bool _githubSignedIn;

    public MainWindow()
    {
        InitializeComponent();
        _store = new TaskStore();
        _github = new GitHubSignInService(TaskSyncService.DefaultVaultDirectory());
        Loaded += async (_, _) =>
        {
            try
            {
                SetGitHubSignedIn(await _github.HasStoredTokenAsync());
            }
            catch
            {
                // A vault read failure leaves the button usable for a fresh sign-in.
            }
        };
        RefreshTasks();
        StatusText.Text = "Ready — tasks are saved locally";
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

    private void SetGitHubSignedIn(bool signedIn)
    {
        _githubSignedIn = signedIn;
        GitHubSignInButton.Content = signedIn ? "Sign out" : "Sign in with GitHub";
        GitHubStateText.Text = signedIn
            ? "Signed in — token stored in the encrypted vault"
            : "Not signed in";
        if (!signedIn)
        {
            GitHubCodeText.Visibility = Visibility.Collapsed;
        }
    }

    private async void GitHubSignInButton_Click(object sender, RoutedEventArgs e)
    {
        GitHubSignInButton.IsEnabled = false;
        try
        {
            if (_githubSignedIn)
            {
                await _github.SignOutAsync();
                SetGitHubSignedIn(false);
                StatusText.Text = "Signed out of GitHub";
                return;
            }

            GitHubStateText.Text = "Requesting a device code...";
            StatusText.Text = "Starting GitHub sign-in";
            var result = await _github.SignInAsync(
                prompt => Dispatcher.Invoke(() =>
                {
                    GitHubCodeText.Text = $"{prompt.UserCode}\n{prompt.VerificationUri}";
                    GitHubCodeText.Visibility = Visibility.Visible;
                    GitHubStateText.Text = $"Open {prompt.VerificationUri} and enter the code above";
                    StatusText.Text = $"Waiting for GitHub approval — code {prompt.UserCode}";
                }),
                url =>
                {
                    try
                    {
                        Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
                    }
                    catch
                    {
                        // Best effort browser launch; the URL and code stay visible in the panel.
                    }
                    return Task.CompletedTask;
                });
            SetGitHubSignedIn(true);
            StatusText.Text = result.AlreadySignedIn ? "Already signed in to GitHub" : "GitHub signed in";
        }
        catch (Exception error)
        {
            GitHubStateText.Text = $"GitHub sign-in failed: {error.Message}";
            StatusText.Text = "GitHub sign-in failed";
        }
        finally
        {
            GitHubSignInButton.IsEnabled = true;
        }
    }
}
