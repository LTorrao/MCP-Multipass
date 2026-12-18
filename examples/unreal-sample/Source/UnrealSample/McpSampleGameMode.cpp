// Copyright contributors to the MCP Multipass project (Apache 2.0).

#include "McpSampleGameMode.h"
#include "McpNewsFeedActor.h"
#include "McpNewsFeedHUD.h"
#include "Engine/World.h"
#include "EngineUtils.h"

AMcpSampleGameMode::AMcpSampleGameMode()
{
	HUDClass = AMcpNewsFeedHUD::StaticClass();
}

void AMcpSampleGameMode::BeginPlay()
{
	Super::BeginPlay();

	UWorld* World = GetWorld();
	if (!World)
	{
		return;
	}
	for (TActorIterator<AMcpNewsFeedActor> It(World); It; ++It)
	{
		return;
	}
	World->SpawnActor<AMcpNewsFeedActor>(AMcpNewsFeedActor::StaticClass(), FVector::ZeroVector, FRotator::ZeroRotator);
}
