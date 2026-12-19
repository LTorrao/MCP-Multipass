// Copyright contributors to the MCP Multipass project (Apache 2.0).

#pragma once

#include "CoreMinimal.h"
#include "GameFramework/Character.h"
#include "McpShowcaseCharacter.generated.h"

class UAnimSequence;
class UCameraComponent;
class USpringArmComponent;

/**
 * Walkable showcase character using the CC0 Quaternius "Animated Women" Lady mesh
 * (SK_Lady: orange hair, white t-shirt, grey trousers, white/grey trainers) with its
 * own skeleton and Idle/Walk/Run/Jump animation sequences, plus a third-person
 * spring-arm camera.
 * Uses legacy input bindings from Config/DefaultInput.ini on keys that do not overlap the HUD:
 *   W / A / S / D - move relative to controller yaw
 *   Mouse         - look (AddControllerYawInput / AddControllerPitchInput)
 *   Space         - jump
 */
UCLASS()
class UNREALSAMPLE_API AMcpShowcaseCharacter : public ACharacter
{
	GENERATED_BODY()

public:
	AMcpShowcaseCharacter();

	virtual void BeginPlay() override;
	virtual void Tick(float DeltaSeconds) override;
	virtual void SetupPlayerInputComponent(UInputComponent* PlayerInputComponent) override;

protected:
	void UpdateLocomotionAnimation();
	void MoveForward(float Value);
	void MoveRight(float Value);
	void Turn(float Value);
	void LookUp(float Value);

private:
	UPROPERTY()
	TObjectPtr<USpringArmComponent> CameraBoom;

	UPROPERTY()
	TObjectPtr<UCameraComponent> FollowCamera;

	UPROPERTY(BlueprintReadOnly, Category="Showcase", meta=(AllowPrivateAccess="true"))
	TObjectPtr<UAnimSequence> IdleAnimation;

	UPROPERTY(BlueprintReadOnly, Category="Showcase", meta=(AllowPrivateAccess="true"))
	TObjectPtr<UAnimSequence> WalkAnimation;

	UPROPERTY(BlueprintReadOnly, Category="Showcase", meta=(AllowPrivateAccess="true"))
	TObjectPtr<UAnimSequence> RunAnimation;

	UPROPERTY(BlueprintReadOnly, Category="Showcase", meta=(AllowPrivateAccess="true"))
	TObjectPtr<UAnimSequence> JumpAnimation;

	UPROPERTY(BlueprintReadOnly, Category="Showcase", meta=(AllowPrivateAccess="true"))
	TObjectPtr<UAnimSequence> CurrentAnimation;
};
