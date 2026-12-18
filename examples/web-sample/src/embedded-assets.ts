// Copyright contributors to the MCP Multipass project (Apache 2.0).

// Static assets embedded into the standalone packaged executable. The normal
// Node workflow leaves this null and serves files from examples/web-sample/public;
// the standalone build replaces the assignment with a base64 map of the files.
export const embeddedAssets: Record<string, string> | null = null;
