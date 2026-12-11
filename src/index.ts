import { GhConnectorAccountBridge } from "./connector-account.js";
import {
  checkHostGhAuth,
  cloneIntoExistingWorkspaceOrSandbox,
  cloneRepoToHostDir,
  defaultWorkspaceRoot,
  ensureHostGitSetup,
  isOpenShellSandboxHost,
  listGhRepos,
  logoutGhEverywhere,
  spawnGhWebLogin,
  syncGhAuthToAllRunningSandboxes,
  syncGhAuthToSandbox,
} from "./gh.js";
import type {
  AgentLike,
  CommandRuntimeLike,
  ConnectionFetchRegistration,
  ConnectorAccountsServiceLike,
  HostContext,
  ToolEnvironmentsLike,
  WorkspaceRegistryLike,
} from "./host-types.js";
import type { GhAuthStatus, GhLoginFlow, GitHubSimpleState } from "./types.js";

export const name = "dsh-github-workspaces";
export const inject: string[] = [];

const API_PREFIX = "/api/dsh-github-workspaces";
const CLIENT_MARKER_HEADER = "x-dsh-github-workspaces";
const MAX_BODY_BYTES = 256 * 1024;

function safeService<T>(ctx: HostContext, key: string): T | undefined {
  try {
    if (typeof ctx.get === "function") {
      const value = ctx.get<T>(key);
      if (value !== undefined) return value;
    }
    return (ctx as unknown as Record<string, unknown>)[key] as T | undefined;
  } catch {
    return undefined;
  }
}

function jsonResponse(status: number, payload: unknown): Response {
  const body = JSON.stringify(payload);
  return new Response(body, {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "content-length": String(Buffer.byteLength(body)),
    },
  });
}

function validateMutationRequest(req: Request): Response | null {
  if (req.headers.get(CLIENT_MARKER_HEADER) !== "1") {
    return jsonResponse(403, { ok: false, error: "Forbidden request." });
  }
  const origin = req.headers.get("origin");
  if (origin) {
    try {
      const originHost = new URL(origin).host;
      const reqHost = req.headers.get("host") || new URL(req.url).host;
      if (originHost !== reqHost) {
        return jsonResponse(403, { ok: false, error: "Cross-origin request denied." });
      }
    } catch {
      return jsonResponse(403, { ok: false, error: "Invalid Origin header." });
    }
  }
  const contentType = String(req.headers.get("content-type") || "").split(";", 1)[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    return jsonResponse(415, { ok: false, error: "Content-Type must be application/json." });
  }
  return null;
}

async function readJsonBody<T = Record<string, any>>(req: Request): Promise<T> {
  const text = await req.text();
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) {
    throw Object.assign(new Error("Request body too large."), { statusCode: 413 });
  }
  if (!text.trim()) return {} as T;
  return JSON.parse(text) as T;
}

export async function apply(ctx: HostContext): Promise<() => void> {
  const lifetime = new AbortController();
  const workspaceRoot = defaultWorkspaceRoot();

  let syncedSandboxes: string[] = [];
  let cachedAuth: GhAuthStatus = {
    ...(await checkHostGhAuth()),
    syncedSandboxes,
  };
  let loginFlow: GhLoginFlow = { status: "idle" };
  let activeLoginHandle: { cancel: () => void } | null = null;

  let connectorBridge: GhConnectorAccountBridge | null = null;
  let connectorDisposer: (() => void) | undefined;
  let commandDisposer: (() => void) | undefined;
  let routeDisposers: (() => void)[] = [];

  const notifyConnector = () => connectorBridge?.notify();

  const refreshAuth = async (syncSandboxes = false): Promise<GhAuthStatus> => {
    const status = await checkHostGhAuth();
    if (status.authenticated && syncSandboxes) {
      await ensureHostGitSetup();
      syncedSandboxes = await syncGhAuthToAllRunningSandboxes();
    } else if (!status.authenticated) {
      syncedSandboxes = [];
    }
    cachedAuth = { ...status, syncedSandboxes };
    return cachedAuth;
  };

  // On boot, if host `gh` is already signed in, share login to running OpenShell sandboxes
  if (cachedAuth.authenticated) {
    void refreshAuth(true).then(() => notifyConnector()).catch(() => {});
  }

  // Whenever an OpenShell sandboxed agent session starts, auto-share `gh` auth into its sandbox
  const syncAgentSessionSandbox = (agent: AgentLike) => {
    if (!cachedAuth.authenticated) return;
    setTimeout(() => {
      if (lifetime.signal.aborted) return;
      const toolEnvs = safeService<ToolEnvironmentsLike>(ctx, "toolEnvironments");
      const host = toolEnvs?.selectionOf?.(agent.session)?.host;
      if (host && isOpenShellSandboxHost(host)) {
        void syncGhAuthToSandbox(host).then((ok) => {
          if (ok && !syncedSandboxes.includes(host)) {
            syncedSandboxes = [...syncedSandboxes, host];
            cachedAuth = { ...cachedAuth, syncedSandboxes };
            notifyConnector();
          }
        });
      }
    }, 1500);
  };

  const offAgentCreated = ctx.on?.("agent/created", (payload: { agent?: AgentLike }) => {
    if (payload?.agent) syncAgentSessionSandbox(payload.agent);
  });

  const cancelLogin = async () => {
    if (activeLoginHandle) {
      activeLoginHandle.cancel();
      activeLoginHandle = null;
    }
    if (loginFlow.status === "pending") {
      loginFlow = { status: "cancelled" };
      notifyConnector();
    }
  };

  const startLogin = async (): Promise<GhLoginFlow> => {
    if (activeLoginHandle) {
      activeLoginHandle.cancel();
      activeLoginHandle = null;
    }

    loginFlow = {
      status: "pending",
      verificationUri: "https://github.com/login/device",
    };
    notifyConnector();

    return new Promise<GhLoginFlow>((resolveStart) => {
      let resolvedInitial = false;
      const settleStart = () => {
        if (!resolvedInitial) {
          resolvedInitial = true;
          resolveStart({ ...loginFlow });
        }
      };

      const startTimer = setTimeout(settleStart, 2500);

      activeLoginHandle = spawnGhWebLogin({
        onCode: (code, url) => {
          clearTimeout(startTimer);
          loginFlow = {
            status: "pending",
            userCode: code,
            verificationUri: url,
          };
          notifyConnector();
          settleStart();
        },
        onAuthorized: () => {
          clearTimeout(startTimer);
          activeLoginHandle = null;
          void refreshAuth(true)
            .then(() => {
              loginFlow = { status: "authorized" };
            })
            .finally(() => {
              notifyConnector();
              settleStart();
            });
        },
        onError: (message) => {
          clearTimeout(startTimer);
          activeLoginHandle = null;
          loginFlow = { status: "error", error: message };
          notifyConnector();
          settleStart();
        },
      });
    });
  };

  const buildState = async (checkNow = false): Promise<GitHubSimpleState> => {
    if (checkNow) await refreshAuth(false);
    return {
      auth: { ...cachedAuth },
      loginFlow: { ...loginFlow },
      workspaceRoot,
    };
  };

  // Native Plugins-page account integration
  connectorBridge = new GhConnectorAccountBridge({
    getSnapshot: () => ({ auth: { ...cachedAuth }, loginFlow: { ...loginFlow } }),
    refresh: async () => {
      await refreshAuth(false);
    },
    startLogin,
    cancelLogin,
    syncSandboxes: async () => {
      const list = await syncGhAuthToAllRunningSandboxes();
      syncedSandboxes = list;
      cachedAuth = { ...cachedAuth, syncedSandboxes };
      return list;
    },
    logout: async () => {
      await cancelLogin();
      await logoutGhEverywhere();
      await refreshAuth(false);
      loginFlow = { status: "idle" };
    },
  });

  const attachConnector = (scope: HostContext) => {
    const svc = safeService<ConnectorAccountsServiceLike>(scope, "connectorAccounts");
    if (!svc?.register || connectorDisposer || !connectorBridge) return;
    try {
      connectorDisposer = connectorBridge.register(svc);
    } catch (err) {
      ctx.logger?.warn?.("[dsh-github-workspaces] connectorAccounts warning: %s", String(err));
    }
  };
  if (safeService<ConnectorAccountsServiceLike>(ctx, "connectorAccounts")?.register) {
    attachConnector(ctx);
  } else if (typeof ctx.inject === "function") {
    ctx.inject(["connectorAccounts"], (scope) => {
      attachConnector(scope);
      return () => {
        try { connectorDisposer?.(); } catch { /* ignore */ }
        connectorDisposer = undefined;
      };
    });
  }

  // Simple `/clone <owner/repo> [branch]` slash command inside any Workspace or OpenShell chat
  const attachCommand = (scope: HostContext) => {
    const cmdSvc = safeService<CommandRuntimeLike>(scope, "commands");
    if (!cmdSvc?.register || commandDisposer) return;
    try {
      commandDisposer = cmdSvc.register({
        name: "clone",
        description: "Clone a GitHub repository into the current Workspace (or active OpenShell sandbox)",
        input: { hint: "<owner/repo|url> [branch]" },
        handler: async ({ agent, rawInput, signal }) => {
          const parts = rawInput.trim().split(/\s+/).filter(Boolean);
          const repo = parts[0];
          const branch = parts[1];
          if (!repo) {
            return { kind: "error", text: "Usage: /clone <owner/repo|url> [branch]" };
          }
          const toolEnvs = safeService<ToolEnvironmentsLike>(ctx, "toolEnvironments");
          const envSel = toolEnvs?.selectionOf?.(agent.session);
          const sandboxName = isOpenShellSandboxHost(envSel?.host) ? envSel?.host : undefined;
          const cwd = agent.session.header?.cwd;

          const res = await cloneIntoExistingWorkspaceOrSandbox({
            repo,
            workspacePath: cwd,
            explicitSandboxName: sandboxName,
            branch,
            signal,
          });
          const where = res.sandboxPath
            ? `${res.sandboxName}:${res.sandboxPath}${cwd ? ` (and ${res.localPath})` : ""}`
            : res.localPath;
          return {
            kind: "success",
            text: `${res.reusedExisting ? "Already present" : "Cloned"} ${res.repo} → ${where}`,
          };
        },
      });
    } catch (err) {
      ctx.logger?.warn?.("[dsh-github-workspaces] /clone command warning: %s", String(err));
    }
  };
  if (safeService<CommandRuntimeLike>(ctx, "commands")?.register) {
    attachCommand(ctx);
  } else if (typeof ctx.inject === "function") {
    ctx.inject(["commands"], (scope) => {
      attachCommand(scope);
      return () => {
        try { commandDisposer?.(); } catch { /* ignore */ }
        commandDisposer = undefined;
      };
    });
  }

  const wrap = (fn: (req: Request) => Promise<unknown>, mutation = false) => {
    return async (req: Request): Promise<Response> => {
      if (mutation) {
        const denied = validateMutationRequest(req);
        if (denied) return denied;
      }
      try {
        const data = await fn(req);
        return jsonResponse(200, { ok: true, data });
      } catch (err: any) {
        const status = Number.isInteger(err?.statusCode) ? err.statusCode : 400;
        return jsonResponse(status, {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    };
  };

  const routes: ConnectionFetchRegistration[] = [
    {
      path: `${API_PREFIX}/state`,
      methods: ["GET"],
      fetch: wrap(async (req) => {
        const check = new URL(req.url).searchParams.get("refresh") === "1";
        return buildState(check);
      }, false),
    },
    {
      path: `${API_PREFIX}/repos`,
      methods: ["GET"],
      fetch: wrap(async () => {
        const auth = await refreshAuth(false);
        if (!auth.authenticated) return { repos: [] };
        const repos = await listGhRepos();
        return { repos };
      }, false),
    },
    {
      path: `${API_PREFIX}/auth/start`,
      methods: ["POST"],
      fetch: wrap(async () => {
        const flow = await startLogin();
        return { loginFlow: flow, state: await buildState(false) };
      }, true),
    },
    {
      path: `${API_PREFIX}/auth/cancel`,
      methods: ["POST"],
      fetch: wrap(async () => {
        await cancelLogin();
        return { state: await buildState(false) };
      }, true),
    },
    {
      path: `${API_PREFIX}/auth/logout`,
      methods: ["POST"],
      fetch: wrap(async () => {
        await cancelLogin();
        await logoutGhEverywhere();
        await refreshAuth(false);
        loginFlow = { status: "idle" };
        notifyConnector();
        return { state: await buildState(false) };
      }, true),
    },
    {
      path: `${API_PREFIX}/clone-workspace`,
      methods: ["POST"],
      fetch: wrap(async (req) => {
        const body = await readJsonBody<{ repo?: string; branch?: string }>(req);
        const cloned = await cloneRepoToHostDir({
          repo: String(body.repo ?? ""),
          parentDir: workspaceRoot,
          branch: body.branch,
          reuseIfExists: true,
          signal: lifetime.signal,
        });
        return {
          repo: cloned.fullName,
          localPath: cloned.localPath,
          reusedExisting: cloned.reusedExisting,
        };
      }, true),
    },
    {
      path: `${API_PREFIX}/clone-into`,
      methods: ["POST"],
      fetch: wrap(async (req) => {
        const body = await readJsonBody<{
          repo?: string;
          workspaceId?: string;
          workspacePath?: string;
          branch?: string;
        }>(req);

        let targetPath = body.workspacePath?.trim();
        if (!targetPath && body.workspaceId) {
          const ws = safeService<WorkspaceRegistryLike>(ctx, "workspaceRegistry")?.get?.(body.workspaceId);
          targetPath = ws?.path;
        }
        if (!targetPath) {
          throw new Error("Target Workspace path is required.");
        }

        return cloneIntoExistingWorkspaceOrSandbox({
          repo: String(body.repo ?? ""),
          workspacePath: targetPath,
          branch: body.branch,
          signal: lifetime.signal,
        });
      }, true),
    },
  ];

  const registerRoutes = (connCtx: HostContext) => {
    const fetchReg = safeService<HostContext["connection"]>(connCtx, "connection")?.fetch;
    if (!fetchReg?.register || routeDisposers.length > 0) return;
    routeDisposers = routes.map((r) =>
      fetchReg.register({
        path: r.path,
        methods: r.methods,
        requestBody: r.requestBody ?? "buffered",
        fetch: r.fetch,
      })
    );
  };

  if (safeService<HostContext["connection"]>(ctx, "connection")?.fetch?.register) {
    registerRoutes(ctx);
  } else if (typeof ctx.inject === "function") {
    ctx.inject(["connection"], (connScope) => {
      registerRoutes(connScope);
      return () => {
        for (const off of routeDisposers) {
          try { off(); } catch { /* ignore */ }
        }
        routeDisposers = [];
      };
    });
  }

  const cleanup = () => {
    lifetime.abort();
    if (activeLoginHandle) {
      activeLoginHandle.cancel();
      activeLoginHandle = null;
    }
    try { offAgentCreated?.(); } catch { /* ignore */ }
    try { connectorDisposer?.(); } catch { /* ignore */ }
    connectorDisposer = undefined;
    try { commandDisposer?.(); } catch { /* ignore */ }
    commandDisposer = undefined;
    for (const off of routeDisposers) {
      try { off(); } catch { /* ignore */ }
    }
    routeDisposers = [];
  };

  if (typeof ctx.effect === "function") {
    ctx.effect(() => cleanup, "dsh-github-workspaces: host");
  }

  return cleanup;
}
