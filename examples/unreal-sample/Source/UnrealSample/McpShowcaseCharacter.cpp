// Copyright contributors to the MCP Multipass project (Apache 2.0).

#include "McpShowcaseCharacter.h"
#include "Animation/AnimInstance.h"
#include "Animation/AnimSequence.h"
#include "Camera/CameraComponent.h"
#include "Components/CapsuleComponent.h"
#include "Components/SkeletalMeshComponent.h"
#include "Engine/SkeletalMesh.h"
#include "GameFramework/CharacterMovementComponent.h"
#include "GameFramework/PlayerController.h"
#include "GameFramework/SpringArmComponent.h"
#include "Materials/MaterialInterface.h"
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

	// CC0 Grab3D "Business Woman" Lady visual (cooked from Content/Characters/Lady): 30k-tri
	// rigged mesh with a luminance-preserving texture recolor (orange bob hair, white top,
	// grey trousers, white trainers with dark soles) and its own Idle/Walk/Run/Jump animation
	// sequences. Setup is render-independent and safe under -nullrhi.
	if (USkeletalMeshComponent* CharacterMesh = GetMesh())
	{
		// SK_Lady is 170 cm tall and faces +Y in mesh space, matching the old Quinn mesh yaw.
		CharacterMesh->SetRelativeLocationAndRotation(FVector(0.0f, 0.0f, -95.3f), FRotator(0.0f, -90.0f, 0.0f));
		CharacterMesh->SetCollisionEnabled(ECollisionEnabled::NoCollision);

		static ConstructorHelpers::FObjectFinder<USkeletalMesh> LadyFinder(
			TEXT("/Game/Characters/Lady/SK_Lady.SK_Lady"));
		if (LadyFinder.Succeeded())
		{
			CharacterMesh->SetSkeletalMeshAsset(LadyFinder.Object);
		}
		else
		{
			UE_LOG(LogTemp, Warning, TEXT("MCP SHOWCASE: /Game/Characters/Lady/SK_Lady unavailable; character has no Lady mesh."));
		}

		static ConstructorHelpers::FObjectFinder<UAnimSequence> IdleFinder(
			TEXT("/Game/Characters/Lady/A_Lady_Idle.A_Lady_Idle"));
		if (IdleFinder.Succeeded())
		{
			IdleAnimation = IdleFinder.Object;
		}
		static ConstructorHelpers::FObjectFinder<UAnimSequence> WalkFinder(
			TEXT("/Game/Characters/Lady/A_Lady_Walk.A_Lady_Walk"));
		if (WalkFinder.Succeeded())
		{
			WalkAnimation = WalkFinder.Object;
		}
		static ConstructorHelpers::FObjectFinder<UAnimSequence> RunFinder(
			TEXT("/Game/Characters/Lady/A_Lady_Run.A_Lady_Run"));
		if (RunFinder.Succeeded())
		{
			RunAnimation = RunFinder.Object;
		}
		static ConstructorHelpers::FObjectFinder<UAnimSequence> JumpFinder(
			TEXT("/Game/Characters/Lady/A_Lady_Jump.A_Lady_Jump"));
		if (JumpFinder.Succeeded())
		{
			JumpAnimation = JumpFinder.Object;
		}

		if (!IdleAnimation || !WalkAnimation || !RunAnimation || !JumpAnimation)
		{
			UE_LOG(LogTemp, Warning, TEXT("MCP SHOWCASE: one or more Lady animation sequences are unavailable."));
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
