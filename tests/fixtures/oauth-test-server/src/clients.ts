export interface FixtureClient {
  clientId: string;
  name: string;
}

/**
 * Deterministic public clients for local OAuth 2.1 tests. These are not secrets:
 * every client is a public PKCE client with no client_secret.
 */
export const FIXTURE_CLIENTS: readonly FixtureClient[] = [
  { clientId: "mcp-multipass-test-client", name: "MCP Multipass deterministic test client" },
  { clientId: "mcp-multipass-cli", name: "MCP Multipass CLI fixture client" },
];

export function findClient(clientId: string): FixtureClient | undefined {
  return FIXTURE_CLIENTS.find((client) => client.clientId === clientId);
}

/**
 * Accepts loopback redirect URIs of the form http://127.0.0.1:<port>/callback.
 */
export function isLoopbackRedirectUri(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "http:") {
    return false;
  }
  if (url.hostname !== "127.0.0.1") {
    return false;
  }
  if (url.pathname !== "/callback") {
    return false;
  }
  if (url.username !== "" || url.password !== "" || url.hash !== "") {
    return false;
  }
  if (url.search !== "") {
    return false;
  }
  const port = Number(url.port);
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}
