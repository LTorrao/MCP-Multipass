// Copyright contributors to the MCP Multipass project (Apache 2.0).

#pragma once

#include "CoreMinimal.h"
#include "GameFramework/Actor.h"
#include "McpShowcaseEnvironment.generated.h"

class AMcpNewsFeedActor;
class UMaterialInstanceDynamic;
class UMaterialInterface;
class USceneComponent;
class UStaticMesh;
class UStaticMeshComponent;
class UTextRenderComponent;

/** One pushable physics box with a name label attached above it (label follows the box). */
UCLASS()
class UNREALSAMPLE_API AMcpLabeledBox : public AActor
{
	GENERATED_BODY()

public:
	AMcpLabeledBox();

	/** Configures the box after spawning: mesh, color, label text. */
	void Configure(UStaticMesh* Mesh, UMaterialInterface* Material, const FString& DisplayName, float LabelHeight);

private:
	UPROPERTY()
	TObjectPtr<UStaticMeshComponent> MeshRoot;

	UPROPERTY()
	TObjectPtr<UTextRenderComponent> Label;
};

/** One labeled showcase entry: a colored box with its name floating above it. */
USTRUCT(BlueprintType)
struct FMcpShowcaseEntry
{
	GENERATED_BODY()

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "MCP Showcase")
	FString Name;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "MCP Showcase")
	FString Description;
};

/**
 * Code-generated showcase scene built at BeginPlay: a large floor, directional + point
 * lights, and one pushable physics box with a floating text label per news-feed entry
 * (rebuilt whenever the feed updates). Uses only engine basic-shape meshes and is safe
 * under -nullrhi.
 */
UCLASS()
class UNREALSAMPLE_API AMcpShowcaseEnvironment : public AActor
{
	GENERATED_BODY()

public:
	AMcpShowcaseEnvironment();

	/** Rebuilds the labeled-box grid from a list of entries (capped at 100 boxes). */
	UFUNCTION(BlueprintCallable, Category = "MCP Showcase")
	void BuildLabeledScene(const TArray<FMcpShowcaseEntry>& Entries);

	/** Removes all labeled boxes and labels, leaving the floor and lights. */
	UFUNCTION(BlueprintCallable, Category = "MCP Showcase")
	void ClearLabeledScene();

	UFUNCTION(BlueprintPure, Category = "MCP Showcase")
	int32 GetLabeledBoxCount() const { return LabeledBoxCount; }

protected:
	virtual void BeginPlay() override;
	virtual void EndPlay(const EEndPlayReason::Type EndPlayReason) override;

private:
	void BuildBaseScene();
	void RebuildFromFeed();
	UStaticMeshComponent* AddBox(const FVector& Location, const FVector& Scale, int32 ColorIndex, bool bMovable);
	UMaterialInterface* GetColorMaterial(int32 ColorIndex);
	UMaterialInterface* GetFloorMaterial();
	UFUNCTION()
	void HandleFeedUpdated(bool bSuccess, FString Message);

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

	/** Spawned labeled boxes; each is its own actor so physics and the label move together. */
	UPROPERTY()
	TArray<TObjectPtr<class AMcpLabeledBox>> LabeledBoxes;

	TWeakObjectPtr<AMcpNewsFeedActor> FeedActor;
	int32 LabeledBoxCount = 0;
	bool bBaseSceneBuilt = false;
};
