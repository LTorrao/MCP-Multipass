// Copyright contributors to the MCP Multipass project (Apache 2.0).

#include "McpShowcaseEnvironment.h"
#include "Components/DirectionalLightComponent.h"
#include "Components/PointLightComponent.h"
#include "Components/SceneComponent.h"
#include "Components/StaticMeshComponent.h"
#include "Components/TextRenderComponent.h"
#include "Engine/StaticMesh.h"
#include "Engine/World.h"
#include "EngineUtils.h"
#include "Kismet/GameplayStatics.h"
#include "Materials/MaterialInstanceDynamic.h"
#include "Materials/MaterialInterface.h"
#include "McpNewsFeedActor.h"
#include "Misc/App.h"
#include "UObject/ConstructorHelpers.h"

AMcpLabeledBox::AMcpLabeledBox()
{
	PrimaryActorTick.bCanEverTick = false;

	MeshRoot = CreateDefaultSubobject<UStaticMeshComponent>(TEXT("MeshRoot"));
	MeshRoot->SetMobility(EComponentMobility::Movable);
	MeshRoot->SetCollisionProfileName(TEXT("BlockAll"));
	MeshRoot->SetSimulatePhysics(true);
	SetRootComponent(MeshRoot);

	Label = CreateDefaultSubobject<UTextRenderComponent>(TEXT("Label"));
	Label->SetMobility(EComponentMobility::Movable);
	Label->SetupAttachment(MeshRoot);
	Label->SetHorizontalAlignment(EHTA_Center);
	Label->SetVerticalAlignment(EVRTA_TextCenter);
}

void AMcpLabeledBox::Configure(UStaticMesh* Mesh, UMaterialInterface* Material, const FString& DisplayName, float LabelHeight)
{
	if (MeshRoot && Mesh)
	{
		MeshRoot->SetStaticMesh(Mesh);
		if (Material)
		{
			MeshRoot->SetMaterial(0, Material);
		}
	}
	if (Label)
	{
		Label->SetRelativeLocation(FVector(0.0f, 0.0f, LabelHeight));
		// Face the player spawn side (-X) so labels read from the approach.
		Label->SetRelativeRotation(FRotator(0.0f, 180.0f, 0.0f));
		Label->SetText(FText::FromString(DisplayName));
		Label->SetTextRenderColor(FColor(255, 255, 255));
		// Shrink long names so neighboring labels stay readable.
		Label->SetWorldSize(FMath::Clamp(480.0f / static_cast<float>(FMath::Max(1, DisplayName.Len())), 16.0f, 34.0f));
	}
}

namespace
{
	const FLinearColor ShowcasePalette[] = {
		FLinearColor(0.85f, 0.25f, 0.20f),
		FLinearColor(0.20f, 0.55f, 0.85f),
		FLinearColor(0.25f, 0.75f, 0.35f),
		FLinearColor(0.90f, 0.70f, 0.20f),
		FLinearColor(0.65f, 0.35f, 0.80f),
		FLinearColor(0.85f, 0.45f, 0.20f)
	};
	constexpr int32 NumPaletteColors = UE_ARRAY_COUNT(ShowcasePalette);
	constexpr int32 MaxLabeledBoxes = 100;
	constexpr float BoxScale = 0.8f;          // 80 cm cube
	constexpr float BoxHalfHeight = 40.0f;    // BoxScale * 100 cm / 2
	constexpr float CellSpacing = 200.0f;     // center-to-center, walkable gaps
	constexpr float GridStartX = 350.0f;      // first row in front of the player spawn
	constexpr float LabelHeightOffset = 60.0f; // above the top face
}

AMcpShowcaseEnvironment::AMcpShowcaseEnvironment()
{
	PrimaryActorTick.bCanEverTick = false;

	SceneRoot = CreateDefaultSubobject<USceneComponent>(TEXT("SceneRoot"));
	SceneRoot->SetMobility(EComponentMobility::Static);
	RootComponent = SceneRoot;

	static ConstructorHelpers::FObjectFinder<UStaticMesh> CubeFinder(TEXT("/Engine/BasicShapes/Cube.Cube"));
	if (CubeFinder.Succeeded())
	{
		CubeMesh = CubeFinder.Object;
	}

	static ConstructorHelpers::FObjectFinder<UStaticMesh> PlaneFinder(TEXT("/Engine/BasicShapes/Plane.Plane"));
	if (PlaneFinder.Succeeded())
	{
		PlaneMesh = PlaneFinder.Object;
	}

	static ConstructorHelpers::FObjectFinder<UMaterialInterface> MaterialFinder(TEXT("/Engine/BasicShapes/BasicShapeMaterial.BasicShapeMaterial"));
	if (MaterialFinder.Succeeded())
	{
		BaseMaterial = MaterialFinder.Object;
	}
}

void AMcpShowcaseEnvironment::BeginPlay()
{
	Super::BeginPlay();
	BuildBaseScene();

	if (UWorld* World = GetWorld())
	{
		for (TActorIterator<AMcpNewsFeedActor> It(World); It; ++It)
		{
			FeedActor = *It;
			break;
		}
	}
	if (AMcpNewsFeedActor* Feed = FeedActor.Get())
	{
		Feed->OnFeedUpdated.AddDynamic(this, &AMcpShowcaseEnvironment::HandleFeedUpdated);
	}
	// Build from whatever entries exist now (empty feed leaves only floor and lights).
	RebuildFromFeed();
}

void AMcpShowcaseEnvironment::EndPlay(const EEndPlayReason::Type EndPlayReason)
{
	if (AMcpNewsFeedActor* Feed = FeedActor.Get())
	{
		Feed->OnFeedUpdated.RemoveDynamic(this, &AMcpShowcaseEnvironment::HandleFeedUpdated);
	}
	Super::EndPlay(EndPlayReason);
}

void AMcpShowcaseEnvironment::HandleFeedUpdated(bool bSuccess, FString Message)
{
	RebuildFromFeed();
}

void AMcpShowcaseEnvironment::RebuildFromFeed()
{
	TArray<FMcpShowcaseEntry> Entries;
	if (const AMcpNewsFeedActor* Feed = FeedActor.Get())
	{
		const int32 NumEntries = Feed->GetPostCount();
		Entries.Reserve(FMath::Min(NumEntries, MaxLabeledBoxes));
		for (int32 Index = 0; Index < NumEntries; ++Index)
		{
			const FMcpNewsPost Post = Feed->GetPost(Index);
			FMcpShowcaseEntry Entry;
			Entry.Name = Post.Title.IsEmpty() ? Post.Id : Post.Title;
			Entry.Description = Post.Summary;
			Entries.Add(MoveTemp(Entry));
		}
	}
	BuildLabeledScene(Entries);
}

void AMcpShowcaseEnvironment::BuildBaseScene()
{
	if (bBaseSceneBuilt)
	{
		return;
	}
	bBaseSceneBuilt = true;

	if (!CubeMesh)
	{
		UE_LOG(LogTemp, Warning, TEXT("MCP SHOWCASE: /Engine/BasicShapes/Cube unavailable; skipping generated scene."));
		return;
	}

	// Floor: scaled engine cube, top surface at Z = 0, solid collision.
	AddBox(FVector(0.0f, 0.0f, -50.0f), FVector(80.0f, 80.0f, 1.0f), -1, false);

	// Sun-style directional light for overall readability.
	if (UWorld* World = GetWorld())
	{
		UDirectionalLightComponent* Sun = NewObject<UDirectionalLightComponent>(this, TEXT("ShowcaseSun"));
		if (Sun)
		{
			Sun->SetMobility(EComponentMobility::Movable);
			AddInstanceComponent(Sun);
			Sun->SetWorldRotation(FRotator(-50.0f, -35.0f, 0.0f));
			Sun->SetIntensity(4.0f);
			Sun->SetLightColor(FLinearColor(1.0f, 0.96f, 0.88f));
			Sun->RegisterComponent();
		}
	}

	// Point lights over the grid area and near the player spawn.
	struct FPointLightSpec
	{
		FVector Location;
		FLinearColor Color;
		float Intensity;
		float Radius;
	};
	const FPointLightSpec PointLights[] = {
		{ FVector(350.0f, 0.0f, 450.0f), FLinearColor(1.0f, 0.92f, 0.80f), 4000.0f, 2200.0f },
		{ FVector(900.0f, -400.0f, 350.0f), FLinearColor(0.55f, 0.75f, 1.0f), 2500.0f, 1800.0f },
		{ FVector(100.0f, 250.0f, 350.0f), FLinearColor(1.0f, 0.65f, 0.45f), 2500.0f, 1800.0f }
	};
	for (const FPointLightSpec& Spec : PointLights)
	{
		UPointLightComponent* Light = NewObject<UPointLightComponent>(this);
		if (Light)
		{
			Light->SetMobility(EComponentMobility::Movable);
			AddInstanceComponent(Light);
			Light->SetWorldLocation(Spec.Location);
			Light->SetIntensity(Spec.Intensity);
			Light->SetLightColor(Spec.Color);
			Light->SetAttenuationRadius(Spec.Radius);
			Light->RegisterComponent();
		}
	}
}

void AMcpShowcaseEnvironment::BuildLabeledScene(const TArray<FMcpShowcaseEntry>& Entries)
{
	ClearLabeledScene();

	if (!CubeMesh)
	{
		UE_LOG(LogTemp, Warning, TEXT("MCP SHOWCASE: /Engine/BasicShapes/Cube unavailable; cannot build labeled boxes."));
		return;
	}

	const int32 TotalEntries = Entries.Num();
	const int32 BoxCount = FMath::Min(TotalEntries, MaxLabeledBoxes);
	if (TotalEntries > MaxLabeledBoxes)
	{
		UE_LOG(LogTemp, Display, TEXT("MCP SHOWCASE: feed has %d entries; capping the scene at %d labeled boxes."), TotalEntries, MaxLabeledBoxes);
	}

	if (BoxCount > 0)
	{
		UWorld* World = GetWorld();
		if (!World)
		{
			LabeledBoxCount = 0;
			return;
		}
		// Walkable grid in front of the player: rows along +X, columns centered on Y.
		const int32 Columns = BoxCount <= 5
			? BoxCount
			: FMath::Clamp(FMath::CeilToInt(FMath::Sqrt(static_cast<float>(BoxCount))), 1, 10);
		const int32 Rows = FMath::DivideAndRoundUp(BoxCount, Columns);
		const float StartY = -0.5f * static_cast<float>(Columns - 1) * CellSpacing;

		for (int32 Index = 0; Index < BoxCount; ++Index)
		{
			const int32 Row = Index / Columns;
			const int32 Column = Index % Columns;
			const FVector BoxLocation(
				GridStartX + Row * CellSpacing,
				StartY + Column * CellSpacing,
				BoxHalfHeight);

			const FString DisplayName = Entries[Index].Name.IsEmpty()
				? FString::Printf(TEXT("Entry %d"), Index + 1)
				: Entries[Index].Name;

			FActorSpawnParameters SpawnParams;
			SpawnParams.Owner = this;
			SpawnParams.SpawnCollisionHandlingOverride = ESpawnActorCollisionHandlingMethod::AlwaysSpawn;
			const FTransform SpawnTransform(FRotator::ZeroRotator, BoxLocation);
			AMcpLabeledBox* LabeledBox = World->SpawnActorDeferred<AMcpLabeledBox>(AMcpLabeledBox::StaticClass(), SpawnTransform, this, nullptr, ESpawnActorCollisionHandlingMethod::AlwaysSpawn);
			if (LabeledBox)
			{
				LabeledBox->SetActorScale3D(FVector(BoxScale));
				// The label is attached to the scaled mesh root, so compensate for the actor scale.
				LabeledBox->Configure(CubeMesh, GetColorMaterial(Index), DisplayName, (BoxHalfHeight + LabelHeightOffset) / BoxScale);
				UGameplayStatics::FinishSpawningActor(LabeledBox, SpawnTransform);
				LabeledBoxes.Add(LabeledBox);
			}
		}
	}

	LabeledBoxCount = BoxCount;
	UE_LOG(LogTemp, Display, TEXT("MCP SHOWCASE: built %d labeled boxes"), LabeledBoxCount);
}

void AMcpShowcaseEnvironment::ClearLabeledScene()
{
	for (const TObjectPtr<AMcpLabeledBox>& Box : LabeledBoxes)
	{
		if (IsValid(Box))
		{
			Box->Destroy();
		}
	}
	LabeledBoxes.Reset();
	LabeledBoxCount = 0;
}

UStaticMeshComponent* AMcpShowcaseEnvironment::AddBox(const FVector& Location, const FVector& Scale, int32 ColorIndex, bool bMovable)
{
	UStaticMeshComponent* Box = NewObject<UStaticMeshComponent>(this);
	if (!Box)
	{
		return nullptr;
	}

	Box->SetMobility(bMovable ? EComponentMobility::Movable : EComponentMobility::Static);
	AddInstanceComponent(Box);
	Box->SetupAttachment(SceneRoot);
	Box->SetStaticMesh(CubeMesh);
	Box->SetRelativeLocation(Location);
	Box->SetRelativeScale3D(Scale);
	Box->SetCollisionProfileName(TEXT("BlockAll"));

	if (ColorIndex >= 0)
	{
		if (UMaterialInterface* Material = GetColorMaterial(ColorIndex))
		{
			Box->SetMaterial(0, Material);
		}
	}
	else
	{
		// Floor uses a muted dark gray tint derived from the basic shape material.
		if (UMaterialInterface* Material = GetFloorMaterial())
		{
			Box->SetMaterial(0, Material);
		}
	}

	Box->RegisterComponent();
	return Box;
}

UMaterialInterface* AMcpShowcaseEnvironment::GetColorMaterial(int32 ColorIndex)
{
	if (!BaseMaterial)
	{
		return nullptr;
	}
	// Material instances are GPU-side resources; skip them under -nullrhi.
	if (!FApp::CanEverRender())
	{
		return BaseMaterial;
	}

	const int32 PaletteIndex = ((ColorIndex % NumPaletteColors) + NumPaletteColors) % NumPaletteColors;
	while (PaletteMaterials.Num() <= PaletteIndex)
	{
		PaletteMaterials.Add(nullptr);
	}
	if (!PaletteMaterials[PaletteIndex])
	{
		UMaterialInstanceDynamic* MID = UMaterialInstanceDynamic::Create(BaseMaterial, this);
		if (MID)
		{
			MID->SetVectorParameterValue(TEXT("Color"), ShowcasePalette[PaletteIndex]);
		}
		PaletteMaterials[PaletteIndex] = MID;
	}
	return PaletteMaterials[PaletteIndex];
}

UMaterialInterface* AMcpShowcaseEnvironment::GetFloorMaterial()
{
	if (!BaseMaterial)
	{
		return nullptr;
	}
	if (!FApp::CanEverRender())
	{
		return BaseMaterial;
	}
	if (!FloorMaterial)
	{
		UMaterialInstanceDynamic* MID = UMaterialInstanceDynamic::Create(BaseMaterial, this);
		if (MID)
		{
			MID->SetVectorParameterValue(TEXT("Color"), FLinearColor(0.10f, 0.12f, 0.14f));
		}
		FloorMaterial = MID;
	}
	return FloorMaterial;
}
