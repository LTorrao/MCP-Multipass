// Copyright contributors to the MCP Multipass project (Apache 2.0).

#pragma once

#include "CoreMinimal.h"
#include "GameFramework/Character.h"
#include "McpShowcaseCharacter.generated.h"

class UCameraComponent;
class USpringArmComponent;

/**
 * Walkable showcase character using the Unreal Quinn mannequin (SKM_Quinn_Simple) with the
 * judge outfit material instances (MI_Quinn_Judge_01/02), the ABP_Unarmed animation
 * blueprint and a third-person spring-arm camera.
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

	virtual void SetupPlayerInputComponent(UInputComponent* PlayerInputComponent) override;

protected:
	void MoveForward(float Value);
	void MoveRight(float Value);
	void Turn(float Value);
	void LookUp(float Value);

private:
	UPROPERTY()
	TObjectPtr<USpringArmComponent> CameraBoom;

	UPROPERTY()
	TObjectPtr<UCameraComponent> FollowCamera;
};
