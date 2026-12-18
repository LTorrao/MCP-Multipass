// Copyright contributors to the MCP Multipass project (Apache 2.0).

#pragma once

#include "CoreMinimal.h"
#include "GameFramework/Actor.h"
#include "McpMultipass.h"
#include "McpSampleActor.generated.h"

DECLARE_DYNAMIC_MULTICAST_DELEGATE_TwoParams(FMcpSampleCompleted, bool, bSuccess, FString, Message);
DECLARE_DYNAMIC_MULTICAST_DELEGATE_TwoParams(FMcpSampleDeviceAuthorizationReady, FString, UserCode, FString, VerificationUrl);

/**
 * Minimal sample actor demonstrating the MCP Multipass plugin:
 *   Connect()    - resolve the profile ("github", "notion", or an http(s) URL), reuse
 *                  stored tokens or run the OAuth 2.1 authorization-code + PKCE flow.
 *   ListTools()  - tools/list on the connected server.
 *   CallTool()   - tools/call with the JSON arguments in ToolArgumentsJson.
 * Blocking SDK calls run on a background thread; results are broadcast on the game thread.
 */
UCLASS()
class UNREALSAMPLE_API AMcpSampleActor : public AActor
{
	GENERATED_BODY()

public:
	AMcpSampleActor();

	/** Profile name ("github", "notion") or an http(s) MCP server URL. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "MCP Multipass")
	FString Target = TEXT("github");

	/** Per-connection isolation key; defaults to the profile id when empty. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "MCP Multipass")
	FString ConnectionId;

	/** Tool invoked by CallTool(). */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "MCP Multipass")
	FString ToolName = TEXT("get_me");

	/** JSON object passed as tools/call arguments. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "MCP Multipass")
	FString ToolArgumentsJson = TEXT("{}");

	/** Open the authorization URL in the system browser during OAuth (the URL is always logged). */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "MCP Multipass")
	bool bOpenBrowserOnAuthorize = true;

	UPROPERTY(BlueprintAssignable, Category = "MCP Multipass")
	FMcpSampleCompleted OnConnectCompleted;

	UPROPERTY(BlueprintAssignable, Category = "MCP Multipass")
	FMcpSampleCompleted OnListToolsCompleted;

	UPROPERTY(BlueprintAssignable, Category = "MCP Multipass")
	FMcpSampleCompleted OnCallToolCompleted;

	/** Broadcast when the device flow returns a user code and verification URL to show in UI. */
	UPROPERTY(BlueprintAssignable, Category = "MCP Multipass")
	FMcpSampleDeviceAuthorizationReady OnDeviceAuthorizationReady;

	UPROPERTY(BlueprintReadOnly, Category = "MCP Multipass")
	FString DeviceUserCode;

	UPROPERTY(BlueprintReadOnly, Category = "MCP Multipass")
	FString DeviceVerificationUrl;

	UPROPERTY(BlueprintReadOnly, Category = "MCP Multipass")
	FString DeviceVerificationUrlComplete;

	UFUNCTION(BlueprintPure, Category = "MCP Multipass")
	bool IsAwaitingDeviceAuthorization() const;

	UFUNCTION(BlueprintPure, Category = "MCP Multipass")
	FString GetDeviceUserCode() const;

	UFUNCTION(BlueprintPure, Category = "MCP Multipass")
	FString GetDeviceVerificationUrl() const;
	UFUNCTION(BlueprintCallable, Category = "MCP Multipass")
	void Connect();

	UFUNCTION(BlueprintCallable, Category = "MCP Multipass")
	void ListTools();

	UFUNCTION(BlueprintCallable, Category = "MCP Multipass")
	void CallTool();

	UFUNCTION(BlueprintCallable, Category = "MCP Multipass")
	void Disconnect();

private:
	enum class EOperation : uint8
	{
		Connect,
		ListTools,
		CallTool
	};

	TSharedPtr<FMcpMultipass> GetOrCreateMultipass();
	FString EffectiveConnectionId() const;
	bool TryBeginOperation(FString& OutError);
	void EndOperation();
	void BroadcastResult(EOperation Operation, bool bSuccess, const FString& Message);
	static void DispatchResult(TWeakObjectPtr<AMcpSampleActor> WeakThis, EOperation Operation, bool bSuccess, const FString& Message);

	TSharedPtr<FMcpMultipass> Multipass;
	bool bAwaitingDeviceAuthorization = false;
	TAtomic<bool> bBusy{ false };
};
