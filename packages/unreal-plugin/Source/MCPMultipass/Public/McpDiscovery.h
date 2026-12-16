// Copyright contributors to the MCP Multipass project (Apache 2.0).

#pragma once

#include "CoreMinimal.h"
#include "McpTypes.h"

/** Minimal parsed URL (scheme, host, port, path, query) used by discovery and endpoint policy. */
struct MCPMULTIPASS_API FMcpParsedUrl
{
	/** Lower-case scheme, e.g. "https". */
	FString Scheme;
	/** Lower-case host without IPv6 brackets. */
	FString Host;
	/** Explicit port, or empty when not specified. */
	FString Port;
	FString Path;
	FString Query;
	bool bHasFragment = false;
	bool bHasUserInfo = false;

	/** scheme://host[:port] */
	FString Origin() const;
	/** scheme://host[:port]/path (no query). */
	FString WithoutQuery() const;
	/** Full reconstruction without fragment. */
	FString ToString() const;
	bool IsLoopbackHost() const;
};

/** Parses an absolute URL. Returns false when malformed. */
MCPMULTIPASS_API bool McpParseUrl(const FString& Url, FMcpParsedUrl& OutUrl);

/**
 * Applies the shared endpoint policy (mirrors the TypeScript SDK):
 * https only, loopback http allowed unless disabled, no embedded credentials or fragments,
 * and no private/disallowed literal IP addresses on non-loopback hosts.
 */
MCPMULTIPASS_API bool McpValidateEndpointUrl(const FString& Url, bool bAllowLoopback, FMcpError& OutError, FMcpParsedUrl* OutParsed = nullptr);

/** Parses a WWW-Authenticate header into scheme and lower-cased parameter map. */
MCPMULTIPASS_API bool McpParseWwwAuthenticate(const FString& Header, FString& OutScheme, TMap<FString, FString>& OutParams);

/** Builds the RFC 9728 protected-resource metadata URL for a server URL. */
MCPMULTIPASS_API bool McpBuildProtectedResourceMetadataUrl(const FString& ServerUrl, FString& OutMetadataUrl, FMcpError& OutError);

/** Resolves a (possibly relative) reference against a base URL. */
MCPMULTIPASS_API FString McpResolveUrlReference(const FString& BaseUrl, const FString& Reference);

/** Discovers protected-resource metadata (RFC 9728), honoring WWW-Authenticate resource_metadata. */
MCPMULTIPASS_API bool McpDiscoverProtectedResourceMetadata(
	const FString& ServerUrl,
	const FString& WwwAuthenticateHeader,
	bool bAllowLoopback,
	FMcpProtectedResourceMetadata& OutMetadata,
	FMcpError& OutError);

/** Discovers authorization server metadata (RFC 8414). */
MCPMULTIPASS_API bool McpDiscoverAuthorizationServerMetadata(
	const FString& IssuerUrl,
	bool bAllowLoopback,
	FMcpAuthorizationServerMetadata& OutMetadata,
	FMcpError& OutError);
