using System.Diagnostics;
using System.Windows;

namespace McpMultipass.WpfTodo;

public sealed class RepoRow
{
    public string FullName { get; init; } = "";
    public string Description { get; init; } = "";
    public string Meta { get; init; } = "";
    public bool HasDescription => !string.IsNullOrWhiteSpace(Description);
}

public partial class MainWindow : Window
{
    private readonly GitHubSignInService _github;
    private readonly GitHubReposService _repos;
    private bool _githubSignedIn;

    public MainWindow()
    {
        InitializeComponent();
        var vaultDirectory = TaskSyncService.DefaultVaultDirectory();
        _github = new GitHubSignInService(vaultDirectory);
        _repos = new GitHubReposService(vaultDirectory);
        Loaded += async (_, _) =>
        {
            try
            {
                if (await _github.HasStoredTokenAsync())
                {
                    SetGitHubSignedIn(true);
                    await LoadReposAsync();
                }
            }
            catch
            {
                // A vault read failure leaves the button usable for a fresh sign-in.
            }
        };
        StatusText.Text = "Ready — sign in with GitHub to load your repositories";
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

    private async Task LoadReposAsync()
    {
        RefreshReposButton.IsEnabled = false;
        StatusText.Text = "Loading repositories...";
        try
        {
            var repos = await _repos.ListReposAsync();
            RepoList.ItemsSource = repos
                .Select(repo =>
                {
                    var metaParts = new List<string>();
                    if (!string.IsNullOrWhiteSpace(repo.Language))
                    {
                        metaParts.Add(repo.Language);
                    }
                    metaParts.Add($"{repo.Stars} ★");
                    if (repo.IsPrivate)
                    {
                        metaParts.Add("Private");
                    }
                    return new RepoRow
                    {
                        FullName = repo.FullName,
                        Description = repo.Description,
                        Meta = string.Join(" · ", metaParts),
                    };
                })
                .ToList();
            ReposHint.Visibility = Visibility.Collapsed;
            RepoList.Visibility = Visibility.Visible;
            CountsText.Text = $"{repos.Count} repos";
            StatusText.Text = $"Loaded {repos.Count} repositories";
        }
        catch (Exception error)
        {
            RepoList.ItemsSource = null;
            RepoList.Visibility = Visibility.Collapsed;
            ReposHint.Text = $"Could not load repositories: {error.Message}";
            ReposHint.Visibility = Visibility.Visible;
            CountsText.Text = "0 repos";
            StatusText.Text = "Repository load failed";
        }
        finally
        {
            RefreshReposButton.IsEnabled = true;
        }
    }

    private async void RefreshReposButton_Click(object sender, RoutedEventArgs e)
    {
        if (!_githubSignedIn)
        {
            ReposHint.Text = "Sign in with GitHub in the Integrations panel to load your repositories.";
            ReposHint.Visibility = Visibility.Visible;
            RepoList.Visibility = Visibility.Collapsed;
            StatusText.Text = "Not signed in to GitHub";
            return;
        }
        await LoadReposAsync();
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
                RepoList.ItemsSource = null;
                RepoList.Visibility = Visibility.Collapsed;
                ReposHint.Text = "Sign in with GitHub in the Integrations panel to load your repositories.";
                ReposHint.Visibility = Visibility.Visible;
                CountsText.Text = "0 repos";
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
            await LoadReposAsync();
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
