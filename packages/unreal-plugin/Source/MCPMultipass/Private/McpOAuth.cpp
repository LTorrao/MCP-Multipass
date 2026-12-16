// Copyright contributors to the MCP Multipass project (Apache 2.0).

#include "McpOAuth.h"
#include "McpDiscovery.h"
#include "McpHttp.h"
#include "McpJson.h"
#include "McpPlatform.h"
#include "McpSecureRandom.h"
#include "GenericPlatform/GenericPlatformHttp.h"
#include "Misc/DateTime.h"

double McpNowMs()
{
	const FDateTime Now = FDateTime::UtcNow();
	return static_cast<double>(Now.ToUnixTimestamp()) * 1000.0 + static_cast<double>(Now.GetMillisecond());
}

bool McpGeneratePkcePair(FMcpPkcePair& OutPair, FMcpError& OutError)
{
	const TArray<uint8> RandomBytes = FMcpSecureRandom::Bytes(32);
	if (RandomBytes.Num() != 32)
	{
		OutError = FMcpError::Make(EMcpErrorKind::OAuth, TEXT("random_unavailable"), TEXT("No cryptographically secure random source is available for PKCE generation"));
		return false;
	}
	OutPair.Verifier = McpPlatform::Base64UrlEncode(RandomBytes);
	OutPair.Challenge = McpComputeS256Challenge(OutPair.Verifier);
	return true;
}

bool McpGenerateState(FString& OutState, FMcpError& OutError)
{
	const TArray<uint8> RandomBytes = FMcpSecureRandom::Bytes(32);
	if (RandomBytes.Num() != 32)
	{
		OutError = FMcpError::Make(EMcpErrorKind::OAuth, TEXT("random_unavailable"), TEXT("No cryptographically secure random source is available for OAuth state generation"));
		return false;
	}
	OutState = McpPlatform::Base64UrlEncode(RandomBytes);
	return true;
}

FString McpComputeS256Challenge(const FString& Verifier)
{
	return McpPlatform::Base64UrlEncode(McpPlatform::Sha256Utf8(Verifier));
}

bool McpBuildAuthorizationUrl(const FMcpAuthorizationRequest& Request, FString& OutUrl, FMcpError& OutError)
{
	if (Request.AuthorizationEndpoint.IsEmpty() || Request.ClientId.IsEmpty() || Request.RedirectUri.IsEmpty() || Request.State.IsEmpty() || Request.CodeChallenge.IsEmpty())
	{
		OutError = FMcpError::Make(EMcpErrorKind::InvalidArgument, TEXT("invalid_authorization_request"), TEXT("Authorization request requires endpoint, client_id, redirect_uri, state and code_challenge"));
		return false;
	}

	TArray<FString> Pairs;
	auto AddPair = [&Pairs](const TCHAR* Name, const FString& Value)
	{
		if (!Value.IsEmpty())
		{
			Pairs.Add(FString::Printf(TEXT("%s=%s"), Name, *FGenericPlatformHttp::UrlEncode(Value)));
		}
	};
	AddPair(TEXT("response_type"), TEXT("code"));
	AddPair(TEXT("client_id"), Request.ClientId);
	AddPair(TEXT("redirect_uri"), Request.RedirectUri);
	AddPair(TEXT("state"), Request.State);
	AddPair(TEXT("code_challenge"), Request.CodeChallenge);
	AddPair(TEXT("code_challenge_method"), TEXT("S256"));
	AddPair(TEXT("scope"), Request.Scope);
	AddPair(TEXT("resource"), Request.Resource);

	const TCHAR* Separator = Request.AuthorizationEndpoint.Contains(TEXT("?")) ? TEXT("&") : TEXT("?");
	OutUrl = Request.AuthorizationEndpoint + Separator + FString::Join(Pairs, TEXT("&"));
	return true;
}

bool McpValidateAuthorizationResponse(
	const TMap<FString, FString>& QueryParams,
	const FString& ExpectedState,
	const FString& ExpectedIssuer,
	bool bRequireIssuer,
	FString& OutCode,
	FString& OutIssuer,
	FMcpError& OutError)
{
	OutCode.Reset();
	OutIssuer.Reset();

	const FString* ErrorValue = QueryParams.Find(TEXT("error"));
	if (ErrorValue != nullptr && !ErrorValue->IsEmpty())
	{
		const FString* ErrorDescription = QueryParams.Find(TEXT("error_description"));
		FMcpError Error = FMcpError::Make(EMcpErrorKind::OAuth, TEXT("oauth_error"), FString());
		Error.ErrorValue = *ErrorValue;
		if (ErrorDescription != nullptr && !ErrorDescription->IsEmpty())
		{
			Error.ErrorDescription = *ErrorDescription;
			Error.Message = FString::Printf(TEXT("Authorization failed: %s (%s)"), **ErrorValue, **ErrorDescription);
		}
		else
		{
			Error.Message = FString::Printf(TEXT("Authorization failed: %s"), **ErrorValue);
		}
		OutError = Error;
		return false;
	}

	const FString* State = QueryParams.Find(TEXT("state"));
	if (State == nullptr || *State != ExpectedState)
	{
		OutError = FMcpError::Make(EMcpErrorKind::InvalidState, TEXT("invalid_state"), TEXT("Authorization response state mismatch"));
		return false;
	}

	const FString* Issuer = QueryParams.Find(TEXT("iss"));
	if (!ExpectedIssuer.IsEmpty())
	{
		if (Issuer != nullptr && !Issuer->IsEmpty() && *Issuer != ExpectedIssuer)
		{
			OutError = FMcpError::Make(
				EMcpErrorKind::InvalidIssuer,
				TEXT("invalid_issuer"),
				FString::Printf(TEXT("Authorization response issuer mismatch: expected %s, got %s"), *ExpectedIssuer, **Issuer));
			return false;
		}
		if ((Issuer == nullptr || Issuer->IsEmpty()) && bRequireIssuer)
		{
			OutError = FMcpError::Make(EMcpErrorKind::MissingIssuer, TEXT("missing_issuer"), TEXT("Authorization response is missing the iss parameter"));
			return false;
		}
	}

	const FString* Code = QueryParams.Find(TEXT("code"));
	if (Code == nullptr || Code->IsEmpty())
	{
		OutError = FMcpError::Make(EMcpErrorKind::MissingCode, TEXT("missing_code"), TEXT("Authorization response is missing the code parameter"));
		return false;
	}

	OutCode = *Code;
	if (Issuer != nullptr)
	{
		OutIssuer = *Issuer;
	}
	return true;
}

namespace
{

FString BuildFormBody(const TArray<TPair<FString, FString>>& Fields)
{
	TArray<FString> Pairs;
	for (const TPair<FString, FString>& Field : Fields)
	{
		if (!Field.Value.IsEmpty())
		{
			Pairs.Add(FString::Printf(TEXT("%s=%s"), *Field.Key, *FGenericPlatformHttp::UrlEncode(Field.Value)));
		}
	}
	return FString::Join(Pairs, TEXT("&"));
}

bool PostTokenRequest(const FMcpTokenRequest& Request, const FString& GrantType, const TArray<TPair<FString, FString>>& ExtraFields, FMcpTokenSet& OutTokens, FMcpError& OutError)
{
	if (Request.TokenEndpoint.IsEmpty())
	{
		OutError = FMcpError::Make(EMcpErrorKind::InvalidArgument, TEXT("invalid_token_request"), TEXT("Token request requires a token endpoint"));
		return false;
	}

	TArray<TPair<FString, FString>> Fields;
	Fields.Emplace(TEXT("grant_type"), GrantType);
	for (const TPair<FString, FString>& Extra : ExtraFields)
	{
		Fields.Emplace(Extra.Key, Extra.Value);
	}
	Fields.Emplace(TEXT("client_id"), Request.ClientId);
	Fields.Emplace(TEXT("client_secret"), Request.ClientSecret);
	Fields.Emplace(TEXT("resource"), Request.Resource);

	FMcpHttpRequest HttpRequest;
	HttpRequest.Method = TEXT("POST");
	HttpRequest.Url = Request.TokenEndpoint;
	HttpRequest.Headers.Add(TEXT("Content-Type"), TEXT("application/x-www-form-urlencoded"));
	HttpRequest.Headers.Add(TEXT("Accept"), TEXT("application/json"));
	HttpRequest.Body = BuildFormBody(Fields);
	HttpRequest.TimeoutSeconds = 15.0f;

	FMcpHttpResponse Response;
	if (!McpExecuteHttp(HttpRequest, Response, OutError))
	{
		return false;
	}
	return McpParseTokenResponse(Response.StatusCode, Response.Body, OutTokens, OutError);
}

} // namespace

bool McpExchangeAuthorizationCode(const FMcpTokenRequest& Request, FMcpTokenSet& OutTokens, FMcpError& OutError)
{
	if (Request.Code.IsEmpty() || Request.CodeVerifier.IsEmpty() || Request.RedirectUri.IsEmpty())
	{
		OutError = FMcpError::Make(EMcpErrorKind::InvalidArgument, TEXT("invalid_token_request"), TEXT("Authorization code exchange requires code, redirect_uri and code_verifier"));
		return false;
	}
	TArray<TPair<FString, FString>> Fields;
	Fields.Emplace(TEXT("code"), Request.Code);
	Fields.Emplace(TEXT("redirect_uri"), Request.RedirectUri);
	Fields.Emplace(TEXT("code_verifier"), Request.CodeVerifier);
	return PostTokenRequest(Request, TEXT("authorization_code"), Fields, OutTokens, OutError);
}

bool McpRefreshAccessToken(const FMcpTokenRequest& Request, FMcpTokenSet& OutTokens, FMcpError& OutError)
{
	if (Request.RefreshToken.IsEmpty())
	{
		OutError = FMcpError::Make(EMcpErrorKind::InvalidArgument, TEXT("invalid_token_request"), TEXT("Token refresh requires a refresh token"));
		return false;
	}
	TArray<TPair<FString, FString>> Fields;
	Fields.Emplace(TEXT("refresh_token"), Request.RefreshToken);
	Fields.Emplace(TEXT("scope"), Request.Scope);
	return PostTokenRequest(Request, TEXT("refresh_token"), Fields, OutTokens, OutError);
}

bool McpParseTokenResponse(int32 StatusCode, const FString& Body, FMcpTokenSet& OutTokens, FMcpError& OutError)
{
	TSharedPtr<FJsonObject> Json;
	if (!McpJson::ParseObject(Body, Json))
	{
		OutError = FMcpError::Make(
			EMcpErrorKind::OAuth,
			TEXT("invalid_token_response"),
			FString::Printf(TEXT("Token endpoint returned non-JSON response (HTTP %d)"), StatusCode));
		return false;
	}

	FString ErrorValue;
	FString ErrorDescription;
	Json->TryGetStringField(TEXT("error"), ErrorValue);
	Json->TryGetStringField(TEXT("error_description"), ErrorDescription);

	const bool bHttpOk = StatusCode >= 200 && StatusCode < 300;
	if (!bHttpOk || !ErrorValue.IsEmpty())
	{
		const FString Code = ErrorValue.IsEmpty() ? TEXT("token_request_failed") : ErrorValue;
		FMcpError Error = FMcpError::Make(EMcpErrorKind::OAuth, Code, FString());
		Error.ErrorValue = ErrorValue;
		Error.ErrorDescription = ErrorDescription;
		Error.HttpStatus = StatusCode;
		if (!ErrorDescription.IsEmpty())
		{
			Error.Message = FString::Printf(TEXT("Token request failed: %s (%s)"), *Code, *ErrorDescription);
		}
		else
		{
			Error.Message = FString::Printf(TEXT("Token request failed: %s"), *Code);
		}
		OutError = Error;
		return false;
	}

	FMcpTokenSet Tokens;
	if (!Json->TryGetStringField(TEXT("access_token"), Tokens.AccessToken) || Tokens.AccessToken.IsEmpty())
	{
		OutError = FMcpError::Make(EMcpErrorKind::OAuth, TEXT("invalid_token_response"), TEXT("Token response is missing access_token"));
		return false;
	}

	FString TokenType;
	if (Json->TryGetStringField(TEXT("token_type"), TokenType) && !TokenType.IsEmpty())
	{
		Tokens.TokenType = TokenType;
	}
	double ExpiresIn = 0.0;
	if (Json->TryGetNumberField(TEXT("expires_in"), ExpiresIn))
	{
		Tokens.ExpiresIn = ExpiresIn;
		Tokens.ExpiresAt = McpNowMs() + ExpiresIn * 1000.0;
	}
	FString RefreshToken;
	if (Json->TryGetStringField(TEXT("refresh_token"), RefreshToken))
	{
		Tokens.RefreshToken = RefreshToken;
	}
	FString Scope;
	if (Json->TryGetStringField(TEXT("scope"), Scope))
	{
		Tokens.Scope = Scope;
	}

	OutTokens = Tokens;
	return true;
}

bool McpRegisterDynamicClient(
	const FString& RegistrationEndpoint,
	const FMcpDynamicClientRegistration& Request,
	FMcpClientConfig& OutClient,
	FMcpError& OutError)
{
	if (RegistrationEndpoint.IsEmpty())
	{
		OutError = FMcpError::Make(EMcpErrorKind::OAuth, TEXT("dynamic_client_registration_failed"), TEXT("Authorization server does not advertise a registration endpoint"));
		return false;
	}

	TSharedPtr<FJsonObject> Body = McpJson::MakeObject();
	Body->SetStringField(TEXT("client_name"), Request.ClientName);

	TArray<TSharedPtr<FJsonValue>> RedirectUris;
	for (const FString& Uri : Request.RedirectUris)
	{
		RedirectUris.Add(MakeShared<FJsonValueString>(Uri));
	}
	Body->SetArrayField(TEXT("redirect_uris"), RedirectUris);

	TArray<TSharedPtr<FJsonValue>> GrantTypes;
	const TArray<FString>& Grants = Request.GrantTypes.Num() > 0 ? Request.GrantTypes : TArray<FString>({ TEXT("authorization_code"), TEXT("refresh_token") });
	for (const FString& Grant : Grants)
	{
		GrantTypes.Add(MakeShared<FJsonValueString>(Grant));
	}
	Body->SetArrayField(TEXT("grant_types"), GrantTypes);

	TArray<TSharedPtr<FJsonValue>> ResponseTypes;
	const TArray<FString>& Responses = Request.ResponseTypes.Num() > 0 ? Request.ResponseTypes : TArray<FString>({ TEXT("code") });
	for (const FString& ResponseType : Responses)
	{
		ResponseTypes.Add(MakeShared<FJsonValueString>(ResponseType));
	}
	Body->SetArrayField(TEXT("response_types"), ResponseTypes);

	Body->SetStringField(TEXT("token_endpoint_auth_method"), TEXT("none"));
	if (Request.Scopes.Num() > 0)
	{
		Body->SetStringField(TEXT("scope"), FString::Join(Request.Scopes, TEXT(" ")));
	}
	if (!Request.Resource.IsEmpty())
	{
		Body->SetStringField(TEXT("resource"), Request.Resource);
	}

	FMcpHttpRequest HttpRequest;
	HttpRequest.Method = TEXT("POST");
	HttpRequest.Url = RegistrationEndpoint;
	HttpRequest.Headers.Add(TEXT("Content-Type"), TEXT("application/json"));
	HttpRequest.Headers.Add(TEXT("Accept"), TEXT("application/json"));
	HttpRequest.Body = McpJson::SerializeObject(Body.ToSharedRef());
	HttpRequest.TimeoutSeconds = 15.0f;

	FMcpHttpResponse Response;
	if (!McpExecuteHttp(HttpRequest, Response, OutError))
	{
		return false;
	}

	TSharedPtr<FJsonObject> Json;
	const bool bParsed = McpJson::ParseObject(Response.Body, Json);
	FString ClientId;
	FString ClientSecret;
	if (bParsed)
	{
		Json->TryGetStringField(TEXT("client_id"), ClientId);
		Json->TryGetStringField(TEXT("client_secret"), ClientSecret);
	}

	if (Response.StatusCode < 200 || Response.StatusCode >= 300 || ClientId.IsEmpty())
	{
		OutError = FMcpError::Make(
			EMcpErrorKind::OAuth,
			TEXT("dynamic_client_registration_failed"),
			FString::Printf(TEXT("Dynamic client registration failed with HTTP %d"), Response.StatusCode));
		return false;
	}

	OutClient.ClientId = ClientId;
	OutClient.ClientSecret = ClientSecret;
	return true;
}
