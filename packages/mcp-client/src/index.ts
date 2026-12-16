export interface McpTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface McpCallResult {
  content?: Array<{ type: string; text?: string; [key: string]: unknown }>;
  isError?: boolean;
  [key: string]: unknown;
}

export interface McpInitializeResult {
  protocolVersion: string;
  capabilities: Record<string, unknown>;
  serverInfo?: Record<string, unknown>;
  [key: string]: unknown;
}

export class JsonRpcError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(message: string, code: number, data?: unknown) {
    super(message);
    this.name = "JsonRpcError";
    this.code = code;
    this.data = data;
  }
}

export class AuthRequiredError extends Error {
  readonly status: number;
  readonly wwwAuthenticate: string | null;
  readonly resourceMetadataUrl?: string;
  readonly headers: Headers;

  constructor(status: number, wwwAuthenticate: string | null, headers: Headers) {
    const resourceMetadataUrl = wwwAuthenticate ? extractResourceMetadataUrl(wwwAuthenticate) : undefined;
    super("MCP server requires authorization (HTTP 401)");
    this.name = "AuthRequiredError";
    this.status = status;
    this.wwwAuthenticate = wwwAuthenticate;
    this.resourceMetadataUrl = resourceMetadataUrl;
    this.headers = headers;
  }
}

export function extractResourceMetadataUrl(header: string): string | undefined {
  const quoted = /resource_metadata\s*=\s*"((?:[^"\\]|\\.)*)"/i.exec(header);
  if (quoted && quoted[1]) return quoted[1].replace(/\\(.)/g, "$1");
  const bare = /resource_metadata\s*=\s*([^,\s]+)/i.exec(header);
  if (bare && bare[1]) return bare[1];
  return undefined;
}

export interface McpClientOptions {
  fetchImpl?: typeof fetch;
  clientInfo?: { name: string; version: string };
  protocolVersion?: string;
  accessToken?: string;
  timeoutMs?: number;
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

export class McpClient {
  readonly endpoint: string;
  _fetchImpl: typeof fetch;
  _clientInfo: { name: string; version: string };
  _requestedProtocolVersion: string;
  _accessToken: string | undefined;
  _timeoutMs: number;
  _sessionId: string | undefined;
  _protocolVersion: string | undefined;
  _nextId: number;

  constructor(endpoint: string, options: McpClientOptions = {}) {
    this.endpoint = endpoint;
    this._fetchImpl = options.fetchImpl ?? fetch;
    this._clientInfo = options.clientInfo ?? { name: "mcp-multipass", version: "0.1.0" };
    this._requestedProtocolVersion = options.protocolVersion ?? "2025-03-26";
    this._accessToken = options.accessToken;
    this._timeoutMs = options.timeoutMs ?? 30000;
    this._sessionId = undefined;
    this._protocolVersion = undefined;
    this._nextId = 1;
  }

  get sessionId(): string | undefined {
    return this._sessionId;
  }

  setAccessToken(token: string | undefined): void {
    this._accessToken = token;
  }

  _headers(): Record<string, string> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    };
    if (this._accessToken !== undefined && this._accessToken.length > 0) {
      headers.authorization = `Bearer ${this._accessToken}`;
    }
    if (this._sessionId !== undefined) {
      headers["mcp-session-id"] = this._sessionId;
    }
    if (this._protocolVersion !== undefined) {
      headers["mcp-protocol-version"] = this._protocolVersion;
    }
    return headers;
  }

  async _post(method: string, params: unknown, notification: boolean): Promise<JsonRpcResponse | null> {
    const id = notification ? undefined : this._nextId++;
    const payload: Record<string, unknown> = { jsonrpc: "2.0", method };
    if (id !== undefined) payload.id = id;
    if (params !== undefined) payload.params = params;
    const response = await this._fetchImpl(this.endpoint, {
      method: "POST",
      headers: this._headers(),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(this._timeoutMs),
    });
    const sessionHeader = response.headers.get("mcp-session-id");
    if (sessionHeader) this._sessionId = sessionHeader;
    if (response.status === 401) {
      throw new AuthRequiredError(401, response.headers.get("www-authenticate"), response.headers);
    }
    if (notification) {
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new Error(`MCP notification ${method} failed with HTTP ${response.status}: ${text.slice(0, 200)}`);
      }
      return null;
    }
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      let parsedError: JsonRpcResponse | null = null;
      try {
        parsedError = JSON.parse(text) as JsonRpcResponse;
      } catch {
        // ignore non-JSON error body
      }
      if (parsedError?.error && typeof parsedError.error.code === "number") {
        throw new JsonRpcError(
          parsedError.error.message ?? `MCP request ${method} failed`,
          parsedError.error.code,
          parsedError.error.data,
        );
      }
      throw new Error(`MCP request ${method} failed with HTTP ${response.status}: ${text.slice(0, 200)}`);
    }
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("text/event-stream")) {
      const text = await response.text();
      const messages = parseSseMessages(text);
      const match = messages.find((message) => message.id === id) ?? messages[0];
      if (!match) {
        throw new Error(`MCP SSE response for ${method} did not contain a JSON-RPC message`);
      }
      return this._unwrap(match, method);
    }
    const text = await response.text();
    if (text.length === 0) {
      throw new Error(`MCP request ${method} returned an empty response body`);
    }
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new Error(`MCP request ${method} returned non-JSON response`);
    }
    if (Array.isArray(body)) {
      const match = (body as JsonRpcResponse[]).find((message) => message.id === id) ?? (body[0] as JsonRpcResponse | undefined);
      if (!match) throw new Error(`MCP batch response for ${method} did not contain a JSON-RPC message`);
      return this._unwrap(match, method);
    }
    return this._unwrap(body as JsonRpcResponse, method);
  }

  _unwrap(message: JsonRpcResponse, method: string): JsonRpcResponse {
    if (message && message.error) {
      throw new JsonRpcError(
        message.error.message ?? `MCP request ${method} failed`,
        typeof message.error.code === "number" ? message.error.code : -32603,
        message.error.data,
      );
    }
    return message;
  }

  async initialize(): Promise<McpInitializeResult> {
    const response = await this._post(
      "initialize",
      {
        protocolVersion: this._requestedProtocolVersion,
        capabilities: {},
        clientInfo: this._clientInfo,
      },
      false,
    );
    const result = (response?.result ?? {}) as Record<string, unknown>;
    const protocolVersion = typeof result.protocolVersion === "string" ? result.protocolVersion : this._requestedProtocolVersion;
    this._protocolVersion = protocolVersion;
    await this._post("notifications/initialized", undefined, true);
    return {
      ...(result as Record<string, unknown>),
      protocolVersion,
      capabilities:
        typeof result.capabilities === "object" && result.capabilities !== null
          ? (result.capabilities as Record<string, unknown>)
          : {},
    };
  }

  async listTools(): Promise<McpTool[]> {
    const response = await this._post("tools/list", {}, false);
    const result = (response?.result ?? {}) as Record<string, unknown>;
    const tools = Array.isArray(result.tools) ? result.tools : [];
    return tools as McpTool[];
  }

  async callTool(name: string, args: Record<string, unknown> = {}): Promise<McpCallResult> {
    const response = await this._post("tools/call", { name, arguments: args }, false);
    const result = (response?.result ?? {}) as Record<string, unknown>;
    return result as McpCallResult;
  }

  async ping(): Promise<Record<string, unknown>> {
    const response = await this._post("ping", {}, false);
    return (response?.result ?? {}) as Record<string, unknown>;
  }

  async close(): Promise<void> {
    if (this._sessionId === undefined) return;
    try {
      await this._fetchImpl(this.endpoint, {
        method: "DELETE",
        headers: this._headers(),
        signal: AbortSignal.timeout(this._timeoutMs),
      });
    } catch {
      // Best effort session termination.
    } finally {
      this._sessionId = undefined;
    }
  }
}

function parseSseMessages(text: string): JsonRpcResponse[] {
  const messages: JsonRpcResponse[] = [];
  const blocks = text.split(/\r?\n\r?\n/);
  for (const block of blocks) {
    const dataLines: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) continue;
    const data = dataLines.join("\n");
    try {
      const parsed = JSON.parse(data) as unknown;
      if (Array.isArray(parsed)) {
        messages.push(...(parsed as JsonRpcResponse[]));
      } else if (typeof parsed === "object" && parsed !== null) {
        messages.push(parsed as JsonRpcResponse);
      }
    } catch {
      // Ignore non-JSON SSE events.
    }
  }
  return messages;
}
