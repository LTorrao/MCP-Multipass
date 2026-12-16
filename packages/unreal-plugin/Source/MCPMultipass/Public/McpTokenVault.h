// Copyright contributors to the MCP Multipass project (Apache 2.0).

#pragma once

#include "CoreMinimal.h"
#include "HAL/CriticalSection.h"
#include "McpTypes.h"

/**
 * Encrypted per-connection token vault.
 *
 * Each connection's token set is stored as an independent AES-256-GCM entry
 * (12-byte IV, 16-byte tag, ciphertext) in a JSON document. The connection id is
 * bound as additional authenticated data, so entries cannot be swapped between
 * connections. The 32-byte key comes from (in order):
 *   1. the explicit key override,
 *   2. the MCP_MULTIPASS_VAULT_KEY environment variable,
 *   3. a generated key file (base64 of 32 random bytes) next to the vault.
 * Key material is either base64 of exactly 32 bytes or hashed with SHA-256.
 * Keys and plaintext tokens are never written to the vault file or logs.
 */
class MCPMULTIPASS_API FMcpTokenVault
{
public:
	FMcpTokenVault();
	explicit FMcpTokenVault(const FString& InVaultFilePath, const FString& InKeyFilePath = FString(), const FString& InKeyOverride = FString());

	void SetVaultFilePath(const FString& InVaultFilePath);
	void SetKeyFilePath(const FString& InKeyFilePath);
	void SetKeyOverride(const FString& InKeyOverride);
	FString GetVaultFilePath() const;

	bool SetTokens(const FString& ConnectionId, const FMcpTokenSet& Tokens, FMcpError& OutError);
	/** Returns true with OutTokens unset when no entry exists for the connection. */
	bool GetTokens(const FString& ConnectionId, TOptional<FMcpTokenSet>& OutTokens, FMcpError& OutError) const;
	bool DeleteTokens(const FString& ConnectionId, FMcpError& OutError);
	bool ListConnectionIds(TArray<FString>& OutIds, FMcpError& OutError) const;

	/** Default locations: <UserHome>/.mcp-multipass/vault.json and vault.key. */
	static FString DefaultVaultFilePath();
	static FString DefaultKeyFilePath();
	static const TCHAR* KeyEnvironmentVariable();

private:
	FString ResolveVaultPath() const;
	FString ResolveKeyPath() const;
	bool LoadDocument(TSharedPtr<FJsonObject>& OutDoc, FMcpError& OutError) const;
	bool SaveDocument(const TSharedPtr<FJsonObject>& Doc, FMcpError& OutError) const;
	bool ResolveKey(TArray<uint8>& OutKey, FMcpError& OutError) const;

	mutable FCriticalSection Lock;
	FString VaultFilePath;
	FString KeyFilePath;
	FString KeyOverride;
	mutable TOptional<TArray<uint8>> CachedKey;
};
