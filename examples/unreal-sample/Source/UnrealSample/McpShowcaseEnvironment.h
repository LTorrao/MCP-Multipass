// Copyright contributors to the MCP Multipass project (Apache 2.0).

#pragma once

#include "CoreMinimal.h"
#include "GameFramework/Actor.h"
#include "McpShowcaseEnvironment.generated.h"

class UMaterialInstanceDynamic;
class UMaterialInterface;
class USceneComponent;
class UStaticMesh;
class UStaticMeshComponent;

/**
 * Code-generated showcase scene built at BeginPlay: a large floor, a grid/stack of
 * physics-enabled cubes with color variation, and directional + point lights.
 * Uses only engine basic-shape meshes (no imported assets) and is safe under -nullrhi.
 */
UCLASS()
class UNREALSAMPLE_API AMcpShowcaseEnvironment : public AActor
{
	GENERATED_BODY()

public:
	AMcpShowcaseEnvironment();

protected:
	virtual void BeginPlay() override;

private:
	void BuildScene();
	UStaticMeshComponent* AddBox(const FVector& Location, const FVector& Scale, int32 ColorIndex, bool bPhysics, bool bMovable);
	UMaterialInterface* GetColorMaterial(int32 ColorIndex);
	UMaterialInterface* GetFloorMaterial();

	UPROPERTY()
	TObjectPtr<USceneComponent> SceneRoot;

	UPROPERTY()
	TObjectPtr<UStaticMesh> CubeMesh;

	UPROPERTY()
	TObjectPtr<UStaticMesh> PlaneMesh;

	UPROPERTY()
	TObjectPtr<UMaterialInterface> BaseMaterial;

	UPROPERTY()
	TArray<TObjectPtr<UMaterialInstanceDynamic>> PaletteMaterials;

	UPROPERTY()
	TObjectPtr<UMaterialInstanceDynamic> FloorMaterial;

	bool bSceneBuilt = false;
};
