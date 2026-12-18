// Copyright contributors to the MCP Multipass project (Apache 2.0).

#include "Modules/ModuleManager.h"
#include "Async/Async.h"
#include "Misc/CoreDelegates.h"
#include "Misc/Paths.h"
#include "HAL/FileManager.h"
#include "HAL/PlatformMisc.h"
#include "McpHttp.h"
#include "McpJson.h"
#include "McpMultipass.h"
#include "McpBundledServer.h"
#include "McpNewsFeedActor.h"
#include "McpProfiles.h"

namespace
{

FString SmokeVaultFilePath()
{
	return FPaths::Combine(FPaths::ProjectSavedDir(), TEXT("McpSmokeTest"), TEXT("vault.json"));
}

FString SmokeKeyFilePath()
{
	return FPaths::Combine(FPaths::ProjectSavedDir(), TEXT("McpSmokeTest"), TEXT("vault.key"));
}

} // namespace

/**
 * Optional headless smoke test. Launch with:
 *   -mcpsmoketest=<target> [-mcpclientid=<id> [-mcpclientsecret=<secret>]] [-mcpautoapprove]
 * where <target> is a profile name or MCP server URL. After engine init it runs
 * Connect -> ListTools -> CallTool("echo") on a background thread. With a pre-registered
 * client id and -mcpautoapprove it drives the full OAuth 2.1 + PKCE flow (including the
 * authorization redirect to the loopback callback) and additionally verifies token
 * refresh and vault reuse across a fresh instance. Logs "MCP SMOKE TEST PASS/FAIL".
 */
class FUnrealSampleModule : public FDefaultGameModuleImpl
{
public:
	virtual void StartupModule() override
	{
		FString Target;
		if (FParse::Value(FCommandLine::Get(), TEXT("mcpsmoketest="), Target) && !Target.IsEmpty())
		{
			SmokeTarget = Target;
			FParse::Value(FCommandLine::Get(), TEXT("mcpclientid="), SmokeClientId);
			FParse::Value(FCommandLine::Get(), TEXT("mcpclientsecret="), SmokeClientSecret);
			bAutoApprove = FParse::Param(FCommandLine::Get(), TEXT("mcpautoapprove"));
			FCoreDelegates::GetOnPostEngineInit().AddRaw(this, &FUnrealSampleModule::RunSmokeTest);
		}
	}

	virtual void ShutdownModule() override
	{
		FCoreDelegates::GetOnPostEngineInit().RemoveAll(this);
	}

private:
	void RunSmokeTest()
	{
		UE_LOG(LogTemp, Display, TEXT("MCP SMOKE TEST: starting against %s"), *SmokeTarget);

		const FString Target = SmokeTarget;
		const FString ClientId = SmokeClientId;
		const FString ClientSecret = SmokeClientSecret;
		const bool bAutoApproveLocal = bAutoApprove;

		Async(EAsyncExecution::Thread, [Target, ClientId, ClientSecret, bAutoApproveLocal]()
		{
			bool bPass = false;
			TArray<FString> Failures;

			FMcpBundledServer BundledServer;
			if (FMcpBundledServer::IsDefaultLocalTarget(Target))
			{
				FString ServerMessage;
				if (BundledServer.EnsureRunning(Target, ServerMessage))
				{
					UE_LOG(LogTemp, Display, TEXT("MCP SERVER AUTO-SPAWN: %s"), *ServerMessage);
					if (BundledServer.WasSpawned() && !FMcpBundledServer::WaitForPort(TEXT("127.0.0.1"), 8786, 10.0))
					{
						Failures.Add(TEXT("bundled MCP server did not become ready on 127.0.0.1:8786"));
					}
				}
				else
				{
					Failures.Add(FString::Printf(TEXT("MCP server auto-spawn failed: %s"), *ServerMessage));
				}
			}

			FMcpMultipassOptions Options;
			Options.AppName = TEXT("UnrealSample");
			Options.CallbackTimeoutSeconds = 60.0;
			Options.VaultFilePath = SmokeVaultFilePath();
			Options.VaultKeyFilePath = SmokeKeyFilePath();
			Options.bAutoOpenBrowser = false;
			Options.OnAuthorizationUrl = [bAutoApproveLocal](const FString& AuthorizationUrl)
			{
				UE_LOG(LogTemp, Display, TEXT("MCP SMOKE TEST: authorization URL: %s"), *AuthorizationUrl);
				if (bAutoApproveLocal)
				{
					// Drive the authorization redirect locally: the 302 to the loopback
					// callback is followed automatically by the engine HTTP stack.
					FMcpHttpRequest Request;
					Request.Method = TEXT("GET");
					Request.Url = AuthorizationUrl;
					Request.TimeoutSeconds = 30.0f;
					FMcpHttpResponse Response;
					FMcpError Error;
					if (!McpExecuteHttp(Request, Response, Error))
					{
						UE_LOG(LogTemp, Error, TEXT("MCP SMOKE TEST: auto-approve request failed: %s"), *Error.ToString());
					}
				}
			};

			const bool bAuthFlow = !ClientId.IsEmpty();

			// Always start the smoke test from a clean scratch vault under Saved/.
			IFileManager::Get().Delete(*SmokeVaultFilePath());
			IFileManager::Get().Delete(*SmokeKeyFilePath());

			FMcpMultipass Multipass(Options);

			FMcpConnectionProfile Profile;
			FMcpError Error;
			FString ConnectionId;
			TArray<FMcpTool> Tools;
			FMcpCallResult Result;

			if (!McpResolveProfile(Target, Profile, Error))
			{
				Failures.Add(FString::Printf(TEXT("profile resolution failed: %s"), *Error.ToString()));
			}
			else
			{
				if (bAuthFlow)
				{
					FMcpClientConfig Client;
					Client.ClientId = ClientId;
					Client.ClientSecret = ClientSecret;
					Profile.Client = Client;
				}

				if (!Multipass.Connect(Profile, ConnectionId, Error, TEXT("smoke")))
				{
					Failures.Add(FString::Printf(TEXT("connect failed: %s"), *Error.ToString()));
				}
				else
				{
					if (!Multipass.ListTools(ConnectionId, Tools, Error))
					{
						Failures.Add(FString::Printf(TEXT("tools/list failed: %s"), *Error.ToString()));
					}
					else if (!Tools.ContainsByPredicate([](const FMcpTool& Tool) { return Tool.Name == TEXT("echo"); }))
					{
						Failures.Add(TEXT("tools/list did not include the 'echo' tool"));
					}
					else
					{
						TSharedPtr<FJsonObject> Arguments = McpJson::MakeObject();
						Arguments->SetStringField(TEXT("message"), TEXT("hello from unreal"));
						if (!Multipass.CallTool(ConnectionId, TEXT("echo"), Arguments, Result, Error))
						{
							Failures.Add(FString::Printf(TEXT("tools/call failed: %s"), *Error.ToString()));
						}
						else if (Result.bIsError)
						{
							Failures.Add(TEXT("tools/call reported an error"));
						}
						else
						{
							TArray<FString> Parts;
							for (const FMcpCallResult::FContentBlock& Block : Result.Content)
							{
								Parts.Add(Block.Text);
							}
							const FString Text = FString::Join(Parts, TEXT("\n"));
							if (!Text.Contains(TEXT("hello from unreal")))
							{
								Failures.Add(FString::Printf(TEXT("echo tool did not return the message: %s"), *Text));
							}
						}
					}

					// News-feed assertion: posts_list -> posts_get through the same connection,
					// parsed with the helpers the in-game news feed uses.
					const bool bHasPostsTool = Tools.ContainsByPredicate([](const FMcpTool& Tool) { return Tool.Name == TEXT("posts_list"); });
					if (!bHasPostsTool)
					{
						UE_LOG(LogTemp, Display, TEXT("MCP NEWS FEED: skipped (server has no posts_list tool)"));
					}
					else
					{
						TSharedPtr<FJsonObject> FeedArguments = McpJson::MakeObject();
						FMcpCallResult FeedResult;
						FMcpError FeedError;
						TArray<FMcpNewsPost> FeedPosts;
						if (!Multipass.CallTool(ConnectionId, TEXT("posts_list"), FeedArguments, FeedResult, FeedError))
						{
							Failures.Add(FString::Printf(TEXT("posts_list failed: %s"), *FeedError.ToString()));
						}
						else if (FeedResult.bIsError)
						{
							Failures.Add(TEXT("posts_list reported an error"));
						}
						else
						{
							TArray<FString> FeedParts;
							for (const FMcpCallResult::FContentBlock& Block : FeedResult.Content)
							{
								FeedParts.Add(Block.Text);
							}
							const FString FeedText = FString::Join(FeedParts, TEXT("\n"));
							if (!AMcpNewsFeedActor::ParsePostSummaries(FeedText, FeedPosts) || FeedPosts.Num() == 0)
							{
								Failures.Add(TEXT("posts_list did not return a non-empty post array"));
							}
							else
							{
								UE_LOG(LogTemp, Display, TEXT("MCP NEWS FEED: %d posts; newest: \"%s\" (%s)"), FeedPosts.Num(), *FeedPosts[0].Title, *FeedPosts[0].Date);

								TSharedPtr<FJsonObject> PostArguments = McpJson::MakeObject();
								PostArguments->SetStringField(TEXT("id"), FeedPosts[0].Id);
								FMcpCallResult PostResult;
								FMcpError PostError;
								FMcpNewsPost Post;
								if (!Multipass.CallTool(ConnectionId, TEXT("posts_get"), PostArguments, PostResult, PostError))
								{
									Failures.Add(FString::Printf(TEXT("posts_get failed: %s"), *PostError.ToString()));
								}
								else if (PostResult.bIsError)
								{
									Failures.Add(TEXT("posts_get reported an error"));
								}
								else
								{
									TArray<FString> PostParts;
									for (const FMcpCallResult::FContentBlock& Block : PostResult.Content)
									{
										PostParts.Add(Block.Text);
									}
									const FString PostText = FString::Join(PostParts, TEXT("\n"));
									if (!AMcpNewsFeedActor::ParsePost(PostText, Post) || Post.Body.IsEmpty())
									{
										Failures.Add(TEXT("posts_get did not return a post with a body"));
									}
									else
									{
										UE_LOG(LogTemp, Display, TEXT("MCP NEWS FEED: opened \"%s\": %d-char body"), *Post.Id, Post.Body.Len());
									}
								}
							}
						}
					}

					// Repository feed assertion: discover the listing tool via tools/list and parse
					// its result with the same helpers the in-game repositories mode uses.
					const FString RepoTool = AMcpNewsFeedActor::FindRepositoryTool(Tools);
					if (RepoTool.IsEmpty())
					{
						UE_LOG(LogTemp, Display, TEXT("MCP NEWS FEED REPOS: skipped (server has no repository listing tool)"));
					}
					else
					{
						TSharedPtr<FJsonObject> RepoArguments = McpJson::MakeObject();
						FMcpCallResult RepoResult;
						FMcpError RepoError;
						TArray<FMcpNewsPost> Repos;
						if (!Multipass.CallTool(ConnectionId, RepoTool, RepoArguments, RepoResult, RepoError))
						{
							Failures.Add(FString::Printf(TEXT("%s failed: %s"), *RepoTool, *RepoError.ToString()));
						}
						else if (RepoResult.bIsError)
						{
							Failures.Add(FString::Printf(TEXT("%s reported an error"), *RepoTool));
						}
						else
						{
							TArray<FString> RepoParts;
							for (const FMcpCallResult::FContentBlock& Block : RepoResult.Content)
							{
								RepoParts.Add(Block.Text);
							}
							const FString RepoText = FString::Join(RepoParts, TEXT("\n"));
							if (!AMcpNewsFeedActor::ParseRepositorySummaries(RepoText, Repos))
							{
								Failures.Add(FString::Printf(TEXT("%s did not return a repository JSON array"), *RepoTool));
							}
							else if (Repos.Num() > 0)
							{
								UE_LOG(LogTemp, Display, TEXT("MCP NEWS FEED REPOS: %d repo(s) via %s; first: \"%s\" (%s)"), Repos.Num(), *RepoTool, *Repos[0].Title, *Repos[0].Date);
							}
							else
							{
								UE_LOG(LogTemp, Display, TEXT("MCP NEWS FEED REPOS: 0 repo(s) via %s"), *RepoTool);
							}
						}
					}

					// Authenticated flow: exercise refresh and encrypted vault reuse.
					if (bAuthFlow && Failures.Num() == 0)
					{
						if (!Multipass.Refresh(ConnectionId, Error))
						{
							Failures.Add(FString::Printf(TEXT("refresh failed: %s"), *Error.ToString()));
						}
						else if (!Multipass.ListTools(ConnectionId, Tools, Error))
						{
							Failures.Add(FString::Printf(TEXT("tools/list after refresh failed: %s"), *Error.ToString()));
						}

						// A fresh instance sharing the same vault files must reuse the
						// stored tokens instead of re-running the OAuth flow.
						bool bReauthorizationHookCalled = false;
						FMcpMultipassOptions ReuseOptions;
						ReuseOptions.AppName = TEXT("UnrealSample");
						ReuseOptions.VaultFilePath = SmokeVaultFilePath();
						ReuseOptions.VaultKeyFilePath = SmokeKeyFilePath();
						ReuseOptions.bAutoOpenBrowser = false;
						ReuseOptions.OnAuthorizationUrl = [&bReauthorizationHookCalled](const FString&)
						{
							bReauthorizationHookCalled = true;
						};

						FMcpMultipass ReuseMultipass(ReuseOptions);
						FString ReuseConnectionId;
						TArray<FMcpTool> ReuseTools;
						if (!ReuseMultipass.Connect(Profile, ReuseConnectionId, Error, TEXT("smoke")))
						{
							Failures.Add(FString::Printf(TEXT("vault-reuse connect failed: %s"), *Error.ToString()));
						}
						else if (bReauthorizationHookCalled)
						{
							Failures.Add(TEXT("vault-reuse connect re-ran the OAuth flow instead of using stored tokens"));
						}
						else if (!ReuseMultipass.ListTools(ReuseConnectionId, ReuseTools, Error))
						{
							Failures.Add(FString::Printf(TEXT("vault-reuse tools/list failed: %s"), *Error.ToString()));
						}
						else
						{
							ReuseMultipass.Disconnect(ReuseConnectionId);
						}
					}
				}
			}

			BundledServer.Stop();

			const bool bOk = Failures.Num() == 0;
			FString EchoText;
			if (Result.Content.Num() > 0)
			{
				EchoText = Result.Content[0].Text;
			}
			const FString Message = bOk
				? FString::Printf(TEXT("%d tools; echo -> %s"), Tools.Num(), *EchoText)
				: FString::Join(Failures, TEXT(" | "));
			AsyncTask(ENamedThreads::GameThread, [bOk, Message]()
			{
				UE_LOG(LogTemp, Display, TEXT("MCP SMOKE TEST %s: %s"), bOk ? TEXT("PASS") : TEXT("FAIL"), *Message);
				FPlatformMisc::RequestExit(false);
			});
		});
	}

	FString SmokeTarget;
	FString SmokeClientId;
	FString SmokeClientSecret;
	bool bAutoApprove = false;
};

IMPLEMENT_PRIMARY_GAME_MODULE(FUnrealSampleModule, UnrealSample, "UnrealSample");
