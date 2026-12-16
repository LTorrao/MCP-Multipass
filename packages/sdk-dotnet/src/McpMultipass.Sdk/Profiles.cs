using System.Net;
using System.Text.RegularExpressions;

namespace McpMultipass;

internal static class EnvironmentVariables
{
    public static Dictionary<string, string?> ToDictionary()
    {
        var result = new Dictionary<string, string?>(StringComparer.Ordinal);
        foreach (System.Collections.DictionaryEntry entry in Environment.GetEnvironmentVariables())
        {
            if (entry.Key is string key)
            {
                result[key] = entry.Value?.ToString();
            }
        }
        return result;
    }

    public static string? Get(IDictionary<string, string?> env, string key)
    {
        return env.TryGetValue(key, out var value) ? value : null;
    }
}

internal static class HttpClientHelper
{
    public static HttpClient CreateDefault()
    {
        var handler = new HttpClientHandler
        {
            AllowAutoRedirect = false,
        };
        return new HttpClient(handler)
        {
            Timeout = Timeout.InfiniteTimeSpan,
        };
    }
}

public static class ProfileResolver
{
    public const string GitHubProfileId = "github";
    public const string NotionProfileId = "notion";

    private static readonly Regex UrlPattern = new("^https?://", RegexOptions.IgnoreCase | RegexOptions.Compiled);

    public static ConnectionProfile GetGitHubProfile(IDictionary<string, string?>? env = null)
    {
        env ??= EnvironmentVariables.ToDictionary();
        var clientId = EnvironmentVariables.Get(env, "GITHUB_CLIENT_ID");
        var clientSecret = EnvironmentVariables.Get(env, "GITHUB_CLIENT_SECRET");
        var profile = new ConnectionProfile
        {
            Id = GitHubProfileId,
            Name = "GitHub",
            Url = "https://api.githubcopilot.com/mcp/",
            Scopes = new List<string> { "repo", "read:user", "offline_access" },
            Registration = "pre-registered",
        };
        if (!string.IsNullOrEmpty(clientId))
        {
            profile.Client = new ClientConfig { ClientId = clientId };
            if (!string.IsNullOrEmpty(clientSecret))
            {
                profile.Client.ClientSecret = clientSecret;
            }
        }
        return profile;
    }

    public static ConnectionProfile GetNotionProfile()
    {
        return new ConnectionProfile
        {
            Id = NotionProfileId,
            Name = "Notion",
            Url = "https://mcp.notion.com/mcp",
            Resource = "https://mcp.notion.com/mcp",
            Scopes = new List<string> { "default" },
            Registration = "auto",
        };
    }

    public static ConnectionProfile GetGenericProfile(string url, ConnectionTarget? options = null)
    {
        var validated = Discovery.AssertAllowedEndpoint(url);
        var profile = new ConnectionProfile
        {
            Id = options?.Id ?? validated.ToString(),
            Name = options?.Name ?? validated.Host,
            Url = validated.ToString(),
            Registration = options?.Registration ?? "auto",
            Resource = options?.Resource,
            Scopes = options?.Scopes is null ? null : new List<string>(options.Scopes),
            Client = options?.Client,
        };
        return profile;
    }

    public static ConnectionProfile ResolveProfile(string target, IDictionary<string, string?>? env = null)
    {
        if (target == GitHubProfileId)
        {
            return GetGitHubProfile(env);
        }
        if (target == NotionProfileId)
        {
            return GetNotionProfile();
        }
        if (UrlPattern.IsMatch(target))
        {
            return GetGenericProfile(target);
        }
        throw new MultipassException($"Unknown connection profile: {target}");
    }

    public static ConnectionProfile ResolveProfile(ConnectionTarget target, IDictionary<string, string?>? env = null)
    {
        if (string.IsNullOrEmpty(target.Url))
        {
            throw new MultipassException("Invalid connection target: expected a profile name or an object with a url");
        }
        return GetGenericProfile(target.Url, target);
    }
}
