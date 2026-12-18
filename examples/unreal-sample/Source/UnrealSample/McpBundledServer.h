// Copyright contributors to the MCP Multipass project (Apache 2.0).

#pragma once

#include "CoreMinimal.h"
#include "HAL/PlatformProcess.h"

/**
 * Finds, spawns and stops the bundled local custom MCP server executable.
 * The packaged game ships the exe under McpServer/mcp-server.exe next to the
 * game executable (and the Shipping binary resolves it via its parent tree).
 */
class FMcpBundledServer
{
public:
	FMcpBundledServer();
	~FMcpBundledServer();

	/** True only for the default local feed URL (http://127.0.0.1:8786/mcp). */
	static bool IsDefaultLocalTarget(const FString& Target);

	/** Returns true if something is accepting TCP connections on Host:Port. */
	static bool IsPortListening(const FString& Host, int32 Port);

	/** Waits until Host:Port accepts connections or the timeout elapses. */
	static bool WaitForPort(const FString& Host, int32 Port, double TimeoutSeconds);

	/** Candidate paths for the bundled server exe, in resolution order. */
	static TArray<FString> CandidateExecutablePaths();

	/** First existing bundled server exe path, or an empty string. */
	static FString FindExecutable();

	/**
	 * For the default local target, launches the bundled server when nothing is
	 * listening on 127.0.0.1:8786. Returns true when the server was spawned or an
	 * existing listener is reused; false (with a clear OutMessage) when the exe is
	 * missing or could not be launched. Never spawns when a listener already exists.
	 */
	bool EnsureRunning(const FString& Target, FString& OutMessage);

	/** Terminates the process this instance spawned, if any. Safe to call repeatedly. */
	void Stop();

	bool WasSpawned() const { return bSpawned; }
	const FString& GetExecutablePath() const { return ExecutablePath; }

private:
	FProcHandle ProcessHandle;
	bool bSpawned = false;
	FString ExecutablePath;
};
