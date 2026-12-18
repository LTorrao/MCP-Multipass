// Copyright contributors to the MCP Multipass project (Apache 2.0).

#pragma once

#include "CoreMinimal.h"
#include "HAL/CriticalSection.h"
#include "HAL/Event.h"
#include "McpTypes.h"

class FTcpListener;
class FSocket;
struct FIPv4Endpoint;

/**
 * Tiny loopback-only HTTP callback listener for the OAuth authorization code redirect.
 * Binds 127.0.0.1:<port> (port 0 picks an ephemeral port), accepts a single GET on the
 * callback path, stores the decoded query parameters and wakes the waiting thread.
 */
class MCPMULTIPASS_API FMcpLoopbackCallbackServer : public TSharedFromThis<FMcpLoopbackCallbackServer>
{
public:
	FMcpLoopbackCallbackServer();
	~FMcpLoopbackCallbackServer();

	/** Starts the listener. Returns an invalid pointer and sets OutError on failure. */
	static TSharedPtr<FMcpLoopbackCallbackServer> Start(const FString& Host, uint16 Port, const FString& CallbackPath, FMcpError& OutError);

	/** The redirect URI to send to the authorization server, e.g. http://127.0.0.1:49152/callback. */
	const FString& GetRedirectUri() const { return RedirectUri; }
	uint16 GetPort() const { return BoundPort; }

	/** Blocks until the callback arrives or the timeout elapses. */
	bool WaitForCallback(double TimeoutSeconds, TMap<FString, FString>& OutParams, FMcpError& OutError);

	/** Stops the listener thread and closes the socket. Safe to call more than once. */
	void Stop();

private:
	bool HandleConnection(FSocket* Socket, const FIPv4Endpoint& Endpoint);
	void ProcessRequest(FSocket* Socket, const FString& RequestText);

	TUniquePtr<FTcpListener> Listener;
	FSocket* OwnedSocket = nullptr;
	uint16 BoundPort = 0;
	FString CallbackPath;
	FString RedirectUri;

	mutable FCriticalSection Lock;
	TMap<FString, FString> ReceivedParams;
	bool bReceived = false;
	FEventRef CallbackEvent{ EEventMode::AutoReset };
};
