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

export interface Post {
  id: string;
  title: string;
  date: string;
  summary: string;
  body: string;
}

const POSTS: Post[] = [
  {
    id: "mcp-beyond-ai",
    title: "MCP is more than AI plumbing",
    date: "2026-11-18",
    summary: "The Model Context Protocol was built for AI hosts, but its discovery and authorization model fits any application.",
    body: "Most people meet the Model Context Protocol through an AI assistant. But nothing in the protocol assumes an AI is on the other side.\n\nA website, a desktop app or a game can be an MCP host too: it discovers servers, negotiates authorization, stores tokens and invokes tools. This blog is exactly that — a plain web page whose content comes from an MCP server.",
  },
  {
    id: "blog-without-a-backend",
    title: "A blog without a backend",
    date: "2026-12-02",
    summary: "How this site loads its posts from Notion — or from a local MCP server — with the same client code.",
    body: "This page ships no database and no CMS of its own. Its posts come from whichever MCP server is connected under Integrations.\n\nPoint it at the bundled local server and the blog works offline. Connect Notion and the same client pulls posts from a Notion database through the identical tools interface.",
  },
  {
    id: "connect-anything",
    title: "Connect anything, authorize anywhere",
    date: "2026-12-15",
    summary: "Why a shared connectivity layer makes sense for applications that will never call an AI model.",
    body: "Service integration is usually rebuilt in every app: an OAuth flow here, a token refresh loop there, a bespoke client for each provider.\n\nMCP Multipass takes the infrastructure the AI ecosystem is building and points it at ordinary software, so a blog, a todo list or a game gets the same standardized connectivity for free.",
  },
];

interface Task {
  id: string;
  title: string;
  notes: string;
  done: boolean;
  createdAt: string;
}

const tasks: Task[] = [];
let nextTaskNumber = 1;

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
  {
    name: "posts_list",
    description: "List blog posts (id, title, date, summary) newest first.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "posts_get",
    description: "Return one blog post including its markdown body.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Post identifier from posts_list." },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "tasks_list",
    description: "List todo tasks, optionally filtered by status.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["open", "done"], description: "Optional filter: open or done." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "tasks_create",
    description: "Create a todo task and return it.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short task title (required, non-empty)." },
        notes: { type: "string", description: "Optional free-form notes." },
      },
      required: ["title"],
      additionalProperties: false,
    },
  },
  {
    name: "tasks_update",
    description: "Update a todo task's title, notes or done flag and return it.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Task identifier from tasks_list." },
        title: { type: "string", description: "New title." },
        notes: { type: "string", description: "New notes." },
        done: { type: "boolean", description: "Whether the task is complete." },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "tasks_delete",
    description: "Delete a todo task.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Task identifier from tasks_list." },
      },
      required: ["id"],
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
    case "posts_list": {
      const summaries = [...POSTS]
        .sort((a, b) => b.date.localeCompare(a.date))
        .map(({ id, title, date, summary }) => ({ id, title, date, summary }));
      return textResult(JSON.stringify(summaries));
    }
    case "posts_get": {
      const id = args.id;
      if (typeof id !== "string" || id.trim().length === 0) {
        return textResult("Argument 'id' must be a non-empty string.", true);
      }
      const post = POSTS.find((candidate) => candidate.id === id);
      if (!post) {
        return textResult(`Post not found: ${id}`, true);
      }
      return textResult(JSON.stringify(post));
    }
    case "tasks_list": {
      const status = args.status;
      if (status !== undefined && status !== "open" && status !== "done") {
        return textResult("Argument 'status' must be 'open' or 'done'.", true);
      }
      const filtered = tasks.filter((task) => {
        if (status === "open") return !task.done;
        if (status === "done") return task.done;
        return true;
      });
      return textResult(JSON.stringify(filtered));
    }
    case "tasks_create": {
      const title = args.title;
      if (typeof title !== "string" || title.trim().length === 0) {
        return textResult("Argument 'title' must be a non-empty string.", true);
      }
      const notes = args.notes;
      if (notes !== undefined && typeof notes !== "string") {
        return textResult("Argument 'notes' must be a string.", true);
      }
      const task: Task = {
        id: `task-${nextTaskNumber++}`,
        title: title.trim(),
        notes: notes ?? "",
        done: false,
        createdAt: new Date().toISOString(),
      };
      tasks.push(task);
      return textResult(JSON.stringify(task));
    }
    case "tasks_update": {
      const id = args.id;
      if (typeof id !== "string" || id.trim().length === 0) {
        return textResult("Argument 'id' must be a non-empty string.", true);
      }
      const task = tasks.find((candidate) => candidate.id === id);
      if (!task) {
        return textResult(`Task not found: ${id}`, true);
      }
      if (args.title !== undefined) {
        if (typeof args.title !== "string" || args.title.trim().length === 0) {
          return textResult("Argument 'title' must be a non-empty string.", true);
        }
        task.title = args.title.trim();
      }
      if (args.notes !== undefined) {
        if (typeof args.notes !== "string") {
          return textResult("Argument 'notes' must be a string.", true);
        }
        task.notes = args.notes;
      }
      if (args.done !== undefined) {
        if (typeof args.done !== "boolean") {
          return textResult("Argument 'done' must be a boolean.", true);
        }
        task.done = args.done;
      }
      return textResult(JSON.stringify(task));
    }
    case "tasks_delete": {
      const id = args.id;
      if (typeof id !== "string" || id.trim().length === 0) {
        return textResult("Argument 'id' must be a non-empty string.", true);
      }
      const index = tasks.findIndex((candidate) => candidate.id === id);
      if (index === -1) {
        return textResult(`Task not found: ${id}`, true);
      }
      tasks.splice(index, 1);
      return textResult(JSON.stringify({ deleted: true, id }));
    }
    default:
      throw new ToolInputError(`Unknown tool: ${name}`);
  }
}
