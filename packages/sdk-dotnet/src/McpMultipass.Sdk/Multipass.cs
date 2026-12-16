using System.Text.Json.Nodes;

namespace McpMultipass;

public sealed class MultipassOptions
{
    public string AppName { get; set; } = "";
    public string? CallbackUrl { get; set; }
    public TokenVault? Vault { get; set; }
    public TokenVaultOptions? VaultOptions { get; set; }
    public HttpClient? HttpClient { get; set; }
    public IDictionary<string, string?>? Env { get; set; }
    public Func<string, Task>? Authorize { get; set; }
    public ClientInfo? ClientInfo { get; set; }
    public bool AllowLoopback { get; set; } = true;
}

public sealed class ConnectOptions
{
    public string? ConnectionId { get; set; }
    public List<string>? Scopes { get; set; }
    public ClientConfig? Client { get; set; }
    public string? Resource { get; set; }
    public Func<string, Task>? Authorize { get; set; }
}

public sealed class MultipassTools
{
    private readonly Multipass _multipass;

    internal MultipassTools(Multipass multipass)
    {
        _multipass = multipass;
    }

    public Task<List<McpTool>> ListAsync(string connection, CancellationToken cancellationToken = default)
    {
        return _multipass.ListToolsAsync(connection, cancellationToken);
    }

    public Task<McpCallResult> CallAsync(
        string connection,
        string toolName,
        JsonObject? arguments = null,
        CancellationToken cancellationToken = default)
    {
        return _multipass.CallToolAsync(connection, toolName, arguments, cancellationToken);
    }
}

public sealed class Multipass
{
    private sealed class ConnectionAuthContext
    {
        public string Issuer { get; set; } = "";
        public string TokenEndpoint { get; set; } = "";
        public string ClientId { get; set; } = "";
        public string? ClientSecret { get; set; }
        public string? Resource { get; set; }
    }

    private sealed class ConnectionState
    {
        public string Id { get; set; } = "";
        public ConnectionProfile Profile { get; set; } = new();
        public McpClient Client { get; set; } = null!;
        public TokenSet? Tokens { get; set; }
        public ConnectionAuthContext? Auth { get; set; }
    }

    private readonly string _appName;
    private readonly string? _callbackUrl;
    private readonly TokenVault _vault;
    private readonly HttpClient _httpClient;
    private readonly IDictionary<string, string?> _env;
    private readonly Func<string, Task>? _authorize;
    private readonly ClientInfo _clientInfo;
    private readonly bool _allowLoopback;
    private readonly Dictionary<string, ConnectionState> _connections = new();
    private readonly Dictionary<string, string> _aliases = new();

    public MultipassTools Tools { get; }

    public Multipass(MultipassOptions options)
    {
        if (options is null || string.IsNullOrEmpty(options.AppName))
        {
            throw new MultipassException("Multipass requires a non-empty appName");
        }
        _appName = options.AppName;
        _callbackUrl = options.CallbackUrl;
        _vault = options.Vault ?? new TokenVault(options.VaultOptions);
        _httpClient = options.HttpClient ?? HttpClientHelper.CreateDefault();
        _env = options.Env ?? EnvironmentVariables.ToDictionary();
        _authorize = options.Authorize;
        _clientInfo = options.ClientInfo ?? new ClientInfo { Name = options.AppName, Version = "0.1.0" };
        _allowLoopback = options.AllowLoopback;
        Tools = new MultipassTools(this);
    }

    public Task<string> ConnectAsync(
        string target,
        ConnectOptions? options = null,
        CancellationToken cancellationToken = default)
    {
        var profile = ProfileResolver.ResolveProfile(target, _env);
        return ConnectProfileAsync(profile, options, cancellationToken);
    }

    public Task<string> ConnectAsync(
        ConnectionTarget target,
        ConnectOptions? options = null,
        CancellationToken cancellationToken = default)
    {
        var profile = ProfileResolver.ResolveProfile(target, _env);
        return ConnectProfileAsync(profile, options, cancellationToken);
    }

    private async Task<string> ConnectProfileAsync(
        ConnectionProfile profile,
        ConnectOptions? options,
        CancellationToken cancellationToken)
    {
        options ??= new ConnectOptions();
        if (options.Scopes is not null)
        {
            profile.Scopes = new List<string>(options.Scopes);
        }
        if (options.Client is not null)
        {
            profile.Client = options.Client;
        }
        if (options.Resource is not null)
        {
            profile.Resource = options.Resource;
        }
        var id = options.ConnectionId ?? profile.Id;

        if (_connections.TryGetValue(id, out var existing))
        {
            await existing.Client.CloseAsync().ConfigureAwait(false);
            _connections.Remove(id);
            RemoveAliasesFor(id);
        }

        TokenSet? stored = null;
        try
        {
            stored = await _vault.GetTokensAsync(id).ConfigureAwait(false);
        }
        catch (TokenVaultException)
        {
            stored = null;
        }

        AuthRequiredException? authError = null;
        if (stored is not null && !string.IsNullOrEmpty(stored.AccessToken))
        {
            var client = new McpClient(profile.Url, new McpClientOptions
            {
                HttpClient = _httpClient,
                ClientInfo = _clientInfo,
                AccessToken = stored.AccessToken,
            });
            try
            {
                await client.InitializeAsync(cancellationToken).ConfigureAwait(false);
                StoreState(new ConnectionState { Id = id, Profile = profile, Client = client, Tokens = stored });
                return id;
            }
            catch (AuthRequiredException error)
            {
                authError = error;
            }
        }
        else
        {
            var client = new McpClient(profile.Url, new McpClientOptions
            {
                HttpClient = _httpClient,
                ClientInfo = _clientInfo,
            });
            try
            {
                await client.InitializeAsync(cancellationToken).ConfigureAwait(false);
                StoreState(new ConnectionState { Id = id, Profile = profile, Client = client });
                return id;
            }
            catch (AuthRequiredException error)
            {
                authError = error;
            }
        }

        if (authError is null)
        {
            throw new MultipassException("MCP server requested authorization but no 401 challenge was observed");
        }

        var authorizeHook = options.Authorize ?? _authorize ?? (url =>
        {
            Console.WriteLine($"Open this URL to authorize {_appName}: {url}");
            return Task.CompletedTask;
        });

        var authorized = await AuthorizeConnectionAsync(profile, id, authError, authorizeHook, cancellationToken)
            .ConfigureAwait(false);
        StoreState(authorized);
        return id;
    }

    private async Task<ConnectionState> AuthorizeConnectionAsync(
        ConnectionProfile profile,
        string id,
        AuthRequiredException authError,
        Func<string, Task> authorizeHook,
        CancellationToken cancellationToken)
    {
        var resourceMetadata = await Discovery.DiscoverProtectedResourceMetadataAsync(
            profile.Url,
            _httpClient,
            authError.WwwAuthenticate,
            _allowLoopback,
            cancellationToken).ConfigureAwait(false);
        if (resourceMetadata.AuthorizationServers.Count == 0)
        {
            throw new MultipassException("Protected-resource metadata does not advertise an authorization server");
        }
        var issuer = resourceMetadata.AuthorizationServers[0];
        var serverMetadata = await Discovery.DiscoverAuthorizationServerMetadataAsync(
            issuer,
            _httpClient,
            _allowLoopback,
            cancellationToken).ConfigureAwait(false);

        var callbackPort = ResolveCallbackPort();
        await using var callbackServer = await LoopbackCallbackServer.StartAsync(
            "127.0.0.1",
            callbackPort,
            "/callback",
            cancellationToken).ConfigureAwait(false);
        try
        {
            var scopes = profile.Scopes ?? resourceMetadata.ScopesSupported;
            var scopeString = scopes is { Count: > 0 } ? string.Join(" ", scopes) : null;
            var resource = profile.Resource ?? resourceMetadata.Resource ?? profile.Url;

            var registrationMethod = Discovery.DetectRegistrationMethod(serverMetadata, profile.Client);
            ClientConfig clientConfig;
            if (registrationMethod == "dynamic")
            {
                if (string.IsNullOrEmpty(serverMetadata.RegistrationEndpoint))
                {
                    throw new MultipassException("Authorization server metadata is missing registration_endpoint");
                }
                try
                {
                    var registration = await OAuth.RegisterDynamicClientAsync(new DynamicClientRegistrationParams
                    {
                        RegistrationEndpoint = serverMetadata.RegistrationEndpoint,
                        RedirectUris = new List<string> { callbackServer.RedirectUri },
                        ClientName = _appName,
                        Scope = scopeString,
                        Resource = resource,
                    }, _httpClient, cancellationToken).ConfigureAwait(false);
                    clientConfig = new ClientConfig { ClientId = registration.ClientId };
                    if (registration.ClientSecret is not null)
                    {
                        clientConfig.ClientSecret = registration.ClientSecret;
                    }
                }
                catch (OAuthException) when (profile.Client is not null)
                {
                    clientConfig = profile.Client;
                }
            }
            else if (registrationMethod == "pre-registered" && profile.Client is not null)
            {
                clientConfig = profile.Client;
            }
            else if (profile.Id == ProfileResolver.GitHubProfileId)
            {
                throw new MultipassException(
                    "Pre-registered OAuth client required for github. Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET.");
            }
            else
            {
                throw new MultipassException(
                    $"No supported OAuth client registration method for {profile.Url}: dynamic registration is unavailable and no pre-registered client was supplied");
            }

            var pkce = OAuth.GeneratePkce();
            var state = OAuth.GenerateState();
            var authorizationUrl = OAuth.BuildAuthorizationUrl(new AuthorizationUrlParams
            {
                AuthorizationEndpoint = serverMetadata.AuthorizationEndpoint,
                ClientId = clientConfig.ClientId,
                RedirectUri = callbackServer.RedirectUri,
                Scope = scopeString,
                State = state,
                CodeChallenge = pkce.Challenge,
                Resource = resource,
            });

            var callbackTask = callbackServer.WaitForCallbackAsync(TimeSpan.FromSeconds(120), cancellationToken);
            _ = callbackTask.ContinueWith(t => _ = t.Exception, TaskContinuationOptions.OnlyOnFaulted);
            await authorizeHook(authorizationUrl).ConfigureAwait(false);
            var callbackParams = await callbackTask.ConfigureAwait(false);
            var validated = OAuth.ValidateAuthorizationResponse(
                callbackParams,
                state,
                serverMetadata.Issuer,
                requireIssuer: false);
            var tokens = await OAuth.ExchangeAuthorizationCodeAsync(new ExchangeCodeParams
            {
                TokenEndpoint = serverMetadata.TokenEndpoint,
                ClientId = clientConfig.ClientId,
                ClientSecret = clientConfig.ClientSecret,
                Code = validated.Code,
                RedirectUri = callbackServer.RedirectUri,
                CodeVerifier = pkce.Verifier,
                Resource = resource,
            }, _httpClient, cancellationToken).ConfigureAwait(false);
            var stored = WithExpiry(tokens);
            await _vault.SetTokensAsync(id, stored).ConfigureAwait(false);

            var client = new McpClient(profile.Url, new McpClientOptions
            {
                HttpClient = _httpClient,
                ClientInfo = _clientInfo,
                AccessToken = stored.AccessToken,
            });
            await client.InitializeAsync(cancellationToken).ConfigureAwait(false);
            var auth = new ConnectionAuthContext
            {
                Issuer = serverMetadata.Issuer,
                TokenEndpoint = serverMetadata.TokenEndpoint,
                ClientId = clientConfig.ClientId,
                ClientSecret = clientConfig.ClientSecret,
                Resource = resource,
            };
            return new ConnectionState
            {
                Id = id,
                Profile = profile,
                Client = client,
                Tokens = stored,
                Auth = auth,
            };
        }
        finally
        {
            await callbackServer.DisposeAsync().ConfigureAwait(false);
        }
    }

    private int ResolveCallbackPort()
    {
        if (_callbackUrl is null)
        {
            return 0;
        }
        if (!Uri.TryCreate(_callbackUrl, UriKind.Absolute, out var url))
        {
            throw new MultipassException("callbackUrl is not a valid URL");
        }
        if (url.Scheme != Uri.UriSchemeHttp ||
            url.Host != "127.0.0.1" ||
            url.AbsolutePath != "/callback")
        {
            throw new MultipassException("callbackUrl must be a loopback URL of the form http://127.0.0.1:<port>/callback");
        }
        return url.Port > 0 ? url.Port : 0;
    }

    private static TokenSet WithExpiry(TokenSet tokens)
    {
        if (tokens.ExpiresIn.HasValue && !tokens.ExpiresAt.HasValue)
        {
            tokens.ExpiresAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + tokens.ExpiresIn.Value * 1000;
        }
        return tokens;
    }

    private void StoreState(ConnectionState state)
    {
        _connections[state.Id] = state;
        _aliases[state.Id] = state.Id;
        if (state.Profile.Id != state.Id)
        {
            _aliases[state.Profile.Id] = state.Id;
        }
    }

    private void RemoveAliasesFor(string id)
    {
        foreach (var alias in _aliases.Where(pair => pair.Value == id).Select(pair => pair.Key).ToList())
        {
            _aliases.Remove(alias);
        }
    }

    private ConnectionState ResolveState(string connection)
    {
        var id = _aliases.TryGetValue(connection, out var alias) ? alias : connection;
        if (!_connections.TryGetValue(id, out var state))
        {
            throw new MultipassException($"Connection is not connected: {connection}");
        }
        return state;
    }

    private async Task<TokenSet> RefreshStateAsync(ConnectionState state)
    {
        if (state.Auth is null)
        {
            throw new MultipassException(
                $"Connection {state.Id} does not have a refreshable OAuth authorization context");
        }
        var auth = state.Auth;
        var updated = await _vault.RefreshAsync(state.Id, async current =>
        {
            if (string.IsNullOrEmpty(current.RefreshToken))
            {
                throw new MultipassException($"No refresh token is stored for connection {state.Id}");
            }
            var next = await OAuth.RefreshAccessTokenAsync(new RefreshTokenParams
            {
                TokenEndpoint = auth.TokenEndpoint,
                ClientId = auth.ClientId,
                ClientSecret = auth.ClientSecret,
                RefreshToken = current.RefreshToken,
                Resource = auth.Resource,
            }, _httpClient).ConfigureAwait(false);
            return WithExpiry(next);
        }).ConfigureAwait(false);
        state.Tokens = updated;
        state.Client.SetAccessToken(updated.AccessToken);
        return updated;
    }

    public async Task RefreshAsync(string connection, CancellationToken cancellationToken = default)
    {
        var state = ResolveState(connection);
        await RefreshStateAsync(state).ConfigureAwait(false);
    }

    private async Task EnsureFreshTokenAsync(ConnectionState state)
    {
        var tokens = state.Tokens;
        if (tokens is null || state.Auth is null)
        {
            return;
        }
        if (tokens.ExpiresAt.HasValue &&
            tokens.ExpiresAt.Value - DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() <= 60000 &&
            !string.IsNullOrEmpty(tokens.RefreshToken))
        {
            try
            {
                await RefreshStateAsync(state).ConfigureAwait(false);
            }
            catch
            {
                // Let the request surface an auth-required error; caller may re-authorize.
            }
        }
    }

    private async Task<T> WithAuthRetryAsync<T>(ConnectionState state, Func<Task<T>> operation)
    {
        await EnsureFreshTokenAsync(state).ConfigureAwait(false);
        try
        {
            return await operation().ConfigureAwait(false);
        }
        catch (AuthRequiredException) when (state.Auth is not null && !string.IsNullOrEmpty(state.Tokens?.RefreshToken))
        {
            await RefreshStateAsync(state).ConfigureAwait(false);
            try
            {
                return await operation().ConfigureAwait(false);
            }
            catch (AuthRequiredException)
            {
                await _vault.DeleteTokensAsync(state.Id).ConfigureAwait(false);
                throw;
            }
        }
    }

    internal async Task<List<McpTool>> ListToolsAsync(string connection, CancellationToken cancellationToken = default)
    {
        var state = ResolveState(connection);
        return await WithAuthRetryAsync(state, () => state.Client.ListToolsAsync(cancellationToken)).ConfigureAwait(false);
    }

    internal async Task<McpCallResult> CallToolAsync(
        string connection,
        string toolName,
        JsonObject? arguments = null,
        CancellationToken cancellationToken = default)
    {
        var state = ResolveState(connection);
        return await WithAuthRetryAsync(
            state,
            () => state.Client.CallToolAsync(toolName, arguments ?? new JsonObject(), cancellationToken)).ConfigureAwait(false);
    }

    public async Task DisconnectAsync(string connection)
    {
        var id = _aliases.TryGetValue(connection, out var alias) ? alias : connection;
        if (!_connections.TryGetValue(id, out var state))
        {
            return;
        }
        await state.Client.CloseAsync().ConfigureAwait(false);
        _connections.Remove(id);
        RemoveAliasesFor(id);
    }
}
