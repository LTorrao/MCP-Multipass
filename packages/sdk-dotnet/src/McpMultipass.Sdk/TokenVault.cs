using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace McpMultipass;

public sealed class TokenVaultOptions
{
    public byte[]? Key { get; set; }
    public string? KeyFilePath { get; set; }
    public string? VaultFilePath { get; set; }
    public IDictionary<string, string?>? Env { get; set; }
}

public sealed class TokenVault
{
    private sealed class EncryptedEntry
    {
        public string Iv { get; set; } = "";
        public string Tag { get; set; } = "";
        public string Data { get; set; } = "";
    }

    private sealed class VaultFile
    {
        public int Version { get; set; } = 1;
        public Dictionary<string, EncryptedEntry> Entries { get; set; } = new();
    }

    private static readonly JsonSerializerOptions VaultJsonOptions = new()
    {
        PropertyNameCaseInsensitive = true,
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        WriteIndented = true,
    };

    private readonly string _keyFilePath;
    private readonly string _vaultFilePath;
    private readonly IDictionary<string, string?> _env;
    private readonly SemaphoreSlim _gate = new(1, 1);
    private byte[]? _key;

    public TokenVault(TokenVaultOptions? options = null)
    {
        options ??= new TokenVaultOptions();
        var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        var baseDir = Path.Combine(home, ".mcp-multipass");
        _env = options.Env ?? EnvironmentVariables.ToDictionary();
        _keyFilePath = options.KeyFilePath ?? Path.Combine(baseDir, "vault.key");
        _vaultFilePath = options.VaultFilePath ?? Path.Combine(baseDir, "vault.json");
        if (options.Key is not null)
        {
            _key = ResolveKeyMaterial(options.Key);
        }
    }

    private static byte[] ResolveKeyMaterial(byte[] value)
    {
        if (value.Length == 32)
        {
            return value;
        }
        return SHA256.HashData(value);
    }

    private static byte[] ResolveKeyMaterial(string value)
    {
        var trimmed = value.Trim();
        byte[] decoded;
        try
        {
            decoded = Convert.FromBase64String(trimmed);
        }
        catch (FormatException)
        {
            decoded = Array.Empty<byte>();
        }
        if (decoded.Length == 32)
        {
            return decoded;
        }
        return SHA256.HashData(Encoding.UTF8.GetBytes(trimmed));
    }

    private async Task<byte[]> GetKeyAsync()
    {
        if (_key is not null)
        {
            return _key;
        }
        if (_env.TryGetValue("MCP_MULTIPASS_VAULT_KEY", out var envKey) &&
            !string.IsNullOrWhiteSpace(envKey))
        {
            _key = ResolveKeyMaterial(envKey);
            return _key;
        }
        if (File.Exists(_keyFilePath))
        {
            try
            {
                var existing = await File.ReadAllTextAsync(_keyFilePath).ConfigureAwait(false);
                _key = ResolveKeyMaterial(existing);
                return _key;
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            {
                throw new TokenVaultException($"Unable to read vault key file: {error.Message}");
            }
        }
        var generated = RandomNumberGenerator.GetBytes(32);
        try
        {
            var directory = Path.GetDirectoryName(_keyFilePath);
            if (!string.IsNullOrEmpty(directory))
            {
                Directory.CreateDirectory(directory);
                RestrictDirectory(directory);
            }
            var content = Encoding.UTF8.GetBytes(Convert.ToBase64String(generated) + "\n");
            await using (var stream = new FileStream(
                _keyFilePath,
                FileMode.CreateNew,
                FileAccess.Write,
                FileShare.None,
                4096,
                useAsync: true))
            {
                await stream.WriteAsync(content).ConfigureAwait(false);
            }
            RestrictFile(_keyFilePath);
            _key = generated;
            return generated;
        }
        catch (IOException) when (File.Exists(_keyFilePath))
        {
            try
            {
                var existing = await File.ReadAllTextAsync(_keyFilePath).ConfigureAwait(false);
                _key = ResolveKeyMaterial(existing);
                return _key;
            }
            catch (Exception error)
            {
                throw new TokenVaultException($"Unable to read vault key file: {error.Message}");
            }
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            throw new TokenVaultException($"Unable to create vault key file: {error.Message}");
        }
    }

    private static void RestrictFile(string path)
    {
        if (OperatingSystem.IsWindows())
        {
            return;
        }
        try
        {
            File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        }
        catch
        {
            // Best effort on platforms without POSIX permissions.
        }
    }

    private static void RestrictDirectory(string path)
    {
        if (OperatingSystem.IsWindows())
        {
            return;
        }
        try
        {
            File.SetUnixFileMode(
                path,
                UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }
        catch
        {
            // Best effort on platforms without POSIX permissions.
        }
    }

    private async Task<VaultFile> LoadVaultAsync()
    {
        if (!File.Exists(_vaultFilePath))
        {
            return new VaultFile();
        }
        try
        {
            var raw = await File.ReadAllTextAsync(_vaultFilePath).ConfigureAwait(false);
            using var document = JsonDocument.Parse(raw);
            if (document.RootElement.ValueKind != JsonValueKind.Object)
            {
                throw new TokenVaultException("Vault file is malformed");
            }
            if (!document.RootElement.TryGetProperty("entries", out var entriesElement) ||
                entriesElement.ValueKind != JsonValueKind.Object)
            {
                throw new TokenVaultException("Vault file is missing entries");
            }
            var vault = JsonSerializer.Deserialize<VaultFile>(raw, VaultJsonOptions);
            if (vault is null || vault.Entries is null)
            {
                throw new TokenVaultException("Vault file is malformed");
            }
            return vault;
        }
        catch (TokenVaultException)
        {
            throw;
        }
        catch (JsonException)
        {
            throw new TokenVaultException("Vault file is malformed");
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            throw new TokenVaultException($"Unable to read vault file: {error.Message}");
        }
    }

    private async Task SaveVaultAsync(VaultFile vault)
    {
        await GetKeyAsync().ConfigureAwait(false);
        var directory = Path.GetDirectoryName(_vaultFilePath);
        if (!string.IsNullOrEmpty(directory))
        {
            Directory.CreateDirectory(directory);
            RestrictDirectory(directory);
        }
        var tempPath = $"{_vaultFilePath}.{Convert.ToHexString(RandomNumberGenerator.GetBytes(6)).ToLowerInvariant()}.tmp";
        var json = JsonSerializer.Serialize(vault, VaultJsonOptions) + "\n";
        try
        {
            await File.WriteAllTextAsync(tempPath, json).ConfigureAwait(false);
            RestrictFile(tempPath);
            File.Move(tempPath, _vaultFilePath, overwrite: true);
            RestrictFile(_vaultFilePath);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            try
            {
                if (File.Exists(tempPath))
                {
                    File.Delete(tempPath);
                }
            }
            catch
            {
                // Best effort cleanup of temporary file.
            }
            throw new TokenVaultException($"Unable to write vault file: {error.Message}");
        }
    }

    private static EncryptedEntry Encrypt(string connectionId, byte[] key, TokenSet tokens)
    {
        var nonce = RandomNumberGenerator.GetBytes(12);
        var plaintext = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(tokens, JsonDefaults.CompactWriteOptions));
        var ciphertext = new byte[plaintext.Length];
        var tag = new byte[16];
        using var aes = new AesGcm(key, 16);
        aes.Encrypt(nonce, plaintext, ciphertext, tag, Encoding.UTF8.GetBytes(connectionId));
        return new EncryptedEntry
        {
            Iv = Convert.ToBase64String(nonce),
            Tag = Convert.ToBase64String(tag),
            Data = Convert.ToBase64String(ciphertext),
        };
    }

    private static TokenSet Decrypt(string connectionId, byte[] key, EncryptedEntry entry)
    {
        try
        {
            var nonce = Convert.FromBase64String(entry.Iv);
            var tag = Convert.FromBase64String(entry.Tag);
            var ciphertext = Convert.FromBase64String(entry.Data);
            var plaintext = new byte[ciphertext.Length];
            using var aes = new AesGcm(key, 16);
            aes.Decrypt(nonce, ciphertext, tag, plaintext, Encoding.UTF8.GetBytes(connectionId));
            var json = Encoding.UTF8.GetString(plaintext);
            return JsonSerializer.Deserialize<TokenSet>(json, JsonDefaults.ReadOptions)
                ?? throw new TokenVaultException($"Failed to decrypt token entry for connection {connectionId}");
        }
        catch (TokenVaultException)
        {
            throw;
        }
        catch
        {
            throw new TokenVaultException($"Failed to decrypt token entry for connection {connectionId}");
        }
    }

    public async Task SetTokensAsync(string connectionId, TokenSet tokens)
    {
        await _gate.WaitAsync().ConfigureAwait(false);
        try
        {
            var key = await GetKeyAsync().ConfigureAwait(false);
            var vault = await LoadVaultAsync().ConfigureAwait(false);
            vault.Entries[connectionId] = Encrypt(connectionId, key, tokens);
            await SaveVaultAsync(vault).ConfigureAwait(false);
        }
        finally
        {
            _gate.Release();
        }
    }

    public async Task<TokenSet?> GetTokensAsync(string connectionId)
    {
        await _gate.WaitAsync().ConfigureAwait(false);
        try
        {
            var key = await GetKeyAsync().ConfigureAwait(false);
            var vault = await LoadVaultAsync().ConfigureAwait(false);
            if (!vault.Entries.TryGetValue(connectionId, out var entry))
            {
                return null;
            }
            return Decrypt(connectionId, key, entry);
        }
        finally
        {
            _gate.Release();
        }
    }

    public async Task DeleteTokensAsync(string connectionId)
    {
        await _gate.WaitAsync().ConfigureAwait(false);
        try
        {
            var vault = await LoadVaultAsync().ConfigureAwait(false);
            if (!vault.Entries.ContainsKey(connectionId))
            {
                return;
            }
            vault.Entries.Remove(connectionId);
            await SaveVaultAsync(vault).ConfigureAwait(false);
        }
        finally
        {
            _gate.Release();
        }
    }

    public async Task<List<string>> ListConnectionIdsAsync()
    {
        await _gate.WaitAsync().ConfigureAwait(false);
        try
        {
            var vault = await LoadVaultAsync().ConfigureAwait(false);
            return vault.Entries.Keys.ToList();
        }
        finally
        {
            _gate.Release();
        }
    }

    public async Task<TokenSet> RefreshAsync(
        string connectionId,
        Func<TokenSet, Task<TokenSet>> refresher)
    {
        await _gate.WaitAsync().ConfigureAwait(false);
        try
        {
            var key = await GetKeyAsync().ConfigureAwait(false);
            var vault = await LoadVaultAsync().ConfigureAwait(false);
            if (!vault.Entries.TryGetValue(connectionId, out var entry))
            {
                throw new TokenVaultException($"No tokens stored for connection {connectionId}");
            }
            var current = Decrypt(connectionId, key, entry);
            var next = await refresher(current).ConfigureAwait(false);
            var merged = Merge(current, next);
            vault.Entries[connectionId] = Encrypt(connectionId, key, merged);
            await SaveVaultAsync(vault).ConfigureAwait(false);
            return merged;
        }
        finally
        {
            _gate.Release();
        }
    }

    private static TokenSet Merge(TokenSet current, TokenSet next)
    {
        var merged = new TokenSet
        {
            AccessToken = next.AccessToken,
            TokenType = string.IsNullOrEmpty(next.TokenType) ? current.TokenType : next.TokenType,
            ExpiresIn = next.ExpiresIn ?? current.ExpiresIn,
            ExpiresAt = next.ExpiresAt ?? current.ExpiresAt,
            RefreshToken = string.IsNullOrEmpty(next.RefreshToken) ? current.RefreshToken : next.RefreshToken,
            Scope = next.Scope ?? current.Scope,
            IdToken = next.IdToken ?? current.IdToken,
        };
        if (current.ExtensionData is not null)
        {
            merged.ExtensionData = new Dictionary<string, JsonElement>(current.ExtensionData);
        }
        if (next.ExtensionData is not null)
        {
            merged.ExtensionData ??= new Dictionary<string, JsonElement>();
            foreach (var pair in next.ExtensionData)
            {
                merged.ExtensionData[pair.Key] = pair.Value;
            }
        }
        return merged;
    }
}
