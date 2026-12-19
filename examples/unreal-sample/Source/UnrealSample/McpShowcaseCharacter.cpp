// Copyright contributors to the MCP Multipass project (Apache 2.0).

#include "McpShowcaseCharacter.h"
#include "Animation/AnimSequence.h"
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
	PrimaryActorTick.bCanEverTick = true;

	bUseControllerRotationPitch = false;
	bUseControllerRotationYaw = false;
	bUseControllerRotationRoll = false;

	GetCapsuleComponent()->InitCapsuleSize(42.0f, 96.0f);

	if (UCharacterMovementComponent* Movement = GetCharacterMovement())
	{
		// Turn the character toward the movement direction while WASD stays camera-yaw relative.
		Movement->bOrientRotationToMovement = true;
		Movement->RotationRate = FRotator(0.0f, 500.0f, 0.0f);
		Movement->MaxWalkSpeed = 500.0f;
		Movement->JumpZVelocity = 420.0f;
		Movement->AirControl = 0.35f;
	}

	// Aria Blake character (cooked from Content/AriaBlake) with her own materials and
	// Idle/Walk/Run/Jump sequences. ABP_Ariablake is not used because its parent ABP_Manny
	// references a Control Rig asset that is absent from the UE 5.9 project; single-node
	// playback keeps the existing locomotion logic and avoids that dependency.
	if (USkeletalMeshComponent* CharacterMesh = GetMesh())
	{
		// SKM_Ariablake is ~191 cm tall; its feet sit at local z = -1.37 cm, so -94.6 cm
		// places them at the capsule bottom (-96 cm). The mesh faces +Y in mesh space.
		CharacterMesh->SetRelativeLocationAndRotation(FVector(0.0f, 0.0f, -94.6f), FRotator(0.0f, -90.0f, 0.0f));
		CharacterMesh->SetCollisionEnabled(ECollisionEnabled::NoCollision);

		static ConstructorHelpers::FObjectFinder<USkeletalMesh> AriaFinder(
			TEXT("/Game/AriaBlake/Meshes/SKM_Ariablake.SKM_Ariablake"));
		if (AriaFinder.Succeeded())
		{
			CharacterMesh->SetSkeletalMeshAsset(AriaFinder.Object);
		}
		else
		{
			UE_LOG(LogTemp, Warning, TEXT("MCP SHOWCASE: /Game/AriaBlake/Meshes/SKM_Ariablake unavailable; character has no Aria mesh."));
		}

		static ConstructorHelpers::FObjectFinder<UAnimSequence> IdleFinder(
			TEXT("/Game/AriaBlake/Animation/AS_MF_Idle.AS_MF_Idle"));
		if (IdleFinder.Succeeded())
		{
			IdleAnimation = IdleFinder.Object;
		}
		static ConstructorHelpers::FObjectFinder<UAnimSequence> WalkFinder(
			TEXT("/Game/AriaBlake/Animation/AS_MF_Walk_Fwd.AS_MF_Walk_Fwd"));
		if (WalkFinder.Succeeded())
		{
			WalkAnimation = WalkFinder.Object;
		}
		static ConstructorHelpers::FObjectFinder<UAnimSequence> RunFinder(
			TEXT("/Game/AriaBlake/Animation/AS_MF_Run_Fwd.AS_MF_Run_Fwd"));
		if (RunFinder.Succeeded())
		{
			RunAnimation = RunFinder.Object;
		}
		static ConstructorHelpers::FObjectFinder<UAnimSequence> JumpFinder(
			TEXT("/Game/AriaBlake/Animation/AS_MM_Jump.AS_MM_Jump"));
		if (JumpFinder.Succeeded())
		{
			JumpAnimation = JumpFinder.Object;
		}

		if (!IdleAnimation || !WalkAnimation || !RunAnimation || !JumpAnimation)
		{
			UE_LOG(LogTemp, Warning, TEXT("MCP SHOWCASE: one or more Aria animation sequences are unavailable."));
		}
		CharacterMesh->SetAnimationMode(EAnimationMode::AnimationSingleNode);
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

void AMcpShowcaseCharacter::BeginPlay()
{
	Super::BeginPlay();
	UpdateLocomotionAnimation();
}

void AMcpShowcaseCharacter::Tick(float DeltaSeconds)
{
	Super::Tick(DeltaSeconds);
	UpdateLocomotionAnimation();
}

void AMcpShowcaseCharacter::UpdateLocomotionAnimation()
{
	USkeletalMeshComponent* CharacterMesh = GetMesh();
	if (!CharacterMesh)
	{
		return;
	}

	UAnimSequence* Desired = IdleAnimation.Get();
	if (const UCharacterMovementComponent* Movement = GetCharacterMovement())
	{
		if (Movement->IsFalling())
		{
			Desired = JumpAnimation ? JumpAnimation.Get() : Desired;
		}
		else
		{
			const float Speed = GetVelocity().Size2D();
			if (Speed > 350.0f && RunAnimation)
			{
				Desired = RunAnimation.Get();
			}
			else if (Speed > 10.0f && WalkAnimation)
			{
				Desired = WalkAnimation.Get();
			}
		}
	}

	if (Desired && Desired != CurrentAnimation)
	{
		CurrentAnimation = Desired;
		CharacterMesh->PlayAnimation(Desired, true);
	}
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
