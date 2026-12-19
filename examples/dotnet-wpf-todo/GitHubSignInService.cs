using System.IO;
using System.Net.Http;
using McpMultipass;

namespace McpMultipass.WpfTodo;

public sealed class GitHubSignInOptions
{
    public string DeviceCodeEndpoint { get; set; } = GitHubSignInService.DefaultDeviceCodeEndpoint;
    public string TokenEndpoint { get; set; } = GitHubSignInService.DefaultTokenEndpoint;
    public string ClientId { get; set; } = GitHubSignInService.DefaultClientId;
    public IReadOnlyList<string> Scopes { get; set; } = GitHubSignInService.DefaultScopes;
    public string ConnectionId { get; set; } = "github";
    public double PollIntervalSeconds { get; set; } = 5;
}

public sealed class GitHubDevicePrompt
{
    public string UserCode { get; init; } = "";
    public string VerificationUri { get; init; } = "";
    public string? VerificationUriComplete { get; init; }
}

public sealed class GitHubSignInResult
{
    public bool AlreadySignedIn { get; init; }
    public GitHubDevicePrompt? Prompt { get; init; }
}

/// <summary>
/// Non-UI GitHub device-flow sign-in (RFC 8628) for the WPF sample. Uses only
/// the public OAuth App client id: no client secret and no loopback callback.
/// Tokens are stored in the same encrypted app vault as the sync service.
/// </summary>
public sealed class GitHubSignInService
{
    public const string DefaultClientId = "Ov23li5CgFAjcmhmVZXf";
    public const string DefaultDeviceCodeEndpoint = "https://github.com/login/device/code";
    public const string DefaultTokenEndpoint = "https://github.com/login/oauth/access_token";
    public static readonly string[] DefaultScopes = { "repo", "read:user", "offline_access" };

    private readonly TokenVault _vault;
    private readonly GitHubSignInOptions _options;
    private readonly HttpClient _http;
    private readonly bool _ownsHttp;

    public GitHubSignInService(
        string vaultDirectory,
        GitHubSignInOptions? options = null,
        HttpClient? httpClient = null)
    {
        _options = options ?? new GitHubSignInOptions();
        _vault = new TokenVault(new TokenVaultOptions
        {
            KeyFilePath = Path.Combine(vaultDirectory, "vault.key"),
            VaultFilePath = Path.Combine(vaultDirectory, "vault.json"),
        });
        _ownsHttp = httpClient is null;
        _http = httpClient ?? new HttpClient();
    }

    public async Task SignOutAsync()
    {
        await _vault.DeleteTokensAsync(_options.ConnectionId);
    }

    public async Task<bool> HasStoredTokenAsync()
    {
        var stored = await _vault.GetTokensAsync(_options.ConnectionId);
        if (stored is null || string.IsNullOrEmpty(stored.AccessToken))
        {
            return false;
        }
        if (stored.ExpiresAt.HasValue &&
            stored.ExpiresAt.Value <= DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 60_000)
        {
            return false;
        }
        return true;
    }

    /// <summary>
    /// Reuses a valid stored token, otherwise runs the device flow. The prompt
    /// callback fires with the user code and verification URL; the browser
    /// callback receives the URL to open.
    /// </summary>
    public async Task<GitHubSignInResult> SignInAsync(
        Action<GitHubDevicePrompt>? onPrompt,
        Func<string, Task>? openBrowser,
        CancellationToken cancellationToken = default)
    {
        if (await HasStoredTokenAsync())
        {
            return new GitHubSignInResult { AlreadySignedIn = true };
        }

        var device = await OAuth.RequestDeviceCodeAsync(new DeviceCodeRequestParams
        {
            DeviceAuthorizationEndpoint = _options.DeviceCodeEndpoint,
            ClientId = _options.ClientId,
            Scope = string.Join(" ", _options.Scopes),
        }, _http, cancellationToken);
        var prompt = new GitHubDevicePrompt
        {
            UserCode = device.UserCode,
            VerificationUri = device.VerificationUri,
            VerificationUriComplete = device.VerificationUriComplete,
        };
        onPrompt?.Invoke(prompt);
        if (openBrowser is not null)
        {
            await openBrowser(device.VerificationUriComplete ?? device.VerificationUri);
        }

        var timeout = TimeSpan.FromSeconds(Math.Max(60, device.ExpiresInSeconds ?? 900));
        var interval = _options.PollIntervalSeconds > 0 ? _options.PollIntervalSeconds : device.IntervalSeconds;
        var tokens = await OAuth.PollDeviceTokenAsync(new DeviceTokenPollParams
        {
            TokenEndpoint = _options.TokenEndpoint,
            ClientId = _options.ClientId,
            DeviceCode = device.DeviceCode,
            IntervalSeconds = interval,
            Timeout = timeout,
        }, _http, cancellationToken);
        if (tokens.ExpiresIn.HasValue)
        {
            tokens.ExpiresAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + tokens.ExpiresIn.Value * 1000;
        }
        await _vault.SetTokensAsync(_options.ConnectionId, tokens);
        return new GitHubSignInResult { AlreadySignedIn = false, Prompt = prompt };
    }
}
