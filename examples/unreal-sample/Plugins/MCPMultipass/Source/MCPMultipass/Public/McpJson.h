// Copyright contributors to the MCP Multipass project (Apache 2.0).

#pragma once

#include "CoreMinimal.h"
#include "Dom/JsonObject.h"
#include "Dom/JsonValue.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"
#include "Policies/PrettyJsonPrintPolicy.h"

namespace McpJson
{

inline TSharedPtr<FJsonObject> MakeObject()
{
	return MakeShared<FJsonObject>();
}

/** Parses a JSON object document. Returns false for invalid JSON or non-object documents. */
inline bool ParseObject(const FString& Text, TSharedPtr<FJsonObject>& OutObject)
{
	OutObject.Reset();
	if (Text.IsEmpty())
	{
		return false;
	}
	TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(Text);
	TSharedPtr<FJsonObject> Parsed;
	if (!FJsonSerializer::Deserialize(Reader, Parsed) || !Parsed.IsValid())
	{
		return false;
	}
	OutObject = Parsed;
	return true;
}

inline FString SerializeObject(const TSharedRef<FJsonObject>& Object, bool bPretty = false)
{
	FString Out;
	if (bPretty)
	{
		TSharedRef<TJsonWriter<TCHAR, TPrettyJsonPrintPolicy<TCHAR>>> Writer = TJsonWriterFactory<TCHAR, TPrettyJsonPrintPolicy<TCHAR>>::Create(&Out);
		FJsonSerializer::Serialize(Object, Writer);
	}
	else
	{
		TSharedRef<TJsonWriter<>> Writer = TJsonWriterFactory<>::Create(&Out);
		FJsonSerializer::Serialize(Object, Writer);
	}
	return Out;
}

} // namespace McpJson
