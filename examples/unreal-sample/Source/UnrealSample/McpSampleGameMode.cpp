// Copyright contributors to the MCP Multipass project (Apache 2.0).

#include "McpSampleGameMode.h"
#include "McpNewsFeedActor.h"
#include "McpNewsFeedHUD.h"
#include "McpShowcaseCharacter.h"
#include "McpShowcaseEnvironment.h"
#include "Engine/World.h"
#include "EngineUtils.h"
#include "GameFramework/PlayerController.h"
#include "Misc/App.h"

AMcpSampleGameMode::AMcpSampleGameMode()
{
	HUDClass = AMcpNewsFeedHUD::StaticClass();
	DefaultPawnClass = AMcpShowcaseCharacter::StaticClass();
}

void AMcpSampleGameMode::BeginPlay()
{
	Super::BeginPlay();

	UWorld* World = GetWorld();
	if (!World)
	{
		return;
	}
	bool bHasFeedActor = false;
	for (TActorIterator<AMcpNewsFeedActor> It(World); It; ++It)
	{
		bHasFeedActor = true;
		break;
	}
	if (!bHasFeedActor)
	{
		World->SpawnActor<AMcpNewsFeedActor>(AMcpNewsFeedActor::StaticClass(), FVector::ZeroVector, FRotator::ZeroRotator);
	}

	// Idempotent code-generated showcase scene (no editor-time map changes).
	bool bHasEnvironment = false;
	for (TActorIterator<AMcpShowcaseEnvironment> It(World); It; ++It)
	{
		bHasEnvironment = true;
		break;
	}
	if (!bHasEnvironment)
	{
		World->SpawnActor<AMcpShowcaseEnvironment>(AMcpShowcaseEnvironment::StaticClass(), FVector::ZeroVector, FRotator::ZeroRotator);
	}

	// Ensure the player has the walkable showcase pawn even if the map has no PlayerStart,
	// and capture input for mouse-look while keeping HUD key polling working.
	if (APlayerController* PC = World->GetFirstPlayerController())
	{
		if (!PC->GetPawn())
		{
			FActorSpawnParameters SpawnParams;
			SpawnParams.SpawnCollisionHandlingOverride = ESpawnActorCollisionHandlingMethod::AdjustIfPossibleButAlwaysSpawn;
			AMcpShowcaseCharacter* Character = World->SpawnActor<AMcpShowcaseCharacter>(
				AMcpShowcaseCharacter::StaticClass(),
				FVector(0.0f, 0.0f, 160.0f),
				FRotator::ZeroRotator,
				SpawnParams);
			if (Character)
			{
				PC->Possess(Character);
			}
		}
		if (FApp::CanEverRender() && PC->PlayerInput)
		{
			PC->SetInputMode(FInputModeGameOnly());
		}
		PC->bShowMouseCursor = false;
	}
}
