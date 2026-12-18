// Copyright contributors to the MCP Multipass project (Apache 2.0).

#pragma once

#include "CoreMinimal.h"

/** Cryptographically secure random bytes (PKCE verifiers, OAuth state, AES-GCM IVs, vault keys). */
class MCPMULTIPASS_API FMcpSecureRandom
{
public:
	/** Fills Buffer with Length random bytes. Returns false if no secure source is available. */
	static bool FillBytes(void* Buffer, int32 Length);

	/** Returns Length random bytes (empty array on failure). */
	static TArray<uint8> Bytes(int32 Length);
};
