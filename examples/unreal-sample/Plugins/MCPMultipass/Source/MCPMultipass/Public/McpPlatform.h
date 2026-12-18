// Copyright contributors to the MCP Multipass project (Apache 2.0).

#pragma once

#include "CoreMinimal.h"
#include "Misc/Base64.h"
#include "Containers/StringConv.h"
#include "McpSha256.h"

namespace McpPlatform
{

/** UTF-8 bytes of a string. */
inline TArray<uint8> Utf8Bytes(const FString& Text)
{
	FTCHARToUTF8 Converter(*Text);
	TArray<uint8> Bytes;
	Bytes.Append(reinterpret_cast<const uint8*>(Converter.Get()), Converter.Length());
	return Bytes;
}

/** SHA-256 digest (32 bytes) using the plugin's self-contained implementation. */
inline TArray<uint8> Sha256(const TArray<uint8>& Data)
{
	uint8 Digest[32];
	McpMultipass::Crypto::Sha256(Data.GetData(), static_cast<size_t>(Data.Num()), Digest);
	TArray<uint8> Out;
	Out.Append(Digest, 32);
	return Out;
}

inline TArray<uint8> Sha256Utf8(const FString& Text)
{
	return Sha256(Utf8Bytes(Text));
}

inline FString ToHex(const TArray<uint8>& Bytes)
{
	static const TCHAR* Digits = TEXT("0123456789abcdef");
	FString Out;
	Out.Reserve(Bytes.Num() * 2);
	for (const uint8 Byte : Bytes)
	{
		Out.AppendChar(Digits[(Byte >> 4) & 0x0F]);
		Out.AppendChar(Digits[Byte & 0x0F]);
	}
	return Out;
}

/** Base64url encoding without padding (RFC 4648 section 5 / RFC 7636). */
inline FString Base64UrlEncode(const TArray<uint8>& Data)
{
	FString Encoded = FBase64::Encode(Data, EBase64Mode::UrlSafe);
	while (Encoded.EndsWith(TEXT("=")))
	{
		Encoded.LeftChopInline(1);
	}
	return Encoded;
}

inline FString Base64UrlEncodeString(const FString& Text)
{
	return Base64UrlEncode(Utf8Bytes(Text));
}

inline bool Base64UrlDecode(const FString& Text, TArray<uint8>& OutBytes)
{
	return FBase64::Decode(Text, OutBytes, EBase64Mode::UrlSafe);
}

inline FString StandardBase64Encode(const TArray<uint8>& Data)
{
	return FBase64::Encode(Data, EBase64Mode::Standard);
}

inline bool StandardBase64Decode(const FString& Text, TArray<uint8>& OutBytes)
{
	return FBase64::Decode(Text, OutBytes, EBase64Mode::Standard);
}

} // namespace McpPlatform
