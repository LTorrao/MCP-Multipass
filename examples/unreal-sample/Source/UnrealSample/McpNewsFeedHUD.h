// Copyright contributors to the MCP Multipass project (Apache 2.0).

#pragma once

#include "CoreMinimal.h"
#include "GameFramework/HUD.h"
#include "McpNewsFeedHUD.generated.h"

/**
 * Minimal canvas HUD for the in-game MCP feed (posts or repositories):
 *   PageUp / PageDown - select an entry in the feed
 *   Enter             - open the selected post (posts_get) / repository description, or go back
 *   Backspace         - go back to the feed list
 *   R                 - refresh the feed (posts_list or the repository listing tool)
 *   Space / G         - sign in with GitHub / sign out (toggles the HUD button)
 *   Tab               - release / recapture the mouse cursor (windowed play)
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
	bool bWasSignIn = false;
	bool bWasTab = false;
	bool bMouseReleased = false;
};
