// Copyright contributors to the MCP Multipass project (Apache 2.0).

#include "McpShowcaseCharacter.h"
#include "Animation/AnimInstance.h"
#include "Camera/CameraComponent.h"
#include "Components/CapsuleComponent.h"
#include "Components/SkeletalMeshComponent.h"
#include "Engine/SkeletalMesh.h"
#include "GameFramework/CharacterMovementComponent.h"
#include "GameFramework/PlayerController.h"
#include "GameFramework/SpringArmComponent.h"
#include "UObject/ConstructorHelpers.h"

AMcpShowcaseCharacter::AMcpShowcaseCharacter()
{
	PrimaryActorTick.bCanEverTick = false;

	bUseControllerRotationPitch = false;
	bUseControllerRotationYaw = false;
	bUseControllerRotationRoll = false;

	GetCapsuleComponent()->InitCapsuleSize(42.0f, 96.0f);

	if (UCharacterMovementComponent* Movement = GetCharacterMovement())
	{
		// Turn the mannequin toward the movement direction while WASD stays camera-yaw relative.
		Movement->bOrientRotationToMovement = true;
		Movement->RotationRate = FRotator(0.0f, 500.0f, 0.0f);
		Movement->MaxWalkSpeed = 500.0f;
		Movement->JumpZVelocity = 420.0f;
		Movement->AirControl = 0.35f;
	}

	// Real Unreal mannequin visual (cooked from Content/Characters/Mannequins) with the
	// unarmed idle/walk/run animation blueprint. Setup is render-independent and safe under -nullrhi.
	if (USkeletalMeshComponent* CharacterMesh = GetMesh())
	{
		CharacterMesh->SetRelativeLocationAndRotation(FVector(0.0f, 0.0f, -90.0f), FRotator(0.0f, -90.0f, 0.0f));
		CharacterMesh->SetCollisionEnabled(ECollisionEnabled::NoCollision);

		static ConstructorHelpers::FObjectFinder<USkeletalMesh> MannyFinder(
			TEXT("/Game/Characters/Mannequins/Meshes/SKM_Manny_Simple.SKM_Manny_Simple"));
		if (MannyFinder.Succeeded())
		{
			CharacterMesh->SetSkeletalMeshAsset(MannyFinder.Object);
		}
		else
		{
			UE_LOG(LogTemp, Warning, TEXT("MCP SHOWCASE: /Game/Characters/Mannequins/Meshes/SKM_Manny_Simple unavailable; character has no mannequin mesh."));
		}

		static ConstructorHelpers::FClassFinder<UAnimInstance> AnimClassFinder(
			TEXT("/Game/Characters/Mannequins/Anims/Unarmed/ABP_Unarmed"));
		if (AnimClassFinder.Succeeded() && AnimClassFinder.Class)
		{
			CharacterMesh->SetAnimationMode(EAnimationMode::AnimationBlueprint);
			CharacterMesh->SetAnimInstanceClass(AnimClassFinder.Class);
		}
		else
		{
			UE_LOG(LogTemp, Warning, TEXT("MCP SHOWCASE: /Game/Characters/Mannequins/Anims/Unarmed/ABP_Unarmed unavailable; character has no animation blueprint."));
		}
	}

	CameraBoom = CreateDefaultSubobject<USpringArmComponent>(TEXT("CameraBoom"));
	CameraBoom->SetupAttachment(GetCapsuleComponent());
	CameraBoom->SetRelativeLocation(FVector(0.0f, 0.0f, 60.0f));
	CameraBoom->TargetArmLength = 450.0f;
	CameraBoom->bUsePawnControlRotation = true;
	CameraBoom->bDoCollisionTest = false;

	FollowCamera = CreateDefaultSubobject<UCameraComponent>(TEXT("FollowCamera"));
	FollowCamera->SetupAttachment(CameraBoom, USpringArmComponent::SocketName);
	FollowCamera->bUsePawnControlRotation = false;
}

void AMcpShowcaseCharacter::SetupPlayerInputComponent(UInputComponent* PlayerInputComponent)
{
	Super::SetupPlayerInputComponent(PlayerInputComponent);
	if (!PlayerInputComponent)
	{
		return;
	}

	PlayerInputComponent->BindAxis(TEXT("MoveForward"), this, &AMcpShowcaseCharacter::MoveForward);
	PlayerInputComponent->BindAxis(TEXT("MoveRight"), this, &AMcpShowcaseCharacter::MoveRight);
	PlayerInputComponent->BindAxis(TEXT("Turn"), this, &AMcpShowcaseCharacter::Turn);
	PlayerInputComponent->BindAxis(TEXT("LookUp"), this, &AMcpShowcaseCharacter::LookUp);
	PlayerInputComponent->BindAction(TEXT("Jump"), IE_Pressed, this, &ACharacter::Jump);
	PlayerInputComponent->BindAction(TEXT("Jump"), IE_Released, this, &ACharacter::StopJumping);
}

void AMcpShowcaseCharacter::MoveForward(float Value)
{
	if (!Controller || FMath::IsNearlyZero(Value))
	{
		return;
	}
	const FRotator YawRotation(0.0f, Controller->GetControlRotation().Yaw, 0.0f);
	const FVector Direction = FRotationMatrix(YawRotation).GetUnitAxis(EAxis::X);
	AddMovementInput(Direction, Value);
}

void AMcpShowcaseCharacter::MoveRight(float Value)
{
	if (!Controller || FMath::IsNearlyZero(Value))
	{
		return;
	}
	const FRotator YawRotation(0.0f, Controller->GetControlRotation().Yaw, 0.0f);
	const FVector Direction = FRotationMatrix(YawRotation).GetUnitAxis(EAxis::Y);
	AddMovementInput(Direction, Value);
}

void AMcpShowcaseCharacter::Turn(float Value)
{
	AddControllerYawInput(Value);
}

void AMcpShowcaseCharacter::LookUp(float Value)
{
	AddControllerPitchInput(Value);
}
