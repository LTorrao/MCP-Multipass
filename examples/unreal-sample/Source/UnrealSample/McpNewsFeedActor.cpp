// Copyright contributors to the MCP Multipass project (Apache 2.0).

#include "McpNewsFeedActor.h"
#include "Components/SceneComponent.h"
#include "HAL/PlatformProcess.h"
#include "McpJson.h"
#include "McpProfiles.h"
#include "Async/Async.h"
#include "Misc/CommandLine.h"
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

} // namespace

AMcpNewsFeedActor::AMcpNewsFeedActor()
{
	PrimaryActorTick.bCanEverTick = false;
	RootComponent = CreateDefaultSubobject<USceneComponent>(TEXT("Root"));
}

void AMcpNewsFeedActor::BeginPlay()
{
	Super::BeginPlay();

	FString CommandLineUrl;
	if (FParse::Value(FCommandLine::Get(), TEXT("mcpnewsurl="), CommandLineUrl) && !CommandLineUrl.IsEmpty())
	{
		NewsUrl = CommandLineUrl;
	}

	// The headless smoke test runs its own connections; avoid duplicate work and log noise.
	FString SmokeTarget;
	const bool bSmokeTest = FParse::Value(FCommandLine::Get(), TEXT("mcpsmoketest="), SmokeTarget);
	if (bAutoConnectOnBeginPlay && !bSmokeTest)
	{
		Connect();
	}
}

TSharedPtr<FMcpMultipass> AMcpNewsFeedActor::GetOrCreateMultipass()
{
	if (Multipass.IsValid())
	{
		return Multipass;
	}

	const bool bOpenBrowser = bOpenBrowserOnAuthorize;
	FMcpMultipassOptions Options;
	Options.AppName = TEXT("UnrealSample");
	Options.bAllowLoopback = true;
	Options.bAutoOpenBrowser = false;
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

	Multipass = MakeShared<FMcpMultipass>(Options);
	return Multipass;
}

FString AMcpNewsFeedActor::EffectiveConnectionId() const
{
	if (!ConnectionId.IsEmpty())
	{
		return ConnectionId;
	}
	return NewsUrl;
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

void AMcpNewsFeedActor::Connect()
{
	FString BusyError;
	if (!TryBeginOperation(BusyError))
	{
		OnConnectCompleted.Broadcast(false, BusyError);
		return;
	}

	StatusText = FString::Printf(TEXT("Connecting to %s..."), *NewsUrl);
	TSharedPtr<FMcpMultipass> MultipassPtr = GetOrCreateMultipass();
	const FString InUrl = NewsUrl;
	const FString InConnectionId = EffectiveConnectionId();
	const bool bFetchFeed = bAutoFetchFeedOnConnect;
	TWeakObjectPtr<AMcpNewsFeedActor> WeakThis(this);

	Async(EAsyncExecution::Thread, [WeakThis, MultipassPtr, InUrl, InConnectionId, bFetchFeed]()
	{
		bool bSuccess = false;
		FString Message;

		FMcpConnectionProfile Profile;
		FMcpError Error;
		if (!McpResolveProfile(InUrl, Profile, Error))
		{
			Message = Error.ToString();
		}
		else
		{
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
			TSharedPtr<FJsonObject> Arguments = McpJson::MakeObject();
			FMcpCallResult Result;
			FMcpError FeedError;
			if (!MultipassPtr->CallTool(InConnectionId, TEXT("posts_list"), Arguments, Result, FeedError))
			{
				FeedMessage = FeedError.ToString();
			}
			else if (Result.bIsError)
			{
				FeedMessage = FString::Printf(TEXT("Tool reported an error: %s"), *JoinResultText(Result));
			}
			else if (!ParsePostSummaries(JoinResultText(Result), FetchedPosts))
			{
				FeedMessage = TEXT("posts_list did not return a JSON array");
			}
			else
			{
				bFeedOk = true;
				FeedMessage = FString::Printf(TEXT("%d post(s) loaded"), FetchedPosts.Num());
			}
		}

		AsyncTask(ENamedThreads::GameThread, [WeakThis, bSuccess, Message, bFetchFeed, bFeedOk, FeedMessage, FetchedPosts]()
		{
			AMcpNewsFeedActor* Actor = WeakThis.Get();
			if (!Actor)
			{
				return;
			}
			Actor->EndOperation();
			Actor->bConnected = bSuccess;
			Actor->StatusText = bSuccess
				? FString::Printf(TEXT("Connected: %s"), *Actor->NewsUrl)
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
					Actor->StatusText = FString::Printf(TEXT("Connected: %s - %d post(s)"), *Actor->NewsUrl, Actor->Posts.Num());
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
	TWeakObjectPtr<AMcpNewsFeedActor> WeakThis(this);

	Async(EAsyncExecution::Thread, [WeakThis, MultipassPtr, InConnectionId]()
	{
		bool bOk = false;
		FString Message;
		TArray<FMcpNewsPost> FetchedPosts;

		TSharedPtr<FJsonObject> Arguments = McpJson::MakeObject();
		FMcpCallResult Result;
		FMcpError Error;
		if (!MultipassPtr->CallTool(InConnectionId, TEXT("posts_list"), Arguments, Result, Error))
		{
			Message = Error.ToString();
		}
		else if (Result.bIsError)
		{
			Message = FString::Printf(TEXT("Tool reported an error: %s"), *JoinResultText(Result));
		}
		else if (!ParsePostSummaries(JoinResultText(Result), FetchedPosts))
		{
			Message = TEXT("posts_list did not return a JSON array");
		}
		else
		{
			bOk = true;
			Message = FString::Printf(TEXT("%d post(s) loaded"), FetchedPosts.Num());
		}

		AsyncTask(ENamedThreads::GameThread, [WeakThis, bOk, Message, FetchedPosts]()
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
				Actor->StatusText = FString::Printf(TEXT("Connected: %s - %d post(s)"), *Actor->NewsUrl, Actor->Posts.Num());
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
