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
	TActorIterator<AMcpNewsFeedActor> It(World);
	return It ? *It : nullptr;
}

// Rough estimate of how many lines DrawWrappedText will produce for this text
// (same 8px-per-character-at-scale-1 heuristic), used to keep the feed list
// inside the HUD window.
namespace
{
int32 EstimateWrappedLines(const FString& Text, float MaxWidth, float Scale)
{
	const int32 MaxChars = FMath::Max(10, FMath::FloorToInt(MaxWidth / (8.0f * Scale)));
	int32 Lines = 0;
	TArray<FString> Paragraphs;
	FString Trimmed = Text;
	Trimmed.TrimStartAndEndInline();
	Trimmed.ParseIntoArray(Paragraphs, TEXT("\n"), false);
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
			++Lines;
			continue;
		}
		TArray<FString> Words;
		Paragraph.ParseIntoArray(Words, TEXT(" "), true);
		int32 Current = 0;
		for (const FString& Word : Words)
		{
			const int32 Candidate = Current == 0 ? Word.Len() : Current + 1 + Word.Len();
			if (Current != 0 && Candidate > MaxChars)
			{
				++Lines;
				Current = Word.Len();
			}
			else
			{
				Current = Candidate;
			}
		}
		++Lines;
	}
	return Lines;
}
} // namespace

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
		const bool bSignIn = PC->IsInputKeyDown(EKeys::SpaceBar) || PC->IsInputKeyDown(EKeys::G);
		const bool bTab = PC->IsInputKeyDown(EKeys::Tab);
		if (bTab && !bWasTab)
		{
			// Toggle between mouse-look capture and a free cursor so windowed players
			// can move the mouse out of the game window or click other apps.
			bMouseReleased = !bMouseReleased;
			if (bMouseReleased)
			{
				PC->SetInputMode(FInputModeGameAndUI().SetHideCursorDuringCapture(false).SetLockMouseToViewportBehavior(EMouseLockMode::DoNotLock));
				PC->bShowMouseCursor = true;
			}
			else
			{
				PC->SetInputMode(FInputModeGameOnly());
				PC->bShowMouseCursor = false;
			}
		}
		if (Feed)
		{
			if (bSignIn && !bWasSignIn && !Feed->IsBusy())
			{
				if (Feed->IsSignedIn())
				{
					Feed->SignOut();
				}
				else
				{
					Feed->Connect();
				}
			}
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
		bWasSignIn = bSignIn;
		bWasTab = bTab;
	}

	DrawRect(FLinearColor(0.0f, 0.0f, 0.0f, 0.55f), 24.0f, 24.0f, Canvas->SizeX - 48.0f, Canvas->SizeY - 48.0f);

	const float X = 48.0f;
	float Y = 48.0f;
	const float Width = FMath::Max(320.0f, Canvas->SizeX - 2.0f * X);

	const bool bRepositories = Feed && Feed->GetFeedMode() == EMcpFeedMode::Repositories;
	// Every non-list text line shares one size (1.6) and the default engine font; the feed list keeps its own sizes.
	DrawText(bRepositories ? TEXT("MCP NEWS FEED - REPOSITORIES") : TEXT("MCP NEWS FEED"), FLinearColor(1.0f, 0.85f, 0.3f), X, Y, nullptr, 1.6f);
	Y += 34.0f;

	if (!Feed)
	{
		DrawText(TEXT("No MCP news feed actor in this level."), FLinearColor::White, X, Y, nullptr, 0.65f);
		return;
	}

	// GitHub sign-in / sign-out button (toggled with Space; the mouse is captured for camera look).
	if (bRepositories)
	{
		const float ButtonWidth = 640.0f;
		const float ButtonHeight = 92.0f;
		const float ButtonX = Canvas->SizeX - 48.0f - ButtonWidth;
		const float ButtonY = 44.0f;
		const bool bBusy = Feed->IsBusy();
		const bool bSignedIn = Feed->IsSignedIn();
		FString ButtonLabel;
		FLinearColor Fill;
		if (bBusy)
		{
			ButtonLabel = Feed->IsAwaitingDeviceAuthorization() ? TEXT("Waiting for authorization...") : TEXT("Signing in...");
			Fill = FLinearColor(0.18f, 0.19f, 0.22f, 0.95f);
		}
		else if (bSignedIn)
		{
			ButtonLabel = TEXT("Sign out of GitHub");
			Fill = FLinearColor(0.16f, 0.2f, 0.18f, 0.95f);
		}
		else
		{
			ButtonLabel = TEXT("Sign in with GitHub");
			Fill = FLinearColor(0.12f, 0.32f, 0.2f, 0.95f);
		}
		const FLinearColor Border = bSignedIn ? FLinearColor(0.55f, 0.6f, 0.65f, 0.9f) : FLinearColor(0.3f, 0.85f, 0.45f, 0.9f);
		DrawRect(Border, ButtonX - 2.0f, ButtonY - 2.0f, ButtonWidth + 4.0f, ButtonHeight + 4.0f);
		DrawRect(Fill, ButtonX, ButtonY, ButtonWidth, ButtonHeight);
		DrawText(ButtonLabel, bBusy ? FLinearColor(0.75f, 0.8f, 0.85f) : FLinearColor::White, ButtonX + 18.0f, ButtonY + 12.0f, nullptr, 2.6f);
		if (!bBusy)
		{
			DrawText(TEXT("(SPACE BAR to LogInLogout)"), FLinearColor(0.7f, 0.75f, 0.8f), ButtonX + 18.0f, ButtonY + 62.0f, nullptr, 0.8f);
		}
	}

	DrawText(Feed->GetStatusText(), FLinearColor(0.8f, 0.85f, 0.9f), X, Y, nullptr, 1.6f);
	Y += 26.0f;

	if (!Feed->GetNoticeText().IsEmpty())
	{
		DrawWrappedText(Feed->GetNoticeText(), FLinearColor(1.0f, 0.75f, 0.3f), X, Y, Width, 1.6f);
		Y += 14.0f;
	}

	if (Feed->IsAwaitingDeviceAuthorization())
	{
		DrawText(TEXT("Authorize GitHub access in your browser:"), FLinearColor(1.0f, 0.85f, 0.3f), X, Y, nullptr, 1.6f);
		Y += 30.0f;
		DrawText(FString::Printf(TEXT("1. Open: %s"), *Feed->GetDeviceVerificationUrl()), FLinearColor::White, X, Y, nullptr, 1.6f);
		Y += 30.0f;
		DrawText(FString::Printf(TEXT("2. Enter code: %s"), *Feed->GetDeviceUserCode()), FLinearColor(1.0f, 0.85f, 0.3f), X, Y, nullptr, 1.6f);
		Y += 38.0f;
		DrawText(TEXT("Waiting for authorization... the game connects automatically when you approve."), FLinearColor(0.8f, 0.85f, 0.9f), X, Y, nullptr, 1.6f);
		Y += 26.0f;
	}

	if (Feed->HasOpenedPost())
	{
		const FMcpNewsPost Post = Feed->GetOpenedPost();
		DrawText(Post.Title, FLinearColor::White, X, Y, nullptr, 1.6f);
		Y += 28.0f;
		DrawText(Post.Date, FLinearColor(0.65f, 0.7f, 0.75f), X, Y, nullptr, 1.6f);
		Y += 28.0f;
		const FString BodyText = Post.Body.IsEmpty() ? Post.Summary : Post.Body;
		DrawWrappedText(BodyText, FLinearColor::White, X, Y, Width, 1.6f);
		Y += 18.0f;
		DrawText(bRepositories ? TEXT("Enter / Backspace: back to repositories    R: refresh") : TEXT("Enter / Backspace: back to the feed    R: refresh"), FLinearColor(0.6f, 0.65f, 0.7f), X, Y, nullptr, 1.6f);
		return;
	}

	const float ListBottom = Canvas->SizeY - 24.0f - 24.0f; // overlay padding + hint line
	int32 First = 0;
	int32 Last = 0;
	if (Feed->GetPostCount() == 0)
	{
		if (bRepositories)
		{
			DrawText(TEXT("No repositories loaded yet. Authorize GitHub access when prompted or press R to refresh."), FLinearColor(0.8f, 0.85f, 0.9f), X, Y, nullptr, 1.6f);
		}
		else
		{
			DrawText(TEXT("No posts loaded yet. Start the sample MCP server (see README) and press R to refresh."), FLinearColor(0.8f, 0.85f, 0.9f), X, Y, nullptr, 1.6f);
		}
	}
	else
	{
		const int32 Selected = FMath::Clamp(Feed->GetSelectedIndex(), 0, Feed->GetPostCount() - 1);
		const float SummaryScale = 0.6f;

		// Entry heights (title line + wrapped summary) so the list can be kept
		// inside the HUD window while scrolling with PageUp/PageDown.
		TArray<float> Heights;
		Heights.SetNumUninitialized(Feed->GetPostCount());
		for (int32 i = 0; i < Feed->GetPostCount(); ++i)
		{
			const FMcpNewsPost Entry = Feed->GetPost(i);
			const FString SummaryText = Entry.Summary;
			const int32 SummaryLines = SummaryText.IsEmpty() ? 0 : EstimateWrappedLines(SummaryText, Width - 24.0f, SummaryScale);
			Heights[i] = 14.0f + SummaryLines * (16.0f * SummaryScale) + 7.0f;
		}

		const float ListTop = Y + 6.0f;
		const float ListHeight = FMath::Max(60.0f, ListBottom - ListTop);

		First = Selected;
		float Accumulated = 0.0f;
		while (First > 0)
		{
			const float Previous = Heights[First - 1];
			if (Accumulated + Previous > ListHeight)
			{
				break;
			}
			Accumulated += Previous;
			--First;
		}

		Last = First;
		float Used = 0.0f;
		while (Last < Feed->GetPostCount() && Used + Heights[Last] <= ListHeight)
		{
			Used += Heights[Last];
			++Last;
		}

		Y = ListTop;
		for (int32 i = First; i < Last; ++i)
		{
			const FMcpNewsPost Post = Feed->GetPost(i);
			const bool bSelected = (i == Selected);
			const FLinearColor TitleColor = bSelected ? FLinearColor(1.0f, 0.85f, 0.3f) : FLinearColor::White;
			DrawText(FString::Printf(TEXT("%s%d. %s  -  %s"), bSelected ? TEXT("> ") : TEXT("  "), i + 1, *Post.Title, *Post.Date), TitleColor, X, Y, nullptr, 0.72f);
			Y += 14.0f;
			if (!Post.Summary.IsEmpty())
			{
				DrawWrappedText(Post.Summary, FLinearColor(0.75f, 0.8f, 0.85f), X + 24.0f, Y, Width - 24.0f, SummaryScale);
			}
			Y += 7.0f;
		}
	}

	Y = FMath::Min(Y + 6.0f, ListBottom);
	const FString SignInHint = Feed->IsSignedIn() ? TEXT("SPACE: log out") : TEXT("SPACE: log in");
	DrawText(FString::Printf(TEXT("PageUp / PageDown: select    Enter: open repository    R: refresh    %s    %s    (%d shown of %d)"), *SignInHint, bMouseReleased ? TEXT("TAB: capture mouse") : TEXT("TAB: free mouse"), Last - First, Feed->GetPostCount()), FLinearColor(0.6f, 0.65f, 0.7f), X, Y, nullptr, 1.6f);
}
