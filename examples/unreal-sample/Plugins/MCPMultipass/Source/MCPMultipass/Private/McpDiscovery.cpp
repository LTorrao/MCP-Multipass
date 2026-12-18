// Copyright contributors to the MCP Multipass project (Apache 2.0).

#include "McpDiscovery.h"
#include "McpHttp.h"
#include "McpJson.h"

namespace
{

bool IsAllDigits(const FString& Text)
{
	if (Text.IsEmpty())
	{
		return false;
	}
	for (const TCHAR Character : Text)
	{
		if (Character < TEXT('0') || Character > TEXT('9'))
		{
			return false;
		}
	}
	return true;
}

bool ParseIPv4(const FString& Host, uint8 OutOctets[4])
{
	TArray<FString> Parts;
	Host.ParseIntoArray(Parts, TEXT("."), false);
	if (Parts.Num() != 4)
	{
		return false;
	}
	for (int32 Index = 0; Index < 4; ++Index)
	{
		if (!IsAllDigits(Parts[Index]) || Parts[Index].Len() > 3)
		{
			return false;
		}
		const int32 Value = FCString::Atoi(*Parts[Index]);
		if (Value < 0 || Value > 255)
		{
			return false;
		}
		OutOctets[Index] = static_cast<uint8>(Value);
	}
	return true;
}

bool IsPrivateOrDisallowedIPv4(uint8 A, uint8 B)
{
	return A == 0                      // "this network"
		|| A == 10                     // private
		|| A == 127                    // loopback
		|| (A == 100 && B >= 64 && B <= 127) // carrier-grade NAT
		|| (A == 169 && B == 254)      // link-local
		|| (A == 172 && B >= 16 && B <= 31)  // private
		|| (A == 192 && B == 168)      // private
		|| (A == 192 && B == 0)        // IETF protocol assignments
		|| (A == 198 && (B == 18 || B == 19)) // benchmarking
		|| A >= 224;                   // multicast / reserved
}

bool IsPrivateOrDisallowedIPv6(const FString& Host)
{
	const FString Lower = Host.ToLower();
	return Lower == TEXT("::")
		|| Lower.StartsWith(TEXT("fe80:"))
		|| Lower.StartsWith(TEXT("fc"))
		|| Lower.StartsWith(TEXT("fd"))
		|| Lower.StartsWith(TEXT("ff"))
		|| Lower.StartsWith(TEXT("::ffff:"));
}

bool IsSchemeCharacter(TCHAR Character)
{
	return (Character >= TEXT('a') && Character <= TEXT('z'))
		|| (Character >= TEXT('0') && Character <= TEXT('9'))
		|| Character == TEXT('+')
		|| Character == TEXT('-')
		|| Character == TEXT('.');
}

bool IsParamNameCharacter(TCHAR Character)
{
	return FChar::IsAlnum(Character) || Character == TEXT('_') || Character == TEXT('-') || Character == TEXT('.');
}

} // namespace

FString FMcpParsedUrl::Origin() const
{
	const FString HostForUrl = Host.Contains(TEXT(":")) ? FString::Printf(TEXT("[%s]"), *Host) : Host;
	return FString::Printf(TEXT("%s://%s%s%s"), *Scheme, *HostForUrl, Port.IsEmpty() ? TEXT("") : TEXT(":"), *Port);
}

FString FMcpParsedUrl::WithoutQuery() const
{
	return Origin() + Path;
}

FString FMcpParsedUrl::ToString() const
{
	return WithoutQuery() + (Query.IsEmpty() ? FString() : FString::Printf(TEXT("?%s"), *Query));
}

bool FMcpParsedUrl::IsLoopbackHost() const
{
	return Host == TEXT("localhost") || Host == TEXT("127.0.0.1") || Host == TEXT("::1");
}

bool McpParseUrl(const FString& Url, FMcpParsedUrl& OutUrl)
{
	OutUrl = FMcpParsedUrl();

	int32 SchemeEnd = INDEX_NONE;
	if (!Url.FindChar(TEXT(':'), SchemeEnd) || Url.Mid(SchemeEnd, 3) != TEXT("://"))
	{
		return false;
	}
	OutUrl.Scheme = Url.Left(SchemeEnd).ToLower();
	if (OutUrl.Scheme.IsEmpty())
	{
		return false;
	}
	for (const TCHAR Character : OutUrl.Scheme)
	{
		if (!IsSchemeCharacter(Character))
		{
			return false;
		}
	}

	FString Rest = Url.Mid(SchemeEnd + 3);

	int32 HashIndex = INDEX_NONE;
	if (Rest.FindChar(TEXT('#'), HashIndex))
	{
		OutUrl.bHasFragment = true;
		Rest = Rest.Left(HashIndex);
	}

	int32 PathIndex = INDEX_NONE;
	int32 QueryIndex = INDEX_NONE;
	const bool bHasPath = Rest.FindChar(TEXT('/'), PathIndex);
	const bool bHasQuery = Rest.FindChar(TEXT('?'), QueryIndex);
	int32 SplitIndex = Rest.Len();
	if (bHasPath && PathIndex < SplitIndex)
	{
		SplitIndex = PathIndex;
	}
	if (bHasQuery && QueryIndex < SplitIndex)
	{
		SplitIndex = QueryIndex;
	}

	const FString Authority = Rest.Left(SplitIndex);
	const FString Remainder = Rest.Mid(SplitIndex);
	if (Remainder.StartsWith(TEXT("?")))
	{
		OutUrl.Query = Remainder.Mid(1);
	}
	else if (Remainder.StartsWith(TEXT("/")))
	{
		int32 QueryInPath = INDEX_NONE;
		if (Remainder.FindChar(TEXT('?'), QueryInPath))
		{
			OutUrl.Path = Remainder.Left(QueryInPath);
			OutUrl.Query = Remainder.Mid(QueryInPath + 1);
		}
		else
		{
			OutUrl.Path = Remainder;
		}
	}

	FString HostPort = Authority;
	int32 AtIndex = INDEX_NONE;
	if (HostPort.FindLastChar(TEXT('@'), AtIndex))
	{
		OutUrl.bHasUserInfo = true;
		HostPort = HostPort.Mid(AtIndex + 1);
	}
	if (HostPort.IsEmpty())
	{
		return false;
	}

	if (HostPort.StartsWith(TEXT("[")))
	{
		int32 CloseIndex = INDEX_NONE;
		if (!HostPort.FindChar(TEXT(']'), CloseIndex))
		{
			return false;
		}
		OutUrl.Host = HostPort.Mid(1, CloseIndex - 1).ToLower();
		const FString After = HostPort.Mid(CloseIndex + 1);
		if (!After.IsEmpty())
		{
			if (!After.StartsWith(TEXT(":")))
			{
				return false;
			}
			OutUrl.Port = After.Mid(1);
		}
	}
	else
	{
		int32 ColonIndex = INDEX_NONE;
		if (HostPort.FindLastChar(TEXT(':'), ColonIndex))
		{
			OutUrl.Host = HostPort.Left(ColonIndex).ToLower();
			OutUrl.Port = HostPort.Mid(ColonIndex + 1);
		}
		else
		{
			OutUrl.Host = HostPort.ToLower();
		}
	}

	if (OutUrl.Host.IsEmpty())
	{
		return false;
	}
	if (!OutUrl.Port.IsEmpty())
	{
		if (!IsAllDigits(OutUrl.Port))
		{
			return false;
		}
		const int32 PortNumber = FCString::Atoi(*OutUrl.Port);
		if (PortNumber < 1 || PortNumber > 65535)
		{
			return false;
		}
	}
	return true;
}

bool McpValidateEndpointUrl(const FString& Url, bool bAllowLoopback, FMcpError& OutError, FMcpParsedUrl* OutParsed)
{
	FMcpParsedUrl Parsed;
	if (!McpParseUrl(Url, Parsed))
	{
		OutError = FMcpError::Make(EMcpErrorKind::InvalidUrl, TEXT("invalid_url"), FString::Printf(TEXT("Invalid endpoint URL: %s"), *Url));
		return false;
	}
	if (Parsed.bHasUserInfo)
	{
		OutError = FMcpError::Make(EMcpErrorKind::InvalidUrl, TEXT("invalid_url"), TEXT("Endpoint URL must not contain embedded credentials"));
		return false;
	}
	if (Parsed.bHasFragment)
	{
		OutError = FMcpError::Make(EMcpErrorKind::InvalidUrl, TEXT("invalid_url"), TEXT("Endpoint URL must not contain a fragment"));
		return false;
	}

	const bool bLoopback = Parsed.IsLoopbackHost();
	if (bLoopback && !bAllowLoopback)
	{
		OutError = FMcpError::Make(
			EMcpErrorKind::LoopbackDisallowed,
			TEXT("loopback_disallowed"),
			FString::Printf(TEXT("Loopback endpoint is disallowed: %s"), *Parsed.Origin()));
		return false;
	}

	if (Parsed.Scheme == TEXT("http"))
	{
		if (!bLoopback)
		{
			OutError = FMcpError::Make(
				EMcpErrorKind::InsecureEndpoint,
				TEXT("insecure_endpoint"),
				TEXT("Only https endpoints are allowed (except loopback http)"));
			return false;
		}
	}
	else if (Parsed.Scheme == TEXT("https"))
	{
		if (!bLoopback)
		{
			uint8 Octets[4] = { 0, 0, 0, 0 };
			if (ParseIPv4(Parsed.Host, Octets))
			{
				if (IsPrivateOrDisallowedIPv4(Octets[0], Octets[1]))
				{
					OutError = FMcpError::Make(
						EMcpErrorKind::PrivateAddress,
						TEXT("private_address"),
						FString::Printf(TEXT("Endpoint resolves to a private or disallowed address: %s"), *Parsed.Host));
					return false;
				}
			}
			else if (Parsed.Host.Contains(TEXT(":")) && IsPrivateOrDisallowedIPv6(Parsed.Host))
			{
				OutError = FMcpError::Make(
					EMcpErrorKind::PrivateAddress,
					TEXT("private_address"),
					FString::Printf(TEXT("Endpoint resolves to a private or disallowed address: %s"), *Parsed.Host));
				return false;
			}
		}
	}
	else
	{
		OutError = FMcpError::Make(
			EMcpErrorKind::InvalidUrl,
			TEXT("invalid_url"),
			FString::Printf(TEXT("Unsupported endpoint protocol: %s"), *Parsed.Scheme));
		return false;
	}

	if (OutParsed != nullptr)
	{
		*OutParsed = Parsed;
	}
	return true;
}

bool McpParseWwwAuthenticate(const FString& Header, FString& OutScheme, TMap<FString, FString>& OutParams)
{
	OutScheme.Reset();
	OutParams.Reset();

	const FString Trimmed = Header.TrimStartAndEnd();
	if (Trimmed.IsEmpty())
	{
		return false;
	}

	FString Rest;
	int32 SpaceIndex = INDEX_NONE;
	if (Trimmed.FindChar(TEXT(' '), SpaceIndex))
	{
		OutScheme = Trimmed.Left(SpaceIndex);
		Rest = Trimmed.Mid(SpaceIndex + 1);
	}
	else
	{
		OutScheme = Trimmed;
	}

	int32 Index = 0;
	const int32 Length = Rest.Len();
	while (Index < Length)
	{
		while (Index < Length && (Rest[Index] == TEXT(' ') || Rest[Index] == TEXT(',') || Rest[Index] == TEXT('\t')))
		{
			++Index;
		}
		const int32 NameStart = Index;
		while (Index < Length && IsParamNameCharacter(Rest[Index]))
		{
			++Index;
		}
		if (Index == NameStart)
		{
			++Index;
			continue;
		}
		const FString ParamName = Rest.Mid(NameStart, Index - NameStart).ToLower();
		while (Index < Length && Rest[Index] == TEXT(' '))
		{
			++Index;
		}
		if (Index >= Length || Rest[Index] != TEXT('='))
		{
			continue;
		}
		++Index;
		while (Index < Length && Rest[Index] == TEXT(' '))
		{
			++Index;
		}

		FString Value;
		if (Index < Length && Rest[Index] == TEXT('"'))
		{
			++Index;
			while (Index < Length && Rest[Index] != TEXT('"'))
			{
				if (Rest[Index] == TEXT('\\') && Index + 1 < Length)
				{
					Value.AppendChar(Rest[Index + 1]);
					Index += 2;
				}
				else
				{
					Value.AppendChar(Rest[Index]);
					++Index;
				}
			}
			if (Index < Length)
			{
				++Index; // Closing quote.
			}
			while (Index < Length && Rest[Index] != TEXT(','))
			{
				++Index;
			}
		}
		else
		{
			const int32 ValueStart = Index;
			while (Index < Length && Rest[Index] != TEXT(',') && Rest[Index] != TEXT(' '))
			{
				++Index;
			}
			Value = Rest.Mid(ValueStart, Index - ValueStart);
		}
		OutParams.Add(ParamName, Value);
	}
	return true;
}

bool McpBuildProtectedResourceMetadataUrl(const FString& ServerUrl, FString& OutMetadataUrl, FMcpError& OutError)
{
	FMcpParsedUrl Parsed;
	if (!McpValidateEndpointUrl(ServerUrl, true, OutError, &Parsed))
	{
		return false;
	}
	FString Path = Parsed.Path;
	while (Path.EndsWith(TEXT("/")))
	{
		Path.LeftChopInline(1);
	}
	OutMetadataUrl = Parsed.Origin() + TEXT("/.well-known/oauth-protected-resource") + Path;
	return true;
}

FString McpResolveUrlReference(const FString& BaseUrl, const FString& Reference)
{
	if (Reference.StartsWith(TEXT("http://"), ESearchCase::IgnoreCase) || Reference.StartsWith(TEXT("https://"), ESearchCase::IgnoreCase))
	{
		return Reference;
	}
	FMcpParsedUrl Base;
	if (!McpParseUrl(BaseUrl, Base))
	{
		return Reference;
	}
	if (Reference.StartsWith(TEXT("/")))
	{
		return Base.Origin() + Reference;
	}
	return Base.Origin() + TEXT("/") + Reference;
}

bool McpDiscoverProtectedResourceMetadata(
	const FString& ServerUrl,
	const FString& WwwAuthenticateHeader,
	bool bAllowLoopback,
	FMcpProtectedResourceMetadata& OutMetadata,
	FMcpError& OutError)
{
	OutMetadata = FMcpProtectedResourceMetadata();

	if (!McpValidateEndpointUrl(ServerUrl, bAllowLoopback, OutError))
	{
		return false;
	}

	FString MetadataUrl;
	if (!WwwAuthenticateHeader.IsEmpty())
	{
		FString Scheme;
		TMap<FString, FString> Params;
		if (McpParseWwwAuthenticate(WwwAuthenticateHeader, Scheme, Params))
		{
			if (const FString* ResourceMetadata = Params.Find(TEXT("resource_metadata")))
			{
				if (!ResourceMetadata->IsEmpty())
				{
					const FString Resolved = McpResolveUrlReference(ServerUrl, *ResourceMetadata);
					if (!McpValidateEndpointUrl(Resolved, bAllowLoopback, OutError))
					{
						return false;
					}
					MetadataUrl = Resolved;
				}
			}
		}
	}
	if (MetadataUrl.IsEmpty())
	{
		if (!McpBuildProtectedResourceMetadataUrl(ServerUrl, MetadataUrl, OutError))
		{
			return false;
		}
	}

	FMcpHttpRequest Request;
	Request.Method = TEXT("GET");
	Request.Url = MetadataUrl;
	Request.Headers.Add(TEXT("Accept"), TEXT("application/json"));
	Request.TimeoutSeconds = 15.0f;

	FMcpHttpResponse Response;
	if (!McpExecuteHttp(Request, Response, OutError))
	{
		return false;
	}
	if (Response.StatusCode != 200)
	{
		OutError = FMcpError::Make(
			EMcpErrorKind::Discovery,
			TEXT("protected_resource_metadata_unavailable"),
			FString::Printf(TEXT("Protected-resource metadata request failed with HTTP %d"), Response.StatusCode));
		return false;
	}

	TSharedPtr<FJsonObject> Json;
	if (!McpJson::ParseObject(Response.Body, Json))
	{
		OutError = FMcpError::Make(
			EMcpErrorKind::Discovery,
			TEXT("invalid_protected_resource_metadata"),
			TEXT("Protected-resource metadata response is not a JSON object"));
		return false;
	}

	FString Resource;
	if (!Json->TryGetStringField(TEXT("resource"), Resource) || Resource.IsEmpty())
	{
		OutError = FMcpError::Make(
			EMcpErrorKind::Discovery,
			TEXT("invalid_protected_resource_metadata"),
			TEXT("Protected-resource metadata is missing resource"));
		return false;
	}

	const TArray<TSharedPtr<FJsonValue>>* AuthorizationServers = nullptr;
	if (!Json->TryGetArrayField(TEXT("authorization_servers"), AuthorizationServers) || AuthorizationServers == nullptr || AuthorizationServers->Num() == 0)
	{
		OutError = FMcpError::Make(
			EMcpErrorKind::Discovery,
			TEXT("invalid_protected_resource_metadata"),
			TEXT("Protected-resource metadata is missing authorization_servers"));
		return false;
	}

	OutMetadata.Resource = Resource;
	for (const TSharedPtr<FJsonValue>& Value : *AuthorizationServers)
	{
		FString Server;
		if (Value.IsValid() && Value->TryGetString(Server) && !Server.IsEmpty())
		{
			if (!McpValidateEndpointUrl(Server, bAllowLoopback, OutError))
			{
				return false;
			}
			OutMetadata.AuthorizationServers.Add(Server);
		}
	}
	if (OutMetadata.AuthorizationServers.Num() == 0)
	{
		OutError = FMcpError::Make(
			EMcpErrorKind::Discovery,
			TEXT("invalid_protected_resource_metadata"),
			TEXT("Protected-resource metadata does not advertise an authorization server"));
		return false;
	}

	const TArray<TSharedPtr<FJsonValue>>* Scopes = nullptr;
	if (Json->TryGetArrayField(TEXT("scopes_supported"), Scopes) && Scopes != nullptr)
	{
		for (const TSharedPtr<FJsonValue>& Value : *Scopes)
		{
			FString Scope;
			if (Value.IsValid() && Value->TryGetString(Scope) && !Scope.IsEmpty())
			{
				OutMetadata.ScopesSupported.Add(Scope);
			}
		}
	}
	return true;
}

bool McpDiscoverAuthorizationServerMetadata(
	const FString& IssuerUrl,
	bool bAllowLoopback,
	FMcpAuthorizationServerMetadata& OutMetadata,
	FMcpError& OutError)
{
	OutMetadata = FMcpAuthorizationServerMetadata();

	FMcpParsedUrl Issuer;
	if (!McpValidateEndpointUrl(IssuerUrl, bAllowLoopback, OutError, &Issuer))
	{
		return false;
	}

	FString Path = Issuer.Path;
	while (Path.EndsWith(TEXT("/")))
	{
		Path.LeftChopInline(1);
	}

	TArray<FString> Candidates;
	if (Path.IsEmpty())
	{
		Candidates.Add(Issuer.Origin() + TEXT("/.well-known/oauth-authorization-server"));
	}
	else
	{
		Candidates.Add(Issuer.Origin() + Path + TEXT("/.well-known/oauth-authorization-server"));
		Candidates.Add(Issuer.Origin() + TEXT("/.well-known/oauth-authorization-server") + Path);
	}

	for (const FString& Candidate : Candidates)
	{
		if (!McpValidateEndpointUrl(Candidate, bAllowLoopback, OutError))
		{
			return false;
		}

		FMcpHttpRequest Request;
		Request.Method = TEXT("GET");
		Request.Url = Candidate;
		Request.Headers.Add(TEXT("Accept"), TEXT("application/json"));
		Request.TimeoutSeconds = 15.0f;

		FMcpHttpResponse Response;
		if (!McpExecuteHttp(Request, Response, OutError))
		{
			return false;
		}
		if (Response.StatusCode != 200)
		{
			continue;
		}

		TSharedPtr<FJsonObject> Json;
		if (!McpJson::ParseObject(Response.Body, Json))
		{
			continue;
		}

		FMcpAuthorizationServerMetadata Metadata;
		FString RegistrationEndpoint;
		if (!Json->TryGetStringField(TEXT("issuer"), Metadata.Issuer) || Metadata.Issuer.IsEmpty())
		{
			continue;
		}
		if (!Json->TryGetStringField(TEXT("authorization_endpoint"), Metadata.AuthorizationEndpoint) || Metadata.AuthorizationEndpoint.IsEmpty())
		{
			continue;
		}
		if (!Json->TryGetStringField(TEXT("token_endpoint"), Metadata.TokenEndpoint) || Metadata.TokenEndpoint.IsEmpty())
		{
			continue;
		}
		if (!McpValidateEndpointUrl(Metadata.AuthorizationEndpoint, bAllowLoopback, OutError))
		{
			return false;
		}
		if (!McpValidateEndpointUrl(Metadata.TokenEndpoint, bAllowLoopback, OutError))
		{
			return false;
		}
		if (Json->TryGetStringField(TEXT("registration_endpoint"), RegistrationEndpoint) && !RegistrationEndpoint.IsEmpty())
		{
			if (!McpValidateEndpointUrl(RegistrationEndpoint, bAllowLoopback, OutError))
			{
				return false;
			}
			Metadata.RegistrationEndpoint = RegistrationEndpoint;
			Metadata.bSupportsDynamicRegistration = true;
		}

		OutMetadata = Metadata;
		return true;
	}

	OutError = FMcpError::Make(
		EMcpErrorKind::Discovery,
		TEXT("authorization_server_metadata_unavailable"),
		FString::Printf(TEXT("No valid OAuth authorization server metadata found for issuer %s"), *IssuerUrl));
	return false;
}
