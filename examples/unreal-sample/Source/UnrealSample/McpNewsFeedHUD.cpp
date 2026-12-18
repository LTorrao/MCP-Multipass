// Copyright contributors to the MCP Multipass project (Apache 2.0).

#include "McpNewsFeedHUD.h"
#include "McpNewsFeedActor.h"
#include "Engine/Canvas.h"
#include "EngineUtils.h"
#include "GameFramework/PlayerController.h"
#include "InputCoreTypes.h"

AMcpNewsFeedActor* AMcpNewsFeedHUD::FindFeedActor() const
{
	UWorld* World = GetWorld();
	if (!World)
	{
		return nullptr;
	}
	for (TActorIterator<AMcpNewsFeedActor> It(World); It; ++It)
	{
		return *It;
	}
	return nullptr;
}

void AMcpNewsFeedHUD::DrawWrappedText(const FString& Text, const FLinearColor& TextColor, float X, float& InOutY, float MaxWidth, float Scale)
{
	// The default engine font is roughly 8px per character at scale 1; wrap by that estimate
	// to keep the HUD independent of canvas font metrics.
	const int32 MaxChars = FMath::Max(10, FMath::FloorToInt(MaxWidth / (8.0f * Scale)));

	TArray<FString> Paragraphs;
	Text.ParseIntoArray(Paragraphs, TEXT("\n"), false);
	for (FString Paragraph : Paragraphs)
	{
		Paragraph.TrimStartAndEndInline();
		while (Paragraph.StartsWith(TEXT("#")))
		{
			Paragraph.RightChopInline(1);
		}
		Paragraph.TrimStartInline();
		if (Paragraph.IsEmpty())
		{
			InOutY += 10.0f * Scale;
			continue;
		}

		TArray<FString> Words;
		Paragraph.ParseIntoArray(Words, TEXT(" "), true);
		FString Line;
		for (const FString& Word : Words)
		{
			const int32 Candidate = Line.IsEmpty() ? Word.Len() : Line.Len() + 1 + Word.Len();
			if (!Line.IsEmpty() && Candidate > MaxChars)
			{
				DrawText(Line, TextColor, X, InOutY, nullptr, Scale);
				InOutY += 16.0f * Scale;
				Line = Word;
			}
			else
			{
				Line = Line.IsEmpty() ? Word : Line + TEXT(" ") + Word;
			}
		}
		if (!Line.IsEmpty())
		{
			DrawText(Line, TextColor, X, InOutY, nullptr, Scale);
			InOutY += 16.0f * Scale;
		}
	}
}

void AMcpNewsFeedHUD::DrawHUD()
{
	Super::DrawHUD();
	if (!Canvas)
	{
		return;
	}

	AMcpNewsFeedActor* Feed = FindFeedActor();
	APlayerController* PC = GetOwningPlayerController();

	if (PC)
	{
		const bool bUp = PC->IsInputKeyDown(EKeys::PageUp);
		const bool bDown = PC->IsInputKeyDown(EKeys::PageDown);
		const bool bEnter = PC->IsInputKeyDown(EKeys::Enter);
		const bool bBack = PC->IsInputKeyDown(EKeys::BackSpace);
		const bool bRefresh = PC->IsInputKeyDown(EKeys::R);
		if (Feed)
		{
			if (bUp && !bWasUp)
			{
				Feed->SelectPrevious();
			}
			if (bDown && !bWasDown)
			{
				Feed->SelectNext();
			}
			if (bRefresh && !bWasRefresh && !Feed->IsBusy())
			{
				Feed->RefreshFeed();
			}
			if (bBack && !bWasBack)
			{
				Feed->ClosePost();
			}
			if (bEnter && !bWasEnter)
			{
				if (Feed->HasOpenedPost())
				{
					Feed->ClosePost();
				}
				else
				{
					Feed->OpenSelectedPost();
				}
			}
		}
		bWasUp = bUp;
		bWasDown = bDown;
		bWasEnter = bEnter;
		bWasBack = bBack;
		bWasRefresh = bRefresh;
	}

	DrawRect(FLinearColor(0.0f, 0.0f, 0.0f, 0.55f), 24.0f, 24.0f, Canvas->SizeX - 48.0f, Canvas->SizeY - 48.0f);

	const float X = 48.0f;
	float Y = 48.0f;
	const float Width = FMath::Max(320.0f, Canvas->SizeX - 2.0f * X);

	const bool bRepositories = Feed && Feed->GetFeedMode() == EMcpFeedMode::Repositories;
	DrawText(bRepositories ? TEXT("MCP NEWS FEED - REPOSITORIES") : TEXT("MCP NEWS FEED"), FLinearColor(1.0f, 0.85f, 0.3f), X, Y, nullptr, 0.95f);
	Y += 22.0f;

	if (!Feed)
	{
		DrawText(TEXT("No MCP news feed actor in this level."), FLinearColor::White, X, Y, nullptr, 0.65f);
		return;
	}

	DrawText(Feed->GetStatusText(), FLinearColor(0.8f, 0.85f, 0.9f), X, Y, nullptr, 0.65f);
	Y += 18.0f;

	if (!Feed->GetNoticeText().IsEmpty())
	{
		DrawWrappedText(Feed->GetNoticeText(), FLinearColor(1.0f, 0.75f, 0.3f), X, Y, Width, 0.6f);
		Y += 8.0f;
	}

	if (Feed->IsAwaitingDeviceAuthorization())
	{
		DrawText(TEXT("Authorize GitHub access in your browser:"), FLinearColor(1.0f, 0.85f, 0.3f), X, Y, nullptr, 0.8f);
		Y += 18.0f;
		DrawText(FString::Printf(TEXT("1. Open: %s"), *Feed->GetDeviceVerificationUrl()), FLinearColor::White, X, Y, nullptr, 0.85f);
		Y += 20.0f;
		DrawText(FString::Printf(TEXT("2. Enter code: %s"), *Feed->GetDeviceUserCode()), FLinearColor(1.0f, 0.85f, 0.3f), X, Y, nullptr, 1.15f);
		Y += 26.0f;
		DrawText(TEXT("Waiting for authorization... the game connects automatically when you approve."), FLinearColor(0.8f, 0.85f, 0.9f), X, Y, nullptr, 0.65f);
		Y += 18.0f;
	}

	if (Feed->HasOpenedPost())
	{
		const FMcpNewsPost Post = Feed->GetOpenedPost();
		DrawText(Post.Title, FLinearColor::White, X, Y, nullptr, 0.85f);
		Y += 17.0f;
		DrawText(Post.Date, FLinearColor(0.65f, 0.7f, 0.75f), X, Y, nullptr, 0.65f);
		Y += 17.0f;
		const FString BodyText = Post.Body.IsEmpty() ? Post.Summary : Post.Body;
		DrawWrappedText(BodyText, FLinearColor::White, X, Y, Width, 0.65f);
		Y += 10.0f;
		DrawText(bRepositories ? TEXT("Enter / Backspace: back to repositories    R: refresh") : TEXT("Enter / Backspace: back to the feed    R: refresh"), FLinearColor(0.6f, 0.65f, 0.7f), X, Y, nullptr, 0.65f);
		return;
	}

	if (Feed->GetPostCount() == 0)
	{
		if (bRepositories)
		{
			DrawText(TEXT("No repositories loaded yet. Authorize GitHub access when prompted or press R to refresh."), FLinearColor(0.8f, 0.85f, 0.9f), X, Y, nullptr, 0.65f);
		}
		else
		{
			DrawText(TEXT("No posts loaded yet. Start the sample MCP server (see README) and press R to refresh."), FLinearColor(0.8f, 0.85f, 0.9f), X, Y, nullptr, 0.65f);
		}
	}
	else
	{
		const int32 Selected = Feed->GetSelectedIndex();
		for (int32 i = 0; i < Feed->GetPostCount(); ++i)
		{
			const FMcpNewsPost Post = Feed->GetPost(i);
			const bool bSelected = (i == Selected);
			const FLinearColor TitleColor = bSelected ? FLinearColor(1.0f, 0.85f, 0.3f) : FLinearColor::White;
			DrawText(FString::Printf(TEXT("%s%d. %s  -  %s"), bSelected ? TEXT("> ") : TEXT("  "), i + 1, *Post.Title, *Post.Date), TitleColor, X, Y, nullptr, 0.72f);
			Y += 14.0f;
			DrawWrappedText(Post.Summary, FLinearColor(0.75f, 0.8f, 0.85f), X + 24.0f, Y, Width - 24.0f, 0.6f);
			Y += 7.0f;
		}
	}

	Y += 6.0f;
	DrawText(bRepositories ? TEXT("PageUp / PageDown: select    Enter: open repository    R: refresh") : TEXT("PageUp / PageDown: select    Enter: open post    R: refresh"), FLinearColor(0.6f, 0.65f, 0.7f), X, Y, nullptr, 0.65f);
}
