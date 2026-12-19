using System.Diagnostics;
using System.Text.Json.Nodes;
using McpMultipass;

namespace McpMultipass.Sample;

internal static class Program
{
    private static void PrintUsage()
    {
        Console.WriteLine(
            """
            MCP Multipass C# sample

            Usage:
              dotnet run --project examples/dotnet-sample -- [options]

            Options:
              --url <url>         Connect to a generic MCP server URL (default: http://127.0.0.1:8786/mcp)
              --github            Connect to GitHub MCP using GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET
              --github-device     Connect to GitHub MCP with the device flow (public client id, no secret)
              --notion            Connect to Notion MCP
              --connection <id>   Override the connection id used for vault isolation
              --tool <name>       Tool to call (default: echo when present, then get_me, otherwise the first listed tool)
              --message <text>    Message argument for the echo tool (default: hello from dotnet sample)
              --args <json>       JSON object arguments for the tool call
              --vault-dir <dir>   Store vault.key and vault.json in this directory
              --no-browser        Do not attempt to open the authorization URL in a browser
              --help              Show this help

            Environment:
              MCP_SERVER_URL, MCP_CLIENT_ID, MCP_CLIENT_SECRET, MCP_SCOPES, MCP_RESOURCE,
              MCP_PROFILE, GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET, MCP_MULTIPASS_VAULT_KEY,
              MCP_VAULT_DIR, MCP_VAULT_FILE, MCP_VAULT_KEY_FILE, MCP_NO_BROWSER
            """);
    }

    private static string? GetEnv(string name)
    {
        var value = Environment.GetEnvironmentVariable(name);
        return string.IsNullOrWhiteSpace(value) ? null : value;
    }

    public static async Task<int> Main(string[] args)
    {
        string? url = null;
        var github = false;
        var githubDevice = false;
        var notion = false;
        string? tool = null;
        string? message = null;
        string? argsJson = null;
        string? connectionOverride = null;
        string? vaultDir = null;
        var noBrowser = false;

        for (var i = 0; i < args.Length; i++)
        {
            var arg = args[i];
            string NextValue()
            {
                if (i + 1 >= args.Length)
                {
                    throw new MultipassException($"Missing value for {arg}");
                }
                return args[++i];
            }

            switch (arg)
            {
                case "--help":
                case "-h":
                    PrintUsage();
                    return 0;
                case "--url":
                    url = NextValue();
                    break;
                case "--github":
                    github = true;
                    break;
                case "--github-device":
                    githubDevice = true;
                    break;
                case "--notion":
                    notion = true;
                    break;
                case "--tool":
                    tool = NextValue();
                    break;
                case "--message":
                    message = NextValue();
                    break;
                case "--args":
                    argsJson = NextValue();
                    break;
                case "--connection":
                    connectionOverride = NextValue();
                    break;
                case "--vault-dir":
                    vaultDir = NextValue();
                    break;
                case "--no-browser":
                    noBrowser = true;
                    break;
                default:
                    throw new MultipassException($"Unknown argument: {arg}");
            }
        }

        try
        {
            vaultDir ??= GetEnv("MCP_VAULT_DIR");
            var keyFilePath = GetEnv("MCP_VAULT_KEY_FILE");
            var vaultFilePath = GetEnv("MCP_VAULT_FILE");
            if (vaultDir is not null)
            {
                keyFilePath ??= Path.Combine(vaultDir, "vault.key");
                vaultFilePath ??= Path.Combine(vaultDir, "vault.json");
            }
            var vaultOptions = new TokenVaultOptions
            {
                KeyFilePath = keyFilePath,
                VaultFilePath = vaultFilePath,
            };

            var shouldOpenBrowser = !noBrowser && GetEnv("MCP_NO_BROWSER") != "1";
            var multipass = new Multipass(new MultipassOptions
            {
                AppName = "MCP Multipass C# Sample",
                VaultOptions = vaultOptions,
                Authorize = authorizationUrl =>
                {
                    Console.WriteLine($"Open this URL to authorize: {authorizationUrl}");
                    if (shouldOpenBrowser)
                    {
                        try
                        {
                            Process.Start(new ProcessStartInfo(authorizationUrl)
                            {
                                UseShellExecute = true,
                            });
                        }
                        catch (Exception error)
                        {
                            Console.Error.WriteLine($"Could not open a browser automatically: {error.Message}");
                        }
                    }
                    return Task.CompletedTask;
                },
            });

            var profile = GetEnv("MCP_PROFILE");
            var target = github || githubDevice || string.Equals(profile, "github", StringComparison.OrdinalIgnoreCase)
                ? "github"
                : notion || string.Equals(profile, "notion", StringComparison.OrdinalIgnoreCase)
                    ? "notion"
                    : url ?? GetEnv("MCP_SERVER_URL") ?? "http://127.0.0.1:8786/mcp";

            var connectOptions = new ConnectOptions
            {
                ConnectionId = connectionOverride ?? GetEnv("MCP_CONNECTION_ID"),
                Resource = GetEnv("MCP_RESOURCE"),
            };
            var clientId = GetEnv("MCP_CLIENT_ID");
            if (clientId is not null)
            {
                connectOptions.Client = new ClientConfig
                {
                    ClientId = clientId,
                    ClientSecret = GetEnv("MCP_CLIENT_SECRET"),
                };
            }
            var scopesEnv = GetEnv("MCP_SCOPES");
            if (scopesEnv is not null)
            {
                connectOptions.Scopes = scopesEnv
                    .Split(new[] { ' ', ',', ';' }, StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                    .ToList();
            }

            if (githubDevice)
            {
                var deviceClientId = GetEnv("GITHUB_CLIENT_ID") ?? GitHubDeviceFlow.DefaultClientId;
                if (GitHubDeviceFlow.IsPlaceholderClientId(deviceClientId))
                {
                    throw new MultipassException(
                        "Set GITHUB_CLIENT_ID (public OAuth App client id; no secret needed) to use --github-device.");
                }
                var vault = new TokenVault(vaultOptions);
                using var deviceHttp = new HttpClient();
                await GitHubDeviceFlow.EnsureTokensAsync(
                    vault, "github", deviceClientId, deviceHttp, shouldOpenBrowser);
            }

            Console.WriteLine($"Connecting to {target} ...");
            var connectionId = await multipass.ConnectAsync(target, connectOptions);
            Console.WriteLine($"Connected: {connectionId}");

            var tools = await multipass.Tools.ListAsync(connectionId);
            Console.WriteLine($"Tools ({tools.Count}):");
            foreach (var listedTool in tools)
            {
                var description = string.IsNullOrEmpty(listedTool.Description) ? "" : $" - {listedTool.Description}";
                Console.WriteLine($"  {listedTool.Name}{description}");
            }

            var toolToCall = tool ?? (tools.Any(candidate => candidate.Name == "echo")
                ? "echo"
                : tools.Any(candidate => candidate.Name == "get_me")
                    ? "get_me"
                    : tools.FirstOrDefault()?.Name);
            if (string.IsNullOrEmpty(toolToCall))
            {
                Console.Error.WriteLine("Error: the MCP server did not expose any tools to call.");
                return 1;
            }

            JsonObject callArguments;
            if (argsJson is not null)
            {
                var parsed = JsonNode.Parse(argsJson);
                callArguments = parsed as JsonObject
                    ?? throw new MultipassException("--args must be a JSON object");
            }
            else if (toolToCall == "echo")
            {
                callArguments = new JsonObject
                {
                    ["message"] = message ?? "hello from dotnet sample",
                };
            }
            else
            {
                callArguments = new JsonObject();
            }

            Console.WriteLine($"Calling tool: {toolToCall}");
            var result = await multipass.Tools.CallAsync(connectionId, toolToCall, callArguments);
            foreach (var content in result.Content ?? new List<McpContent>())
            {
                if (content.Type == "text" && content.Text is not null)
                {
                    Console.WriteLine(content.Text);
                }
                else
                {
                    Console.WriteLine($"[{content.Type}]");
                }
            }
            if (result.IsError == true)
            {
                Console.Error.WriteLine("Tool call returned isError=true");
            }
            await multipass.DisconnectAsync(connectionId);
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine($"Error: {error.Message}");
            return 1;
        }
    }
}
