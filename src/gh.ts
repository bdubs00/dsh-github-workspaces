import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import type { CloneResult, GhRepoItem } from "./types.js";

const execFileAsync = promisify(execFile);
const REPO_SEGMENT_RE = /^[A-Za-z0-9_.-]+$/;
const FOLDER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const OPENSHELL_BIN = process.env.DSH_OPENSHELL_BIN?.trim() || "openshell";

export function defaultWorkspaceRoot(): string {
  const envDir = process.env.DSH_GITHUB_CLONE_DIR?.trim();
  if (envDir) {
    return envDir.startsWith("~/") ? join(homedir(), envDir.slice(2)) : resolve(envDir);
  }
  const wsDir = join(homedir(), "workspace");
  if (existsSync(wsDir)) return wsDir;
  return join(homedir(), "repos");
}

export interface ParsedGitHubRepoRef {
  owner: string;
  repo: string;
  fullName: string;
  branch?: string;
  cloneUrl: string;
  htmlUrl: string;
}

export function parseGitHubRepoInput(raw: string): ParsedGitHubRepoRef {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Enter a GitHub repository (e.g. owner/repo or https://github.com/owner/repo).");
  }

  let owner = "";
  let repo = "";
  let branch: string | undefined;

  const sshMatch = /^git@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(trimmed);
  if (sshMatch) {
    owner = sshMatch[1];
    repo = sshMatch[2];
  } else if (/^https?:\/\//i.test(trimmed)) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error("Invalid repository URL.");
    }
    const host = parsed.hostname.toLowerCase();
    if (host !== "github.com" && host !== "www.github.com") {
      throw new Error(`Only github.com URLs are supported (got "${parsed.hostname}").`);
    }
    const parts = parsed.pathname.split("/").filter(Boolean);
    if (parts.length < 2) {
      throw new Error("GitHub URL must include owner and repository name.");
    }
    owner = parts[0];
    repo = parts[1].replace(/\.git$/i, "");
    if (parts[2] === "tree" && parts.length >= 4) {
      branch = decodeURIComponent(parts.slice(3).join("/"));
    }
  } else {
    const stripped = trimmed.replace(/^(?:www\.)?github\.com\//i, "").replace(/\/+$/, "");
    const parts = stripped.split("/").filter(Boolean);
    if (parts.length < 2) {
      throw new Error('Expected "owner/repo" or https://github.com/owner/repo.');
    }
    owner = parts[0];
    repo = parts[1].replace(/\.git$/i, "");
    if (parts[2] === "tree" && parts.length >= 4) {
      branch = parts.slice(3).join("/");
    }
  }

  if (
    !REPO_SEGMENT_RE.test(owner) ||
    !REPO_SEGMENT_RE.test(repo) ||
    owner === "." ||
    owner === ".." ||
    repo === "." ||
    repo === ".."
  ) {
    throw new Error(`Invalid GitHub repository "${owner}/${repo}".`);
  }

  if (branch && (branch.includes("\0") || branch.startsWith("-") || branch.includes(".."))) {
    throw new Error(`Invalid branch name "${branch}".`);
  }

  const fullName = `${owner}/${repo}`;
  return {
    owner,
    repo,
    fullName,
    ...(branch ? { branch } : {}),
    cloneUrl: `https://github.com/${fullName}.git`,
    htmlUrl: `https://github.com/${fullName}`,
  };
}

export function sanitizeFolderName(raw: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^\.+/, "");
  if (!cleaned || cleaned === "." || cleaned === ".." || !FOLDER_NAME_RE.test(cleaned)) {
    throw new Error(`Invalid folder name "${raw}".`);
  }
  return cleaned;
}

export function resolveSafeChildPath(parentDir: string, folderName: string): string {
  const root = resolve(parentDir);
  const safe = sanitizeFolderName(folderName);
  const target = resolve(root, safe);
  if (target === root || !target.startsWith(`${root}${sep}`)) {
    throw new Error("Target path escapes parent directory.");
  }
  return target;
}

export async function checkHostGhAuth(): Promise<{
  available: boolean;
  authenticated: boolean;
  login?: string;
}> {
  try {
    const { stdout, stderr } = await execFileAsync("gh", ["auth", "status", "--hostname", "github.com"], {
      timeout: 6000,
      maxBuffer: 256 * 1024,
      env: { ...process.env, GH_PROMPT_DISABLED: "1" },
    });
    const combined = `${stdout}\n${stderr}`;
    const loginMatch =
      /Logged in to github\.com account\s+([^\s(]+)/i.exec(combined) ??
      /Logged in to github\.com as\s+([^\s(]+)/i.exec(combined);
    return {
      available: true,
      authenticated: true,
      login: loginMatch?.[1],
    };
  } catch (err: any) {
    if (err?.code === "ENOENT") {
      return { available: false, authenticated: false };
    }
    return { available: true, authenticated: false };
  }
}

export async function readHostGhToken(): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync("gh", ["auth", "token", "--hostname", "github.com"], {
      timeout: 5000,
      maxBuffer: 64 * 1024,
      env: { ...process.env, GH_PROMPT_DISABLED: "1" },
    });
    const tok = stdout.trim();
    return tok || undefined;
  } catch {
    return undefined;
  }
}

export async function ensureHostGitSetup(): Promise<void> {
  await execFileAsync("gh", ["auth", "setup-git", "--hostname", "github.com"], {
    timeout: 8000,
    env: { ...process.env, GH_PROMPT_DISABLED: "1" },
  }).catch(() => {});
}

export function spawnGhWebLogin(callbacks: {
  onCode: (code: string, url: string) => void;
  onAuthorized: () => void;
  onError: (message: string) => void;
}): { cancel: () => void } {
  let settled = false;
  let cancelled = false;
  let child: ChildProcess | null = null;

  try {
    child = spawn(
      "gh",
      [
        "auth",
        "login",
        "--hostname",
        "github.com",
        "--git-protocol",
        "https",
        "--web",
        "-s",
        "repo,read:org",
      ],
      {
        stdio: ["pipe", "pipe", "pipe"],
        env: {
          ...process.env,
          GH_PROMPT_DISABLED: "1",
          BROWSER: "/bin/true",
          NO_COLOR: "1",
        },
      }
    );
  } catch (err: any) {
    callbacks.onError(err instanceof Error ? err.message : String(err));
    return { cancel: () => {} };
  }

  child.stdin?.on("error", () => {});
  try {
    child.stdin?.write("\n");
    child.stdin?.end();
  } catch {
    /* ignore */
  }

  let buffer = "";
  let codeEmitted = false;

  const inspectOutput = (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    if (!codeEmitted) {
      const codeMatch = /one-time code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})/i.exec(buffer);
      if (codeMatch) {
        codeEmitted = true;
        const urlMatch = /(https:\/\/github\.com\/login\/device[^\s]*)/i.exec(buffer);
        callbacks.onCode(codeMatch[1].toUpperCase(), urlMatch?.[1] || "https://github.com/login/device");
      }
    }
  };

  child.stdout?.on("data", inspectOutput);
  child.stderr?.on("data", inspectOutput);

  child.once("error", (err: NodeJS.ErrnoException) => {
    if (settled || cancelled) return;
    settled = true;
    callbacks.onError(err.code === "ENOENT" ? "GitHub CLI (`gh`) is not installed on the server." : err.message);
  });

  child.once("exit", (code) => {
    if (settled || cancelled) return;
    settled = true;
    if (code === 0) {
      callbacks.onAuthorized();
    } else {
      const lastLine =
        buffer
          .split("\n")
          .map((l) => l.trim())
          .filter((l) => l && !l.startsWith("! Failed to copy") && !l.startsWith("No clipboard"))
          .pop() || `gh auth login exited with code ${code}`;
      callbacks.onError(lastLine);
    }
  });

  return {
    cancel: () => {
      if (settled || cancelled) return;
      cancelled = true;
      settled = true;
      try {
        child?.kill("SIGTERM");
      } catch {
        /* ignore */
      }
    },
  };
}

export async function listGhRepos(): Promise<GhRepoItem[]> {
  const { stdout } = await execFileAsync(
    "gh",
    [
      "api",
      "/user/repos?affiliation=owner,collaborator,organization_member&sort=pushed&direction=desc&per_page=100",
    ],
    {
      timeout: 15_000,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, GH_PROMPT_DISABLED: "1" },
    }
  );
  const raw = JSON.parse(stdout || "[]");
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((r) => typeof r?.full_name === "string")
    .map((r) => {
      const fullName = String(r.full_name);
      const [owner = "", name = ""] = fullName.split("/");
      return {
        fullName,
        owner: String(r.owner?.login || owner),
        name: String(r.name || name),
        description: typeof r.description === "string" ? r.description : "",
        private: Boolean(r.private),
        defaultBranch: typeof r.default_branch === "string" && r.default_branch ? r.default_branch : "main",
        updatedAt: typeof r.pushed_at === "string" ? r.pushed_at : String(r.updated_at || ""),
      };
    });
}

// --- OpenShell Sandbox `gh` Login Sharing & Sandbox Cloning ---

export function sandboxNameForAgentId(agentId: string): string {
  const direct = `ag-${agentId}`;
  if (direct.length <= 19) return direct;
  const hash = createHash("sha256").update(agentId).digest("hex").slice(0, 4);
  const prefix = agentId.slice(0, 11).replace(/-+$/g, "") || "agent";
  return `ag-${prefix}-${hash}`;
}

export function workspaceSandboxNameForPath(workspacePath: string): string {
  let canonical = resolve(workspacePath.trim());
  try {
    canonical = realpathSync(canonical);
  } catch {
    /* path may not exist yet */
  }
  const hash4 = createHash("sha256").update(canonical).digest("hex").slice(0, 4);
  const base = basename(canonical)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 11)
    .replace(/-+$/g, "");
  return `os-${base || "ws"}-${hash4}`;
}

export function isOpenShellSandboxHost(host: string | undefined | null): boolean {
  return typeof host === "string" && (host.startsWith("os-") || host.startsWith("ag-"));
}

export async function listOpenShellSandboxes(): Promise<Map<string, string>> {
  try {
    const { stdout } = await execFileAsync(OPENSHELL_BIN, ["sandbox", "list", "--output", "json"], {
      timeout: 10_000,
      maxBuffer: 2 * 1024 * 1024,
      env: { ...process.env, OPENSHELL_COLOR: "never" },
    });
    const parsed = JSON.parse(stdout || "{}");
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.sandboxes) ? parsed.sandboxes : [];
    const out = new Map<string, string>();
    for (const item of list) {
      if (item && typeof item.name === "string") {
        out.set(item.name, String(item.phase ?? item.status ?? "").toLowerCase());
      }
    }
    return out;
  } catch {
    return new Map();
  }
}

export async function syncGhAuthToSandbox(sandboxName: string, token?: string): Promise<boolean> {
  const resolvedToken = token ?? (await readHostGhToken());
  if (!resolvedToken) return false;

  const script = [
    "mkdir -p /workspace/.config/git",
    "touch /workspace/.config/git/ignore",
    'grep -qxF "/.config/" /workspace/.config/git/ignore || printf "/.config/\\n/.gitconfig\\n" >> /workspace/.config/git/ignore',
    "gh auth login --hostname github.com --git-protocol https --with-token",
    "gh auth setup-git --hostname github.com",
  ].join(" && ");

  return new Promise<boolean>((resolveOk) => {
    let child: ChildProcess;
    try {
      child = spawn(
        OPENSHELL_BIN,
        ["sandbox", "exec", "--no-tty", "--no-login-shell", "-n", sandboxName, "--", "sh", "-c", script],
        {
          stdio: ["pipe", "ignore", "ignore"],
          env: { ...process.env, OPENSHELL_COLOR: "never" },
        }
      );
    } catch {
      resolveOk(false);
      return;
    }

    const timer = setTimeout(() => {
      try {
        child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
      resolveOk(false);
    }, 20_000);

    child.once("error", () => {
      clearTimeout(timer);
      resolveOk(false);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      resolveOk(code === 0);
    });

    child.stdin?.on("error", () => {});
    try {
      child.stdin?.write(`${resolvedToken}\n`);
      child.stdin?.end();
    } catch {
      clearTimeout(timer);
      resolveOk(false);
    }
  });
}

export async function syncGhAuthToAllRunningSandboxes(): Promise<string[]> {
  const token = await readHostGhToken();
  if (!token) return [];
  const sandboxes = await listOpenShellSandboxes();
  const synced: string[] = [];
  for (const [name, phase] of sandboxes) {
    if (phase === "ready" || phase === "running") {
      const ok = await syncGhAuthToSandbox(name, token);
      if (ok) synced.push(name);
    }
  }
  return synced;
}

export async function logoutGhEverywhere(): Promise<void> {
  await execFileAsync("gh", ["auth", "logout", "--hostname", "github.com"], {
    timeout: 8000,
    env: { ...process.env, GH_PROMPT_DISABLED: "1" },
  }).catch(() => {});

  const sandboxes = await listOpenShellSandboxes();
  for (const [name, phase] of sandboxes) {
    if (phase === "ready" || phase === "running") {
      await execFileAsync(
        OPENSHELL_BIN,
        [
          "sandbox",
          "exec",
          "--no-tty",
          "--no-login-shell",
          "-n",
          name,
          "--",
          "gh",
          "auth",
          "logout",
          "--hostname",
          "github.com",
        ],
        {
          timeout: 10_000,
          env: { ...process.env, OPENSHELL_COLOR: "never", GH_PROMPT_DISABLED: "1" },
        }
      ).catch(() => {});
    }
  }
}

export async function resolveSandboxForWorkspacePath(workspacePath: string): Promise<string | undefined> {
  let resolved = resolve(workspacePath);
  try {
    resolved = realpathSync(resolved);
  } catch {
    /* keep resolved */
  }
  const dshHome = process.env.DSH_HOME?.trim() || join(homedir(), ".dsh");
  const agentsWsRoot = resolve(dshHome, "agents", "workspaces");

  if (resolved.startsWith(`${agentsWsRoot}${sep}`)) {
    const rel = resolved.slice(agentsWsRoot.length + 1);
    const agentId = rel.split(sep)[0]?.trim();
    if (agentId) return sandboxNameForAgentId(agentId);
  }

  // Check workspaces.json from dsh-openshell-agents v0.5+
  try {
    const rawWs = await readFile(join(dshHome, "agents", "workspaces.json"), "utf8");
    const parsedWs = JSON.parse(rawWs);
    const wsList = Array.isArray(parsedWs) ? parsedWs : parsedWs?.workspaces;
    if (Array.isArray(wsList)) {
      const hit = wsList.find(
        (w) =>
          typeof w?.workspacePath === "string" &&
          typeof w?.sandboxName === "string" &&
          resolve(w.workspacePath) === resolved
      );
      if (hit) return hit.sandboxName;
    }
  } catch {
    /* ignore */
  }

  // Also check legacy agents.json in case custom workspacePath was recorded
  try {
    const raw = await readFile(join(dshHome, "agents", "agents.json"), "utf8");
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : parsed?.agents;
    if (Array.isArray(list)) {
      const hit = list.find(
        (a) =>
          (typeof a?.workspacePath === "string" && resolve(a.workspacePath) === resolved) ||
          (typeof a?.hostSyncPath === "string" && a.hostSyncPath.trim() && resolve(a.hostSyncPath) === resolved)
      );
      if (hit && typeof hit.id === "string") {
        return sandboxNameForAgentId(hit.id);
      }
    }
  } catch {
    /* ignore */
  }

  // Fallback: check if deterministic os-<slug>-<hash4> sandbox already exists in OpenShell
  const deterministic = workspaceSandboxNameForPath(resolved);
  const running = await listOpenShellSandboxes();
  if (running.has(deterministic)) {
    return deterministic;
  }
  return undefined;
}

async function isGitDirectory(dir: string): Promise<boolean> {
  try {
    const st = await stat(join(dir, ".git"));
    return st.isDirectory() || st.isFile();
  } catch {
    return false;
  }
}

export async function cloneRepoToHostDir(opts: {
  repo: string;
  parentDir: string;
  folderName?: string;
  branch?: string;
  reuseIfExists?: boolean;
  signal?: AbortSignal;
}): Promise<{ fullName: string; localPath: string; reusedExisting: boolean }> {
  const parsed = parseGitHubRepoInput(opts.repo);
  const desiredBranch = opts.branch?.trim() || parsed.branch;
  const parent = resolve(opts.parentDir);
  await mkdir(parent, { recursive: true });

  const targetDir = resolveSafeChildPath(parent, opts.folderName?.trim() || parsed.repo);

  let exists = false;
  let nonEmpty = false;
  try {
    const st = await stat(targetDir);
    if (!st.isDirectory()) {
      throw new Error(`"${targetDir}" already exists and is not a directory.`);
    }
    exists = true;
    nonEmpty = (await readdir(targetDir)).length > 0;
  } catch (err: any) {
    if (err?.code !== "ENOENT") throw err;
  }

  if (exists && nonEmpty) {
    if (opts.reuseIfExists !== false && (await isGitDirectory(targetDir))) {
      return { fullName: parsed.fullName, localPath: targetDir, reusedExisting: true };
    }
    throw new Error(`Folder "${targetDir}" already exists and is not empty.`);
  }

  const ghStatus = await checkHostGhAuth();
  if (ghStatus.authenticated) {
    await ensureHostGitSetup();
    const ghArgs = ["repo", "clone", parsed.fullName, targetDir];
    if (desiredBranch) {
      ghArgs.push("--", "-b", desiredBranch);
    }
    await execFileAsync("gh", ghArgs, {
      cwd: parent,
      timeout: 300_000,
      maxBuffer: 8 * 1024 * 1024,
      signal: opts.signal,
      env: { ...process.env, GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0" },
    });
  } else {
    const gitArgs = ["clone"];
    if (desiredBranch) {
      gitArgs.push("--branch", desiredBranch);
    }
    gitArgs.push("--", parsed.cloneUrl, targetDir);
    await execFileAsync("git", gitArgs, {
      cwd: parent,
      timeout: 300_000,
      maxBuffer: 8 * 1024 * 1024,
      signal: opts.signal,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
  }

  return { fullName: parsed.fullName, localPath: targetDir, reusedExisting: false };
}

export async function cloneRepoIntoSandboxIfPresent(opts: {
  sandboxName: string;
  repo: string;
  localClonePath?: string;
  branch?: string;
}): Promise<string | undefined> {
  const parsed = parseGitHubRepoInput(opts.repo);
  const desiredBranch = opts.branch?.trim() || parsed.branch;
  const folder = sanitizeFolderName(parsed.repo);
  const sandboxTarget = `/workspace/${folder}`;

  const sandboxes = await listOpenShellSandboxes();
  const phase = sandboxes.get(opts.sandboxName);
  if (!phase) return undefined;

  if (phase === "sleeping" || phase === "suspended" || phase === "paused") {
    await execFileAsync(OPENSHELL_BIN, ["sandbox", "resume", opts.sandboxName], {
      timeout: 60_000,
      env: { ...process.env, OPENSHELL_COLOR: "never" },
    }).catch(() => {});
  } else if (phase === "stopped" || phase === "exited") {
    await execFileAsync(OPENSHELL_BIN, ["sandbox", "start", opts.sandboxName], {
      timeout: 60_000,
      env: { ...process.env, OPENSHELL_COLOR: "never" },
    }).catch(() => {});
  }

  await syncGhAuthToSandbox(opts.sandboxName);

  // Try direct git/gh clone inside sandbox first (preserves remote origin & git config inside sandbox)
  const cloneArgs = desiredBranch
    ? ["gh", "repo", "clone", parsed.fullName, sandboxTarget, "--", "-b", desiredBranch]
    : ["gh", "repo", "clone", parsed.fullName, sandboxTarget];

  try {
    await execFileAsync(
      OPENSHELL_BIN,
      ["sandbox", "exec", "--no-tty", "--no-login-shell", "-n", opts.sandboxName, "--", ...cloneArgs],
      {
        timeout: 180_000,
        env: { ...process.env, OPENSHELL_COLOR: "never" },
      }
    );
    return sandboxTarget;
  } catch {
    // Fallback (e.g. Offline air-gapped sandbox or unauthenticated public repo): upload the host clone directly!
    if (opts.localClonePath) {
      await execFileAsync(
        OPENSHELL_BIN,
        ["sandbox", "upload", opts.sandboxName, opts.localClonePath, sandboxTarget],
        {
          timeout: 180_000,
          env: { ...process.env, OPENSHELL_COLOR: "never" },
        }
      );
      return sandboxTarget;
    }
    return undefined;
  }
}

export async function cloneIntoExistingWorkspaceOrSandbox(opts: {
  repo: string;
  workspacePath?: string;
  explicitSandboxName?: string;
  branch?: string;
  signal?: AbortSignal;
}): Promise<CloneResult> {
  const parsed = parseGitHubRepoInput(opts.repo);
  const desiredBranch = opts.branch?.trim() || parsed.branch;

  let localPath = "";
  let reusedExisting = false;

  if (opts.workspacePath) {
    const hostClone = await cloneRepoToHostDir({
      repo: opts.repo,
      parentDir: opts.workspacePath,
      branch: desiredBranch,
      reuseIfExists: true,
      signal: opts.signal,
    });
    localPath = hostClone.localPath;
    reusedExisting = hostClone.reusedExisting;
  }

  const sandboxName =
    opts.explicitSandboxName ||
    (opts.workspacePath ? await resolveSandboxForWorkspacePath(opts.workspacePath) : undefined);

  let sandboxPath: string | undefined;
  if (sandboxName) {
    sandboxPath = await cloneRepoIntoSandboxIfPresent({
      sandboxName,
      repo: opts.repo,
      localClonePath: localPath || undefined,
      branch: desiredBranch,
    });
  }

  return {
    repo: parsed.fullName,
    localPath: localPath || sandboxPath || `/workspace/${parsed.repo}`,
    ...(sandboxName ? { sandboxName } : {}),
    ...(sandboxPath ? { sandboxPath } : {}),
    reusedExisting,
  };
}
