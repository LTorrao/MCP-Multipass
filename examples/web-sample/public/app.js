const state = {
  connections: [],
  profiles: [],
};

const elements = {
  presets: document.getElementById("presets"),
  connectForm: document.getElementById("connect-form"),
  connectMessage: document.getElementById("connect-message"),
  authPanel: document.getElementById("auth-panel"),
  authLink: document.getElementById("auth-link"),
  authStatus: document.getElementById("auth-status"),
  connections: document.getElementById("connections"),
  refreshConnections: document.getElementById("refresh-connections"),
  toolConnection: document.getElementById("tool-connection"),
  listTools: document.getElementById("list-tools"),
  tools: document.getElementById("tools"),
  callForm: document.getElementById("call-form"),
  toolName: document.getElementById("tool-name"),
  toolArguments: document.getElementById("tool-arguments"),
  callResult: document.getElementById("call-result"),
};

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { "content-type": "application/json", ...(options.headers ?? {}) },
    ...options,
  });
  const text = await response.text();
  let body = null;
  try {
    body = text.length > 0 ? JSON.parse(text) : null;
  } catch {
    body = { error: text };
  }
  if (!response.ok) {
    throw new Error(body?.error ?? `HTTP ${response.status}`);
  }
  return body;
}

function setMessage(text, isError = false) {
  elements.connectMessage.textContent = text;
  elements.connectMessage.classList.toggle("error", isError);
}

function parseScopes(value) {
  return value
    .split(/[\s,]+/)
    .map((scope) => scope.trim())
    .filter((scope) => scope.length > 0);
}

function renderPresets() {
  elements.presets.replaceChildren();
  for (const profile of state.profiles) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = profile.kind === "url" ? `${profile.label} (${profile.url})` : profile.label;
    if (profile.kind === "profile" && profile.configured === false) {
      button.title = "Configure credentials in .env.local or the process environment";
    }
    button.addEventListener("click", async () => {
      if (profile.kind === "url") {
        document.getElementById("server-url").value = profile.url;
        await connectTarget({ url: profile.url });
      } else {
        await connectTarget({ profile: profile.profile });
      }
    });
    elements.presets.append(button);
  }
}

async function connectTarget(payload, options = {}) {
  const status = options.status;
  const onConnected = options.onConnected;
  const say = (text, isError = false) => {
    if (status) {
      status.textContent = text;
      status.classList.toggle("error", isError);
      return;
    }
    setMessage(text, isError);
  };
  say("Connecting…");
  if (elements.authPanel) elements.authPanel.classList.add("hidden");
  try {
    const result = await api("/api/connections", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    if (result.status === "connected") {
      if (onConnected) {
        onConnected(result.connectionId);
        return;
      }
      say(`Connected: ${result.connectionId}`);
      await refreshConnections();
      await listTools(result.connectionId);
      return;
    }
    if (result.status === "authorization_required") {
      say("Authorization required. Complete the browser step.");
      if (elements.authPanel) {
        elements.authPanel.classList.remove("hidden");
        elements.authLink.href = result.authorizationUrl;
        elements.authStatus.textContent = "Waiting for the loopback callback…";
      }
      window.open(result.authorizationUrl, "_blank", "noopener,noreferrer");
      await pollAuthorization(result.attemptId, options);
    }
  } catch (error) {
    say(error instanceof Error ? error.message : String(error), true);
  }
}

async function pollAuthorization(attemptId, options = {}) {
  const status = options.status;
  const onConnected = options.onConnected;
  const sayStatus = (text) => {
    if (status) status.textContent = text;
    else if (elements.authStatus) elements.authStatus.textContent = text;
  };
  const sayMessage = (text, isError = false) => {
    if (status) {
      status.textContent = text;
      status.classList.toggle("error", isError);
      return;
    }
    setMessage(text, isError);
  };
  const deadline = Date.now() + 5 * 60 * 1000;
  while (Date.now() < deadline) {
    const attempt = await api(`/api/authorizations/${encodeURIComponent(attemptId)}`);
    if (attempt.status === "connected") {
      sayStatus(`Authorized: ${attempt.connectionId}`);
      if (elements.authPanel) elements.authPanel.classList.add("hidden");
      if (onConnected) {
        onConnected(attempt.connectionId);
        return;
      }
      sayMessage(`Connected: ${attempt.connectionId}`);
      await refreshConnections();
      await listTools(attempt.connectionId);
      return;
    }
    if (attempt.status === "failed") {
      sayStatus(`Authorization failed: ${attempt.error}`);
      sayMessage(`Authorization failed: ${attempt.error}`, true);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  sayStatus("Timed out waiting for authorization.");
  sayMessage("Timed out waiting for authorization.", true);
}

function tokenSummary(tokenStatus) {
  if (!tokenStatus?.stored) return "No stored tokens (no-auth connection)";
  const refresh = tokenStatus.refreshable ? "refreshable" : "not refreshable";
  const expiry =
    typeof tokenStatus.expiresAt === "number" ? `, expires ${new Date(tokenStatus.expiresAt).toLocaleString()}` : "";
  return `Tokens stored in encrypted vault (${refresh}${expiry})`;
}

async function refreshConnections() {
  const data = await api("/api/connections");
  state.connections = data.connections ?? [];
  renderConnections();
  renderConnectionSelect();
}

function renderConnections() {
  elements.connections.replaceChildren();
  if (state.connections.length === 0) {
    const empty = document.createElement("p");
    empty.className = "hint";
    empty.textContent = "No connected MCP servers yet.";
    elements.connections.append(empty);
    return;
  }
  for (const connection of state.connections) {
    const card = document.createElement("article");
    card.className = "card";

    const title = document.createElement("h3");
    title.textContent = connection.id;
    card.append(title);

    const status = document.createElement("p");
    status.className = "hint";
    status.textContent = tokenSummary(connection.tokenStatus);
    card.append(status);

    const actions = document.createElement("div");
    actions.className = "actions";

    const listButton = document.createElement("button");
    listButton.type = "button";
    listButton.textContent = "List tools";
    listButton.addEventListener("click", () => listTools(connection.id));
    actions.append(listButton);

    if (connection.tokenStatus?.refreshable) {
      const refreshButton = document.createElement("button");
      refreshButton.type = "button";
      refreshButton.textContent = "Refresh token";
      refreshButton.addEventListener("click", async () => {
        try {
          await api("/api/connections/refresh", {
            method: "POST",
            body: JSON.stringify({ connection: connection.id }),
          });
          setMessage(`Refreshed tokens for ${connection.id}`);
          await refreshConnections();
        } catch (error) {
          setMessage(error instanceof Error ? error.message : String(error), true);
        }
      });
      actions.append(refreshButton);
    }

    const disconnectButton = document.createElement("button");
    disconnectButton.type = "button";
    disconnectButton.textContent = "Disconnect";
    disconnectButton.addEventListener("click", async () => {
      try {
        await api("/api/disconnect", {
          method: "POST",
          body: JSON.stringify({ connection: connection.id, clearTokens: true }),
        });
        setMessage(`Disconnected: ${connection.id}`);
        await refreshConnections();
        renderTools([]);
      } catch (error) {
        setMessage(error instanceof Error ? error.message : String(error), true);
      }
    });
    actions.append(disconnectButton);

    card.append(actions);
    elements.connections.append(card);
  }
}

function renderConnectionSelect() {
  const current = elements.toolConnection.value;
  elements.toolConnection.replaceChildren();
  for (const connection of state.connections) {
    const option = document.createElement("option");
    option.value = connection.id;
    option.textContent = connection.id;
    elements.toolConnection.append(option);
  }
  if (state.connections.some((connection) => connection.id === current)) {
    elements.toolConnection.value = current;
  }
}

function exampleArguments(schema) {
  if (!schema || schema.type !== "object" || typeof schema.properties !== "object") return {};
  const example = {};
  for (const [key, property] of Object.entries(schema.properties)) {
    const type = property?.type;
    if (type === "number" || type === "integer") example[key] = 0;
    else if (type === "boolean") example[key] = false;
    else if (type === "array") example[key] = [];
    else if (type === "object") example[key] = {};
    else example[key] = "";
  }
  return example;
}

function renderTools(tools) {
  elements.tools.replaceChildren();
  if (tools.length === 0) {
    const empty = document.createElement("p");
    empty.className = "hint";
    empty.textContent = "List tools for a connected server to see its schemas.";
    elements.tools.append(empty);
    return;
  }
  for (const tool of tools) {
    const card = document.createElement("article");
    card.className = "card";

    const title = document.createElement("h3");
    title.textContent = tool.name;
    card.append(title);

    if (tool.description) {
      const description = document.createElement("p");
      description.textContent = tool.description;
      card.append(description);
    }

    const schema = document.createElement("pre");
    schema.className = "result";
    schema.textContent = JSON.stringify(tool.inputSchema ?? {}, null, 2);
    card.append(schema);

    const actions = document.createElement("div");
    actions.className = "actions";
    const selectButton = document.createElement("button");
    selectButton.type = "button";
    selectButton.textContent = "Use this tool";
    selectButton.addEventListener("click", () => {
      elements.toolName.value = tool.name;
      elements.toolArguments.value = JSON.stringify(exampleArguments(tool.inputSchema), null, 2);
    });
    actions.append(selectButton);
    card.append(actions);
    elements.tools.append(card);
  }
}

async function listTools(connection) {
  if (!connection) return;
  elements.toolConnection.value = connection;
  try {
    const data = await api("/api/tools/list", {
      method: "POST",
      body: JSON.stringify({ connection }),
    });
    renderTools(data.tools ?? []);
  } catch (error) {
    renderTools([]);
    setMessage(error instanceof Error ? error.message : String(error), true);
  }
}

function initGmail() {
  const status = document.getElementById("gmail-status");
  const signIn = document.getElementById("gmail-signin");
  const signOut = document.getElementById("gmail-signout");
  const setStatus = (text, isError = false) => {
    if (!status) return;
    status.textContent = text;
    status.classList.toggle("error", isError);
  };
  if (signIn) {
    signIn.addEventListener("click", async () => {
      signIn.disabled = true;
      setStatus("Connecting…");
      await connectTarget(
        { profile: "gmail" },
        {
          status,
          onConnected: () => {
            window.location.reload();
          },
        },
      );
      signIn.disabled = false;
    });
  }
  if (signOut) {
    signOut.addEventListener("click", async () => {
      signOut.disabled = true;
      setStatus("Signing out…");
      try {
        await api("/api/disconnect", {
          method: "POST",
          body: JSON.stringify({ connection: "gmail", clearTokens: true }),
        });
        window.location.reload();
      } catch (error) {
        setStatus(error instanceof Error ? error.message : String(error), true);
        signOut.disabled = false;
      }
    });
  }
}

function initMastodon() {
  const status = document.getElementById("mastodon-status");
  const signIn = document.getElementById("mastodon-signin");
  const signOut = document.getElementById("mastodon-signout");
  const setStatus = (text, isError = false) => {
    if (!status) return;
    status.textContent = text;
    status.classList.toggle("error", isError);
  };
  if (signIn) {
    signIn.addEventListener("click", async () => {
      signIn.disabled = true;
      setStatus("Connecting…");
      await connectTarget(
        { profile: "mastodon" },
        {
          status,
          onConnected: () => {
            window.location.reload();
          },
        },
      );
      signIn.disabled = false;
    });
  }
  if (signOut) {
    signOut.addEventListener("click", async () => {
      signOut.disabled = true;
      setStatus("Signing out…");
      try {
        await api("/api/disconnect", {
          method: "POST",
          body: JSON.stringify({ connection: "mastodon", clearTokens: true }),
        });
        window.location.reload();
      } catch (error) {
        setStatus(error instanceof Error ? error.message : String(error), true);
        signOut.disabled = false;
      }
    });
  }
}

function initGithub() {
  const status = document.getElementById("github-status");
  const signIn = document.getElementById("github-signin");
  const signOut = document.getElementById("github-signout");
  const setStatus = (text, isError = false) => {
    if (!status) return;
    status.textContent = text;
    status.classList.toggle("error", isError);
  };
  if (signIn) {
    signIn.addEventListener("click", async () => {
      signIn.disabled = true;
      setStatus("Connecting…");
      await connectTarget(
        { profile: "github" },
        {
          status,
          onConnected: () => {
            window.location.reload();
          },
        },
      );
      signIn.disabled = false;
    });
  }
  if (signOut) {
    signOut.addEventListener("click", async () => {
      signOut.disabled = true;
      setStatus("Signing out…");
      try {
        await api("/api/disconnect", {
          method: "POST",
          body: JSON.stringify({ connection: "github", clearTokens: true }),
        });
        window.location.reload();
      } catch (error) {
        setStatus(error instanceof Error ? error.message : String(error), true);
        signOut.disabled = false;
      }
    });
  }
}

function initIntegrationsPage() {
  elements.connectForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const payload = {
      url: document.getElementById("server-url").value.trim(),
    };
    const scopes = parseScopes(document.getElementById("server-scopes").value);
    if (scopes.length > 0) payload.scopes = scopes;
    const resource = document.getElementById("server-resource").value.trim();
    if (resource.length > 0) payload.resource = resource;
    const clientId = document.getElementById("server-client-id").value.trim();
    if (clientId.length > 0) payload.clientId = clientId;
    const clientSecret = document.getElementById("server-client-secret").value;
    if (clientSecret.length > 0) payload.clientSecret = clientSecret;
    await connectTarget(payload);
  });

  elements.refreshConnections.addEventListener("click", () => {
    refreshConnections().catch((error) => setMessage(String(error), true));
  });

  elements.listTools.addEventListener("click", () => {
    listTools(elements.toolConnection.value);
  });

  elements.callForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const connection = elements.toolConnection.value;
    if (!connection) {
      setMessage("Connect and select a server first.", true);
      return;
    }
    let args;
    try {
      args = JSON.parse(elements.toolArguments.value || "{}");
    } catch {
      setMessage("Arguments must be valid JSON.", true);
      return;
    }
    try {
      const data = await api("/api/tools/call", {
        method: "POST",
        body: JSON.stringify({
          connection,
          tool: elements.toolName.value.trim(),
          arguments: args,
        }),
      });
      elements.callResult.textContent = JSON.stringify(data.result, null, 2);
    } catch (error) {
      elements.callResult.textContent = String(error instanceof Error ? error.message : error);
      setMessage(error instanceof Error ? error.message : String(error), true);
    }
  });

  async function run() {
    try {
      const data = await api("/api/profiles");
      state.profiles = data.profiles ?? [];
      renderPresets();
      const local = state.profiles.find((profile) => profile.kind === "url");
      if (local) document.getElementById("server-url").value = local.url;
      await refreshConnections();
      renderTools([]);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error), true);
    }
  }

  run();
}

function initTelegram() {
  const status = document.getElementById("telegram-status");
  const signIn = document.getElementById("telegram-signin");
  const signOut = document.getElementById("telegram-signout");
  const setStatus = (text, isError = false) => {
    if (!status) return;
    status.textContent = text;
    status.classList.toggle("error", isError);
  };
  if (signIn) {
    signIn.addEventListener("click", async () => {
      signIn.disabled = true;
      setStatus("Connecting…");
      await connectTarget(
        { profile: "telegram" },
        {
          status,
          onConnected: () => {
            window.location.reload();
          },
        },
      );
      signIn.disabled = false;
    });
  }
  if (signOut) {
    signOut.addEventListener("click", async () => {
      signOut.disabled = true;
      setStatus("Signing out…");
      try {
        await api("/api/disconnect", {
          method: "POST",
          body: JSON.stringify({ connection: "telegram", clearTokens: true }),
        });
        window.location.reload();
      } catch (error) {
        setStatus(error instanceof Error ? error.message : String(error), true);
        signOut.disabled = false;
      }
    });
  }
}

function initStackOverflow() {
  const status = document.getElementById("stackoverflow-status");
  const signIn = document.getElementById("stackoverflow-signin");
  const signOut = document.getElementById("stackoverflow-signout");
  const setStatus = (text, isError = false) => {
    if (!status) return;
    status.textContent = text;
    status.classList.toggle("error", isError);
  };
  if (signIn) {
    signIn.addEventListener("click", async () => {
      signIn.disabled = true;
      setStatus("Connecting…");
      await connectTarget(
        { profile: "stackoverflow" },
        {
          status,
          onConnected: () => {
            window.location.reload();
          },
        },
      );
      signIn.disabled = false;
    });
  }
  if (signOut) {
    signOut.addEventListener("click", async () => {
      signOut.disabled = true;
      setStatus("Signing out…");
      try {
        await api("/api/disconnect", {
          method: "POST",
          body: JSON.stringify({ connection: "stackoverflow", clearTokens: true }),
        });
        window.location.reload();
      } catch (error) {
        setStatus(error instanceof Error ? error.message : String(error), true);
        signOut.disabled = false;
      }
    });
  }
}

if (
  document.getElementById("gmail-section") ||
  document.getElementById("mastodon-section") ||
  document.getElementById("github-section") ||
  document.getElementById("telegram-section") ||
  document.getElementById("stackoverflow-section")
) {
  initGmail();
  initMastodon();
  initGithub();
  initTelegram();
  initStackOverflow();
} else {
  initIntegrationsPage();
}
