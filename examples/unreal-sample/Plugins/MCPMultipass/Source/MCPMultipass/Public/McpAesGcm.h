// Copyright contributors to the MCP Multipass project (Apache 2.0).
//
// Self-contained AES-256-GCM (NIST SP 800-38D) used to encrypt the token vault
// at rest. This header is deliberately free of Unreal Engine dependencies so it
// can be compiled and tested against NIST test vectors outside the engine.
//
// Layout: 12-byte IV, 16-byte authentication tag, ciphertext same length as
// plaintext, caller-provided additional authenticated data (AAD).

#pragma once

#include <stdint.h>
#include <stddef.h>
#include <string.h>

namespace McpMultipass::Crypto
{
namespace Detail
{

inline const uint8_t* AesSbox()
{
	static const uint8_t Sbox[256] = {
		0x63,0x7c,0x77,0x7b,0xf2,0x6b,0x6f,0xc5,0x30,0x01,0x67,0x2b,0xfe,0xd7,0xab,0x76,
		0xca,0x82,0xc9,0x7d,0xfa,0x59,0x47,0xf0,0xad,0xd4,0xa2,0xaf,0x9c,0xa4,0x72,0xc0,
		0xb7,0xfd,0x93,0x26,0x36,0x3f,0xf7,0xcc,0x34,0xa5,0xe5,0xf1,0x71,0xd8,0x31,0x15,
		0x04,0xc7,0x23,0xc3,0x18,0x96,0x05,0x9a,0x07,0x12,0x80,0xe2,0xeb,0x27,0xb2,0x75,
		0x09,0x83,0x2c,0x1a,0x1b,0x6e,0x5a,0xa0,0x52,0x3b,0xd6,0xb3,0x29,0xe3,0x2f,0x84,
		0x53,0xd1,0x00,0xed,0x20,0xfc,0xb1,0x5b,0x6a,0xcb,0xbe,0x39,0x4a,0x4c,0x58,0xcf,
		0xd0,0xef,0xaa,0xfb,0x43,0x4d,0x33,0x85,0x45,0xf9,0x02,0x7f,0x50,0x3c,0x9f,0xa8,
		0x51,0xa3,0x40,0x8f,0x92,0x9d,0x38,0xf5,0xbc,0xb6,0xda,0x21,0x10,0xff,0xf3,0xd2,
		0xcd,0x0c,0x13,0xec,0x5f,0x97,0x44,0x17,0xc4,0xa7,0x7e,0x3d,0x64,0x5d,0x19,0x73,
		0x60,0x81,0x4f,0xdc,0x22,0x2a,0x90,0x88,0x46,0xee,0xb8,0x14,0xde,0x5e,0x0b,0xdb,
		0xe0,0x32,0x3a,0x0a,0x49,0x06,0x24,0x5c,0xc2,0xd3,0xac,0x62,0x91,0x95,0xe4,0x79,
		0xe7,0xc8,0x37,0x6d,0x8d,0xd5,0x4e,0xa9,0x6c,0x56,0xf4,0xea,0x65,0x7a,0xae,0x08,
		0xba,0x78,0x25,0x2e,0x1c,0xa6,0xb4,0xc6,0xe8,0xdd,0x74,0x1f,0x4b,0xbd,0x8b,0x8a,
		0x70,0x3e,0xb5,0x66,0x48,0x03,0xf6,0x0e,0x61,0x35,0x57,0xb9,0x86,0xc1,0x1d,0x9e,
		0xe1,0xf8,0x98,0x11,0x69,0xd9,0x8e,0x94,0x9b,0x1e,0x87,0xe9,0xce,0x55,0x28,0xdf,
		0x8c,0xa1,0x89,0x0d,0xbf,0xe6,0x42,0x68,0x41,0x99,0x2d,0x0f,0xb0,0x54,0xbb,0x16
	};
	return Sbox;
}

inline uint8_t XTime(uint8_t Value)
{
	return static_cast<uint8_t>((Value << 1) ^ ((Value & 0x80) ? 0x1b : 0x00));
}

inline uint64_t LoadBe64(const uint8_t* Bytes)
{
	uint64_t Value = 0;
	for (int I = 0; I < 8; ++I)
	{
		Value = (Value << 8) | Bytes[I];
	}
	return Value;
}

inline void StoreBe64(uint8_t* Bytes, uint64_t Value)
{
	for (int I = 0; I < 8; ++I)
	{
		Bytes[I] = static_cast<uint8_t>(Value >> (56 - 8 * I));
	}
}

inline void Inc32(uint8_t Block[16])
{
	for (int I = 15; I >= 12; --I)
	{
		if (++Block[I] != 0)
		{
			break;
		}
	}
}

/** GF(2^128) multiplication as required by GHASH (bit-reflected representation). */
inline void GHashMultiply(uint8_t X[16], const uint8_t H[16])
{
	uint64_t VHi = LoadBe64(H);
	uint64_t VLo = LoadBe64(H + 8);
	uint64_t ZHi = 0;
	uint64_t ZLo = 0;
	for (int Bit = 0; Bit < 128; ++Bit)
	{
		// GCM numbers bits MSB-first starting at byte 0.
		if ((X[Bit / 8] >> (7 - (Bit % 8))) & 1)
		{
			ZHi ^= VHi;
			ZLo ^= VLo;
		}
		const bool Lsb = (VLo & 1) != 0;
		VLo = (VLo >> 1) | (VHi << 63);
		VHi >>= 1;
		if (Lsb)
		{
			VHi ^= 0xE100000000000000ULL;
		}
	}
	StoreBe64(X, ZHi);
	StoreBe64(X + 8, ZLo);
}

/** Absorbs a (possibly partial) buffer into the GHASH accumulator Y. */
inline void GHashAbsorb(uint8_t Y[16], const uint8_t H[16], const uint8_t* Data, size_t Length)
{
	size_t Offset = 0;
	while (Offset < Length)
	{
		uint8_t Block[16];
		memset(Block, 0, 16);
		const size_t Chunk = (Length - Offset < 16) ? (Length - Offset) : 16;
		memcpy(Block, Data + Offset, Chunk);
		for (int I = 0; I < 16; ++I)
		{
			Y[I] ^= Block[I];
		}
		GHashMultiply(Y, H);
		Offset += 16;
	}
}

inline void GHashAbsorbBlock(uint8_t Y[16], const uint8_t H[16], const uint8_t Block[16])
{
	for (int I = 0; I < 16; ++I)
	{
		Y[I] ^= Block[I];
	}
	GHashMultiply(Y, H);
}

} // namespace Detail

/** AES-256 block cipher (encryption direction only; GCM only needs it). */
class FAes256
{
public:
	static constexpr int KeyBytes = 32;
	static constexpr int BlockBytes = 16;
	static constexpr int RoundKeyBytes = 240; // 4 * (Nr + 1) words, Nr = 14.

	/** Expands a 32-byte key into the round keys. */
	void Init(const uint8_t Key[KeyBytes])
	{
		const uint8_t* Sbox = Detail::AesSbox();
		static const uint8_t Rcon[8] = { 0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40 };

		// AES-256 key expansion: Nk = 8 words, 60 words total (Nr = 14).
		memcpy(RoundKeys, Key, KeyBytes);
		for (int Word = 8; Word < 60; ++Word)
		{
			uint8_t Temp[4];
			memcpy(Temp, RoundKeys + 4 * (Word - 1), 4);
			if (Word % 8 == 0)
			{
				const uint8_t Rotated[4] = { Temp[1], Temp[2], Temp[3], Temp[0] };
				for (int J = 0; J < 4; ++J)
				{
					Temp[J] = Sbox[Rotated[J]];
				}
				Temp[0] ^= Rcon[Word / 8];
			}
			else if (Word % 8 == 4)
			{
				for (int J = 0; J < 4; ++J)
				{
					Temp[J] = Sbox[Temp[J]];
				}
			}
			for (int J = 0; J < 4; ++J)
			{
				RoundKeys[4 * Word + J] = static_cast<uint8_t>(RoundKeys[4 * (Word - 8) + J] ^ Temp[J]);
			}
		}
	}

	/** Encrypts one 16-byte block (In and Out may alias). */
	void EncryptBlock(const uint8_t In[BlockBytes], uint8_t Out[BlockBytes]) const
	{
		const uint8_t* Sbox = Detail::AesSbox();
		uint8_t State[BlockBytes];
		memcpy(State, In, BlockBytes);

		// Round 0: AddRoundKey only.
		for (int I = 0; I < BlockBytes; ++I)
		{
			State[I] ^= RoundKeys[I];
		}

		for (int Round = 1; Round < 14; ++Round)
		{
			for (int I = 0; I < BlockBytes; ++I)
			{
				State[I] = Sbox[State[I]];
			}
			// ShiftRows (row r rotates left by r; byte index = row + 4 * col).
			uint8_t Shifted[BlockBytes];
			for (int Row = 0; Row < 4; ++Row)
			{
				for (int Col = 0; Col < 4; ++Col)
				{
					Shifted[Row + 4 * Col] = State[Row + 4 * ((Col + Row) % 4)];
				}
			}
			memcpy(State, Shifted, BlockBytes);
			// MixColumns
			for (int Col = 0; Col < 4; ++Col)
			{
				uint8_t* Column = State + 4 * Col;
				const uint8_t A0 = Column[0], A1 = Column[1], A2 = Column[2], A3 = Column[3];
				Column[0] = static_cast<uint8_t>(Detail::XTime(A0) ^ (Detail::XTime(A1) ^ A1) ^ A2 ^ A3);
				Column[1] = static_cast<uint8_t>(A0 ^ Detail::XTime(A1) ^ (Detail::XTime(A2) ^ A2) ^ A3);
				Column[2] = static_cast<uint8_t>(A0 ^ A1 ^ Detail::XTime(A2) ^ (Detail::XTime(A3) ^ A3));
				Column[3] = static_cast<uint8_t>((Detail::XTime(A0) ^ A0) ^ A1 ^ A2 ^ Detail::XTime(A3));
			}
			// AddRoundKey
			for (int I = 0; I < BlockBytes; ++I)
			{
				State[I] ^= RoundKeys[16 * Round + I];
			}
		}

		// Final round (no MixColumns).
		for (int I = 0; I < BlockBytes; ++I)
		{
			State[I] = Sbox[State[I]];
		}
		uint8_t Shifted[BlockBytes];
		for (int Row = 0; Row < 4; ++Row)
		{
			for (int Col = 0; Col < 4; ++Col)
			{
				Shifted[Row + 4 * Col] = State[Row + 4 * ((Col + Row) % 4)];
			}
		}
		memcpy(State, Shifted, BlockBytes);
		for (int I = 0; I < BlockBytes; ++I)
		{
			State[I] ^= RoundKeys[16 * 14 + I];
		}
		memcpy(Out, State, BlockBytes);
	}

private:
	uint8_t RoundKeys[RoundKeyBytes];
};

/**
 * AES-256-GCM authenticated encryption.
 * Key: 32 bytes, Iv: 12 bytes. CipherText receives PlainTextLength bytes;
 * OutTag receives 16 bytes. AAD is bound to the tag.
 */
inline void Aes256GcmEncrypt(
	const uint8_t Key[FAes256::KeyBytes],
	const uint8_t Iv[12],
	const uint8_t* PlainText,
	size_t PlainTextLength,
	const uint8_t* AdditionalAuthenticatedData,
	size_t AadLength,
	uint8_t* CipherText,
	uint8_t OutTag[16])
{
	FAes256 Aes;
	Aes.Init(Key);

	// H = E(K, 0^128) and J0 = IV || 0x00000001 (96-bit IV per SP 800-38D).
	uint8_t H[16];
	memset(H, 0, 16);
	Aes.EncryptBlock(H, H);

	uint8_t J0[16];
	memcpy(J0, Iv, 12);
	J0[12] = 0x00;
	J0[13] = 0x00;
	J0[14] = 0x00;
	J0[15] = 0x01;

	// CTR encryption starting at inc32(J0).
	uint8_t Counter[16];
	memcpy(Counter, J0, 16);
	Detail::Inc32(Counter);
	for (size_t Offset = 0; Offset < PlainTextLength; Offset += 16)
	{
		uint8_t KeyStream[16];
		Aes.EncryptBlock(Counter, KeyStream);
		const size_t Chunk = (PlainTextLength - Offset < 16) ? (PlainTextLength - Offset) : 16;
		for (size_t I = 0; I < Chunk; ++I)
		{
			CipherText[Offset + I] = static_cast<uint8_t>(PlainText[Offset + I] ^ KeyStream[I]);
		}
		Detail::Inc32(Counter);
	}

	// GHASH over AAD (zero-padded), ciphertext (zero-padded), then lengths.
	uint8_t Y[16];
	memset(Y, 0, 16);
	Detail::GHashAbsorb(Y, H, AdditionalAuthenticatedData, AadLength);
	Detail::GHashAbsorb(Y, H, CipherText, PlainTextLength);
	uint8_t LengthBlock[16];
	Detail::StoreBe64(LengthBlock, static_cast<uint64_t>(AadLength) * 8);
	Detail::StoreBe64(LengthBlock + 8, static_cast<uint64_t>(PlainTextLength) * 8);
	Detail::GHashAbsorbBlock(Y, H, LengthBlock);

	// Tag = GHASH result XOR E(K, J0).
	uint8_t EJ0[16];
	Aes.EncryptBlock(J0, EJ0);
	for (int I = 0; I < 16; ++I)
	{
		OutTag[I] = static_cast<uint8_t>(Y[I] ^ EJ0[I]);
	}
}

/**
 * AES-256-GCM authenticated decryption. Verifies the tag (constant-time
 * comparison) before decrypting; returns false when the tag does not match.
 */
inline bool Aes256GcmDecrypt(
	const uint8_t Key[FAes256::KeyBytes],
	const uint8_t Iv[12],
	const uint8_t* CipherText,
	size_t CipherTextLength,
	const uint8_t* AdditionalAuthenticatedData,
	size_t AadLength,
	const uint8_t Tag[16],
	uint8_t* PlainText)
{
	FAes256 Aes;
	Aes.Init(Key);

	uint8_t H[16];
	memset(H, 0, 16);
	Aes.EncryptBlock(H, H);

	uint8_t J0[16];
	memcpy(J0, Iv, 12);
	J0[12] = 0x00;
	J0[13] = 0x00;
	J0[14] = 0x00;
	J0[15] = 0x01;

	uint8_t Y[16];
	memset(Y, 0, 16);
	Detail::GHashAbsorb(Y, H, AdditionalAuthenticatedData, AadLength);
	Detail::GHashAbsorb(Y, H, CipherText, CipherTextLength);
	uint8_t LengthBlock[16];
	Detail::StoreBe64(LengthBlock, static_cast<uint64_t>(AadLength) * 8);
	Detail::StoreBe64(LengthBlock + 8, static_cast<uint64_t>(CipherTextLength) * 8);
	Detail::GHashAbsorbBlock(Y, H, LengthBlock);

	uint8_t EJ0[16];
	Aes.EncryptBlock(J0, EJ0);

	uint8_t Diff = 0;
	for (int I = 0; I < 16; ++I)
	{
		const uint8_t Computed = static_cast<uint8_t>(Y[I] ^ EJ0[I]);
		Diff |= static_cast<uint8_t>(Computed ^ Tag[I]);
	}
	if (Diff != 0)
	{
		return false;
	}

	uint8_t Counter[16];
	memcpy(Counter, J0, 16);
	Detail::Inc32(Counter);
	for (size_t Offset = 0; Offset < CipherTextLength; Offset += 16)
	{
		uint8_t KeyStream[16];
		Aes.EncryptBlock(Counter, KeyStream);
		const size_t Chunk = (CipherTextLength - Offset < 16) ? (CipherTextLength - Offset) : 16;
		for (size_t I = 0; I < Chunk; ++I)
		{
			PlainText[Offset + I] = static_cast<uint8_t>(CipherText[Offset + I] ^ KeyStream[I]);
		}
		Detail::Inc32(Counter);
	}
	return true;
}

} // namespace McpMultipass::Crypto
