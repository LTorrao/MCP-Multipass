// Copyright contributors to the MCP Multipass project (Apache 2.0).

#include "McpTokenVault.h"
#include "McpAesGcm.h"
#include "McpJson.h"
#include "McpPlatform.h"
#include "McpSecureRandom.h"
#include "HAL/FileManager.h"
#include "HAL/PlatformProcess.h"
#include "Misc/FileHelper.h"
#include "Misc/Paths.h"

namespace
{

constexpr int32 VaultIvBytes = 12;
constexpr int32 VaultTagBytes = 16;
constexpr int32 VaultKeyBytes = 32;

TSharedPtr<FJsonObject> SerializeTokens(const FMcpTokenSet& Tokens)
{
	TSharedPtr<FJsonObject> Json = McpJson::MakeObject();
	Json->SetStringField(TEXT("access_token"), Tokens.AccessToken);
	if (!Tokens.TokenType.IsEmpty())
	{
		Json->SetStringField(TEXT("token_type"), Tokens.TokenType);
	}
	if (Tokens.ExpiresIn > 0.0)
	{
		Json->SetNumberField(TEXT("expires_in"), Tokens.ExpiresIn);
	}
	if (Tokens.ExpiresAt > 0.0)
	{
		Json->SetNumberField(TEXT("expires_at"), Tokens.ExpiresAt);
	}
	if (!Tokens.RefreshToken.IsEmpty())
	{
		Json->SetStringField(TEXT("refresh_token"), Tokens.RefreshToken);
	}
	if (!Tokens.Scope.IsEmpty())
	{
		Json->SetStringField(TEXT("scope"), Tokens.Scope);
	}
	return Json;
}

bool DeserializeTokens(const TSharedPtr<FJsonObject>& Json, FMcpTokenSet& OutTokens)
{
	if (!Json.IsValid())
	{
		return false;
	}
	FMcpTokenSet Tokens;
	if (!Json->TryGetStringField(TEXT("access_token"), Tokens.AccessToken) || Tokens.AccessToken.IsEmpty())
	{
		return false;
	}
	FString TokenType;
	if (Json->TryGetStringField(TEXT("token_type"), TokenType) && !TokenType.IsEmpty())
	{
		Tokens.TokenType = TokenType;
	}
	double Number = 0.0;
	if (Json->TryGetNumberField(TEXT("expires_in"), Number))
	{
		Tokens.ExpiresIn = Number;
	}
	if (Json->TryGetNumberField(TEXT("expires_at"), Number))
	{
		Tokens.ExpiresAt = Number;
	}
	FString RefreshToken;
	if (Json->TryGetStringField(TEXT("refresh_token"), RefreshToken))
	{
		Tokens.RefreshToken = RefreshToken;
	}
	FString Scope;
	if (Json->TryGetStringField(TEXT("scope"), Scope))
	{
		Tokens.Scope = Scope;
	}
	OutTokens = Tokens;
	return true;
}

FString ToBase64(const uint8* Data, int32 Length)
{
	TArray<uint8> Bytes;
	Bytes.Append(Data, Length);
	return McpPlatform::StandardBase64Encode(Bytes);
}

} // namespace

FMcpTokenVault::FMcpTokenVault()
{
}

FMcpTokenVault::FMcpTokenVault(const FString& InVaultFilePath, const FString& InKeyFilePath, const FString& InKeyOverride)
	: VaultFilePath(InVaultFilePath)
	, KeyFilePath(InKeyFilePath)
	, KeyOverride(InKeyOverride)
{
}

void FMcpTokenVault::SetVaultFilePath(const FString& InVaultFilePath)
{
	FScopeLock ScopeLock(&Lock);
	VaultFilePath = InVaultFilePath;
}

void FMcpTokenVault::SetKeyFilePath(const FString& InKeyFilePath)
{
	FScopeLock ScopeLock(&Lock);
	KeyFilePath = InKeyFilePath;
	CachedKey.Reset();
}

void FMcpTokenVault::SetKeyOverride(const FString& InKeyOverride)
{
	FScopeLock ScopeLock(&Lock);
	KeyOverride = InKeyOverride;
	CachedKey.Reset();
}

FString FMcpTokenVault::GetVaultFilePath() const
{
	FScopeLock ScopeLock(&Lock);
	return ResolveVaultPath();
}

FString FMcpTokenVault::DefaultVaultFilePath()
{
	return FPaths::Combine(FString(FPlatformProcess::UserHomeDir()), TEXT(".mcp-multipass"), TEXT("vault.json"));
}

FString FMcpTokenVault::DefaultKeyFilePath()
{
	return FPaths::Combine(FString(FPlatformProcess::UserHomeDir()), TEXT(".mcp-multipass"), TEXT("vault.key"));
}

const TCHAR* FMcpTokenVault::KeyEnvironmentVariable()
{
	return TEXT("MCP_MULTIPASS_VAULT_KEY");
}

FString FMcpTokenVault::ResolveVaultPath() const
{
	return VaultFilePath.IsEmpty() ? DefaultVaultFilePath() : VaultFilePath;
}

FString FMcpTokenVault::ResolveKeyPath() const
{
	return KeyFilePath.IsEmpty() ? DefaultKeyFilePath() : KeyFilePath;
}

bool FMcpTokenVault::LoadDocument(TSharedPtr<FJsonObject>& OutDoc, FMcpError& OutError) const
{
	OutDoc.Reset();
	const FString Path = ResolveVaultPath();
	if (!IFileManager::Get().FileExists(*Path))
	{
		OutDoc = McpJson::MakeObject();
		OutDoc->SetNumberField(TEXT("version"), 1);
		OutDoc->SetObjectField(TEXT("entries"), McpJson::MakeObject());
		return true;
	}

	FString Raw;
	if (!FFileHelper::LoadFileToString(Raw, *Path))
	{
		OutError = FMcpError::Make(EMcpErrorKind::Vault, TEXT("vault_read_failed"), FString::Printf(TEXT("Failed to read token vault: %s"), *Path));
		return false;
	}

	TSharedPtr<FJsonObject> Parsed;
	if (!McpJson::ParseObject(Raw, Parsed))
	{
		OutError = FMcpError::Make(EMcpErrorKind::Vault, TEXT("vault_corrupted"), FString::Printf(TEXT("Token vault is not valid JSON: %s"), *Path));
		return false;
	}
	if (!Parsed->HasField(TEXT("entries")))
	{
		Parsed->SetObjectField(TEXT("entries"), McpJson::MakeObject());
	}
	const TSharedPtr<FJsonObject>* Entries = nullptr;
	if (!Parsed->TryGetObjectField(TEXT("entries"), Entries) || Entries == nullptr || !Entries->IsValid())
	{
		OutError = FMcpError::Make(EMcpErrorKind::Vault, TEXT("vault_corrupted"), TEXT("Token vault is missing the entries object"));
		return false;
	}
	OutDoc = Parsed;
	return true;
}

bool FMcpTokenVault::SaveDocument(const TSharedPtr<FJsonObject>& Doc, FMcpError& OutError) const
{
	const FString Path = ResolveVaultPath();
	const FString Directory = FPaths::GetPath(Path);
	if (!Directory.IsEmpty() && !IFileManager::Get().DirectoryExists(*Directory))
	{
		if (!IFileManager::Get().MakeDirectory(*Directory, true))
		{
			OutError = FMcpError::Make(EMcpErrorKind::Vault, TEXT("vault_write_failed"), FString::Printf(TEXT("Failed to create token vault directory: %s"), *Directory));
			return false;
		}
	}

	const FString TempPath = Path + TEXT(".") + FGuid::NewGuid().ToString() + TEXT(".tmp");
	const FString Serialized = McpJson::SerializeObject(Doc.ToSharedRef(), true);
	if (!FFileHelper::SaveStringToFile(Serialized, *TempPath, FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM))
	{
		OutError = FMcpError::Make(EMcpErrorKind::Vault, TEXT("vault_write_failed"), FString::Printf(TEXT("Failed to write token vault: %s"), *Path));
		return false;
	}
	if (!IFileManager::Get().Move(*Path, *TempPath, true, true))
	{
		IFileManager::Get().Delete(*TempPath, false, true, true);
		OutError = FMcpError::Make(EMcpErrorKind::Vault, TEXT("vault_write_failed"), FString::Printf(TEXT("Failed to replace token vault: %s"), *Path));
		return false;
	}
	return true;
}

bool FMcpTokenVault::ResolveKey(TArray<uint8>& OutKey, FMcpError& OutError) const
{
	if (CachedKey.IsSet())
	{
		OutKey = CachedKey.GetValue();
		return true;
	}

	FString Material = KeyOverride;
	if (Material.IsEmpty())
	{
		Material = FPlatformMisc::GetEnvironmentVariable(KeyEnvironmentVariable());
	}
	if (Material.IsEmpty())
	{
		const FString KeyPath = ResolveKeyPath();
		if (IFileManager::Get().FileExists(*KeyPath))
		{
			if (!FFileHelper::LoadFileToString(Material, *KeyPath))
			{
				OutError = FMcpError::Make(EMcpErrorKind::Vault, TEXT("vault_key_read_failed"), FString::Printf(TEXT("Failed to read vault key file: %s"), *KeyPath));
				return false;
			}
		}
		else
		{
			const TArray<uint8> RandomKey = FMcpSecureRandom::Bytes(VaultKeyBytes);
			if (RandomKey.Num() != VaultKeyBytes)
			{
				OutError = FMcpError::Make(EMcpErrorKind::Vault, TEXT("random_unavailable"), TEXT("No cryptographically secure random source is available to generate a vault key"));
				return false;
			}
			const FString Generated = McpPlatform::StandardBase64Encode(RandomKey) + TEXT("\n");
			const FString KeyDirectory = FPaths::GetPath(KeyPath);
			if (!KeyDirectory.IsEmpty() && !IFileManager::Get().DirectoryExists(*KeyDirectory))
			{
				IFileManager::Get().MakeDirectory(*KeyDirectory, true);
			}
			if (!FFileHelper::SaveStringToFile(Generated, *KeyPath, FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM))
			{
				OutError = FMcpError::Make(EMcpErrorKind::Vault, TEXT("vault_key_write_failed"), FString::Printf(TEXT("Failed to write vault key file: %s"), *KeyPath));
				return false;
			}
			Material = Generated;
		}
	}

	Material.TrimStartAndEndInline();
	if (Material.IsEmpty())
	{
		OutError = FMcpError::Make(EMcpErrorKind::Vault, TEXT("vault_key_unavailable"), TEXT("Token vault key material is empty"));
		return false;
	}

	TArray<uint8> Decoded;
	if (McpPlatform::StandardBase64Decode(Material, Decoded) && Decoded.Num() == VaultKeyBytes)
	{
		OutKey = Decoded;
	}
	else
	{
		OutKey = McpPlatform::Sha256Utf8(Material);
	}
	CachedKey = OutKey;
	return true;
}

bool FMcpTokenVault::SetTokens(const FString& ConnectionId, const FMcpTokenSet& Tokens, FMcpError& OutError)
{
	FScopeLock ScopeLock(&Lock);
	if (ConnectionId.IsEmpty())
	{
		OutError = FMcpError::Make(EMcpErrorKind::InvalidArgument, TEXT("invalid_connection_id"), TEXT("Connection id must not be empty"));
		return false;
	}

	TArray<uint8> Key;
	if (!ResolveKey(Key, OutError))
	{
		return false;
	}
	TSharedPtr<FJsonObject> Doc;
	if (!LoadDocument(Doc, OutError))
	{
		return false;
	}

	const TArray<uint8> Iv = FMcpSecureRandom::Bytes(VaultIvBytes);
	if (Iv.Num() != VaultIvBytes)
	{
		OutError = FMcpError::Make(EMcpErrorKind::Vault, TEXT("random_unavailable"), TEXT("No cryptographically secure random source is available for vault encryption"));
		return false;
	}

	const FString Plaintext = McpJson::SerializeObject(SerializeTokens(Tokens).ToSharedRef());
	const TArray<uint8> PlainBytes = McpPlatform::Utf8Bytes(Plaintext);
	const TArray<uint8> Aad = McpPlatform::Utf8Bytes(ConnectionId);

	TArray<uint8> CipherBytes;
	CipherBytes.SetNumUninitialized(PlainBytes.Num());
	uint8 Tag[VaultTagBytes];
	McpMultipass::Crypto::Aes256GcmEncrypt(
		Key.GetData(),
		Iv.GetData(),
		PlainBytes.GetData(),
		static_cast<size_t>(PlainBytes.Num()),
		Aad.GetData(),
		static_cast<size_t>(Aad.Num()),
		CipherBytes.GetData(),
		Tag);

	TSharedPtr<FJsonObject> Entry = McpJson::MakeObject();
	Entry->SetStringField(TEXT("iv"), ToBase64(Iv.GetData(), Iv.Num()));
	Entry->SetStringField(TEXT("tag"), ToBase64(Tag, VaultTagBytes));
	Entry->SetStringField(TEXT("data"), ToBase64(CipherBytes.GetData(), CipherBytes.Num()));

	const TSharedPtr<FJsonObject>* Entries = nullptr;
	if (!Doc->TryGetObjectField(TEXT("entries"), Entries) || Entries == nullptr)
	{
		OutError = FMcpError::Make(EMcpErrorKind::Vault, TEXT("vault_corrupted"), TEXT("Token vault is missing the entries object"));
		return false;
	}
	(*Entries)->SetObjectField(ConnectionId, Entry);
	return SaveDocument(Doc, OutError);
}

bool FMcpTokenVault::GetTokens(const FString& ConnectionId, TOptional<FMcpTokenSet>& OutTokens, FMcpError& OutError) const
{
	FScopeLock ScopeLock(&Lock);
	OutTokens.Reset();

	TSharedPtr<FJsonObject> Doc;
	if (!LoadDocument(Doc, OutError))
	{
		return false;
	}

	const TSharedPtr<FJsonObject>* Entries = nullptr;
	if (!Doc->TryGetObjectField(TEXT("entries"), Entries) || Entries == nullptr)
	{
		OutError = FMcpError::Make(EMcpErrorKind::Vault, TEXT("vault_corrupted"), TEXT("Token vault is missing the entries object"));
		return false;
	}
	const TSharedPtr<FJsonObject>* Entry = nullptr;
	if (!(*Entries)->TryGetObjectField(ConnectionId, Entry) || Entry == nullptr || !Entry->IsValid())
	{
		return true; // No stored tokens for this connection.
	}

	TArray<uint8> Key;
	if (!ResolveKey(Key, OutError))
	{
		return false;
	}

	FString IvBase64;
	FString TagBase64;
	FString DataBase64;
	if (!(*Entry)->TryGetStringField(TEXT("iv"), IvBase64) || !(*Entry)->TryGetStringField(TEXT("tag"), TagBase64) || !(*Entry)->TryGetStringField(TEXT("data"), DataBase64))
	{
		OutError = FMcpError::Make(EMcpErrorKind::Vault, TEXT("vault_corrupted"), FString::Printf(TEXT("Token vault entry for connection %s is incomplete"), *ConnectionId));
		return false;
	}

	TArray<uint8> Iv;
	TArray<uint8> Tag;
	TArray<uint8> CipherBytes;
	if (!McpPlatform::StandardBase64Decode(IvBase64, Iv) || !McpPlatform::StandardBase64Decode(TagBase64, Tag) || !McpPlatform::StandardBase64Decode(DataBase64, CipherBytes) || Iv.Num() != VaultIvBytes || Tag.Num() != VaultTagBytes)
	{
		OutError = FMcpError::Make(EMcpErrorKind::Vault, TEXT("vault_corrupted"), FString::Printf(TEXT("Token vault entry for connection %s is malformed"), *ConnectionId));
		return false;
	}

	const TArray<uint8> Aad = McpPlatform::Utf8Bytes(ConnectionId);
	TArray<uint8> PlainBytes;
	PlainBytes.SetNumUninitialized(CipherBytes.Num());
	if (!McpMultipass::Crypto::Aes256GcmDecrypt(
			Key.GetData(),
			Iv.GetData(),
			CipherBytes.GetData(),
			static_cast<size_t>(CipherBytes.Num()),
			Aad.GetData(),
			static_cast<size_t>(Aad.Num()),
			Tag.GetData(),
			PlainBytes.GetData()))
	{
		OutError = FMcpError::Make(EMcpErrorKind::Vault, TEXT("vault_decrypt_failed"), FString::Printf(TEXT("Failed to decrypt token entry for connection %s"), *ConnectionId));
		return false;
	}

	FString Plaintext;
	{
		const FUTF8ToTCHAR Converter(reinterpret_cast<const ANSICHAR*>(PlainBytes.GetData()), PlainBytes.Num());
		Plaintext = FString(Converter.Length(), Converter.Get());
	}
	TSharedPtr<FJsonObject> TokenJson;
	if (!McpJson::ParseObject(Plaintext, TokenJson))
	{
		OutError = FMcpError::Make(EMcpErrorKind::Vault, TEXT("vault_corrupted"), FString::Printf(TEXT("Token vault entry for connection %s does not contain valid token JSON"), *ConnectionId));
		return false;
	}

	FMcpTokenSet Tokens;
	if (!DeserializeTokens(TokenJson, Tokens))
	{
		OutError = FMcpError::Make(EMcpErrorKind::Vault, TEXT("vault_corrupted"), FString::Printf(TEXT("Token vault entry for connection %s is missing access_token"), *ConnectionId));
		return false;
	}
	OutTokens = Tokens;
	return true;
}

bool FMcpTokenVault::DeleteTokens(const FString& ConnectionId, FMcpError& OutError)
{
	FScopeLock ScopeLock(&Lock);
	const FString Path = ResolveVaultPath();
	if (!IFileManager::Get().FileExists(*Path))
	{
		return true;
	}
	TSharedPtr<FJsonObject> Doc;
	if (!LoadDocument(Doc, OutError))
	{
		return false;
	}
	const TSharedPtr<FJsonObject>* Entries = nullptr;
	if (!Doc->TryGetObjectField(TEXT("entries"), Entries) || Entries == nullptr)
	{
		return true;
	}
	if (!(*Entries)->HasField(ConnectionId))
	{
		return true;
	}
	(*Entries)->RemoveField(ConnectionId);
	return SaveDocument(Doc, OutError);
}

bool FMcpTokenVault::ListConnectionIds(TArray<FString>& OutIds, FMcpError& OutError) const
{
	FScopeLock ScopeLock(&Lock);
	OutIds.Reset();
	TSharedPtr<FJsonObject> Doc;
	if (!LoadDocument(Doc, OutError))
	{
		return false;
	}
	const TSharedPtr<FJsonObject>* Entries = nullptr;
	if (!Doc->TryGetObjectField(TEXT("entries"), Entries) || Entries == nullptr)
	{
		return true;
	}
	for (const auto& Entry : (*Entries)->Values)
	{
		OutIds.Add(FString(*Entry.Key));
	}
	OutIds.Sort();
	return true;
}
