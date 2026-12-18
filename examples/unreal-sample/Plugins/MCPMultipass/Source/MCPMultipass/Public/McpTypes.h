// Copyright contributors to the MCP Multipass project (Apache 2.0).

#pragma once

#include "CoreMinimal.h"
#include "Dom/JsonObject.h"

/** Error categories mirrored from the TypeScript SDK error hierarchy. */
enum class EMcpErrorKind : uint8
{
	None,
	InvalidArgument,
	InvalidUrl,
	LoopbackDisallowed,
	InsecureEndpoint,
	PrivateAddress,
	Discovery,
	OAuth,
	InvalidState,
	InvalidIssuer,
	MissingIssuer,
	MissingCode,
	AuthRequired,
	Protocol,
	Network,
	Timeout,
	Vault,
	NoRegistrationMethod
};

struct MCPMULTIPASS_API FMcpError
{
	EMcpErrorKind Kind = EMcpErrorKind::None;
	/** Stable machine-readable code (mirrors the TypeScript SDK error codes). */
	FString Code;
	FString Message;
	/** OAuth "error" parameter value, when applicable. */
	FString ErrorValue;
	/** OAuth "error_description" parameter value, when applicable. */
	FString ErrorDescription;
	int32 HttpStatus = 0;
	int32 JsonRpcCode = 0;

	bool IsSet() const { return Kind != EMcpErrorKind::None; }

	FString ToString() const
	{
		return FString::Printf(TEXT("[%s] %s"), *Code, *Message);
	}

	static FMcpError Make(EMcpErrorKind InKind, const FString& InCode, const FString& InMessage)
	{
		FMcpError Result;
		Result.Kind = InKind;
		Result.Code = InCode;
		Result.Message = InMessage;
		return Result;
	}
};

/** OAuth token set stored per connection (mirrors the TypeScript TokenSet shape). */
struct MCPMULTIPASS_API FMcpTokenSet
{
	FString AccessToken;
	FString TokenType = TEXT("Bearer");
	double ExpiresIn = 0.0;
	/** Absolute expiry in Unix epoch milliseconds (0 = unknown). */
	double ExpiresAt = 0.0;
	FString RefreshToken;
	FString Scope;

	bool HasRefreshToken() const { return !RefreshToken.IsEmpty(); }
};

/** Pre-registered OAuth client credentials. Never hard-code these; load from env/config. */
struct MCPMULTIPASS_API FMcpClientConfig
{
	FString ClientId;
	FString ClientSecret;
	/** When true, use OAuth 2.0 Device Authorization Grant (public client, no secret) instead of authorization code + PKCE. */
	bool bUseDeviceFlow = false;

	bool IsValid() const { return !ClientId.IsEmpty(); }
};

/** OAuth 2.0 Device Authorization Grant response (RFC 8628). DeviceCode is sensitive and must not be logged. */
struct MCPMULTIPASS_API FMcpDeviceAuthorization
{
	FString DeviceCode;
	FString UserCode;
	FString VerificationUri;
	FString VerificationUriComplete;
	double ExpiresIn = 900.0;
	double Interval = 5.0;
};

/** A server connection profile. The Id is the per-connection isolation key. */
struct MCPMULTIPASS_API FMcpConnectionProfile
{
	FString Id;
	FString Name;
	FString Url;
	FString Resource;
	TArray<FString> Scopes;
	TOptional<FMcpClientConfig> Client;
};

struct MCPMULTIPASS_API FMcpTool
{
	FString Name;
	FString Description;
	TSharedPtr<FJsonObject> InputSchema;
	TSharedPtr<FJsonObject> Raw;
};

struct MCPMULTIPASS_API FMcpCallResult
{
	struct FContentBlock
	{
		FString Type;
		FString Text;
		TSharedPtr<FJsonObject> Raw;
	};

	TArray<FContentBlock> Content;
	bool bIsError = false;
	TSharedPtr<FJsonObject> Raw;
};

struct MCPMULTIPASS_API FMcpInitializeResult
{
	FString ProtocolVersion;
	FString ServerName;
	FString ServerVersion;
	TSharedPtr<FJsonObject> Capabilities;
	TSharedPtr<FJsonObject> Raw;
};

struct MCPMULTIPASS_API FMcpProtectedResourceMetadata
{
	FString Resource;
	TArray<FString> AuthorizationServers;
	TArray<FString> ScopesSupported;
};

struct MCPMULTIPASS_API FMcpAuthorizationServerMetadata
{
	FString Issuer;
	FString AuthorizationEndpoint;
	FString TokenEndpoint;
	FString RegistrationEndpoint;
	bool bSupportsDynamicRegistration = false;
};
