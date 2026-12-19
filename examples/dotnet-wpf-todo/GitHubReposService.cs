using System.IO;
using System.Net.Http;
using System.Text.Json;
using System.Text.Json.Serialization;
using McpMultipass;

namespace McpMultipass.WpfTodo;

public sealed class GitHubRepo
{
    public string FullName { get; init; } = "";
    public string Description { get; init; } = "";
    public string Language { get; init; } = "";
    public bool IsPrivate { get; init; }
    public string HtmlUrl { get; init; } = "";
    public int Stars { get; init; }
}

public sealed class GitHubReposOptions
{
    public string ApiBaseUrl { get; set; } = GitHubReposService.DefaultApiBaseUrl;
    public string ConnectionId { get; set; } = "github";
}

/// <summary>
/// Non-UI GitHub repository listing for the WPF sample. Reads the device-flow
/// token from the app vault and calls the GitHub REST API; no other credentials.
/// </summary>
public sealed class GitHubReposService
{
    public const string DefaultApiBaseUrl = "https://api.github.com";

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNameCaseInsensitive = true,
    };

    private readonly TokenVault _vault;
    private readonly GitHubReposOptions _options;
    private readonly HttpClient _http;
    private readonly bool _ownsHttp;

    public GitHubReposService(
        string vaultDirectory,
        GitHubReposOptions? options = null,
        HttpClient? httpClient = null)
    {
        _options = options ?? new GitHubReposOptions();
        _vault = new TokenVault(new TokenVaultOptions
        {
            KeyFilePath = Path.Combine(vaultDirectory, "vault.key"),
            VaultFilePath = Path.Combine(vaultDirectory, "vault.json"),
        });
        _ownsHttp = httpClient is null;
        _http = httpClient ?? new HttpClient();
    }

    public async Task<List<GitHubRepo>> ListReposAsync(CancellationToken cancellationToken = default)
    {
        var stored = await _vault.GetTokensAsync(_options.ConnectionId);
        if (stored is null || string.IsNullOrEmpty(stored.AccessToken))
        {
            throw new InvalidOperationException("Not signed in to GitHub. Sign in first.");
        }

        using var request = new HttpRequestMessage(
            HttpMethod.Get,
            $"{_options.ApiBaseUrl.TrimEnd('/')}/user/repos?per_page=100&sort=updated");
        request.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue(
            "Bearer", stored.AccessToken);
        request.Headers.UserAgent.ParseAdd("MCP-Multipass-WpfTodo");
        request.Headers.Accept.ParseAdd("application/vnd.github+json");

        using var response = await _http.SendAsync(request, cancellationToken);
        var body = await response.Content.ReadAsStringAsync(cancellationToken);
        if (!response.IsSuccessStatusCode)
        {
            throw new InvalidOperationException(
                $"GitHub repository listing failed ({(int)response.StatusCode}).");
        }

        var repos = JsonSerializer.Deserialize<List<GitHubRepoApi>>(body, JsonOptions) ?? new List<GitHubRepoApi>();
        return repos
            .Select(repo => new GitHubRepo
            {
                FullName = repo.FullName ?? "",
                Description = repo.Description ?? "",
                Language = repo.Language ?? "",
                IsPrivate = repo.Private,
                HtmlUrl = repo.HtmlUrl ?? "",
                Stars = repo.StargazersCount,
            })
            .ToList();
    }

    private sealed class GitHubRepoApi
    {
        [JsonPropertyName("full_name")]
        public string? FullName { get; set; }

        [JsonPropertyName("description")]
        public string? Description { get; set; }

        [JsonPropertyName("language")]
        public string? Language { get; set; }

        [JsonPropertyName("private")]
        public bool Private { get; set; }

        [JsonPropertyName("html_url")]
        public string? HtmlUrl { get; set; }

        [JsonPropertyName("stargazers_count")]
        public int StargazersCount { get; set; }
    }
}
