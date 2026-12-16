// Copyright contributors to the MCP Multipass project (Apache 2.0).

#pragma once

// Standalone SHA-256 (FIPS 180-4). No engine or third-party dependencies, so it can be
// verified outside the engine. FPlatformMisc::GetSHA256Signature is deliberately NOT
// used: as of UE 5.7 it is a stub that asserts "No SHA256 Platform implementation".

#include <stddef.h>
#include <stdint.h>
#include <string.h>

namespace McpMultipass
{
namespace Crypto
{
namespace Sha256Detail
{

inline uint32_t RoR(uint32_t X, uint32_t N)
{
	return (X >> N) | (X << (32u - N));
}

inline void Compress(uint32_t H[8], const uint8_t Block[64])
{
	static const uint32_t K[64] = {
		0x428a2f98u, 0x71374491u, 0xb5c0fbcfu, 0xe9b5dba5u, 0x3956c25bu, 0x59f111f1u, 0x923f82a4u, 0xab1c5ed5u,
		0xd807aa98u, 0x12835b01u, 0x243185beu, 0x550c7dc3u, 0x72be5d74u, 0x80deb1feu, 0x9bdc06a7u, 0xc19bf174u,
		0xe49b69c1u, 0xefbe4786u, 0x0fc19dc6u, 0x240ca1ccu, 0x2de92c6fu, 0x4a7484aau, 0x5cb0a9dcu, 0x76f988dau,
		0x983e5152u, 0xa831c66du, 0xb00327c8u, 0xbf597fc7u, 0xc6e00bf3u, 0xd5a79147u, 0x06ca6351u, 0x14292967u,
		0x27b70a85u, 0x2e1b2138u, 0x4d2c6dfcu, 0x53380d13u, 0x650a7354u, 0x766a0abbu, 0x81c2c92eu, 0x92722c85u,
		0xa2bfe8a1u, 0xa81a664bu, 0xc24b8b70u, 0xc76c51a3u, 0xd192e819u, 0xd6990624u, 0xf40e3585u, 0x106aa070u,
		0x19a4c116u, 0x1e376c08u, 0x2748774cu, 0x34b0bcb5u, 0x391c0cb3u, 0x4ed8aa4au, 0x5b9cca4fu, 0x682e6ff3u,
		0x748f82eeu, 0x78a5636fu, 0x84c87814u, 0x8cc70208u, 0x90befffau, 0xa4506cebu, 0xbef9a3f7u, 0xc67178f2u
	};

	uint32_t W[64];
	for (uint32_t t = 0; t < 16; ++t)
	{
		W[t] = (static_cast<uint32_t>(Block[4 * t]) << 24)
			| (static_cast<uint32_t>(Block[4 * t + 1]) << 16)
			| (static_cast<uint32_t>(Block[4 * t + 2]) << 8)
			| static_cast<uint32_t>(Block[4 * t + 3]);
	}
	for (uint32_t t = 16; t < 64; ++t)
	{
		const uint32_t S0 = RoR(W[t - 15], 7) ^ RoR(W[t - 15], 18) ^ (W[t - 15] >> 3);
		const uint32_t S1 = RoR(W[t - 2], 17) ^ RoR(W[t - 2], 19) ^ (W[t - 2] >> 10);
		W[t] = W[t - 16] + S0 + W[t - 7] + S1;
	}

	uint32_t A = H[0], B = H[1], C = H[2], D = H[3];
	uint32_t E = H[4], F = H[5], G = H[6], Hh = H[7];
	for (uint32_t t = 0; t < 64; ++t)
	{
		const uint32_t S1 = RoR(E, 6) ^ RoR(E, 11) ^ RoR(E, 25);
		const uint32_t Ch = (E & F) ^ (~E & G);
		const uint32_t T1 = Hh + S1 + Ch + K[t] + W[t];
		const uint32_t S0 = RoR(A, 2) ^ RoR(A, 13) ^ RoR(A, 22);
		const uint32_t Maj = (A & B) ^ (A & C) ^ (B & C);
		const uint32_t T2 = S0 + Maj;
		Hh = G; G = F; F = E; E = D + T1;
		D = C; C = B; B = A; A = T1 + T2;
	}
	H[0] += A; H[1] += B; H[2] += C; H[3] += D;
	H[4] += E; H[5] += F; H[6] += G; H[7] += Hh;
}

} // namespace Sha256Detail

/** Streaming SHA-256 state. */
struct FSha256State
{
	uint32_t H[8];
	uint64_t BitLength;
	uint32_t PartialNum;
	uint8_t Partial[64];
};

inline void Sha256Init(FSha256State& State)
{
	State.H[0] = 0x6a09e667u; State.H[1] = 0xbb67ae85u; State.H[2] = 0x3c6ef372u; State.H[3] = 0xa54ff53au;
	State.H[4] = 0x510e527fu; State.H[5] = 0x9b05688cu; State.H[6] = 0x1f83d9abu; State.H[7] = 0x5be0cd19u;
	State.BitLength = 0;
	State.PartialNum = 0;
	memset(State.Partial, 0, sizeof(State.Partial));
}

inline void Sha256Update(FSha256State& State, const uint8_t* Data, size_t Length)
{
	State.BitLength += static_cast<uint64_t>(Length) * 8u;
	while (Length > 0)
	{
		const size_t Room = 64u - State.PartialNum;
		const size_t Take = Length < Room ? Length : Room;
		memcpy(State.Partial + State.PartialNum, Data, Take);
		State.PartialNum += static_cast<uint32_t>(Take);
		Data += Take;
		Length -= Take;
		if (State.PartialNum == 64u)
		{
			Sha256Detail::Compress(State.H, State.Partial);
			State.PartialNum = 0;
		}
	}
}

inline void Sha256Final(FSha256State& State, uint8_t OutDigest[32])
{
	const uint64_t SavedBits = State.BitLength;

	const uint8_t PadByte = 0x80;
	Sha256Update(State, &PadByte, 1);
	const uint8_t Zero = 0x00;
	while (State.PartialNum != 56u)
	{
		Sha256Update(State, &Zero, 1);
	}

	uint8_t LengthBytes[8];
	for (uint32_t i = 0; i < 8; ++i)
	{
		LengthBytes[i] = static_cast<uint8_t>((SavedBits >> (56u - 8u * i)) & 0xFFu);
	}
	Sha256Update(State, LengthBytes, 8);

	for (uint32_t i = 0; i < 8; ++i)
	{
		OutDigest[4 * i + 0] = static_cast<uint8_t>((State.H[i] >> 24) & 0xFFu);
		OutDigest[4 * i + 1] = static_cast<uint8_t>((State.H[i] >> 16) & 0xFFu);
		OutDigest[4 * i + 2] = static_cast<uint8_t>((State.H[i] >> 8) & 0xFFu);
		OutDigest[4 * i + 3] = static_cast<uint8_t>(State.H[i] & 0xFFu);
	}
}

inline void Sha256(const uint8_t* Data, size_t Length, uint8_t OutDigest[32])
{
	FSha256State State;
	Sha256Init(State);
	Sha256Update(State, Data, Length);
	Sha256Final(State, OutDigest);
}

} // namespace Crypto
} // namespace McpMultipass
