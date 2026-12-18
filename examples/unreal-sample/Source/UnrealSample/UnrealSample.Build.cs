using UnrealBuildTool;

public class UnrealSample : ModuleRules
{
	public UnrealSample(ReadOnlyTargetRules Target) : base(Target)
	{
		PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;

		PublicDependencyModuleNames.AddRange(new string[]
		{
			"Core",
			"CoreUObject",
			"Engine",
			"InputCore",
			"MCPMultipass"
		});

		PrivateDependencyModuleNames.AddRange(new string[]
		{
			"Json",
			"Sockets"
		});
	}
}
