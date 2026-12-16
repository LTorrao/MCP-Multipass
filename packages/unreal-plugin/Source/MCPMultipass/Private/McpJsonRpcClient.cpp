// Copyright contributors to the MCP Multipass project (Apache 2.0).

#include "McpJsonRpcClient.h"
#include "McpDiscovery.h"
#include "McpHttp.h"
#include "McpJson.h"

namespace
{

bool ParseJsonArray(const FString& Text, TArray<TSharedPtr<FJsonValue>>& OutValues)
{
	OutValues.Reset();
	if (Text.IsEmpty())
	{
		return false;
	}
	TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(Text);
	TArray<TSharedPtr<FJsonValue>> Parsed;
	if (!FJsonSerializer::Deserialize(Reader, Parsed))
	{
		return false;
	}
	OutValues = MoveTemp(Parsed);
	return true;
}

FString TruncateForError(const FString& Body)
{
	const FString Trimmed = Body.TrimStartAndEnd();
	return Trimmed.Len() > 200 ? Trimmed.Left(200) + TEXT("...") : Trimmed;
}

} // namespace

const TCHAR* FMcpJsonRpcClient::DefaultProtocolVersion()
{
	return TEXT("2025-03-26");
}

bool McpParseSseMessages(const FString& Text, TArray<TSharedPtr<FJsonObject>>& OutMessages)
{
	OutMessages.Reset();

	FString Normalized = Text.Replace(TEXT("\r\n"), TEXT("\n"));
	Normalized.ReplaceInline(TEXT("\r"), TEXT("\n"));
	TArray<FString> Lines;
	Normalized.ParseIntoArray(Lines, TEXT("\n"), false);

	TArray<FString> DataLines;
	auto Flush = [&OutMessages, &DataLines]()
	{
		if (DataLines.Num() == 0)
		{
			return;
		}
		const FString Payload = FString::Join(DataLines, TEXT("\n"));
		DataLines.Reset();

		TSharedPtr<FJsonObject> Object;
		if (McpJson::ParseObject(Payload, Object))
		{
			OutMessages.Add(Object);
			return;
		}
		TArray<TSharedPtr<FJsonValue>> Values;
		if (ParseJsonArray(Payload, Values))
		{
			for (const TSharedPtr<FJsonValue>& Value : Values)
			{
				if (Value.IsValid() && Value->Type == EJson::Object)
				{
					OutMessages.Add(Value->AsObject());
				}
			}
		}
	};

	for (const FString& Line : Lines)
	{
		if (Line.IsEmpty())
		{
			Flush();
			continue;
		}
		if (Line.StartsWith(TEXT("data:")))
		{
			FString Data = Line.Mid(5);
			if (Data.StartsWith(TEXT(" ")))
			{
				Data.RemoveAt(0);
			}
			DataLines.Add(Data);
		}
		// Other SSE fields (event:, id:, retry:, comments) are ignored.
	}
	Flush();
	return OutMessages.Num() > 0;
}

FString McpExtractResourceMetadataUrl(const FString& WwwAuthenticateHeader)
{
	FString Scheme;
	TMap<FString, FString> Params;
	if (McpParseWwwAuthenticate(WwwAuthenticateHeader, Scheme, Params))
	{
		if (const FString* Value = Params.Find(TEXT("resource_metadata")))
		{
			return *Value;
		}
	}
	return FString();
}

FMcpJsonRpcClient::FMcpJsonRpcClient(const FString& InEndpoint, const FString& InAccessToken)
	: Endpoint(InEndpoint)
	, AccessToken(InAccessToken)
{
}

TMap<FString, FString> FMcpJsonRpcClient::BuildHeaders() const
{
	TMap<FString, FString> Headers;
	Headers.Add(TEXT("Content-Type"), TEXT("application/json"));
	Headers.Add(TEXT("Accept"), TEXT("application/json, text/event-stream"));
	if (!AccessToken.IsEmpty())
	{
		Headers.Add(TEXT("Authorization"), FString::Printf(TEXT("Bearer %s"), *AccessToken));
	}
	if (!SessionId.IsEmpty())
	{
		Headers.Add(TEXT("mcp-session-id"), SessionId);
	}
	if (!ProtocolVersion.IsEmpty())
	{
		Headers.Add(TEXT("mcp-protocol-version"), ProtocolVersion);
	}
	return Headers;
}

bool FMcpJsonRpcClient::PostJsonRpc(const FString& Method, const TSharedPtr<FJsonObject>& Params, bool bNotification, TSharedPtr<FJsonObject>& OutResult, FMcpError& OutError)
{
	OutResult.Reset();

	TSharedPtr<FJsonObject> Payload = McpJson::MakeObject();
	Payload->SetStringField(TEXT("jsonrpc"), TEXT("2.0"));
	Payload->SetStringField(TEXT("method"), Method);
	int32 RequestId = 0;
	if (!bNotification)
	{
		RequestId = NextRequestId++;
		Payload->SetNumberField(TEXT("id"), RequestId);
	}
	if (Params.IsValid())
	{
		Payload->SetObjectField(TEXT("params"), Params);
	}

	FMcpHttpRequest Request;
	Request.Method = TEXT("POST");
	Request.Url = Endpoint;
	Request.Headers = BuildHeaders();
	Request.Body = McpJson::SerializeObject(Payload.ToSharedRef());
	Request.TimeoutSeconds = RequestTimeoutSeconds;

	FMcpHttpResponse Response;
	if (!McpExecuteHttp(Request, Response, OutError))
	{
		return false;
	}

	const FString ResponseSessionId = McpGetHeaderIgnoreCase(Response, TEXT("mcp-session-id"));
	if (!ResponseSessionId.IsEmpty())
	{
		SessionId = ResponseSessionId;
	}

	if (Response.StatusCode == 401)
	{
		LastWwwAuthenticate = McpGetHeaderIgnoreCase(Response, TEXT("www-authenticate"));
		LastResourceMetadataUrl = McpExtractResourceMetadataUrl(LastWwwAuthenticate);
		OutError = FMcpError::Make(
			EMcpErrorKind::AuthRequired,
			TEXT("auth_required"),
			TEXT("MCP server requires authorization (HTTP 401)"));
		OutError.HttpStatus = 401;
		return false;
	}

	if (bNotification)
	{
		if (Response.StatusCode < 200 || Response.StatusCode >= 300)
		{
			OutError = FMcpError::Make(
				EMcpErrorKind::Protocol,
				TEXT("mcp_notification_failed"),
				FString::Printf(TEXT("MCP notification %s failed with HTTP %d"), *Method, Response.StatusCode));
			OutError.HttpStatus = Response.StatusCode;
			return false;
		}
		return true;
	}

	if (Response.StatusCode < 200 || Response.StatusCode >= 300)
	{
		TSharedPtr<FJsonObject> ErrorBody;
		const TSharedPtr<FJsonObject>* ErrorObject = nullptr;
		if (McpJson::ParseObject(Response.Body, ErrorBody)
			&& ErrorBody->TryGetObjectField(TEXT("error"), ErrorObject)
			&& ErrorObject != nullptr && ErrorObject->IsValid())
		{
			double CodeNumber = 0.0;
			FString ErrorMessage;
			(*ErrorObject)->TryGetNumberField(TEXT("code"), CodeNumber);
			(*ErrorObject)->TryGetStringField(TEXT("message"), ErrorMessage);
			if (ErrorMessage.IsEmpty())
			{
				ErrorMessage = FString::Printf(TEXT("MCP request %s failed"), *Method);
			}
			OutError = FMcpError::Make(EMcpErrorKind::Protocol, TEXT("jsonrpc_error"), ErrorMessage);
			OutError.JsonRpcCode = static_cast<int32>(CodeNumber);
			OutError.HttpStatus = Response.StatusCode;
			return false;
		}
		OutError = FMcpError::Make(
			EMcpErrorKind::Protocol,
			TEXT("mcp_request_failed"),
			FString::Printf(TEXT("MCP request %s failed with HTTP %d: %s"), *Method, Response.StatusCode, *TruncateForError(Response.Body)));
		OutError.HttpStatus = Response.StatusCode;
		return false;
	}

	TArray<TSharedPtr<FJsonObject>> Messages;
	const FString ContentType = McpGetHeaderIgnoreCase(Response, TEXT("content-type")).ToLower();
	const bool bSse = ContentType.Contains(TEXT("text/event-stream"));
	if (bSse)
	{
		McpParseSseMessages(Response.Body, Messages);
	}
	else
	{
		if (Response.Body.TrimStartAndEnd().IsEmpty())
		{
			OutError = FMcpError::Make(
				EMcpErrorKind::Protocol,
				TEXT("empty_response"),
				FString::Printf(TEXT("MCP request %s returned an empty response body"), *Method));
			return false;
		}
		TSharedPtr<FJsonObject> BodyObject;
		if (McpJson::ParseObject(Response.Body, BodyObject))
		{
			Messages.Add(BodyObject);
		}
		else
		{
			TArray<TSharedPtr<FJsonValue>> BodyValues;
			if (ParseJsonArray(Response.Body, BodyValues))
			{
				for (const TSharedPtr<FJsonValue>& Value : BodyValues)
				{
					if (Value.IsValid() && Value->Type == EJson::Object)
					{
						Messages.Add(Value->AsObject());
					}
				}
			}
			else
			{
				OutError = FMcpError::Make(
					EMcpErrorKind::Protocol,
					TEXT("invalid_response"),
					FString::Printf(TEXT("MCP request %s returned non-JSON response"), *Method));
				return false;
			}
		}
	}

	if (Messages.Num() == 0)
	{
		OutError = FMcpError::Make(
			EMcpErrorKind::Protocol,
			TEXT("invalid_response"),
			bSse
				? FString::Printf(TEXT("MCP SSE response for %s did not contain a JSON-RPC message"), *Method)
				: FString::Printf(TEXT("MCP request %s returned an empty response body"), *Method));
		return false;
	}

	TSharedPtr<FJsonObject> Selected;
	for (const TSharedPtr<FJsonObject>& Message : Messages)
	{
		if (!Message.IsValid())
		{
			continue;
		}
		if (!Selected.IsValid())
		{
			Selected = Message;
		}
		double IdNumber = 0.0;
		if (Message->TryGetNumberField(TEXT("id"), IdNumber) && static_cast<int32>(IdNumber) == RequestId)
		{
			Selected = Message;
			break;
		}
	}
	if (!Selected.IsValid())
	{
		OutError = FMcpError::Make(
			EMcpErrorKind::Protocol,
			TEXT("invalid_response"),
			FString::Printf(TEXT("MCP request %s did not return a JSON-RPC object"), *Method));
		return false;
	}

	const TSharedPtr<FJsonObject>* ErrorObject = nullptr;
	if (Selected->TryGetObjectField(TEXT("error"), ErrorObject) && ErrorObject != nullptr && ErrorObject->IsValid())
	{
		double CodeNumber = 0.0;
		FString ErrorMessage;
		(*ErrorObject)->TryGetNumberField(TEXT("code"), CodeNumber);
		(*ErrorObject)->TryGetStringField(TEXT("message"), ErrorMessage);
		if (ErrorMessage.IsEmpty())
		{
			ErrorMessage = FString::Printf(TEXT("MCP request %s failed"), *Method);
		}
		OutError = FMcpError::Make(EMcpErrorKind::Protocol, TEXT("jsonrpc_error"), ErrorMessage);
		OutError.JsonRpcCode = static_cast<int32>(CodeNumber);
		return false;
	}

	const TSharedPtr<FJsonObject>* ResultObject = nullptr;
	if (Selected->TryGetObjectField(TEXT("result"), ResultObject) && ResultObject != nullptr && ResultObject->IsValid())
	{
		OutResult = *ResultObject;
	}
	else
	{
		OutResult = McpJson::MakeObject();
	}
	return true;
}

bool FMcpJsonRpcClient::Initialize(const FString& ClientName, const FString& ClientVersion, FMcpInitializeResult& OutResult, FMcpError& OutError)
{
	OutResult = FMcpInitializeResult();

	const FString RequestedVersion = ProtocolVersion.IsEmpty() ? FString(DefaultProtocolVersion()) : ProtocolVersion;
	TSharedPtr<FJsonObject> Params = McpJson::MakeObject();
	Params->SetStringField(TEXT("protocolVersion"), RequestedVersion);
	Params->SetObjectField(TEXT("capabilities"), McpJson::MakeObject());
	TSharedPtr<FJsonObject> ClientInfo = McpJson::MakeObject();
	ClientInfo->SetStringField(TEXT("name"), ClientName);
	ClientInfo->SetStringField(TEXT("version"), ClientVersion);
	Params->SetObjectField(TEXT("clientInfo"), ClientInfo);

	TSharedPtr<FJsonObject> Result;
	if (!PostJsonRpc(TEXT("initialize"), Params, false, Result, OutError))
	{
		return false;
	}

	FString NegotiatedVersion;
	if (Result.IsValid() && Result->TryGetStringField(TEXT("protocolVersion"), NegotiatedVersion) && !NegotiatedVersion.IsEmpty())
	{
		ProtocolVersion = NegotiatedVersion;
	}
	else
	{
		ProtocolVersion = RequestedVersion;
	}

	OutResult.ProtocolVersion = ProtocolVersion;
	if (Result.IsValid())
	{
		const TSharedPtr<FJsonObject>* ServerInfo = nullptr;
		if (Result->TryGetObjectField(TEXT("serverInfo"), ServerInfo) && ServerInfo != nullptr && ServerInfo->IsValid())
		{
			(*ServerInfo)->TryGetStringField(TEXT("name"), OutResult.ServerName);
			(*ServerInfo)->TryGetStringField(TEXT("version"), OutResult.ServerVersion);
		}
		const TSharedPtr<FJsonObject>* Capabilities = nullptr;
		if (Result->TryGetObjectField(TEXT("capabilities"), Capabilities) && Capabilities != nullptr && Capabilities->IsValid())
		{
			OutResult.Capabilities = *Capabilities;
		}
		OutResult.Raw = Result;
	}

	TSharedPtr<FJsonObject> NotificationResult;
	FMcpError NotificationError;
	if (!PostJsonRpc(TEXT("notifications/initialized"), nullptr, true, NotificationResult, NotificationError))
	{
		OutError = NotificationError;
		return false;
	}
	return true;
}

bool FMcpJsonRpcClient::ListTools(TArray<FMcpTool>& OutTools, FMcpError& OutError)
{
	OutTools.Reset();

	TSharedPtr<FJsonObject> Result;
	if (!PostJsonRpc(TEXT("tools/list"), McpJson::MakeObject(), false, Result, OutError))
	{
		return false;
	}

	const TArray<TSharedPtr<FJsonValue>>* Tools = nullptr;
	if (!Result.IsValid() || !Result->TryGetArrayField(TEXT("tools"), Tools) || Tools == nullptr)
	{
		OutError = FMcpError::Make(EMcpErrorKind::Protocol, TEXT("invalid_response"), TEXT("tools/list response is missing the tools array"));
		return false;
	}

	for (const TSharedPtr<FJsonValue>& Value : *Tools)
	{
		if (!Value.IsValid() || Value->Type != EJson::Object)
		{
			continue;
		}
		const TSharedPtr<FJsonObject> ToolObject = Value->AsObject();
		FMcpTool Tool;
		ToolObject->TryGetStringField(TEXT("name"), Tool.Name);
		if (Tool.Name.IsEmpty())
		{
			continue;
		}
		ToolObject->TryGetStringField(TEXT("description"), Tool.Description);
		const TSharedPtr<FJsonObject>* InputSchema = nullptr;
		if (ToolObject->TryGetObjectField(TEXT("inputSchema"), InputSchema) && InputSchema != nullptr && InputSchema->IsValid())
		{
			Tool.InputSchema = *InputSchema;
		}
		Tool.Raw = ToolObject;
		OutTools.Add(Tool);
	}
	return true;
}

bool FMcpJsonRpcClient::CallTool(const FString& ToolName, const TSharedPtr<FJsonObject>& Arguments, FMcpCallResult& OutResult, FMcpError& OutError)
{
	OutResult = FMcpCallResult();

	if (ToolName.IsEmpty())
	{
		OutError = FMcpError::Make(EMcpErrorKind::InvalidArgument, TEXT("invalid_tool_name"), TEXT("Tool name must not be empty"));
		return false;
	}

	TSharedPtr<FJsonObject> Params = McpJson::MakeObject();
	Params->SetStringField(TEXT("name"), ToolName);
	Params->SetObjectField(TEXT("arguments"), Arguments.IsValid() ? Arguments : McpJson::MakeObject());

	TSharedPtr<FJsonObject> Result;
	if (!PostJsonRpc(TEXT("tools/call"), Params, false, Result, OutError))
	{
		return false;
	}

	OutResult.Raw = Result;
	if (!Result.IsValid())
	{
		return true;
	}
	Result->TryGetBoolField(TEXT("isError"), OutResult.bIsError);
	const TArray<TSharedPtr<FJsonValue>>* Content = nullptr;
	if (Result->TryGetArrayField(TEXT("content"), Content) && Content != nullptr)
	{
		for (const TSharedPtr<FJsonValue>& Value : *Content)
		{
			if (!Value.IsValid() || Value->Type != EJson::Object)
			{
				continue;
			}
			const TSharedPtr<FJsonObject> BlockObject = Value->AsObject();
			FMcpCallResult::FContentBlock Block;
			BlockObject->TryGetStringField(TEXT("type"), Block.Type);
			BlockObject->TryGetStringField(TEXT("text"), Block.Text);
			Block.Raw = BlockObject;
			OutResult.Content.Add(Block);
		}
	}
	return true;
}

bool FMcpJsonRpcClient::Ping(TSharedPtr<FJsonObject>& OutResult, FMcpError& OutError)
{
	return PostJsonRpc(TEXT("ping"), McpJson::MakeObject(), false, OutResult, OutError);
}

void FMcpJsonRpcClient::Close()
{
	if (SessionId.IsEmpty())
	{
		return;
	}
	FMcpHttpRequest Request;
	Request.Method = TEXT("DELETE");
	Request.Url = Endpoint;
	Request.Headers = BuildHeaders();
	Request.TimeoutSeconds = 5.0f;

	FMcpHttpResponse Response;
	FMcpError IgnoredError;
	McpExecuteHttp(Request, Response, IgnoredError);
	SessionId.Reset();
}
