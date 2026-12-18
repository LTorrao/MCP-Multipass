// Copyright contributors to the MCP Multipass project (Apache 2.0).

#pragma once

#include "CoreMinimal.h"
#include "GameFramework/GameModeBase.h"
#include "McpSampleGameMode.generated.h"

/**
 * Default game mode for the sample: spawns AMcpNewsFeedActor in the level and uses
 * AMcpNewsFeedHUD so the in-game news feed shows up in any map without level setup.
 * Also uses AMcpShowcaseCharacter as the default pawn and spawns AMcpShowcaseEnvironment
 * (code-generated floor, labeled feed boxes, lights) so the HUD renders over a playable scene.
 */
UCLASS()
class UNREALSAMPLE_API AMcpSampleGameMode : public AGameModeBase
{
	GENERATED_BODY()

public:
	AMcpSampleGameMode();

protected:
	virtual void BeginPlay() override;
};
