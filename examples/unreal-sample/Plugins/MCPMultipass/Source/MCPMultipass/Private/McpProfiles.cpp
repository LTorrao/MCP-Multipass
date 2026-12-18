// Copyright contributors to the MCP Multipass project (Apache 2.0).

#include "McpProfiles.h"
#include "McpDiscovery.h"

FMcpConnectionProfile McpGetGithubProfile()
{
	FMcpConnectionProfile Profile;
	Profile.Id = TEXT("github");
	Profile.Name = TEXT("GitHub");
	Profile.Url = TEXT("https://api.githubcopilot.com/mcp/");
	Profile.Scopes = { TEXT("repo"), TEXT("read:user") };

	const FString ClientId = FPlatformMisc::GetEnvironmentVariable(TEXT("GITHUB_CLIENT_ID"));
	const FString ClientSecret = FPlatformMisc::GetEnvironmentVariable(TEXT("GITHUB_CLIENT_SECRET"));
	if (!ClientId.IsEmpty())
	{
		FMcpClientConfig Client;
		Client.ClientId = ClientId;
		Client.ClientSecret = ClientSecret;
		// Public client IDs (no secret) use the OAuth 2.0 Device Authorization Grant.
		Client.bUseDeviceFlow = ClientSecret.IsEmpty();
		Profile.Client = Client;
	}
	return Profile;
}

FMcpConnectionProfile McpGetNotionProfile()
{
	FMcpConnectionProfile Profile;
	Profile.Id = TEXT("notion");
	Profile.Name = TEXT("Notion");
	Profile.Url = TEXT("https://mcp.notion.com/mcp");
	Profile.Resource = TEXT("https://mcp.notion.com/mcp");
	Profile.Scopes = { TEXT("default") };
	return Profile;
}

bool McpGetGenericProfile(
	const FString& Url,
	FMcpConnectionProfile& OutProfile,
	FMcpError& OutError,
	const FString& Id,
	const FString& Name,
	bool bAllowLoopback)
{
	FMcpParsedUrl Parsed;
	if (!McpValidateEndpointUrl(Url, bAllowLoopback, OutError, &Parsed))
	{
		return false;
	}
	FMcpConnectionProfile Profile;
	Profile.Id = Id.IsEmpty() ? Url : Id;
	Profile.Name = Name.IsEmpty() ? Parsed.Host : Name;
	Profile.Url = Parsed.ToString();
	OutProfile = Profile;
	return true;
}

bool McpResolveProfile(const FString& Target, FMcpConnectionProfile& OutProfile, FMcpError& OutError, bool bAllowLoopback)
{
	if (Target == TEXT("github"))
	{
		OutProfile = McpGetGithubProfile();
		return true;
	}
	if (Target == TEXT("notion"))
	{
		OutProfile = McpGetNotionProfile();
		return true;
	}
	if (Target.StartsWith(TEXT("http://"), ESearchCase::IgnoreCase) || Target.StartsWith(TEXT("https://"), ESearchCase::IgnoreCase))
	{
		return McpGetGenericProfile(Target, OutProfile, OutError, FString(), FString(), bAllowLoopback);
	}
	OutError = FMcpError::Make(EMcpErrorKind::InvalidArgument, TEXT("unknown_profile"), FString::Printf(TEXT("Unknown connection profile: %s"), *Target));
	return false;
}
