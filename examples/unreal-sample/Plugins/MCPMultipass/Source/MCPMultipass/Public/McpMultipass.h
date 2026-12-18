// Copyright contributors to the MCP Multipass project (Apache 2.0).

#pragma once

#include "CoreMinimal.h"
#include "McpTypes.h"
#include "McpProfiles.h"
#include "McpTokenVault.h"
#include "McpJsonRpcClient.h"

/** Options for FMcpMultipass. Never embed client secrets in source; read them from env/config. */
struct MCPMULTIPASS_API FMcpMultipassOptions
{
	FString AppName = TEXT("MCP Multipass");
	/** Optional loopback redirect URL, e.g. http://127.0.0.1:0/callback (port 0 = ephemeral). */
	FString CallbackUrl;
	/** Optional pre-built vault; otherwise one is created from the fields below. */
	TSharedPtr<FMcpTokenVault> Vault;
	FString VaultKey;
	FString VaultFilePath;
	FString VaultKeyFilePath;
	/** MCP clientInfo.name; defaults to AppName. */
	FString ClientName;
	FString ClientVersion = TEXT("0.1.0");
	FString ProtocolVersion = TEXT("2025-03-26");
	bool bAllowLoopback = true;
	/** When true, the default authorization hook opens the URL in the system browser. */
	bool bAutoOpenBrowser = false;
	/** Optional hook invoked with the authorization URL (default logs the URL). */
	TFunction<void(const FString& AuthorizationUrl)> OnAuthorizationUrl;
	/** Optional hook invoked with the device flow user code and verification URL (never log DeviceCode). */
	TFunction<void(const FMcpDeviceAuthorization& Authorization)> OnDeviceAuthorization;
	/** Optional override for the device authorization endpoint (default https://github.com/login/device/code). */
	FString DeviceAuthorizationEndpoint;
	/** Optional override for the device token endpoint (default https://github.com/login/oauth/access_token). */
	FString DeviceTokenEndpoint;
	double CallbackTimeoutSeconds = 120.0;
};

/**
 * Unreal Engine mirror of the TypeScript Multipass facade: connect (anonymous or stored
 * tokens, falling back to OAuth 2.1 authorization code + PKCE S256 with loopback callback
 * and encrypted token storage), list tools, call tools with refresh-on-expiry/401 retry,
 * per-connection state and token isolation.
 *
 * Blocking API: call from a background thread (e.g. Async(EAsyncExecution::Thread, ...))
 * while the engine tick loop is running. Do not call from the game thread.
 */
class MCPMULTIPASS_API FMcpMultipass
{
public:
	explicit FMcpMultipass(const FMcpMultipassOptions& InOptions);

	bool Connect(const FMcpConnectionProfile& Profile, FString& OutConnectionId, FMcpError& OutError, const FString& ConnectionIdOverride = FString());
	bool ListTools(const FString& Connection, TArray<FMcpTool>& OutTools, FMcpError& OutError);
	bool CallTool(const FString& Connection, const FString& ToolName, const TSharedPtr<FJsonObject>& Arguments, FMcpCallResult& OutResult, FMcpError& OutError);
	bool Refresh(const FString& Connection, FMcpError& OutError);
	void Disconnect(const FString& Connection);
	bool IsConnected(const FString& Connection) const;
	void DisconnectAll();

	FMcpTokenVault& GetVault() const { return *Vault; }

private:
	struct FConnectionAuthContext
	{
		FString Issuer;
		FString TokenEndpoint;
		FString ClientId;
		FString ClientSecret;
		FString Resource;
	};

	struct FConnectionState
	{
		FString Id;
		FMcpConnectionProfile Profile;
		TSharedPtr<FMcpJsonRpcClient> Client;
		TOptional<FMcpTokenSet> Tokens;
		TOptional<FConnectionAuthContext> Auth;
	};

	bool AuthorizeConnection(const FMcpConnectionProfile& Profile, const FString& Id, const FString& WwwAuthenticate, FConnectionState& OutState, FMcpError& OutError);
	bool AuthorizeConnectionWithDeviceFlow(const FMcpConnectionProfile& Profile, const FString& Id, FConnectionState& OutState, FMcpError& OutError);
	bool ResolveCallbackPort(uint16& OutPort, FMcpError& OutError) const;
	void StoreState(const FConnectionState& State);
	FConnectionState* ResolveState(const FString& Connection);
	const FConnectionState* ResolveState(const FString& Connection) const;
	bool RefreshState(FConnectionState& State, FMcpError& OutError);
	void EnsureFreshToken(FConnectionState& State);
	bool WithAuthRetry(FConnectionState& State, TFunctionRef<bool(FMcpError&)> Operation, FMcpError& OutError);

	FMcpMultipassOptions Options;
	TSharedPtr<FMcpTokenVault> Vault;
	FString ClientName;
	TMap<FString, FConnectionState> Connections;
	TMap<FString, FString> Aliases;
};
