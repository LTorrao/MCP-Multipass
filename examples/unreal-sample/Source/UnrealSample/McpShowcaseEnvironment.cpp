// Copyright contributors to the MCP Multipass project (Apache 2.0).

#include "McpShowcaseEnvironment.h"
#include "Components/DirectionalLightComponent.h"
#include "Components/PointLightComponent.h"
#include "Components/SceneComponent.h"
#include "Components/StaticMeshComponent.h"
#include "Engine/StaticMesh.h"
#include "Engine/World.h"
#include "Materials/MaterialInstanceDynamic.h"
#include "Materials/MaterialInterface.h"
#include "Misc/App.h"
#include "UObject/ConstructorHelpers.h"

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
	BuildScene();
}

void AMcpShowcaseEnvironment::BuildScene()
{
	if (bSceneBuilt)
	{
		return;
	}
	bSceneBuilt = true;

	if (!CubeMesh)
	{
		UE_LOG(LogTemp, Warning, TEXT("MCP SHOWCASE: /Engine/BasicShapes/Cube unavailable; skipping generated scene."));
		return;
	}

	// Floor: scaled engine cube, top surface at Z = 0, solid collision.
	AddBox(FVector(0.0f, 0.0f, -50.0f), FVector(80.0f, 80.0f, 1.0f), -1, false, false);

	// Grid of physics-enabled cubes the player can push around.
	constexpr int32 GridX = 5;
	constexpr int32 GridY = 4;
	constexpr float CubeSize = 0.5f; // 50 cm
	for (int32 ix = 0; ix < GridX; ++ix)
	{
		for (int32 iy = 0; iy < GridY; ++iy)
		{
			const FVector Location(350.0f + ix * 115.0f, -180.0f + iy * 115.0f, 30.0f);
			AddBox(Location, FVector(CubeSize), ix + iy, true, true);
		}
	}

	// A smaller second stack layer on top of some grid cubes for visual depth.
	for (int32 ix = 1; ix < GridX - 1; ++ix)
	{
		for (int32 iy = 1; iy < GridY - 1; ++iy)
		{
			const FVector Location(350.0f + ix * 115.0f, -180.0f + iy * 115.0f, 85.0f);
			AddBox(Location, FVector(CubeSize), ix + iy + 3, true, true);
		}
	}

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

	// Point lights over the cube area and near the player spawn.
	struct FPointLightSpec
	{
		FVector Location;
		FLinearColor Color;
		float Intensity;
		float Radius;
	};
	const FPointLightSpec PointLights[] = {
		{ FVector(350.0f, 0.0f, 450.0f), FLinearColor(1.0f, 0.92f, 0.80f), 4000.0f, 2200.0f },
		{ FVector(750.0f, -250.0f, 350.0f), FLinearColor(0.55f, 0.75f, 1.0f), 2500.0f, 1800.0f },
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

UStaticMeshComponent* AMcpShowcaseEnvironment::AddBox(const FVector& Location, const FVector& Scale, int32 ColorIndex, bool bPhysics, bool bMovable)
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
	Box->SetCollisionProfileName(bPhysics ? TEXT("PhysicsActor") : TEXT("BlockAll"));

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

	if (bPhysics)
	{
		Box->SetSimulatePhysics(true);
		Box->SetEnableGravity(true);
	}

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
