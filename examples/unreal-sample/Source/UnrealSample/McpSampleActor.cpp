// Copyright contributors to the MCP Multipass project (Apache 2.0).

#include "McpSampleActor.h"
#include "Components/SceneComponent.h"
#include "HAL/PlatformProcess.h"
#include "McpJson.h"
#include "McpProfiles.h"
#include "Async/Async.h"

AMcpSampleActor::AMcpSampleActor()
{
	PrimaryActorTick.bCanEverTick = false;
	RootComponent = CreateDefaultSubobject<USceneComponent>(TEXT("Root"));
}

TSharedPtr<FMcpMultipass> AMcpSampleActor::GetOrCreateMultipass()
{
	if (Multipass.IsValid())
	{
		return Multipass;
	}

	const bool bOpenBrowser = bOpenBrowserOnAuthorize;
	TWeakObjectPtr<AMcpSampleActor> WeakThis(this);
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
	Options.OnDeviceAuthorization = [WeakThis, bOpenBrowser](const FMcpDeviceAuthorization& Authorization)
	{
		AsyncTask(ENamedThreads::GameThread, [WeakThis, bOpenBrowser, Authorization]()
		{
			AMcpSampleActor* Actor = WeakThis.Get();
			if (!Actor)
			{
				return;
			}
			Actor->bAwaitingDeviceAuthorization = true;
			Actor->DeviceUserCode = Authorization.UserCode;
			Actor->DeviceVerificationUrl = Authorization.VerificationUri;
			Actor->DeviceVerificationUrlComplete = Authorization.VerificationUriComplete;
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

FString AMcpSampleActor::EffectiveConnectionId() const
{
	if (!ConnectionId.IsEmpty())
	{
		return ConnectionId;
	}
	return Target;
}

bool AMcpSampleActor::TryBeginOperation(FString& OutError)
{
	if (bBusy.Exchange(true))
	{
		OutError = TEXT("An MCP Multipass operation is already running for this actor");
		return false;
	}
	return true;
}

void AMcpSampleActor::EndOperation()
{
	bBusy = false;
}

void AMcpSampleActor::BroadcastResult(EOperation Operation, bool bSuccess, const FString& Message)
{
	UE_LOG(LogTemp, Display, TEXT("MCP Multipass: %s"), *Message);
	switch (Operation)
	{
	case EOperation::Connect:
		OnConnectCompleted.Broadcast(bSuccess, Message);
		break;
	case EOperation::ListTools:
		OnListToolsCompleted.Broadcast(bSuccess, Message);
		break;
	case EOperation::CallTool:
		OnCallToolCompleted.Broadcast(bSuccess, Message);
		break;
	}
}

void AMcpSampleActor::DispatchResult(TWeakObjectPtr<AMcpSampleActor> WeakThis, EOperation Operation, bool bSuccess, const FString& Message)
{
	AsyncTask(ENamedThreads::GameThread, [WeakThis, Operation, bSuccess, Message]()
	{
		if (AMcpSampleActor* Actor = WeakThis.Get())
		{
			Actor->EndOperation();
			if (Operation == EOperation::Connect)
			{
				Actor->bAwaitingDeviceAuthorization = false;
				Actor->DeviceUserCode.Reset();
				Actor->DeviceVerificationUrl.Reset();
				Actor->DeviceVerificationUrlComplete.Reset();
			}
			Actor->BroadcastResult(Operation, bSuccess, Message);
		}
	});
}

void AMcpSampleActor::Connect()
{
	FString BusyError;
	if (!TryBeginOperation(BusyError))
	{
		OnConnectCompleted.Broadcast(false, BusyError);
		return;
	}

	bAwaitingDeviceAuthorization = false;
	DeviceUserCode.Reset();
	DeviceVerificationUrl.Reset();
	DeviceVerificationUrlComplete.Reset();
	TSharedPtr<FMcpMultipass> MultipassPtr = GetOrCreateMultipass();
	const FString InTarget = Target;
	const FString InConnectionId = ConnectionId;
	TWeakObjectPtr<AMcpSampleActor> WeakThis(this);

	Async(EAsyncExecution::Thread, [WeakThis, MultipassPtr, InTarget, InConnectionId]()
	{
		bool bSuccess = false;
		FString Message;

		FMcpConnectionProfile Profile;
		FMcpError Error;
		if (!McpResolveProfile(InTarget, Profile, Error))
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

		DispatchResult(WeakThis, EOperation::Connect, bSuccess, Message);
	});
}

void AMcpSampleActor::ListTools()
{
	FString BusyError;
	if (!TryBeginOperation(BusyError))
	{
		OnListToolsCompleted.Broadcast(false, BusyError);
		return;
	}

	TSharedPtr<FMcpMultipass> MultipassPtr = GetOrCreateMultipass();
	const FString InConnectionId = EffectiveConnectionId();
	TWeakObjectPtr<AMcpSampleActor> WeakThis(this);

	Async(EAsyncExecution::Thread, [WeakThis, MultipassPtr, InConnectionId]()
	{
		bool bSuccess = false;
		FString Message;

		TArray<FMcpTool> Tools;
		FMcpError Error;
		if (MultipassPtr->ListTools(InConnectionId, Tools, Error))
		{
			bSuccess = true;
			TArray<FString> Names;
			for (const FMcpTool& Tool : Tools)
			{
				Names.Add(Tool.Name);
			}
			Message = FString::Printf(TEXT("%d tool(s): %s"), Tools.Num(), *FString::Join(Names, TEXT(", ")));
		}
		else
		{
			Message = Error.ToString();
		}

		DispatchResult(WeakThis, EOperation::ListTools, bSuccess, Message);
	});
}

void AMcpSampleActor::CallTool()
{
	FString BusyError;
	if (!TryBeginOperation(BusyError))
	{
		OnCallToolCompleted.Broadcast(false, BusyError);
		return;
	}

	TSharedPtr<FMcpMultipass> MultipassPtr = GetOrCreateMultipass();
	const FString InConnectionId = EffectiveConnectionId();
	const FString InToolName = ToolName;
	const FString InArgumentsJson = ToolArgumentsJson;
	TWeakObjectPtr<AMcpSampleActor> WeakThis(this);

	Async(EAsyncExecution::Thread, [WeakThis, MultipassPtr, InConnectionId, InToolName, InArgumentsJson]()
	{
		bool bSuccess = false;
		FString Message;

		TSharedPtr<FJsonObject> Arguments = McpJson::MakeObject();
		if (!InArgumentsJson.TrimStartAndEnd().IsEmpty())
		{
			if (!McpJson::ParseObject(InArgumentsJson, Arguments))
			{
				DispatchResult(WeakThis, EOperation::CallTool, false, TEXT("[invalid_arguments] ToolArgumentsJson is not a JSON object"));
				return;
			}
		}

		FMcpCallResult Result;
		FMcpError Error;
		if (MultipassPtr->CallTool(InConnectionId, InToolName, Arguments, Result, Error))
		{
			bSuccess = !Result.bIsError;
			TArray<FString> Parts;
			for (const FMcpCallResult::FContentBlock& Block : Result.Content)
			{
				if (!Block.Text.IsEmpty())
				{
					Parts.Add(Block.Text);
				}
				else if (!Block.Type.IsEmpty())
				{
					Parts.Add(FString::Printf(TEXT("<%s>"), *Block.Type));
				}
			}
			Message = FString::Printf(TEXT("%s%s"), Result.bIsError ? TEXT("Tool reported an error: ") : TEXT(""), *FString::Join(Parts, TEXT("\n")));
		}
		else
		{
			Message = Error.ToString();
		}

		DispatchResult(WeakThis, EOperation::CallTool, bSuccess, Message);
	});
}

void AMcpSampleActor::Disconnect()
{
	if (Multipass.IsValid())
	{
		Multipass->Disconnect(EffectiveConnectionId());
	}
	bAwaitingDeviceAuthorization = false;
	DeviceUserCode.Reset();
	DeviceVerificationUrl.Reset();
	DeviceVerificationUrlComplete.Reset();
}

bool AMcpSampleActor::IsAwaitingDeviceAuthorization() const
{
	return bAwaitingDeviceAuthorization;
}

FString AMcpSampleActor::GetDeviceUserCode() const
{
	return DeviceUserCode;
}

FString AMcpSampleActor::GetDeviceVerificationUrl() const
{
	return DeviceVerificationUrl;
}
