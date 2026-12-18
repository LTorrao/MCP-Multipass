using UnrealBuildTool;
using System.Collections.Generic;

public class UnrealSampleEditorTarget : TargetRules
{
	public UnrealSampleEditorTarget(TargetInfo Target) : base(Target)
	{
		Type = TargetType.Editor;
		DefaultBuildSettings = BuildSettingsVersion.V8;
		IncludeOrderVersion = EngineIncludeOrderVersion.Unreal5_9;
		ExtraModuleNames.Add("UnrealSample");
	}
}
