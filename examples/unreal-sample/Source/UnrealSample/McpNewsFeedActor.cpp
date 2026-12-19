// Copyright contributors to the MCP Multipass project (Apache 2.0).

#include "McpNewsFeedActor.h"
#include "Components/SceneComponent.h"
#include "HAL/PlatformProcess.h"
#include "HAL/PlatformMisc.h"
#include "McpJson.h"
#include "McpProfiles.h"
#include "Async/Async.h"
#include "Misc/CommandLine.h"
#include "Misc/ConfigCacheIni.h"
#include "Misc/CoreDelegates.h"
#include "Misc/Parse.h"

namespace
{

FString JoinResultText(const FMcpCallResult& Result)
{
	TArray<FString> Parts;
	for (const FMcpCallResult::FContentBlock& Block : Result.Content)
	{
		if (!Block.Text.IsEmpty())
		{
			Parts.Add(Block.Text);
		}
	}
	return FString::Join(Parts, TEXT("\n"));
}

bool ParseJsonValue(const FString& JsonText, TSharedPtr<FJsonValue>& OutValue)
{
	OutValue.Reset();
	if (JsonText.IsEmpty())
	{
		return false;
	}
	TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(JsonText);
	TSharedPtr<FJsonValue> Parsed;
	if (!FJsonSerializer::Deserialize(Reader, Parsed) || !Parsed.IsValid())
	{
		return false;
	}
	OutValue = Parsed;
	return true;
}

FString ReadStringField(const TSharedPtr<FJsonObject>& Object, const TCHAR* Field)
{
	FString Value;
	if (Object.IsValid())
	{
		Object->TryGetStringField(Field, Value);
	}
	return Value;
}

const TArray<TSharedPtr<FJsonValue>>* FindArrayField(const TSharedPtr<FJsonObject>& Object, const TCHAR* Field)
{
	if (!Object.IsValid())
	{
		return nullptr;
	}
	const TArray<TSharedPtr<FJsonValue>>* Array = nullptr;
	if (Object->TryGetArrayField(Field, Array) && Array != nullptr)
	{
		return Array;
	}
	return nullptr;
}

const TArray<TSharedPtr<FJsonValue>>* ExtractItemArray(const TSharedPtr<FJsonValue>& Root)
{
	if (!Root.IsValid())
	{
		return nullptr;
	}
	if (Root->Type == EJson::Array)
	{
		return &Root->AsArray();
	}
	if (Root->Type != EJson::Object)
	{
		return nullptr;
	}

	static const TCHAR* WrapperFields[] = { TEXT("repositories"), TEXT("repos"), TEXT("items"), TEXT("results"), TEXT("result"), TEXT("data") };
	const TSharedPtr<FJsonObject> Object = Root->AsObject();
	for (const TCHAR* Field : WrapperFields)
	{
		if (const TArray<TSharedPtr<FJsonValue>>* Array = FindArrayField(Object, Field))
		{
			return Array;
		}
	}
	if (Object.IsValid() && Object->HasTypedField<EJson::Object>(TEXT("data")))
	{
		const TSharedPtr<FJsonObject> DataObject = Object->GetObjectField(TEXT("data"));
		for (const TCHAR* Field : WrapperFields)
		{
			if (const TArray<TSharedPtr<FJsonValue>>* Array = FindArrayField(DataObject, Field))
			{
				return Array;
			}
		}
	}
	return nullptr;
}

bool LoadPostsFeed(const TSharedPtr<FMcpMultipass>& MultipassPtr, const FString& ConnectionId, TArray<FMcpNewsPost>& OutPosts, FString& OutMessage)
{
	TSharedPtr<FJsonObject> Arguments = McpJson::MakeObject();
	FMcpCallResult Result;
	FMcpError Error;
	if (!MultipassPtr->CallTool(ConnectionId, TEXT("posts_list"), Arguments, Result, Error))
	{
		OutMessage = Error.ToString();
		return false;
	}
	if (Result.bIsError)
	{
		OutMessage = FString::Printf(TEXT("Tool reported an error: %s"), *JoinResultText(Result));
		return false;
	}
	if (!AMcpNewsFeedActor::ParsePostSummaries(JoinResultText(Result), OutPosts))
	{
		OutMessage = TEXT("posts_list did not return a JSON array");
		return false;
	}
	OutMessage = FString::Printf(TEXT("%d post(s) loaded"), OutPosts.Num());
	return true;
}

bool HasTool(const TArray<FMcpTool>& Tools, const TCHAR* Name)
{
	for (const FMcpTool& Tool : Tools)
	{
		if (Tool.Name == Name)
		{
			return true;
		}
	}
	return false;
}

bool ResolveSignedInLogin(const TSharedPtr<FMcpMultipass>& MultipassPtr, const FString& ConnectionId, const TArray<FMcpTool>& Tools, FString& OutLogin, FString& OutMessage)
{
	if (!HasTool(Tools, TEXT("get_me")))
	{
		OutMessage = TEXT("search_repositories is available but get_me is not, so the signed-in login is unknown");
		return false;
	}
	TSharedPtr<FJsonObject> Arguments = McpJson::MakeObject();
	FMcpCallResult Result;
	FMcpError Error;
	if (!MultipassPtr->CallTool(ConnectionId, TEXT("get_me"), Arguments, Result, Error))
	{
		OutMessage = FString::Printf(TEXT("get_me failed: %s"), *Error.ToString());
		return false;
	}
	if (Result.bIsError)
	{
		OutMessage = FString::Printf(TEXT("get_me reported an error: %s"), *JoinResultText(Result));
		return false;
	}
	TSharedPtr<FJsonValue> Root;
	if (!ParseJsonValue(JoinResultText(Result), Root) || Root->Type != EJson::Object)
	{
		OutMessage = TEXT("get_me did not return a JSON object");
		return false;
	}
	OutLogin = ReadStringField(Root->AsObject(), TEXT("login"));
	if (OutLogin.IsEmpty())
	{
		OutMessage = TEXT("get_me response did not include a login");
		return false;
	}
	return true;
}

bool LoadRepositoriesFeed(const TSharedPtr<FMcpMultipass>& MultipassPtr, const FString& ConnectionId, TArray<FMcpNewsPost>& OutRepos, FString& OutMessage)
{
	TArray<FMcpTool> Tools;
	FMcpError Error;
	if (!MultipassPtr->ListTools(ConnectionId, Tools, Error))
	{
		OutMessage = FString::Printf(TEXT("tools/list failed: %s"), *Error.ToString());
		return false;
	}
	FString ToolName = AMcpNewsFeedActor::FindRepositoryTool(Tools);
	bool bUseSearch = false;
	if (ToolName.IsEmpty() && HasTool(Tools, TEXT("search_repositories")))
	{
		ToolName = TEXT("search_repositories");
		bUseSearch = true;
	}
	if (ToolName.IsEmpty())
	{
		OutMessage = TEXT("No repository listing tool found (looked for list_repositories, list_repos, repos_list, list_user_repositories, search_repositories)");
		return false;
	}

	TSharedPtr<FJsonObject> Arguments = McpJson::MakeObject();
	if (bUseSearch)
	{
		FString Login;
		if (!ResolveSignedInLogin(MultipassPtr, ConnectionId, Tools, Login, OutMessage))
		{
			return false;
		}
		Arguments->SetStringField(TEXT("query"), FString::Printf(TEXT("user:%s"), *Login));
		// GitHub returns 30 items per page by default; ask for the maximum page size.
		Arguments->SetNumberField(TEXT("per_page"), 100);
	}

	FMcpCallResult Result;
	if (!MultipassPtr->CallTool(ConnectionId, ToolName, Arguments, Result, Error))
	{
		OutMessage = Error.ToString();
		return false;
	}
	if (Result.bIsError)
	{
		OutMessage = FString::Printf(TEXT("Tool reported an error: %s"), *JoinResultText(Result));
		return false;
	}
	if (!AMcpNewsFeedActor::ParseRepositorySummaries(JoinResultText(Result), OutRepos))
	{
		OutMessage = FString::Printf(TEXT("%s did not return a repository JSON array"), *ToolName);
		return false;
	}
	OutMessage = FString::Printf(TEXT("%d repo(s) loaded via %s"), OutRepos.Num(), *ToolName);
	return true;
}

} // namespace

AMcpNewsFeedActor::AMcpNewsFeedActor()
{
	PrimaryActorTick.bCanEverTick = false;
	RootComponent = CreateDefaultSubobject<USceneComponent>(TEXT("Root"));
}

bool AMcpNewsFeedActor::IsPlaceholderClientId(const FString& Value)
{
	const FString Trimmed = Value.TrimStartAndEnd();
	return Trimmed.IsEmpty()
		|| Trimmed.Equals(TEXT("YOUR_GITHUB_OAUTH_APP_CLIENT_ID"), ESearchCase::IgnoreCase)
		|| Trimmed.StartsWith(TEXT("YOUR_"), ESearchCase::IgnoreCase)
		|| Trimmed.StartsWith(TEXT("REPLACE"), ESearchCase::IgnoreCase)
		|| Trimmed.Contains(TEXT("PLACEHOLDER"), ESearchCase::IgnoreCase);
}

FString AMcpNewsFeedActor::ResolveConfiguredGithubClientId() const
{
	if (!IsPlaceholderClientId(CommandLineClientId))
	{
		return CommandLineClientId.TrimStartAndEnd();
	}
	FString ConfigValue;
	if (GConfig != nullptr && GConfig->GetString(TEXT("McpMultipass"), TEXT("GithubClientId"), ConfigValue, GGameIni))
	{
		if (!IsPlaceholderClientId(ConfigValue))
		{
			return ConfigValue.TrimStartAndEnd();
		}
	}
	return FString();
}

FString AMcpNewsFeedActor::ResolveGithubClientId() const
{
	const FString Configured = ResolveConfiguredGithubClientId();
	if (!Configured.IsEmpty())
	{
		return Configured;
	}
	const FString EnvValue = FPlatformMisc::GetEnvironmentVariable(TEXT("GITHUB_CLIENT_ID"));
	return IsPlaceholderClientId(EnvValue) ? FString() : EnvValue.TrimStartAndEnd();
}

FString AMcpNewsFeedActor::ResolveOAuthHost() const
{
	FString Host = CommandLineOAuthHost.TrimStartAndEnd();
	if (Host.IsEmpty())
	{
		Host = FPlatformMisc::GetEnvironmentVariable(TEXT("MCP_OAUTH_HOST")).TrimStartAndEnd();
	}
	if (Host.IsEmpty())
	{
		return FString();
	}
	if (!Host.StartsWith(TEXT("http://"), ESearchCase::IgnoreCase) && !Host.StartsWith(TEXT("https://"), ESearchCase::IgnoreCase))
	{
		Host = TEXT("https://") + Host;
	}
	while (Host.EndsWith(TEXT("/")))
	{
		Host.LeftChopInline(1);
	}
	return Host;
}

void AMcpNewsFeedActor::BeginPlay()
{
	Super::BeginPlay();

	FString CommandLineMode;
	if (FParse::Value(FCommandLine::Get(), TEXT("mcpfeedmode="), CommandLineMode) && !CommandLineMode.IsEmpty())
	{
		if (CommandLineMode.Equals(TEXT("repos"), ESearchCase::IgnoreCase) || CommandLineMode.Equals(TEXT("repositories"), ESearchCase::IgnoreCase))
		{
			FeedMode = EMcpFeedMode::Repositories;
		}
		else if (CommandLineMode.Equals(TEXT("posts"), ESearchCase::IgnoreCase))
		{
			FeedMode = EMcpFeedMode::Posts;
		}
		else
		{
			UE_LOG(LogTemp, Warning, TEXT("MCP News Feed: unknown -mcpfeedmode=%s (expected posts or repos); keeping %s"), *CommandLineMode, FeedMode == EMcpFeedMode::Repositories ? TEXT("repos") : TEXT("posts"));
		}
	}

	FString CommandLineUrl;
	if (FParse::Value(FCommandLine::Get(), TEXT("mcpnewsurl="), CommandLineUrl) && !CommandLineUrl.IsEmpty())
	{
		NewsUrl = CommandLineUrl;
		CommandLineNewsUrl = CommandLineUrl;
	}
	FParse::Value(FCommandLine::Get(), TEXT("mcpclientid="), CommandLineClientId);
	FParse::Value(FCommandLine::Get(), TEXT("mcpoauthhost="), CommandLineOAuthHost);

	// Default Repositories mode targets GitHub; without a public client ID fall back cleanly to the local posts feed.
	if (FeedMode == EMcpFeedMode::Repositories && EffectiveTarget() == TEXT("github") && ResolveGithubClientId().IsEmpty())
	{
		FeedMode = EMcpFeedMode::Posts;
		NoticeText = TEXT("No GitHub client ID configured; using the local posts feed. Set [McpMultipass] GithubClientId in Config/DefaultGame.ini or launch with -mcpclientid=<id>.");
		StatusText = NoticeText;
		UE_LOG(LogTemp, Warning, TEXT("MCP News Feed: %s"), *NoticeText);
	}

	// The headless smoke test runs its own connections; avoid duplicate work and log noise.
	FString SmokeTarget;
	const bool bSmokeTest = FParse::Value(FCommandLine::Get(), TEXT("mcpsmoketest="), SmokeTarget);
	if (bAutoConnectOnBeginPlay && !bSmokeTest)
	{
		const FString Target = EffectiveTarget();
		if (FMcpBundledServer::IsDefaultLocalTarget(Target))
		{
			FString ServerMessage;
			if (BundledServer.EnsureRunning(Target, ServerMessage))
			{
				UE_LOG(LogTemp, Display, TEXT("MCP News Feed: %s"), *ServerMessage);
			}
			else
			{
				UE_LOG(LogTemp, Warning, TEXT("MCP News Feed: %s"), *ServerMessage);
				StatusText = ServerMessage;
			}
		}
		EnginePreExitHandle = FCoreDelegates::OnEnginePreExit.AddUObject(this, &AMcpNewsFeedActor::HandleEnginePreExit);
		Connect();
	}
}

void AMcpNewsFeedActor::EndPlay(const EEndPlayReason::Type EndPlayReason)
{
	if (EnginePreExitHandle.IsValid())
	{
		FCoreDelegates::OnEnginePreExit.Remove(EnginePreExitHandle);
		EnginePreExitHandle.Reset();
	}
	BundledServer.Stop();
	Super::EndPlay(EndPlayReason);
}

void AMcpNewsFeedActor::HandleEnginePreExit()
{
	BundledServer.Stop();
}

TSharedPtr<FMcpMultipass> AMcpNewsFeedActor::GetOrCreateMultipass()
{
	if (Multipass.IsValid())
	{
		return Multipass;
	}

	const bool bOpenBrowser = bOpenBrowserOnAuthorize;
	TWeakObjectPtr<AMcpNewsFeedActor> WeakThis(this);
	FMcpMultipassOptions Options;
	Options.AppName = TEXT("UnrealSample");
	Options.bAllowLoopback = true;
	Options.bAutoOpenBrowser = false;
	const FString OAuthHost = ResolveOAuthHost();
	if (!OAuthHost.IsEmpty())
	{
		Options.DeviceAuthorizationEndpoint = OAuthHost + TEXT("/login/device/code");
		Options.DeviceTokenEndpoint = OAuthHost + TEXT("/login/oauth/access_token");
	}
	Options.OnAuthorizationUrl = [bOpenBrowser](const FString& AuthorizationUrl)
	{
		UE_LOG(LogTemp, Display, TEXT("MCP Multipass: open this URL to authorize: %s"), *AuthorizationUrl);
		if (bOpenBrowser)
		{
			const FString UrlCopy = AuthorizationUrl;
			AsyncTask(ENamedThreads::GameThread, [UrlCopy]()
			{
				FPlatformProcess::LaunchURL(*UrlCopy, nullptr, nullptr);
			});
		}
	};
	Options.OnDeviceAuthorization = [WeakThis, bOpenBrowser](const FMcpDeviceAuthorization& Authorization)
	{
		// Never log DeviceCode; only the user-facing code and verification URL.
		AsyncTask(ENamedThreads::GameThread, [WeakThis, bOpenBrowser, Authorization]()
		{
			AMcpNewsFeedActor* Actor = WeakThis.Get();
			if (!Actor)
			{
				return;
			}
			Actor->bAwaitingDeviceAuthorization = true;
			Actor->DeviceUserCode = Authorization.UserCode;
			Actor->DeviceVerificationUrl = Authorization.VerificationUri;
			Actor->DeviceVerificationUrlComplete = Authorization.VerificationUriComplete;
			Actor->StatusText = FString::Printf(TEXT("Authorize at %s with code %s"), *Actor->DeviceVerificationUrl, *Actor->DeviceUserCode);
			UE_LOG(LogTemp, Display, TEXT("MCP Multipass: device authorization: open %s and enter code %s"), *Actor->DeviceVerificationUrl, *Actor->DeviceUserCode);
			Actor->OnDeviceAuthorizationReady.Broadcast(Actor->DeviceUserCode, Actor->DeviceVerificationUrl);
			if (bOpenBrowser)
			{
				const FString OpenUrl = Actor->DeviceVerificationUrlComplete.IsEmpty()
					? Actor->DeviceVerificationUrl
					: Actor->DeviceVerificationUrlComplete;
				FPlatformProcess::LaunchURL(*OpenUrl, nullptr, nullptr);
			}
		});
	};

	Multipass = MakeShared<FMcpMultipass>(Options);
	return Multipass;
}

FString AMcpNewsFeedActor::EffectiveTarget() const
{
	if (!CommandLineNewsUrl.IsEmpty())
	{
		return CommandLineNewsUrl;
	}
	if (FeedMode == EMcpFeedMode::Repositories)
	{
		// Default to the GitHub profile unless NewsUrl was explicitly changed from the local default.
		if (NewsUrl != TEXT("http://127.0.0.1:8786/mcp"))
		{
			return NewsUrl;
		}
		return TEXT("github");
	}
	return NewsUrl;
}

FString AMcpNewsFeedActor::EffectiveConnectionId() const
{
	if (!ConnectionId.IsEmpty())
	{
		return ConnectionId;
	}
	return EffectiveTarget();
}

bool AMcpNewsFeedActor::TryBeginOperation(FString& OutError)
{
	if (bBusy.Exchange(true))
	{
		OutError = TEXT("An MCP news feed operation is already running");
		return false;
	}
	return true;
}

void AMcpNewsFeedActor::EndOperation()
{
	bBusy = false;
}

bool AMcpNewsFeedActor::ParsePostSummaries(const FString& JsonText, TArray<FMcpNewsPost>& OutPosts)
{
	OutPosts.Reset();
	TSharedPtr<FJsonValue> Root;
	if (!ParseJsonValue(JsonText, Root) || Root->Type != EJson::Array)
	{
		return false;
	}
	for (const TSharedPtr<FJsonValue>& Item : Root->AsArray())
	{
		if (!Item.IsValid() || Item->Type != EJson::Object)
		{
			continue;
		}
		const TSharedPtr<FJsonObject> Object = Item->AsObject();
		FMcpNewsPost Post;
		Post.Id = ReadStringField(Object, TEXT("id"));
		Post.Title = ReadStringField(Object, TEXT("title"));
		Post.Date = ReadStringField(Object, TEXT("date"));
		Post.Summary = ReadStringField(Object, TEXT("summary"));
		if (Post.Id.IsEmpty() || Post.Title.IsEmpty())
		{
			continue;
		}
		OutPosts.Add(MoveTemp(Post));
	}
	return true;
}

bool AMcpNewsFeedActor::ParsePost(const FString& JsonText, FMcpNewsPost& OutPost)
{
	TSharedPtr<FJsonValue> Root;
	if (!ParseJsonValue(JsonText, Root) || Root->Type != EJson::Object)
	{
		return false;
	}
	const TSharedPtr<FJsonObject> Object = Root->AsObject();
	OutPost = FMcpNewsPost();
	OutPost.Id = ReadStringField(Object, TEXT("id"));
	OutPost.Title = ReadStringField(Object, TEXT("title"));
	OutPost.Date = ReadStringField(Object, TEXT("date"));
	OutPost.Summary = ReadStringField(Object, TEXT("summary"));
	OutPost.Body = ReadStringField(Object, TEXT("body"));
	return !OutPost.Id.IsEmpty();
}

bool AMcpNewsFeedActor::ParseRepositorySummaries(const FString& JsonText, TArray<FMcpNewsPost>& OutRepos)
{
	OutRepos.Reset();
	TSharedPtr<FJsonValue> Root;
	if (!ParseJsonValue(JsonText, Root))
	{
		return false;
	}
	const TArray<TSharedPtr<FJsonValue>>* Items = ExtractItemArray(Root);
	if (Items == nullptr)
	{
		return false;
	}
	for (const TSharedPtr<FJsonValue>& Item : *Items)
	{
		if (!Item.IsValid() || Item->Type != EJson::Object)
		{
			continue;
		}
		const TSharedPtr<FJsonObject> Object = Item->AsObject();
		const FString Name = ReadStringField(Object, TEXT("name"));
		const FString FullName = ReadStringField(Object, TEXT("full_name"));
		const FString Title = !Name.IsEmpty() ? Name : FullName;
		if (Title.IsEmpty())
		{
			continue;
		}

		FMcpNewsPost Repo;
		Repo.Title = Title;
		Repo.Id = !FullName.IsEmpty() ? FullName : Title;
		Repo.Summary = ReadStringField(Object, TEXT("description"));
		Repo.Body = Repo.Summary;
		Repo.Date = ReadStringField(Object, TEXT("updated_at"));
		if (Repo.Date.IsEmpty())
		{
			Repo.Date = ReadStringField(Object, TEXT("pushed_at"));
		}
		OutRepos.Add(MoveTemp(Repo));
	}
	return true;
}

FString AMcpNewsFeedActor::FindRepositoryTool(const TArray<FMcpTool>& Tools)
{
	static const TCHAR* Candidates[] = { TEXT("list_repositories"), TEXT("list_repos"), TEXT("repos_list"), TEXT("list_user_repositories") };
	for (const TCHAR* Candidate : Candidates)
	{
		for (const FMcpTool& Tool : Tools)
		{
			if (Tool.Name == Candidate)
			{
				return Tool.Name;
			}
		}
	}
	return FString();
}

void AMcpNewsFeedActor::Connect()
{
	FString BusyError;
	if (!TryBeginOperation(BusyError))
	{
		OnConnectCompleted.Broadcast(false, BusyError);
		return;
	}

	const FString Target = EffectiveTarget();
	StatusText = FString::Printf(TEXT("Connecting to %s..."), *Target);
	bAwaitingDeviceAuthorization = false;
	DeviceUserCode.Reset();
	DeviceVerificationUrl.Reset();
	DeviceVerificationUrlComplete.Reset();
	const FString ConfiguredClientId = ResolveConfiguredGithubClientId();
	TSharedPtr<FMcpMultipass> MultipassPtr = GetOrCreateMultipass();
	const FString InUrl = Target;
	const FString InConnectionId = EffectiveConnectionId();
	const bool bFetchFeed = bAutoFetchFeedOnConnect;
	const EMcpFeedMode InMode = FeedMode;
	const bool bWaitForSpawnedServer = BundledServer.WasSpawned();
	TWeakObjectPtr<AMcpNewsFeedActor> WeakThis(this);

	Async(EAsyncExecution::Thread, [WeakThis, MultipassPtr, InUrl, InConnectionId, bFetchFeed, InMode, bWaitForSpawnedServer, ConfiguredClientId]()
	{
		bool bSuccess = false;
		FString Message;

		if (bWaitForSpawnedServer && !FMcpBundledServer::WaitForPort(TEXT("127.0.0.1"), 8786, 10.0))
		{
			UE_LOG(LogTemp, Warning, TEXT("MCP News Feed: bundled MCP server did not become ready on 127.0.0.1:8786 within 10s"));
		}

		FMcpConnectionProfile Profile;
		FMcpError Error;
		if (!McpResolveProfile(InUrl, Profile, Error))
		{
			Message = Error.ToString();
		}
		else
		{
			// CLI/config public client IDs use the device authorization grant (no client secret).
			if (InMode == EMcpFeedMode::Repositories && Profile.Id == TEXT("github") && !ConfiguredClientId.IsEmpty())
			{
				FMcpClientConfig Client;
				Client.ClientId = ConfiguredClientId;
				Client.bUseDeviceFlow = true;
				Profile.Client = Client;
			}
			FString ResolvedId;
			if (MultipassPtr->Connect(Profile, ResolvedId, Error, InConnectionId))
			{
				bSuccess = true;
				Message = FString::Printf(TEXT("Connected to %s as '%s'"), *Profile.Url, *ResolvedId);
			}
			else
			{
				Message = Error.ToString();
			}
		}

		bool bFeedOk = false;
		FString FeedMessage;
		TArray<FMcpNewsPost> FetchedPosts;
		if (bSuccess && bFetchFeed)
		{
			if (InMode == EMcpFeedMode::Repositories)
			{
				bFeedOk = LoadRepositoriesFeed(MultipassPtr, InConnectionId, FetchedPosts, FeedMessage);
			}
			else
			{
				bFeedOk = LoadPostsFeed(MultipassPtr, InConnectionId, FetchedPosts, FeedMessage);
			}
		}

		AsyncTask(ENamedThreads::GameThread, [WeakThis, bSuccess, Message, bFetchFeed, bFeedOk, FeedMessage, FetchedPosts, InMode]()
		{
			AMcpNewsFeedActor* Actor = WeakThis.Get();
			if (!Actor)
			{
				return;
			}
			Actor->EndOperation();
			Actor->bAwaitingDeviceAuthorization = false;
			Actor->DeviceUserCode.Reset();
			Actor->DeviceVerificationUrl.Reset();
			Actor->DeviceVerificationUrlComplete.Reset();
			Actor->bConnected = bSuccess;
			Actor->StatusText = bSuccess
				? FString::Printf(TEXT("Connected: %s"), *Actor->EffectiveTarget())
				: FString::Printf(TEXT("Connection failed: %s"), *Message);
			UE_LOG(LogTemp, Display, TEXT("MCP News Feed: %s"), *Message);
			Actor->OnConnectCompleted.Broadcast(bSuccess, Message);

			if (bSuccess && bFetchFeed)
			{
				if (bFeedOk)
				{
					Actor->Posts = FetchedPosts;
					Actor->SelectedIndex = 0;
					Actor->bHasOpenedPost = false;
					Actor->StatusText = InMode == EMcpFeedMode::Repositories
						? FString::Printf(TEXT("Connected: %s - %d repo(s)"), *Actor->EffectiveTarget(), Actor->Posts.Num())
						: FString::Printf(TEXT("Connected: %s - %d post(s)"), *Actor->EffectiveTarget(), Actor->Posts.Num());
				}
				else
				{
					Actor->StatusText = FString::Printf(TEXT("Feed failed: %s"), *FeedMessage);
				}
				UE_LOG(LogTemp, Display, TEXT("MCP News Feed: %s"), *FeedMessage);
				Actor->OnFeedUpdated.Broadcast(bFeedOk, FeedMessage);
			}
		});
	});
}

void AMcpNewsFeedActor::RefreshFeed()
{
	FString BusyError;
	if (!TryBeginOperation(BusyError))
	{
		OnFeedUpdated.Broadcast(false, BusyError);
		return;
	}
	if (!Multipass.IsValid() || !Multipass->IsConnected(EffectiveConnectionId()))
	{
		EndOperation();
		const FString Message = TEXT("Not connected; call Connect first");
		StatusText = Message;
		OnFeedUpdated.Broadcast(false, Message);
		return;
	}

	TSharedPtr<FMcpMultipass> MultipassPtr = Multipass;
	const FString InConnectionId = EffectiveConnectionId();
	const EMcpFeedMode InMode = FeedMode;
	TWeakObjectPtr<AMcpNewsFeedActor> WeakThis(this);

	Async(EAsyncExecution::Thread, [WeakThis, MultipassPtr, InConnectionId, InMode]()
	{
		bool bOk = false;
		FString Message;
		TArray<FMcpNewsPost> FetchedPosts;

		if (InMode == EMcpFeedMode::Repositories)
		{
			bOk = LoadRepositoriesFeed(MultipassPtr, InConnectionId, FetchedPosts, Message);
		}
		else
		{
			bOk = LoadPostsFeed(MultipassPtr, InConnectionId, FetchedPosts, Message);
		}

		AsyncTask(ENamedThreads::GameThread, [WeakThis, bOk, Message, FetchedPosts, InMode]()
		{
			AMcpNewsFeedActor* Actor = WeakThis.Get();
			if (!Actor)
			{
				return;
			}
			Actor->EndOperation();
			if (bOk)
			{
				Actor->Posts = FetchedPosts;
				Actor->SelectedIndex = 0;
				Actor->bHasOpenedPost = false;
				Actor->StatusText = InMode == EMcpFeedMode::Repositories
					? FString::Printf(TEXT("Connected: %s - %d repo(s)"), *Actor->EffectiveTarget(), Actor->Posts.Num())
					: FString::Printf(TEXT("Connected: %s - %d post(s)"), *Actor->EffectiveTarget(), Actor->Posts.Num());
			}
			else
			{
				Actor->StatusText = FString::Printf(TEXT("Feed failed: %s"), *Message);
			}
			UE_LOG(LogTemp, Display, TEXT("MCP News Feed: %s"), *Message);
			Actor->OnFeedUpdated.Broadcast(bOk, Message);
		});
	});
}

void AMcpNewsFeedActor::OpenPost(int32 Index)
{
	if (!Posts.IsValidIndex(Index))
	{
		const FString Message = FString::Printf(TEXT("No post at index %d"), Index);
		OnPostOpened.Broadcast(false, Message);
		return;
	}

	if (FeedMode == EMcpFeedMode::Repositories)
	{
		// Repository entries already carry their description; open locally without another tool call.
		SelectedIndex = Index;
		OpenedPost = Posts[Index];
		if (OpenedPost.Body.IsEmpty())
		{
			OpenedPost.Body = OpenedPost.Summary;
		}
		bHasOpenedPost = true;
		const FString Message = FString::Printf(TEXT("Opened '%s'"), *OpenedPost.Title);
		UE_LOG(LogTemp, Display, TEXT("MCP News Feed: %s"), *Message);
		OnPostOpened.Broadcast(true, Message);
		return;
	}

	FString BusyError;
	if (!TryBeginOperation(BusyError))
	{
		OnPostOpened.Broadcast(false, BusyError);
		return;
	}
	if (!Multipass.IsValid() || !Multipass->IsConnected(EffectiveConnectionId()))
	{
		EndOperation();
		const FString Message = TEXT("Not connected; call Connect first");
		OnPostOpened.Broadcast(false, Message);
		return;
	}

	TSharedPtr<FMcpMultipass> MultipassPtr = Multipass;
	const FString InConnectionId = EffectiveConnectionId();
	const FString PostId = Posts[Index].Id;
	const int32 InIndex = Index;
	TWeakObjectPtr<AMcpNewsFeedActor> WeakThis(this);

	Async(EAsyncExecution::Thread, [WeakThis, MultipassPtr, InConnectionId, PostId, InIndex]()
	{
		bool bOk = false;
		FString Message;
		FMcpNewsPost Opened;

		TSharedPtr<FJsonObject> Arguments = McpJson::MakeObject();
		Arguments->SetStringField(TEXT("id"), PostId);
		FMcpCallResult Result;
		FMcpError Error;
		if (!MultipassPtr->CallTool(InConnectionId, TEXT("posts_get"), Arguments, Result, Error))
		{
			Message = Error.ToString();
		}
		else if (Result.bIsError)
		{
			Message = FString::Printf(TEXT("Tool reported an error: %s"), *JoinResultText(Result));
		}
		else if (!ParsePost(JoinResultText(Result), Opened))
		{
			Message = TEXT("posts_get did not return a post JSON object");
		}
		else
		{
			bOk = true;
			Message = FString::Printf(TEXT("Opened '%s' (%d-char body)"), *Opened.Title, Opened.Body.Len());
		}

		AsyncTask(ENamedThreads::GameThread, [WeakThis, bOk, Message, Opened, InIndex]()
		{
			AMcpNewsFeedActor* Actor = WeakThis.Get();
			if (!Actor)
			{
				return;
			}
			Actor->EndOperation();
			if (bOk)
			{
				Actor->SelectedIndex = InIndex;
				Actor->OpenedPost = Opened;
				Actor->bHasOpenedPost = true;
			}
			UE_LOG(LogTemp, Display, TEXT("MCP News Feed: %s"), *Message);
			Actor->OnPostOpened.Broadcast(bOk, Message);
		});
	});
}

void AMcpNewsFeedActor::Disconnect()
{
	if (Multipass.IsValid())
	{
		Multipass->Disconnect(EffectiveConnectionId());
	}
	bConnected = false;
	bHasOpenedPost = false;
	StatusText = TEXT("Disconnected");
}

void AMcpNewsFeedActor::SignOut()
{
	FString BusyError;
	if (!TryBeginOperation(BusyError))
	{
		OnFeedUpdated.Broadcast(false, BusyError);
		return;
	}

	TSharedPtr<FMcpMultipass> MultipassPtr = GetOrCreateMultipass();
	const FString InConnectionId = EffectiveConnectionId();
	const EMcpFeedMode InMode = FeedMode;
	TWeakObjectPtr<AMcpNewsFeedActor> WeakThis(this);

	Async(EAsyncExecution::Thread, [WeakThis, MultipassPtr, InConnectionId, InMode]()
	{
		FMcpError Error;
		MultipassPtr->Disconnect(InConnectionId);
		const bool bDeleted = MultipassPtr->GetVault().DeleteTokens(InConnectionId, Error);
		const FString Message = bDeleted
			? (InMode == EMcpFeedMode::Repositories ? TEXT("Signed out of GitHub") : TEXT("Disconnected and signed out"))
			: FString::Printf(TEXT("Signed out; could not remove stored token: %s"), *Error.ToString());

		AsyncTask(ENamedThreads::GameThread, [WeakThis, bDeleted, Message]()
		{
			AMcpNewsFeedActor* Actor = WeakThis.Get();
			if (!Actor)
			{
				return;
			}
			Actor->EndOperation();
			Actor->bConnected = false;
			Actor->bAwaitingDeviceAuthorization = false;
			Actor->DeviceUserCode.Reset();
			Actor->DeviceVerificationUrl.Reset();
			Actor->DeviceVerificationUrlComplete.Reset();
			Actor->bHasOpenedPost = false;
			Actor->Posts.Reset();
			Actor->SelectedIndex = 0;
			Actor->StatusText = Message;
			UE_LOG(LogTemp, Display, TEXT("MCP News Feed: %s"), *Message);
			Actor->OnFeedUpdated.Broadcast(bDeleted, Message);
		});
	});
}

void AMcpNewsFeedActor::SelectNext()
{
	if (Posts.Num() > 0)
	{
		SelectedIndex = (SelectedIndex + 1) % Posts.Num();
	}
}

void AMcpNewsFeedActor::SelectPrevious()
{
	if (Posts.Num() > 0)
	{
		SelectedIndex = (SelectedIndex - 1 + Posts.Num()) % Posts.Num();
	}
}

void AMcpNewsFeedActor::OpenSelectedPost()
{
	OpenPost(SelectedIndex);
}

void AMcpNewsFeedActor::ClosePost()
{
	bHasOpenedPost = false;
}

int32 AMcpNewsFeedActor::GetPostCount() const
{
	return Posts.Num();
}

FMcpNewsPost AMcpNewsFeedActor::GetPost(int32 Index) const
{
	return Posts.IsValidIndex(Index) ? Posts[Index] : FMcpNewsPost();
}

int32 AMcpNewsFeedActor::GetSelectedIndex() const
{
	return SelectedIndex;
}

bool AMcpNewsFeedActor::HasOpenedPost() const
{
	return bHasOpenedPost;
}

FMcpNewsPost AMcpNewsFeedActor::GetOpenedPost() const
{
	return OpenedPost;
}

EMcpFeedMode AMcpNewsFeedActor::GetFeedMode() const
{
	return FeedMode;
}

FString AMcpNewsFeedActor::GetStatusText() const
{
	return StatusText;
}

bool AMcpNewsFeedActor::IsBusy() const
{
	return bBusy.Load();
}

bool AMcpNewsFeedActor::IsConnected() const
{
	return bConnected;
}

bool AMcpNewsFeedActor::IsSignedIn() const
{
	return bConnected;
}

bool AMcpNewsFeedActor::IsAwaitingDeviceAuthorization() const
{
	return bAwaitingDeviceAuthorization;
}

FString AMcpNewsFeedActor::GetDeviceUserCode() const
{
	return DeviceUserCode;
}

FString AMcpNewsFeedActor::GetDeviceVerificationUrl() const
{
	return DeviceVerificationUrl;
}

FString AMcpNewsFeedActor::GetNoticeText() const
{
	return NoticeText;
}
