// Copyright contributors to the MCP Multipass project (Apache 2.0).

#pragma once

#include "CoreMinimal.h"
#include "GameFramework/HUD.h"
#include "McpNewsFeedHUD.generated.h"

/**
 * Minimal canvas HUD for the in-game MCP news feed:
 *   Up / Down   - select a post in the feed
 *   Enter       - open the selected post (posts_get) or go back
 *   Backspace   - go back to the feed list
 *   R           - refresh the feed (posts_list)
 * Key state is polled from the owning player controller so the HUD works without input assets.
 */
UCLASS()
class UNREALSAMPLE_API AMcpNewsFeedHUD : public AHUD
{
	GENERATED_BODY()

public:
	virtual void DrawHUD() override;

private:
	class AMcpNewsFeedActor* FindFeedActor() const;
	void DrawWrappedText(const FString& Text, const FLinearColor& TextColor, float X, float& InOutY, float MaxWidth, float Scale);

	bool bWasUp = false;
	bool bWasDown = false;
	bool bWasEnter = false;
	bool bWasBack = false;
	bool bWasRefresh = false;
};
