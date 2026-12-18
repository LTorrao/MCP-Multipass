// Copyright contributors to the MCP Multipass project (Apache 2.0).

#include "McpSecureRandom.h"

#if PLATFORM_WINDOWS
#include "Windows/AllowWindowsPlatformTypes.h"
#include <windows.h>
#include <bcrypt.h>
#include "Windows/HideWindowsPlatformTypes.h"
#pragma comment(lib, "bcrypt.lib")
#elif PLATFORM_LINUX
#include <sys/random.h>
#include <errno.h>
#elif PLATFORM_APPLE
#include <stdlib.h>
#endif

bool FMcpSecureRandom::FillBytes(void* Buffer, int32 Length)
{
	if (Length <= 0 || Buffer == nullptr)
	{
		return Length == 0;
	}

#if PLATFORM_WINDOWS
	NTSTATUS Status = BCryptGenRandom(nullptr, static_cast<PUCHAR>(Buffer), static_cast<ULONG>(Length), BCRYPT_USE_SYSTEM_PREFERRED_RNG);
	return Status == 0;
#elif PLATFORM_LINUX
	uint8* Out = static_cast<uint8*>(Buffer);
	int32 Remaining = Length;
	while (Remaining > 0)
	{
		const ssize_t Got = getrandom(Out, static_cast<size_t>(Remaining), 0);
		if (Got < 0)
		{
			if (errno == EINTR)
			{
				continue;
			}
			return false;
		}
		Out += Got;
		Remaining -= static_cast<int32>(Got);
	}
	return true;
#elif PLATFORM_APPLE
	arc4random_buf(Buffer, static_cast<size_t>(Length));
	return true;
#else
	// No verified cryptographically secure random source on this platform.
	return false;
#endif
}

TArray<uint8> FMcpSecureRandom::Bytes(int32 Length)
{
	TArray<uint8> Out;
	if (Length <= 0)
	{
		return Out;
	}
	Out.SetNumUninitialized(Length);
	if (!FillBytes(Out.GetData(), Length))
	{
		Out.Reset();
	}
	return Out;
}
