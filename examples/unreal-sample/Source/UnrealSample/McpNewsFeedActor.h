// Copyright contributors to the MCP Multipass project (Apache 2.0).

#pragma once

#include "CoreMinimal.h"
#include "GameFramework/Actor.h"
#include "McpMultipass.h"
#include "McpBundledServer.h"
#include "McpNewsFeedActor.generated.h"

DECLARE_DYNAMIC_MULTICAST_DELEGATE_TwoParams(FMcpNewsFeedCompleted, bool, bSuccess, FString, Message);

/** Which feed the actor loads: posts (posts_list/posts_get) or GitHub repositories. */
UENUM(BlueprintType)
enum class EMcpFeedMode : uint8
{
	Posts UMETA(DisplayName = "Posts"),
	Repositories UMETA(DisplayName = "Repositories")
};

/** One post returned by the MCP server's posts tools, or one repository entry. */
USTRUCT(BlueprintType)
struct FMcpNewsPost
{
	GENERATED_BODY()

	UPROPERTY(BlueprintReadOnly, Category = "MCP News Feed")
	FString Id;

	UPROPERTY(BlueprintReadOnly, Category = "MCP News Feed")
	FString Title;

	UPROPERTY(BlueprintReadOnly, Category = "MCP News Feed")
	FString Date;

	UPROPERTY(BlueprintReadOnly, Category = "MCP News Feed")
	FString Summary;

	/** Markdown body; populated by OpenPost (posts_get). */
	UPROPERTY(BlueprintReadOnly, Category = "MCP News Feed")
	FString Body;
};

/**
 * In-game news feed backed by an MCP server (posts_list / posts_get tools).
 *   Connect()          - connect through the MCPMultipass plugin (anonymous or OAuth 2.1 + PKCE
 *                        with token vault reuse), then optionally load the feed.
 *   RefreshFeed()      - call posts_list and replace the feed entries.
 *   OpenPost(Index)    - call posts_get for one entry and expose its body.
 *   Disconnect()       - end the MCP session.
 * The URL defaults to http://127.0.0.1:8786/mcp and can be overridden with -mcpnewsurl=<url>.
 * Blocking SDK calls run on background threads; results are broadcast on the game thread.
 */
UCLASS()
class UNREALSAMPLE_API AMcpNewsFeedActor : public AActor
{
	GENERATED_BODY()

public:
	AMcpNewsFeedActor();

	/** Feed mode: Posts (default) or Repositories. Overridable with -mcpfeedmode=posts|repos. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "MCP News Feed")
	EMcpFeedMode FeedMode = EMcpFeedMode::Posts;

	/**
	 * MCP target exposing posts_list / posts_get (Posts mode) or a repository listing tool
	 * (Repositories mode). Overridable with -mcpnewsurl=<url>.
	 * In Repositories mode the default target is the GitHub profile ("github") unless this is
	 * set to a non-default value.
	 */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "MCP News Feed")
	FString NewsUrl = TEXT("http://127.0.0.1:8786/mcp");

	/** Per-connection isolation key; defaults to the URL when empty. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "MCP News Feed")
	FString ConnectionId = TEXT("newsfeed");

	/** Connect and load the feed automatically when the game starts. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "MCP News Feed")
	bool bAutoConnectOnBeginPlay = true;

	/** Load posts_list automatically after a successful Connect. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "MCP News Feed")
	bool bAutoFetchFeedOnConnect = true;

	/** Open the authorization URL in the system browser during OAuth (the URL is always logged). */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "MCP News Feed")
	bool bOpenBrowserOnAuthorize = true;

	UPROPERTY(BlueprintAssignable, Category = "MCP News Feed")
	FMcpNewsFeedCompleted OnConnectCompleted;

	UPROPERTY(BlueprintAssignable, Category = "MCP News Feed")
	FMcpNewsFeedCompleted OnFeedUpdated;

	UPROPERTY(BlueprintAssignable, Category = "MCP News Feed")
	FMcpNewsFeedCompleted OnPostOpened;

	UFUNCTION(BlueprintCallable, Category = "MCP News Feed")
	void Connect();

	UFUNCTION(BlueprintCallable, Category = "MCP News Feed")
	void RefreshFeed();

	UFUNCTION(BlueprintCallable, Category = "MCP News Feed")
	void OpenPost(int32 Index);

	UFUNCTION(BlueprintCallable, Category = "MCP News Feed")
	void Disconnect();

	UFUNCTION(BlueprintCallable, Category = "MCP News Feed")
	void SelectNext();

	UFUNCTION(BlueprintCallable, Category = "MCP News Feed")
	void SelectPrevious();

	UFUNCTION(BlueprintCallable, Category = "MCP News Feed")
	void OpenSelectedPost();

	UFUNCTION(BlueprintCallable, Category = "MCP News Feed")
	void ClosePost();

	UFUNCTION(BlueprintPure, Category = "MCP News Feed")
	int32 GetPostCount() const;

	UFUNCTION(BlueprintPure, Category = "MCP News Feed")
	FMcpNewsPost GetPost(int32 Index) const;

	UFUNCTION(BlueprintPure, Category = "MCP News Feed")
	int32 GetSelectedIndex() const;

	UFUNCTION(BlueprintPure, Category = "MCP News Feed")
	bool HasOpenedPost() const;

	UFUNCTION(BlueprintPure, Category = "MCP News Feed")
	FMcpNewsPost GetOpenedPost() const;

	UFUNCTION(BlueprintPure, Category = "MCP News Feed")
	EMcpFeedMode GetFeedMode() const;

	UFUNCTION(BlueprintPure, Category = "MCP News Feed")
	FString GetStatusText() const;

	UFUNCTION(BlueprintPure, Category = "MCP News Feed")
	bool IsBusy() const;

	UFUNCTION(BlueprintPure, Category = "MCP News Feed")
	bool IsConnected() const;

	/** Parses the posts_list JSON array text into post summaries. Also used by the smoke test. */
	UFUNCTION(BlueprintCallable, Category = "MCP News Feed")
	static bool ParsePostSummaries(const FString& JsonText, TArray<FMcpNewsPost>& OutPosts);

	/** Parses a posts_get JSON object text into a post including its body. */
	UFUNCTION(BlueprintCallable, Category = "MCP News Feed")
	static bool ParsePost(const FString& JsonText, FMcpNewsPost& OutPost);

	/**
	 * Parses a repository listing tool result into feed entries. Accepts a JSON array or an
	 * object wrapping one (repositories/repos/items/results/data). Maps name/full_name to
	 * Title, description to Summary and Body, updated_at/pushed_at to Date.
	 */
	UFUNCTION(BlueprintCallable, Category = "MCP News Feed")
	static bool ParseRepositorySummaries(const FString& JsonText, TArray<FMcpNewsPost>& OutRepos);

	/** Returns the first repository-listing tool present in Tools, or an empty string. */
	static FString FindRepositoryTool(const TArray<FMcpTool>& Tools);

protected:
	virtual void BeginPlay() override;
	virtual void EndPlay(const EEndPlayReason::Type EndPlayReason) override;

private:
	void HandleEnginePreExit();
	TSharedPtr<FMcpMultipass> GetOrCreateMultipass();
	FString EffectiveTarget() const;
	FString EffectiveConnectionId() const;
	bool TryBeginOperation(FString& OutError);
	void EndOperation();

	TSharedPtr<FMcpMultipass> Multipass;
	FString CommandLineNewsUrl;
	TAtomic<bool> bBusy{ false };
	TArray<FMcpNewsPost> Posts;
	int32 SelectedIndex = 0;
	bool bHasOpenedPost = false;
	FMcpNewsPost OpenedPost;
	bool bConnected = false;
	FString StatusText = TEXT("Not connected");
	FMcpBundledServer BundledServer;
	FDelegateHandle EnginePreExitHandle;
};
