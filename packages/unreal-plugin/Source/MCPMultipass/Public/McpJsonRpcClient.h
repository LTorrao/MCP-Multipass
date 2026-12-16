// Copyright contributors to the MCP Multipass project (Apache 2.0).

#pragma once

#include "CoreMinimal.h"
#include "McpTypes.h"

/** Parses SSE event blocks (text/event-stream) into JSON-RPC message objects. */
MCPMULTIPASS_API bool McpParseSseMessages(const FString& Text, TArray<TSharedPtr<FJsonObject>>& OutMessages);

/** Extracts the resource_metadata parameter from a WWW-Authenticate header (empty when absent). */
MCPMULTIPASS_API FString McpExtractResourceMetadataUrl(const FString& WwwAuthenticateHeader);

/**
 * Streamable HTTP JSON-RPC 2.0 MCP client (initialize, tools/list, tools/call, ping).
 * Supports application/json and text/event-stream responses and MCP session headers.
 * Blocking: call only from a background thread while the engine tick loop is running.
 */
class MCPMULTIPASS_API FMcpJsonRpcClient
{
public:
	static const TCHAR* DefaultProtocolVersion();

	FMcpJsonRpcClient(const FString& InEndpoint, const FString& InAccessToken = FString());

	void SetAccessToken(const FString& InAccessToken) { AccessToken = InAccessToken; }
	void SetProtocolVersion(const FString& InProtocolVersion) { ProtocolVersion = InProtocolVersion; }
	void SetRequestTimeoutSeconds(float InTimeoutSeconds) { RequestTimeoutSeconds = InTimeoutSeconds; }

	const FString& GetEndpoint() const { return Endpoint; }
	const FString& GetSessionId() const { return SessionId; }
	const FString& GetProtocolVersion() const { return ProtocolVersion; }
	const FString& GetLastWwwAuthenticate() const { return LastWwwAuthenticate; }
	const FString& GetLastResourceMetadataUrl() const { return LastResourceMetadataUrl; }

	bool Initialize(const FString& ClientName, const FString& ClientVersion, FMcpInitializeResult& OutResult, FMcpError& OutError);
	bool ListTools(TArray<FMcpTool>& OutTools, FMcpError& OutError);
	bool CallTool(const FString& ToolName, const TSharedPtr<FJsonObject>& Arguments, FMcpCallResult& OutResult, FMcpError& OutError);
	bool Ping(TSharedPtr<FJsonObject>& OutResult, FMcpError& OutError);

	/** Best-effort session termination (HTTP DELETE); ignores all errors. */
	void Close();

private:
	bool PostJsonRpc(const FString& Method, const TSharedPtr<FJsonObject>& Params, bool bNotification, TSharedPtr<FJsonObject>& OutResult, FMcpError& OutError);
	TMap<FString, FString> BuildHeaders() const;

	FString Endpoint;
	FString AccessToken;
	FString SessionId;
	FString ProtocolVersion;
	FString LastWwwAuthenticate;
	FString LastResourceMetadataUrl;
	int32 NextRequestId = 1;
	float RequestTimeoutSeconds = 30.0f;
};
