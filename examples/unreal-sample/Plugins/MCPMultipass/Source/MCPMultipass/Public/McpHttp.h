// Copyright contributors to the MCP Multipass project (Apache 2.0).

#pragma once

#include "CoreMinimal.h"
#include "McpTypes.h"

/** Minimal synchronous HTTP request description (executed via FHttpModule). */
struct MCPMULTIPASS_API FMcpHttpRequest
{
	FString Method = TEXT("GET");
	FString Url;
	TMap<FString, FString> Headers;
	FString Body;
	float TimeoutSeconds = 15.0f;
};

struct MCPMULTIPASS_API FMcpHttpResponse
{
	bool bSucceeded = false;
	int32 StatusCode = 0;
	FString Body;
	/** Response headers keyed by lower-cased header name. */
	TMap<FString, FString> Headers;
};

/**
 * Executes an HTTP request and blocks the calling thread until it completes.
 * Must be called from a background thread (not the game thread) while the engine
 * tick loop is running, because FHttpModule delivers completions on the game thread.
 */
MCPMULTIPASS_API bool McpExecuteHttp(const FMcpHttpRequest& Request, FMcpHttpResponse& OutResponse, FMcpError& OutError);

/** Case-insensitive response header lookup. */
MCPMULTIPASS_API FString McpGetHeaderIgnoreCase(const FMcpHttpResponse& Response, const FString& HeaderName);
