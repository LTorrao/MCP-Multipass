// Copyright contributors to the MCP Multipass project (Apache 2.0).

#include "McpHttp.h"
#include "HttpModule.h"
#include "Interfaces/IHttpRequest.h"
#include "Interfaces/IHttpResponse.h"
#include "HAL/Event.h"
#include "HAL/PlatformProcess.h"

namespace
{

struct FMcpHttpWaitState
{
	FEventRef Event{ EEventMode::AutoReset };
	FHttpResponsePtr Response;
	bool bCompleted = false;
};

} // namespace

FString McpGetHeaderIgnoreCase(const FMcpHttpResponse& Response, const FString& HeaderName)
{
	if (const FString* Value = Response.Headers.Find(HeaderName.ToLower()))
	{
		return *Value;
	}
	return FString();
}

bool McpExecuteHttp(const FMcpHttpRequest& Request, FMcpHttpResponse& OutResponse, FMcpError& OutError)
{
	OutResponse = FMcpHttpResponse();

	if (IsInGameThread())
	{
		OutError = FMcpError::Make(
			EMcpErrorKind::InvalidArgument,
			TEXT("game_thread_blocked"),
			TEXT("Blocking MCP HTTP requests must be issued from a background thread, not the game thread"));
		return false;
	}

	if (Request.Url.IsEmpty())
	{
		OutError = FMcpError::Make(EMcpErrorKind::InvalidArgument, TEXT("invalid_url"), TEXT("HTTP request URL is empty"));
		return false;
	}

	TSharedRef<IHttpRequest, ESPMode::ThreadSafe> HttpRequest = FHttpModule::Get().CreateRequest();
	HttpRequest->SetURL(Request.Url);
	HttpRequest->SetVerb(Request.Method);
	HttpRequest->SetTimeout(Request.TimeoutSeconds);
	for (const TPair<FString, FString>& Header : Request.Headers)
	{
		HttpRequest->SetHeader(Header.Key, Header.Value);
	}
	if (!Request.Body.IsEmpty() || Request.Method == TEXT("POST") || Request.Method == TEXT("PUT"))
	{
		HttpRequest->SetContentAsString(Request.Body);
	}

	TSharedRef<FMcpHttpWaitState> State = MakeShared<FMcpHttpWaitState>();
	HttpRequest->OnProcessRequestComplete().BindLambda(
		[State](FHttpRequestPtr, FHttpResponsePtr InResponse, bool bSucceeded)
		{
			State->Response = InResponse;
			State->bCompleted = bSucceeded && InResponse.IsValid();
			State->Event->Trigger();
		});

	if (!HttpRequest->ProcessRequest())
	{
		OutError = FMcpError::Make(
			EMcpErrorKind::Network,
			TEXT("http_request_failed"),
			FString::Printf(TEXT("Failed to start HTTP %s request to %s"), *Request.Method, *Request.Url));
		return false;
	}

	const double WaitSeconds = static_cast<double>(Request.TimeoutSeconds) + 5.0;
	if (!State->Event->Wait(FTimespan::FromSeconds(WaitSeconds)))
	{
		HttpRequest->CancelRequest();
		OutError = FMcpError::Make(
			EMcpErrorKind::Timeout,
			TEXT("timeout"),
			FString::Printf(TEXT("HTTP %s %s timed out after %.0f seconds"), *Request.Method, *Request.Url, static_cast<double>(Request.TimeoutSeconds)));
		return false;
	}

	if (!State->bCompleted || !State->Response.IsValid())
	{
		OutError = FMcpError::Make(
			EMcpErrorKind::Network,
			TEXT("network_error"),
			FString::Printf(TEXT("HTTP %s %s failed (network error)"), *Request.Method, *Request.Url));
		return false;
	}

	OutResponse.bSucceeded = true;
	OutResponse.StatusCode = State->Response->GetResponseCode();
	OutResponse.Body = State->Response->GetContentAsString();
	for (const FString& HeaderLine : State->Response->GetAllHeaders())
	{
		FString Name;
		FString Value;
		if (HeaderLine.Split(TEXT(":"), &Name, &Value))
		{
			OutResponse.Headers.Add(Name.TrimStartAndEnd().ToLower(), Value.TrimStartAndEnd());
		}
	}
	return true;
}
