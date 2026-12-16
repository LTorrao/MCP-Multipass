// Copyright contributors to the MCP Multipass project (Apache 2.0).

#include "McpLoopbackCallbackServer.h"
#include "Common/TcpListener.h"
#include "Common/TcpSocketBuilder.h"
#include "GenericPlatform/GenericPlatformHttp.h"
#include "IPAddress.h"
#include "Interfaces/IPv4/IPv4Endpoint.h"
#include "SocketSubsystem.h"
#include "Sockets.h"
#include "HAL/PlatformProcess.h"
#include "HAL/PlatformTime.h"

namespace
{

TArray<uint8> Utf8Bytes(const FString& Text)
{
	FTCHARToUTF8 Converter(*Text);
	TArray<uint8> Bytes;
	Bytes.Append(reinterpret_cast<const uint8*>(Converter.Get()), Converter.Length());
	return Bytes;
}

void SendHttpResponse(FSocket* Socket, int32 StatusCode, const TCHAR* StatusText, const TCHAR* ContentType, const FString& Body)
{
	const TArray<uint8> BodyBytes = Utf8Bytes(Body);
	const FString Header = FString::Printf(
		TEXT("HTTP/1.1 %d %s\r\nContent-Type: %s\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: %d\r\n\r\n"),
		StatusCode,
		StatusText,
		ContentType,
		BodyBytes.Num());
	TArray<uint8> Payload = Utf8Bytes(Header);
	Payload.Append(BodyBytes);

	const double Deadline = FPlatformTime::Seconds() + 2.0;
	int32 Offset = 0;
	while (Offset < Payload.Num() && FPlatformTime::Seconds() < Deadline)
	{
		int32 Sent = 0;
		if (!Socket->Send(Payload.GetData() + Offset, Payload.Num() - Offset, Sent) || Sent <= 0)
		{
			break;
		}
		Offset += Sent;
	}
}

TMap<FString, FString> ParseQueryString(const FString& Query)
{
	TMap<FString, FString> Params;
	TArray<FString> Pairs;
	Query.ParseIntoArray(Pairs, TEXT("&"), true);
	for (const FString& Pair : Pairs)
	{
		FString Name;
		FString Value;
		if (!Pair.Split(TEXT("="), &Name, &Value))
		{
			Name = Pair;
		}
		Name.ReplaceInline(TEXT("+"), TEXT(" "));
		Value.ReplaceInline(TEXT("+"), TEXT(" "));
		Params.Add(FGenericPlatformHttp::UrlDecode(Name), FGenericPlatformHttp::UrlDecode(Value));
	}
	return Params;
}

} // namespace

FMcpLoopbackCallbackServer::FMcpLoopbackCallbackServer() = default;

FMcpLoopbackCallbackServer::~FMcpLoopbackCallbackServer()
{
	Stop();
}

TSharedPtr<FMcpLoopbackCallbackServer> FMcpLoopbackCallbackServer::Start(const FString& Host, uint16 Port, const FString& CallbackPath, FMcpError& OutError)
{
	const FString LowerHost = Host.ToLower();
	if (LowerHost != TEXT("127.0.0.1") && LowerHost != TEXT("localhost") && LowerHost != TEXT("::1"))
	{
		OutError = FMcpError::Make(
			EMcpErrorKind::InvalidArgument,
			TEXT("loopback_bind_failed"),
			FString::Printf(TEXT("Loopback callback host must be 127.0.0.1 or localhost, got: %s"), *Host));
		return nullptr;
	}

	FSocket* Socket = FTcpSocketBuilder(TEXT("McpMultipassLoopbackCallback"))
		.AsReusable()
		.BoundToAddress(FIPv4Address(127, 0, 0, 1))
		.BoundToPort(Port)
		.Listening(8)
		.Build();
	if (Socket == nullptr)
	{
		OutError = FMcpError::Make(
			EMcpErrorKind::Network,
			TEXT("loopback_bind_failed"),
			FString::Printf(TEXT("Failed to bind loopback callback listener on 127.0.0.1:%d"), static_cast<int32>(Port)));
		return nullptr;
	}

	ISocketSubsystem* SocketSubsystem = ISocketSubsystem::Get(PLATFORM_SOCKETSUBSYSTEM);
	TSharedRef<FInternetAddr> LocalAddress = SocketSubsystem->CreateInternetAddr();
	Socket->GetAddress(*LocalAddress);

	TSharedPtr<FMcpLoopbackCallbackServer> Server = MakeShared<FMcpLoopbackCallbackServer>();
	Server->CallbackPath = CallbackPath.IsEmpty() ? TEXT("/callback") : CallbackPath;
	if (!Server->CallbackPath.StartsWith(TEXT("/")))
	{
		Server->CallbackPath = TEXT("/") + Server->CallbackPath;
	}
	Server->BoundPort = static_cast<uint16>(LocalAddress->GetPort());
	Server->OwnedSocket = Socket;
	Server->RedirectUri = FString::Printf(TEXT("http://127.0.0.1:%d%s"), static_cast<int32>(Server->BoundPort), *Server->CallbackPath);

	Server->Listener = MakeUnique<FTcpListener>(*Socket, FTimespan::FromMilliseconds(50), true);
	// The listener thread is stopped and joined in Stop() before the server is destroyed,
	// so the raw binding cannot outlive the server.
	Server->Listener->OnConnectionAccepted().BindRaw(Server.Get(), &FMcpLoopbackCallbackServer::HandleConnection);
	return Server;
}

bool FMcpLoopbackCallbackServer::HandleConnection(FSocket* Socket, const FIPv4Endpoint& Endpoint)
{
	if (Socket == nullptr)
	{
		return false;
	}

	Socket->SetNonBlocking(true);
	TArray<ANSICHAR> Raw;
	TArray<uint8> Buffer;
	Buffer.SetNumUninitialized(4096);

	const double Deadline = FPlatformTime::Seconds() + 5.0;
	bool bHeadersComplete = false;
	while (FPlatformTime::Seconds() < Deadline && Raw.Num() < 64 * 1024)
	{
		int32 BytesRead = 0;
		Socket->Recv(Buffer.GetData(), Buffer.Num(), BytesRead);
		if (BytesRead > 0)
		{
			Raw.Append(reinterpret_cast<const ANSICHAR*>(Buffer.GetData()), BytesRead);
			// Detect the end of the HTTP request headers ("\r\n\r\n").
			if (Raw.Num() >= 4
				&& Raw[Raw.Num() - 4] == '\r' && Raw[Raw.Num() - 3] == '\n'
				&& Raw[Raw.Num() - 2] == '\r' && Raw[Raw.Num() - 1] == '\n')
			{
				bHeadersComplete = true;
				break;
			}
		}
		else
		{
			FPlatformProcess::Sleep(0.01f);
		}
	}

	if (!bHeadersComplete)
	{
		SendHttpResponse(Socket, 400, TEXT("Bad Request"), TEXT("text/plain; charset=utf-8"), TEXT("Bad request"));
	}
	else
	{
		TArray<ANSICHAR> NullTerminated = Raw;
		NullTerminated.Add('\0');
		const FString RequestText(UTF8_TO_TCHAR(NullTerminated.GetData()));
		ProcessRequest(Socket, RequestText);
	}

	ISocketSubsystem::Get(PLATFORM_SOCKETSUBSYSTEM)->DestroySocket(Socket);
	return true;
}

void FMcpLoopbackCallbackServer::ProcessRequest(FSocket* Socket, const FString& RequestText)
{
	const int32 LineEnd = RequestText.Find(TEXT("\r\n"));
	const FString RequestLine = LineEnd == INDEX_NONE ? RequestText : RequestText.Left(LineEnd);

	TArray<FString> Parts;
	RequestLine.ParseIntoArray(Parts, TEXT(" "), true);
	if (Parts.Num() < 2 || !Parts[0].Equals(TEXT("GET"), ESearchCase::IgnoreCase))
	{
		SendHttpResponse(Socket, 405, TEXT("Method Not Allowed"), TEXT("text/plain; charset=utf-8"), TEXT("Method not allowed"));
		return;
	}

	FString Path = Parts[1];
	FString Query;
	Path.Split(TEXT("?"), &Path, &Query);

	if (Path != CallbackPath)
	{
		SendHttpResponse(Socket, 404, TEXT("Not Found"), TEXT("text/plain; charset=utf-8"), TEXT("Not found"));
		return;
	}

	const TMap<FString, FString> ParsedParams = ParseQueryString(Query);
	{
		FScopeLock ScopeLock(&Lock);
		if (!bReceived)
		{
			ReceivedParams = ParsedParams;
			bReceived = true;
			CallbackEvent->Trigger();
		}
	}

	SendHttpResponse(
		Socket,
		200,
		TEXT("OK"),
		TEXT("text/html; charset=utf-8"),
		TEXT("<!doctype html><html><body><h1>Authorization received</h1><p>You can close this window and return to the game.</p></body></html>"));
}

bool FMcpLoopbackCallbackServer::WaitForCallback(double TimeoutSeconds, TMap<FString, FString>& OutParams, FMcpError& OutError)
{
	OutParams.Reset();

	bool bAlreadyReceived = false;
	{
		FScopeLock ScopeLock(&Lock);
		bAlreadyReceived = bReceived;
	}
	if (!bAlreadyReceived)
	{
		if (!CallbackEvent->Wait(FTimespan::FromSeconds(TimeoutSeconds)))
		{
			OutError = FMcpError::Make(
				EMcpErrorKind::Timeout,
				TEXT("callback_timeout"),
				TEXT("Timed out waiting for the authorization callback"));
			return false;
		}
	}

	{
		FScopeLock ScopeLock(&Lock);
		if (!bReceived)
		{
			OutError = FMcpError::Make(
				EMcpErrorKind::OAuth,
				TEXT("callback_missing"),
				TEXT("The authorization callback did not include any parameters"));
			return false;
		}
		OutParams = ReceivedParams;
	}
	return true;
}

void FMcpLoopbackCallbackServer::Stop()
{
	if (Listener.IsValid())
	{
		Listener->Stop();
		Listener.Reset();
	}
	if (OwnedSocket != nullptr)
	{
		ISocketSubsystem::Get(PLATFORM_SOCKETSUBSYSTEM)->DestroySocket(OwnedSocket);
		OwnedSocket = nullptr;
	}
}
