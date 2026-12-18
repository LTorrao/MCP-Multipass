// Copyright contributors to the MCP Multipass project (Apache 2.0).

#pragma once

#include "CoreMinimal.h"
#include "McpTypes.h"

/** Built-in GitHub profile (pre-registered client from GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET). */
MCPMULTIPASS_API FMcpConnectionProfile McpGetGithubProfile();

/** Built-in Notion profile (dynamic registration). */
MCPMULTIPASS_API FMcpConnectionProfile McpGetNotionProfile();

/** Generic URL-only profile; validates the endpoint against the shared endpoint policy. */
MCPMULTIPASS_API bool McpGetGenericProfile(
	const FString& Url,
	FMcpConnectionProfile& OutProfile,
	FMcpError& OutError,
	const FString& Id = FString(),
	const FString& Name = FString(),
	bool bAllowLoopback = true);

/** Resolves "github", "notion", or an http(s) URL to a connection profile. */
MCPMULTIPASS_API bool McpResolveProfile(const FString& Target, FMcpConnectionProfile& OutProfile, FMcpError& OutError, bool bAllowLoopback = true);
