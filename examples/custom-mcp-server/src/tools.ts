import { readdir } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ToolCallResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

export class ToolInputError extends Error {}

const sampleRoot = fileURLToPath(new URL("../sample-files/", import.meta.url));

export const TOOLS: ToolDefinition[] = [
  {
    name: "echo",
    description: "Return the provided message unchanged.",
    inputSchema: {
      type: "object",
      properties: {
        message: { type: "string", description: "Text to echo back." },
      },
      required: ["message"],
      additionalProperties: false,
    },
  },
  {
    name: "time",
    description: "Return the current server time as an ISO 8601 timestamp.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "list_files",
    description: "List files in the bundled sample-files directory, relative to its root.",
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Optional relative subdirectory path within sample-files (default '.').",
        },
      },
      additionalProperties: false,
    },
  },
];

function textResult(text: string, isError = false): ToolCallResult {
  const result: ToolCallResult = { content: [{ type: "text", text }] };
  if (isError) {
    result.isError = true;
  }
  return result;
}

async function listFiles(relativePath: string): Promise<ToolCallResult> {
  if (relativePath.includes("\0")) {
    throw new ToolInputError("path contains a null byte");
  }
  if (relativePath.startsWith("/") || relativePath.startsWith("\\") || /^[A-Za-z]:/.test(relativePath)) {
    throw new ToolInputError("path must be relative");
  }
  const segments = relativePath.split(/[\\/]+/).filter((segment) => segment.length > 0 && segment !== ".");
  if (segments.some((segment) => segment === "..")) {
    throw new ToolInputError("path must not contain '..'");
  }
  const target = resolve(sampleRoot, ...segments);
  const rootWithSep = sampleRoot.endsWith(sep) ? sampleRoot : `${sampleRoot}${sep}`;
  if (target !== resolve(sampleRoot) && !target.startsWith(rootWithSep)) {
    throw new ToolInputError("path escapes the sample-files root");
  }

  try {
    const entries = await readdir(target, { withFileTypes: true });
    const lines = entries
      .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
      .sort((a, b) => a.localeCompare(b));
    return textResult(lines.join("\n"));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      return textResult(`Directory not found: ${relativePath}`, true);
    }
    if (code === "ENOTDIR") {
      return textResult(`Not a directory: ${relativePath}`, true);
    }
    throw error;
  }
}

export async function callTool(name: string, args: Record<string, unknown>): Promise<ToolCallResult> {
  switch (name) {
    case "echo": {
      const message = args.message;
      if (typeof message !== "string") {
        return textResult("Argument 'message' must be a string.", true);
      }
      return textResult(message);
    }
    case "time": {
      return textResult(new Date().toISOString());
    }
    case "list_files": {
      const rawPath = args.path;
      if (rawPath !== undefined && typeof rawPath !== "string") {
        return textResult("Argument 'path' must be a string.", true);
      }
      return await listFiles(rawPath ?? ".");
    }
    default:
      throw new ToolInputError(`Unknown tool: ${name}`);
  }
}
