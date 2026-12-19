// Copyright contributors to the MCP Multipass project (Apache 2.0).

#include "McpBundledServer.h"
#include "HAL/PlatformTime.h"
#include "IPAddress.h"
#include "Misc/Paths.h"
#include "SocketSubsystem.h"
#include "Sockets.h"

namespace
{
	const TCHAR* DefaultLocalTarget = TEXT("http://127.0.0.1:8786/mcp");
	const TCHAR* DefaultLocalHost = TEXT("127.0.0.1");
	const int32 DefaultLocalPort = 8786;
}

FMcpBundledServer::FMcpBundledServer() = default;

FMcpBundledServer::~FMcpBundledServer()
{
	Stop();
}

bool FMcpBundledServer::IsDefaultLocalTarget(const FString& Target)
{
	FString Trimmed = Target;
	Trimmed.TrimStartAndEndInline();
	return Trimmed.Equals(DefaultLocalTarget, ESearchCase::IgnoreCase);
}

bool FMcpBundledServer::IsPortListening(const FString& Host, int32 Port)
{
	ISocketSubsystem* SocketSubsystem = ISocketSubsystem::Get(PLATFORM_SOCKETSUBSYSTEM);
	if (SocketSubsystem == nullptr)
	{
		return false;
	}

	FSocket* Socket = SocketSubsystem->CreateSocket(NAME_Stream, TEXT("McpBundledServerProbe"), false);
	if (Socket == nullptr)
	{
		return false;
	}

	TSharedRef<FInternetAddr> Address = SocketSubsystem->CreateInternetAddr();
	bool bValidAddress = false;
	Address->SetIp(*Host, bValidAddress);
	Address->SetPort(Port);

	// Loopback connects complete (or are refused) immediately; no timeout handling needed.
	const bool bConnected = bValidAddress && Socket->Connect(*Address);
	SocketSubsystem->DestroySocket(Socket);
	return bConnected;
}

bool FMcpBundledServer::WaitForPort(const FString& Host, int32 Port, double TimeoutSeconds)
{
	const double Deadline = FPlatformTime::Seconds() + TimeoutSeconds;
	while (FPlatformTime::Seconds() < Deadline)
	{
		if (IsPortListening(Host, Port))
		{
			return true;
		}
		FPlatformProcess::Sleep(0.1f);
	}
	return IsPortListening(Host, Port);
}

TArray<FString> FMcpBundledServer::CandidateExecutablePaths()
{
	TArray<FString> Candidates;
	auto AddCandidate = [&Candidates](const FString& Path)
	{
		const FString Normalized = FPaths::ConvertRelativePathToFull(Path);
		if (!Candidates.Contains(Normalized))
		{
			Candidates.Add(Normalized);
		}
	};

	const FString ExecDir = FPaths::GetPath(FPlatformProcess::ExecutablePath());
	const FString ProjectDir = FPaths::ConvertRelativePathToFull(FPaths::ProjectDir());

	// The bundled server is mcp-server.exe on Windows and mcp-server on macOS/Linux.
	const TCHAR* const ServerNames[] = {TEXT("mcp-server.exe"), TEXT("mcp-server")};
	for (const TCHAR* ServerName : ServerNames)
	{
		// Packaged root exe: <root>/McpServer/mcp-server(.exe).
		AddCandidate(FPaths::Combine(ExecDir, TEXT("McpServer"), ServerName));
		// Project/editor build: <project>/Binaries/<Platform>/McpServer/mcp-server(.exe).
		AddCandidate(FPaths::Combine(ExecDir, TEXT("Binaries"), TEXT("Win64"), TEXT("McpServer"), ServerName));
		AddCandidate(FPaths::Combine(ExecDir, TEXT("Binaries"), TEXT("Mac"), TEXT("McpServer"), ServerName));
		// Shipping exe under <root>/UnrealSample/Binaries/Win64/: root is three levels up.
		AddCandidate(FPaths::Combine(ExecDir, TEXT(".."), TEXT(".."), TEXT(".."), TEXT("McpServer"), ServerName));
		AddCandidate(FPaths::Combine(ProjectDir, TEXT("McpServer"), ServerName));
		AddCandidate(FPaths::Combine(ProjectDir, TEXT("Binaries"), TEXT("Win64"), TEXT("McpServer"), ServerName));
		AddCandidate(FPaths::Combine(ProjectDir, TEXT("Binaries"), TEXT("Mac"), TEXT("McpServer"), ServerName));
		// Packaged project dir <root>/UnrealSample: server lives in <root>/McpServer.
		AddCandidate(FPaths::Combine(ProjectDir, TEXT(".."), TEXT("McpServer"), ServerName));
		// macOS packaged app: <root>/UnrealSample.app/Contents/MacOS/UnrealSample; root is three levels up.
		AddCandidate(FPaths::Combine(ExecDir, TEXT(".."), TEXT(".."), TEXT(".."), TEXT("McpServer"), ServerName));
	}
	return Candidates;
}

FString FMcpBundledServer::FindExecutable()
{
	for (const FString& Candidate : CandidateExecutablePaths())
	{
		if (FPaths::FileExists(Candidate))
		{
			return Candidate;
		}
	}
	return FString();
}

bool FMcpBundledServer::EnsureRunning(const FString& Target, FString& OutMessage)
{
	if (!IsDefaultLocalTarget(Target))
	{
		OutMessage = FString::Printf(TEXT("auto-spawn skipped: %s is not the default local URL"), *Target);
		return true;
	}

	if (IsPortListening(DefaultLocalHost, DefaultLocalPort))
	{
		OutMessage = FString::Printf(TEXT("server already listening on http://%s:%d; reusing it"), DefaultLocalHost, DefaultLocalPort);
		return true;
	}

	const FString ExePath = FindExecutable();
	if (ExePath.IsEmpty())
	{
		OutMessage = FString::Printf(
			TEXT("bundled MCP server not found; connect will proceed without auto-spawn (looked in: %s)"),
			*FString::Join(CandidateExecutablePaths(), TEXT("; ")));
		return false;
	}

	uint32 ProcessId = 0;
	const FString WorkingDir = FPaths::GetPath(ExePath);
	ProcessHandle = FPlatformProcess::CreateProc(
		*ExePath,
		TEXT(""),
		false,
		true,
		true,
		&ProcessId,
		0,
		*WorkingDir,
		nullptr);
	if (!ProcessHandle.IsValid())
	{
		OutMessage = FString::Printf(TEXT("failed to launch bundled MCP server: %s"), *ExePath);
		return false;
	}

	bSpawned = true;
	ExecutablePath = ExePath;
	OutMessage = FString::Printf(TEXT("spawned bundled MCP server (pid %u): %s"), ProcessId, *ExePath);
	return true;
}

void FMcpBundledServer::Stop()
{
	if (!bSpawned)
	{
		return;
	}
	bSpawned = false;
	if (ProcessHandle.IsValid())
	{
		if (FPlatformProcess::IsProcRunning(ProcessHandle))
		{
			FPlatformProcess::TerminateProc(ProcessHandle, true);
		}
		FPlatformProcess::CloseProc(ProcessHandle);
		ProcessHandle.Reset();
	}
}
