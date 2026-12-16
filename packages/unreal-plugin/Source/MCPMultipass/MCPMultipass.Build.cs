// Copyright contributors to the MCP Multipass project (Apache 2.0).

using UnrealBuildTool;

public class MCPMultipass : ModuleRules
{
	public MCPMultipass(ReadOnlyTargetRules Target) : base(Target)
	{
		PCHUsage = ModuleRules.PCHUsageMode.UseExplicitOrSharedPCHs;

		// Core connectivity and JSON handling (required by the plugin layout).
		PublicDependencyModuleNames.AddRange(new string[]
		{
			"Core",
			"CoreUObject",
			"Engine",
			"HTTP",
			"Json",
			"JsonUtilities"
		});

		// FTcpListener lives in the Networking module; sockets come from Sockets.
		PrivateDependencyModuleNames.AddRange(new string[]
		{
			"Sockets",
			"Networking"
		});
	}
}
