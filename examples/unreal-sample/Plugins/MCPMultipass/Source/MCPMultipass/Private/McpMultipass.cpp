// Copyright contributors to the MCP Multipass project (Apache 2.0).

#include "McpMultipass.h"
#include "McpDiscovery.h"
#include "McpLoopbackCallbackServer.h"
#include "McpMultipassModule.h"
#include "McpOAuth.h"
#include "HAL/PlatformProcess.h"

namespace
{

FMcpError MakeGameThreadError()
{
	return FMcpError::Make(
		EMcpErrorKind::InvalidArgument,
		TEXT("game_thread_blocked"),
		TEXT("FMcpMultipass blocking operations must be called from a background thread, not the game thread"));
}

} // namespace

FMcpMultipass::FMcpMultipass(const FMcpMultipassOptions& InOptions)
	: Options(InOptions)
{
	if (Options.Vault.IsValid())
	{
		Vault = Options.Vault;
	}
	else
	{
		Vault = MakeShared<FMcpTokenVault>();
		if (!Options.VaultFilePath.IsEmpty())
		{
			Vault->SetVaultFilePath(Options.VaultFilePath);
		}
		if (!Options.VaultKeyFilePath.IsEmpty())
		{
			Vault->SetKeyFilePath(Options.VaultKeyFilePath);
		}
		if (!Options.VaultKey.IsEmpty())
		{
			Vault->SetKeyOverride(Options.VaultKey);
		}
	}
	ClientName = Options.ClientName.IsEmpty() ? Options.AppName : Options.ClientName;
}

bool FMcpMultipass::Connect(const FMcpConnectionProfile& Profile, FString& OutConnectionId, FMcpError& OutError, const FString& ConnectionIdOverride)
{
	OutConnectionId.Reset();
	if (IsInGameThread())
	{
		OutError = MakeGameThreadError();
		return false;
	}
	if (Options.AppName.IsEmpty())
	{
		OutError = FMcpError::Make(EMcpErrorKind::InvalidArgument, TEXT("invalid_app_name"), TEXT("Multipass requires a non-empty appName"));
		return false;
	}
	if (Profile.Url.IsEmpty())
	{
		OutError = FMcpError::Make(EMcpErrorKind::InvalidArgument, TEXT("invalid_profile"), TEXT("Connection profile requires a URL"));
		return false;
	}
	if (!McpValidateEndpointUrl(Profile.Url, Options.bAllowLoopback, OutError))
	{
		return false;
	}

	const FString Id = ConnectionIdOverride.IsEmpty() ? Profile.Id : ConnectionIdOverride;
	if (Id.IsEmpty())
	{
		OutError = FMcpError::Make(EMcpErrorKind::InvalidArgument, TEXT("invalid_connection_id"), TEXT("Connection id must not be empty"));
		return false;
	}

	// Replace any existing connection with the same id (per-connection isolation).
	Disconnect(Id);

	TOptional<FMcpTokenSet> Stored;
	{
		FMcpError VaultError;
		if (!Vault->GetTokens(Id, Stored, VaultError))
		{
			Stored.Reset();
		}
	}

	bool bAuthRequired = false;
	FMcpError AuthError;
	FString WwwAuthenticate;

	TSharedPtr<FMcpJsonRpcClient> Client;
	if (Stored.IsSet() && !Stored->AccessToken.IsEmpty())
	{
		Client = MakeShared<FMcpJsonRpcClient>(Profile.Url, Stored->AccessToken);
	}
	else
	{
		Client = MakeShared<FMcpJsonRpcClient>(Profile.Url);
	}
	Client->SetProtocolVersion(Options.ProtocolVersion);

	{
		FMcpInitializeResult InitResult;
		FMcpError InitError;
		if (Client->Initialize(ClientName, Options.ClientVersion, InitResult, InitError))
		{
			FConnectionState State;
			State.Id = Id;
			State.Profile = Profile;
			State.Client = Client;
			if (Stored.IsSet() && !Stored->AccessToken.IsEmpty())
			{
				State.Tokens = Stored;
			}
			StoreState(State);
			OutConnectionId = Id;
			return true;
		}
		if (InitError.Kind != EMcpErrorKind::AuthRequired)
		{
			OutError = InitError;
			return false;
		}
		AuthError = InitError;
		WwwAuthenticate = Client->GetLastWwwAuthenticate();
		bAuthRequired = true;
	}

	if (!bAuthRequired)
	{
		OutError = FMcpError::Make(
			EMcpErrorKind::AuthRequired,
			TEXT("auth_required"),
			TEXT("MCP server requested authorization but no 401 challenge was observed"));
		return false;
	}

	FConnectionState Authorized;
	if (!AuthorizeConnection(Profile, Id, WwwAuthenticate, Authorized, OutError))
	{
		return false;
	}
	StoreState(Authorized);
	OutConnectionId = Id;
	return true;
}

bool FMcpMultipass::AuthorizeConnection(const FMcpConnectionProfile& Profile, const FString& Id, const FString& WwwAuthenticate, FConnectionState& OutState, FMcpError& OutError)
{
	if (Profile.Client.IsSet() && Profile.Client->IsValid() && Profile.Client->bUseDeviceFlow)
	{
		return AuthorizeConnectionWithDeviceFlow(Profile, Id, OutState, OutError);
	}

	FMcpProtectedResourceMetadata ResourceMetadata;
	if (!McpDiscoverProtectedResourceMetadata(Profile.Url, WwwAuthenticate, Options.bAllowLoopback, ResourceMetadata, OutError))
	{
		return false;
	}
	if (ResourceMetadata.AuthorizationServers.Num() == 0)
	{
		OutError = FMcpError::Make(
			EMcpErrorKind::Discovery,
			TEXT("missing_authorization_server"),
			TEXT("Protected-resource metadata does not advertise an authorization server"));
		return false;
	}
	const FString Issuer = ResourceMetadata.AuthorizationServers[0];

	FMcpAuthorizationServerMetadata ServerMetadata;
	if (!McpDiscoverAuthorizationServerMetadata(Issuer, Options.bAllowLoopback, ServerMetadata, OutError))
	{
		return false;
	}

	uint16 CallbackPort = 0;
	if (!ResolveCallbackPort(CallbackPort, OutError))
	{
		return false;
	}

	FMcpError StartError;
	TSharedPtr<FMcpLoopbackCallbackServer> CallbackServer = FMcpLoopbackCallbackServer::Start(TEXT("127.0.0.1"), CallbackPort, TEXT("/callback"), StartError);
	if (!CallbackServer.IsValid())
	{
		OutError = StartError;
		return false;
	}

	// Always stop the listener before returning, on success or failure.
	struct FCallbackGuard
	{
		TSharedPtr<FMcpLoopbackCallbackServer> Server;
		~FCallbackGuard()
		{
			if (Server.IsValid())
			{
				Server->Stop();
			}
		}
	} Guard{ CallbackServer };

	const TArray<FString>& Scopes = Profile.Scopes.Num() > 0 ? Profile.Scopes : ResourceMetadata.ScopesSupported;
	const FString ScopeString = Scopes.Num() > 0 ? FString::Join(Scopes, TEXT(" ")) : FString();
	const FString Resource = !Profile.Resource.IsEmpty()
		? Profile.Resource
		: (!ResourceMetadata.Resource.IsEmpty() ? ResourceMetadata.Resource : Profile.Url);

	// Registration method selection (mirrors detectRegistrationMethod): dynamic first, then pre-registered.
	FMcpClientConfig ClientConfig;
	const bool bHasPreRegistered = Profile.Client.IsSet() && Profile.Client->IsValid();
	if (!ServerMetadata.RegistrationEndpoint.IsEmpty())
	{
		FMcpDynamicClientRegistration Registration;
		Registration.ClientName = Options.AppName;
		Registration.RedirectUris.Add(CallbackServer->GetRedirectUri());
		if (Scopes.Num() > 0)
		{
			Registration.Scopes = Scopes;
		}
		Registration.Resource = Resource;

		FMcpError RegistrationError;
		if (!McpRegisterDynamicClient(ServerMetadata.RegistrationEndpoint, Registration, ClientConfig, RegistrationError))
		{
			if (bHasPreRegistered)
			{
				ClientConfig = Profile.Client.GetValue();
			}
			else
			{
				OutError = RegistrationError;
				return false;
			}
		}
	}
	else if (bHasPreRegistered)
	{
		ClientConfig = Profile.Client.GetValue();
	}
	else if (Profile.Id == TEXT("github"))
	{
		OutError = FMcpError::Make(
			EMcpErrorKind::NoRegistrationMethod,
			TEXT("no_registration_method"),
			TEXT("Pre-registered OAuth client required for github. Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET."));
		return false;
	}
	else
	{
		OutError = FMcpError::Make(
			EMcpErrorKind::NoRegistrationMethod,
			TEXT("no_registration_method"),
			FString::Printf(
				TEXT("No supported OAuth client registration method for %s: dynamic registration is unavailable and no pre-registered client was supplied"),
				*Profile.Url));
		return false;
	}

	FMcpPkcePair Pkce;
	if (!McpGeneratePkcePair(Pkce, OutError))
	{
		return false;
	}
	FString StateValue;
	if (!McpGenerateState(StateValue, OutError))
	{
		return false;
	}

	FMcpAuthorizationRequest AuthRequest;
	AuthRequest.AuthorizationEndpoint = ServerMetadata.AuthorizationEndpoint;
	AuthRequest.ClientId = ClientConfig.ClientId;
	AuthRequest.RedirectUri = CallbackServer->GetRedirectUri();
	AuthRequest.State = StateValue;
	AuthRequest.CodeChallenge = Pkce.Challenge;
	AuthRequest.Scope = ScopeString;
	AuthRequest.Resource = Resource;
	FString AuthorizationUrl;
	if (!McpBuildAuthorizationUrl(AuthRequest, AuthorizationUrl, OutError))
	{
		return false;
	}

	if (Options.OnAuthorizationUrl)
	{
		Options.OnAuthorizationUrl(AuthorizationUrl);
	}
	else
	{
		UE_LOG(LogMcpMultipass, Display, TEXT("Open this URL to authorize %s: %s"), *Options.AppName, *AuthorizationUrl);
	}
	if (Options.bAutoOpenBrowser)
	{
		FString LaunchError;
		FPlatformProcess::LaunchURL(*AuthorizationUrl, nullptr, &LaunchError);
	}

	TMap<FString, FString> CallbackParams;
	if (!CallbackServer->WaitForCallback(Options.CallbackTimeoutSeconds, CallbackParams, OutError))
	{
		return false;
	}

	FString Code;
	FString ResponseIssuer;
	if (!McpValidateAuthorizationResponse(CallbackParams, StateValue, ServerMetadata.Issuer, false, Code, ResponseIssuer, OutError))
	{
		return false;
	}

	FMcpTokenRequest TokenRequest;
	TokenRequest.TokenEndpoint = ServerMetadata.TokenEndpoint;
	TokenRequest.ClientId = ClientConfig.ClientId;
	TokenRequest.ClientSecret = ClientConfig.ClientSecret;
	TokenRequest.Code = Code;
	TokenRequest.RedirectUri = CallbackServer->GetRedirectUri();
	TokenRequest.CodeVerifier = Pkce.Verifier;
	TokenRequest.Resource = Resource;
	FMcpTokenSet Tokens;
	if (!McpExchangeAuthorizationCode(TokenRequest, Tokens, OutError))
	{
		return false;
	}
	if (Tokens.ExpiresIn > 0.0 && Tokens.ExpiresAt <= 0.0)
	{
		Tokens.ExpiresAt = McpNowMs() + Tokens.ExpiresIn * 1000.0;
	}

	if (!Vault->SetTokens(Id, Tokens, OutError))
	{
		return false;
	}

	TSharedPtr<FMcpJsonRpcClient> Client = MakeShared<FMcpJsonRpcClient>(Profile.Url, Tokens.AccessToken);
	Client->SetProtocolVersion(Options.ProtocolVersion);
	FMcpInitializeResult InitResult;
	if (!Client->Initialize(ClientName, Options.ClientVersion, InitResult, OutError))
	{
		return false;
	}

	FConnectionAuthContext Auth;
	Auth.Issuer = ServerMetadata.Issuer;
	Auth.TokenEndpoint = ServerMetadata.TokenEndpoint;
	Auth.ClientId = ClientConfig.ClientId;
	Auth.ClientSecret = ClientConfig.ClientSecret;
	Auth.Resource = Resource;

	OutState = FConnectionState();
	OutState.Id = Id;
	OutState.Profile = Profile;
	OutState.Client = Client;
	OutState.Tokens = Tokens;
	OutState.Auth = Auth;
	return true;
}

bool FMcpMultipass::AuthorizeConnectionWithDeviceFlow(const FMcpConnectionProfile& Profile, const FString& Id, FConnectionState& OutState, FMcpError& OutError)
{
	if (!Profile.Client.IsSet() || !Profile.Client->IsValid())
	{
		OutError = FMcpError::Make(
			EMcpErrorKind::NoRegistrationMethod,
			TEXT("no_registration_method"),
			TEXT("Device authorization flow requires a pre-registered public client_id"));
		return false;
	}
	const FMcpClientConfig ClientConfig = Profile.Client.GetValue();

	const FString DeviceEndpoint = Options.DeviceAuthorizationEndpoint.IsEmpty()
		? FString(TEXT("https://github.com/login/device/code"))
		: Options.DeviceAuthorizationEndpoint;
	const FString TokenEndpoint = Options.DeviceTokenEndpoint.IsEmpty()
		? FString(TEXT("https://github.com/login/oauth/access_token"))
		: Options.DeviceTokenEndpoint;
	if (!McpValidateEndpointUrl(DeviceEndpoint, Options.bAllowLoopback, OutError))
	{
		return false;
	}
	if (!McpValidateEndpointUrl(TokenEndpoint, Options.bAllowLoopback, OutError))
	{
		return false;
	}

	const FString ScopeString = Profile.Scopes.Num() > 0 ? FString::Join(Profile.Scopes, TEXT(" ")) : FString();
	FMcpDeviceAuthorizationRequest DeviceRequest;
	DeviceRequest.ClientId = ClientConfig.ClientId;
	DeviceRequest.Scope = ScopeString;

	FMcpDeviceAuthorization DeviceAuthorization;
	if (!McpRequestDeviceAuthorization(DeviceEndpoint, DeviceRequest, DeviceAuthorization, OutError))
	{
		return false;
	}

	if (Options.OnDeviceAuthorization)
	{
		Options.OnDeviceAuthorization(DeviceAuthorization);
	}
	else
	{
		UE_LOG(
			LogMcpMultipass,
			Display,
			TEXT("To authorize %s, open %s and enter code %s"),
			*Options.AppName,
			*DeviceAuthorization.VerificationUri,
			*DeviceAuthorization.UserCode);
	}
	if (Options.bAutoOpenBrowser)
	{
		const FString OpenUrl = DeviceAuthorization.VerificationUriComplete.IsEmpty()
			? DeviceAuthorization.VerificationUri
			: DeviceAuthorization.VerificationUriComplete;
		FString LaunchError;
		FPlatformProcess::LaunchURL(*OpenUrl, nullptr, &LaunchError);
	}

	FMcpDeviceTokenRequest TokenRequest;
	TokenRequest.TokenEndpoint = TokenEndpoint;
	TokenRequest.ClientId = ClientConfig.ClientId;
	TokenRequest.DeviceCode = DeviceAuthorization.DeviceCode;

	FMcpTokenSet Tokens;
	if (!McpPollDeviceToken(
			TokenRequest,
			DeviceAuthorization.Interval,
			DeviceAuthorization.ExpiresIn,
			[](EMcpDevicePollStatus Status, double NextIntervalSeconds)
			{
				if (Status == EMcpDevicePollStatus::SlowDown)
				{
					UE_LOG(LogMcpMultipass, Display, TEXT("Device authorization slow_down; polling every %.0fs"), NextIntervalSeconds);
				}
				else if (Status == EMcpDevicePollStatus::AuthorizationPending)
				{
					UE_LOG(LogMcpMultipass, Display, TEXT("Device authorization pending; polling again in %.0fs"), NextIntervalSeconds);
				}
			},
			Tokens,
			OutError))
	{
		return false;
	}
	if (Tokens.ExpiresIn > 0.0 && Tokens.ExpiresAt <= 0.0)
	{
		Tokens.ExpiresAt = McpNowMs() + Tokens.ExpiresIn * 1000.0;
	}

	if (!Vault->SetTokens(Id, Tokens, OutError))
	{
		return false;
	}

	TSharedPtr<FMcpJsonRpcClient> Client = MakeShared<FMcpJsonRpcClient>(Profile.Url, Tokens.AccessToken);
	Client->SetProtocolVersion(Options.ProtocolVersion);
	FMcpInitializeResult InitResult;
	if (!Client->Initialize(ClientName, Options.ClientVersion, InitResult, OutError))
	{
		return false;
	}

	FConnectionAuthContext Auth;
	Auth.TokenEndpoint = TokenEndpoint;
	Auth.ClientId = ClientConfig.ClientId;
	Auth.Resource = Profile.Resource;

	OutState = FConnectionState();
	OutState.Id = Id;
	OutState.Profile = Profile;
	OutState.Client = Client;
	OutState.Tokens = Tokens;
	OutState.Auth = Auth;
	return true;
}

bool FMcpMultipass::ResolveCallbackPort(uint16& OutPort, FMcpError& OutError) const
{
	OutPort = 0;
	if (Options.CallbackUrl.IsEmpty())
	{
		return true;
	}
	FMcpParsedUrl Parsed;
	if (!McpParseUrl(Options.CallbackUrl, Parsed))
	{
		OutError = FMcpError::Make(EMcpErrorKind::InvalidArgument, TEXT("invalid_callback_url"), TEXT("callbackUrl is not a valid URL"));
		return false;
	}
	if (Parsed.Scheme != TEXT("http") || Parsed.Host != TEXT("127.0.0.1") || Parsed.Path != TEXT("/callback"))
	{
		OutError = FMcpError::Make(
			EMcpErrorKind::InvalidArgument,
			TEXT("invalid_callback_url"),
			TEXT("callbackUrl must be a loopback URL of the form http://127.0.0.1:<port>/callback"));
		return false;
	}
	if (!Parsed.Port.IsEmpty())
	{
		const int32 PortNumber = FCString::Atoi(*Parsed.Port);
		if (PortNumber < 1 || PortNumber > 65535)
		{
			OutError = FMcpError::Make(EMcpErrorKind::InvalidArgument, TEXT("invalid_callback_url"), TEXT("callbackUrl port is out of range"));
			return false;
		}
		OutPort = static_cast<uint16>(PortNumber);
	}
	return true;
}

void FMcpMultipass::StoreState(const FConnectionState& State)
{
	Connections.Add(State.Id, State);
	Aliases.Add(State.Id, State.Id);
	if (State.Profile.Id != State.Id)
	{
		Aliases.Add(State.Profile.Id, State.Id);
	}
}

FMcpMultipass::FConnectionState* FMcpMultipass::ResolveState(const FString& Connection)
{
	const FString* Alias = Aliases.Find(Connection);
	const FString Id = Alias != nullptr ? *Alias : Connection;
	return Connections.Find(Id);
}

const FMcpMultipass::FConnectionState* FMcpMultipass::ResolveState(const FString& Connection) const
{
	const FString* Alias = Aliases.Find(Connection);
	const FString Id = Alias != nullptr ? *Alias : Connection;
	return Connections.Find(Id);
}

bool FMcpMultipass::IsConnected(const FString& Connection) const
{
	return ResolveState(Connection) != nullptr;
}

void FMcpMultipass::Disconnect(const FString& Connection)
{
	const FString* Alias = Aliases.Find(Connection);
	const FString Id = Alias != nullptr ? *Alias : Connection;
	FConnectionState* State = Connections.Find(Id);
	if (State == nullptr)
	{
		return;
	}
	if (State->Client.IsValid())
	{
		State->Client->Close();
	}
	Connections.Remove(Id);
	TArray<FString> AliasKeys;
	for (const TPair<FString, FString>& Pair : Aliases)
	{
		if (Pair.Value == Id)
		{
			AliasKeys.Add(Pair.Key);
		}
	}
	for (const FString& AliasKey : AliasKeys)
	{
		Aliases.Remove(AliasKey);
	}
}

void FMcpMultipass::DisconnectAll()
{
	TArray<FString> Ids;
	Connections.GetKeys(Ids);
	for (const FString& Id : Ids)
	{
		Disconnect(Id);
	}
}

bool FMcpMultipass::RefreshState(FConnectionState& State, FMcpError& OutError)
{
	if (!State.Auth.IsSet())
	{
		OutError = FMcpError::Make(
			EMcpErrorKind::InvalidArgument,
			TEXT("no_auth_context"),
			FString::Printf(TEXT("Connection %s does not have a refreshable OAuth authorization context"), *State.Id));
		return false;
	}

	TOptional<FMcpTokenSet> CurrentOpt;
	if (!Vault->GetTokens(State.Id, CurrentOpt, OutError))
	{
		return false;
	}
	if (!CurrentOpt.IsSet())
	{
		OutError = FMcpError::Make(EMcpErrorKind::InvalidArgument, TEXT("no_stored_tokens"), FString::Printf(TEXT("No stored tokens for connection %s"), *State.Id));
		return false;
	}
	const FMcpTokenSet Current = CurrentOpt.GetValue();
	if (!Current.HasRefreshToken())
	{
		OutError = FMcpError::Make(EMcpErrorKind::InvalidArgument, TEXT("no_refresh_token"), FString::Printf(TEXT("No refresh token is stored for connection %s"), *State.Id));
		return false;
	}

	const FConnectionAuthContext& Auth = State.Auth.GetValue();
	FMcpTokenRequest Request;
	Request.TokenEndpoint = Auth.TokenEndpoint;
	Request.ClientId = Auth.ClientId;
	Request.ClientSecret = Auth.ClientSecret;
	Request.RefreshToken = Current.RefreshToken;
	Request.Resource = Auth.Resource;

	FMcpTokenSet Next;
	if (!McpRefreshAccessToken(Request, Next, OutError))
	{
		return false;
	}
	if (Next.ExpiresIn > 0.0 && Next.ExpiresAt <= 0.0)
	{
		Next.ExpiresAt = McpNowMs() + Next.ExpiresIn * 1000.0;
	}

	// Merge current + next; keep the stored refresh token when the server does not rotate it.
	FMcpTokenSet Merged = Current;
	Merged.AccessToken = Next.AccessToken;
	if (!Next.TokenType.IsEmpty())
	{
		Merged.TokenType = Next.TokenType;
	}
	if (Next.ExpiresIn > 0.0)
	{
		Merged.ExpiresIn = Next.ExpiresIn;
	}
	if (Next.ExpiresAt > 0.0)
	{
		Merged.ExpiresAt = Next.ExpiresAt;
	}
	if (!Next.RefreshToken.IsEmpty())
	{
		Merged.RefreshToken = Next.RefreshToken;
	}
	if (!Next.Scope.IsEmpty())
	{
		Merged.Scope = Next.Scope;
	}

	if (!Vault->SetTokens(State.Id, Merged, OutError))
	{
		return false;
	}
	State.Tokens = Merged;
	if (State.Client.IsValid())
	{
		State.Client->SetAccessToken(Merged.AccessToken);
	}
	return true;
}

bool FMcpMultipass::Refresh(const FString& Connection, FMcpError& OutError)
{
	if (IsInGameThread())
	{
		OutError = MakeGameThreadError();
		return false;
	}
	FConnectionState* State = ResolveState(Connection);
	if (State == nullptr)
	{
		OutError = FMcpError::Make(EMcpErrorKind::InvalidArgument, TEXT("not_connected"), FString::Printf(TEXT("Connection is not connected: %s"), *Connection));
		return false;
	}
	return RefreshState(*State, OutError);
}

void FMcpMultipass::EnsureFreshToken(FConnectionState& State)
{
	if (!State.Tokens.IsSet() || !State.Auth.IsSet())
	{
		return;
	}
	const FMcpTokenSet& Tokens = State.Tokens.GetValue();
	if (Tokens.ExpiresAt > 0.0 && Tokens.ExpiresAt - McpNowMs() <= 60000.0 && Tokens.HasRefreshToken())
	{
		FMcpError Ignored;
		RefreshState(State, Ignored);
	}
}

bool FMcpMultipass::WithAuthRetry(FConnectionState& State, TFunctionRef<bool(FMcpError&)> Operation, FMcpError& OutError)
{
	EnsureFreshToken(State);

	FMcpError AttemptError;
	if (Operation(AttemptError))
	{
		return true;
	}

	const bool bDeviceFlowProfile = State.Profile.Client.IsSet()
		&& State.Profile.Client->IsValid()
		&& State.Profile.Client->bUseDeviceFlow;

	if (AttemptError.Kind == EMcpErrorKind::AuthRequired && State.Auth.IsSet() && State.Tokens.IsSet() && State.Tokens->HasRefreshToken())
	{
		FMcpError RefreshError;
		if (RefreshState(State, RefreshError))
		{
			FMcpError RetryError;
			if (Operation(RetryError))
			{
				return true;
			}
			if (RetryError.Kind != EMcpErrorKind::AuthRequired)
			{
				OutError = RetryError;
				return false;
			}
			if (!bDeviceFlowProfile)
			{
				FMcpError DeleteError;
				Vault->DeleteTokens(State.Id, DeleteError);
				OutError = RetryError;
				return false;
			}
		}
		else if (!bDeviceFlowProfile)
		{
			OutError = RefreshError;
			return false;
		}
	}

	// Device flow tokens are long-lived and often have no refresh token: a 401/expired
	// token re-runs the device authorization flow.
	if (AttemptError.Kind == EMcpErrorKind::AuthRequired && bDeviceFlowProfile)
	{
		FMcpError DeleteError;
		Vault->DeleteTokens(State.Id, DeleteError);
		FConnectionState NewState;
		FMcpError FlowError;
		if (!AuthorizeConnection(State.Profile, State.Id, FString(), NewState, FlowError))
		{
			OutError = FlowError;
			return false;
		}
		State = NewState;
		FMcpError RetryError;
		if (Operation(RetryError))
		{
			return true;
		}
		OutError = RetryError;
		return false;
	}

	OutError = AttemptError;
	return false;
}

bool FMcpMultipass::ListTools(const FString& Connection, TArray<FMcpTool>& OutTools, FMcpError& OutError)
{
	OutTools.Reset();
	if (IsInGameThread())
	{
		OutError = MakeGameThreadError();
		return false;
	}
	FConnectionState* State = ResolveState(Connection);
	if (State == nullptr)
	{
		OutError = FMcpError::Make(EMcpErrorKind::InvalidArgument, TEXT("not_connected"), FString::Printf(TEXT("Connection is not connected: %s"), *Connection));
		return false;
	}
	return WithAuthRetry(
		*State,
		[State, &OutTools](FMcpError& Error) { return State->Client->ListTools(OutTools, Error); },
		OutError);
}

bool FMcpMultipass::CallTool(const FString& Connection, const FString& ToolName, const TSharedPtr<FJsonObject>& Arguments, FMcpCallResult& OutResult, FMcpError& OutError)
{
	OutResult = FMcpCallResult();
	if (IsInGameThread())
	{
		OutError = MakeGameThreadError();
		return false;
	}
	FConnectionState* State = ResolveState(Connection);
	if (State == nullptr)
	{
		OutError = FMcpError::Make(EMcpErrorKind::InvalidArgument, TEXT("not_connected"), FString::Printf(TEXT("Connection is not connected: %s"), *Connection));
		return false;
	}
	return WithAuthRetry(
		*State,
		[State, &ToolName, &Arguments, &OutResult](FMcpError& Error) { return State->Client->CallTool(ToolName, Arguments, OutResult, Error); },
		OutError);
}
