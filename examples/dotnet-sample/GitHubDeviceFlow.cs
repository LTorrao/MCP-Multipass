using System.Diagnostics;

namespace McpMultipass.Sample;

/// <summary>
/// GitHub device authorization grant (RFC 8628) bootstrap for the sample.
/// Uses only the public OAuth App client id: no client secret and no loopback
/// callback are involved, so judges can run it with zero configuration.
/// </summary>
internal static class GitHubDeviceFlow
{
    public const string DeviceCodeUrl = "https://github.com/login/device/code";
    public const string TokenUrl = "https://github.com/login/oauth/access_token";

    /// <summary>
    /// Public OAuth App client id (safe to commit; not a secret). Override with
    /// the GITHUB_CLIENT_ID environment variable. Device Flow must be enabled
    /// for the OAuth App in its GitHub settings.
    /// </summary>
    public const string DefaultClientId = "YOUR_GITHUB_OAUTH_APP_CLIENT_ID";

    public static readonly string[] Scopes = { "repo", "read:user", "offline_access" };

    public static bool IsPlaceholderClientId(string? value)
    {
        return string.IsNullOrWhiteSpace(value) ||
               value.Contains("YOUR_") ||
               value.StartsWith("REPLACE", StringComparison.OrdinalIgnoreCase) ||
               value.Contains("PLACEHOLDER", StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>
    /// Ensures the vault holds valid GitHub tokens for the connection id,
    /// running the device flow when needed. Returns the connection id.
    /// </summary>
    public static async Task<string> EnsureTokensAsync(
        TokenVault vault,
        string connectionId,
        string clientId,
        HttpClient httpClient,
        bool openBrowser,
        CancellationToken cancellationToken = default)
    {
        var stored = await vault.GetTokensAsync(connectionId).ConfigureAwait(false);
        var expired = stored is not null &&
            stored.ExpiresAt.HasValue &&
            stored.ExpiresAt.Value <= DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 60_000;
        if (stored is not null && !expired && !string.IsNullOrEmpty(stored.AccessToken))
        {
            Console.WriteLine("Using the GitHub authorization already stored in the local vault.");
            return connectionId;
        }
        if (expired)
        {
            await vault.DeleteTokensAsync(connectionId).ConfigureAwait(false);
        }

        Console.WriteLine("Requesting a GitHub device code ...");
        var device = await OAuth.RequestDeviceCodeAsync(new DeviceCodeRequestParams
        {
            DeviceAuthorizationEndpoint = DeviceCodeUrl,
            ClientId = clientId,
            Scope = string.Join(" ", Scopes),
        }, httpClient, cancellationToken).ConfigureAwait(false);

        Console.WriteLine($"Open {device.VerificationUri} and enter code: {device.UserCode}");
        var openUrl = device.VerificationUriComplete ?? device.VerificationUri;
        if (openBrowser)
        {
            try
            {
                Process.Start(new ProcessStartInfo(openUrl)
                {
                    UseShellExecute = true,
                });
            }
            catch (Exception error)
            {
                Console.Error.WriteLine($"Could not open a browser automatically: {error.Message}");
            }
        }
        Console.WriteLine("Waiting for approval (press Ctrl+C to cancel) ...");

        var timeout = TimeSpan.FromSeconds(Math.Max(60, device.ExpiresInSeconds ?? 900));
        var tokens = await OAuth.PollDeviceTokenAsync(new DeviceTokenPollParams
        {
            TokenEndpoint = TokenUrl,
            ClientId = clientId,
            DeviceCode = device.DeviceCode,
            IntervalSeconds = device.IntervalSeconds,
            Timeout = timeout,
        }, httpClient, cancellationToken).ConfigureAwait(false);
        if (tokens.ExpiresIn.HasValue)
        {
            tokens.ExpiresAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + tokens.ExpiresIn.Value * 1000;
        }
        await vault.SetTokensAsync(connectionId, tokens).ConfigureAwait(false);
        Console.WriteLine("GitHub authorization stored in the encrypted local vault.");
        return connectionId;
    }
}
