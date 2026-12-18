// Copyright contributors to the MCP Multipass project (Apache 2.0).

#pragma once

#include "CoreMinimal.h"
#include "McpTypes.h"

/** PKCE S256 verifier/challenge pair (RFC 7636). */
struct MCPMULTIPASS_API FMcpPkcePair
{
	FString Verifier;
	FString Challenge;
};

/** Current wall-clock time in Unix epoch milliseconds (matches JavaScript Date.now()). */
MCPMULTIPASS_API double McpNowMs();

/** Generates a high-entropy PKCE verifier and its S256 challenge. */
MCPMULTIPASS_API bool McpGeneratePkcePair(FMcpPkcePair& OutPair, FMcpError& OutError);

/** Generates an unpredictable OAuth state value. */
MCPMULTIPASS_API bool McpGenerateState(FString& OutState, FMcpError& OutError);

/** BASE64URL(SHA256(ASCII(verifier))) without padding. */
MCPMULTIPASS_API FString McpComputeS256Challenge(const FString& Verifier);

struct MCPMULTIPASS_API FMcpAuthorizationRequest
{
	FString AuthorizationEndpoint;
	FString ClientId;
	FString RedirectUri;
	FString State;
	FString CodeChallenge;
	FString Scope;
	FString Resource;
};

MCPMULTIPASS_API bool McpBuildAuthorizationUrl(const FMcpAuthorizationRequest& Request, FString& OutUrl, FMcpError& OutError);

/**
 * Validates the loopback callback query parameters: surfaces OAuth errors, checks the
 * state (CSRF protection), optional issuer binding (RFC 9207) and the code parameter.
 */
MCPMULTIPASS_API bool McpValidateAuthorizationResponse(
	const TMap<FString, FString>& QueryParams,
	const FString& ExpectedState,
	const FString& ExpectedIssuer,
	bool bRequireIssuer,
	FString& OutCode,
	FString& OutIssuer,
	FMcpError& OutError);

struct MCPMULTIPASS_API FMcpTokenRequest
{
	FString TokenEndpoint;
	FString ClientId;
	FString ClientSecret;
	FString RedirectUri;
	FString Code;
	FString CodeVerifier;
	FString RefreshToken;
	FString Resource;
	FString Scope;
};

MCPMULTIPASS_API bool McpExchangeAuthorizationCode(const FMcpTokenRequest& Request, FMcpTokenSet& OutTokens, FMcpError& OutError);
MCPMULTIPASS_API bool McpRefreshAccessToken(const FMcpTokenRequest& Request, FMcpTokenSet& OutTokens, FMcpError& OutError);
MCPMULTIPASS_API bool McpParseTokenResponse(int32 StatusCode, const FString& Body, FMcpTokenSet& OutTokens, FMcpError& OutError);

struct MCPMULTIPASS_API FMcpDynamicClientRegistration
{
	FString ClientName;
	TArray<FString> RedirectUris;
	TArray<FString> GrantTypes;
	TArray<FString> ResponseTypes;
	TArray<FString> Scopes;
	FString Resource;
};

MCPMULTIPASS_API bool McpRegisterDynamicClient(
	const FString& RegistrationEndpoint,
	const FMcpDynamicClientRegistration& Request,
	FMcpClientConfig& OutClient,
	FMcpError& OutError);
