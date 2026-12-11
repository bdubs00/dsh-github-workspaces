import * as React from "react";
import * as ReactDOM from "react-dom";
import type {
  CloneResult,
  GhRepoItem,
  GitHubSimpleState,
} from "./types.js";

const h = React.createElement;

const NS = "dsh-github-workspaces";
const STYLE_ID = "dsh-gh-ws-simple-style";
const API_PREFIX = "/api/dsh-github-workspaces";
const MUTATION_HEADERS: Record<string, string> = {
  "content-type": "application/json",
  "x-dsh-github-workspaces": "1",
};

interface ClientContext {
  slots?: {
    register(meta: Record<string, unknown>, render: (...args: any[]) => React.ReactNode): (() => void) | void;
    inject?(slotName: string, callback: () => (() => void) | void): (() => void) | void;
  };
  locale?: {
    register?(ns: string, dict: Record<string, Record<string, string>>): (() => void) | void;
  };
  effect?(callback: () => void | (() => void), label?: string): (() => void) | void;
  inject?(deps: readonly string[], callback: (scope: any) => void | (() => void)): (() => void) | void;
}

interface DirectoryFlowOwnerProps {
  open: boolean;
  busy: boolean;
  onPicked: (path: string) => void;
  onCancel: () => void;
  onError: (message: string) => void;
  renderFactorySlot?: (
    name: string,
    props: Record<string, unknown>,
    opts?: { fallback?: React.ReactNode }
  ) => React.ReactNode;
}

interface ExistingWorkspaceTarget {
  workspaceId: string;
  path: string;
  displayTitle: string;
}

function resolveApiUrl(path: string): string {
  if (typeof path !== "string" || path.charAt(0) !== "/" || path.charAt(1) === "/") return path;
  if (typeof document === "undefined" || !document.baseURI) return path;
  try {
    const url = new URL(document.baseURI);
    if (!url.pathname.endsWith("/")) url.pathname += "/";
    return new URL(path.slice(1), url.href).href;
  } catch {
    return path;
  }
}

async function callApi<T = any>(subpath: string, init?: RequestInit): Promise<T> {
  const res = await fetch(resolveApiUrl(`${API_PREFIX}${subpath}`), {
    credentials: "same-origin",
    ...init,
  });
  const text = await res.text();
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`Unexpected response (HTTP ${res.status})`);
  }
  if (!res.ok || !parsed?.ok) {
    throw new Error(parsed?.error || `Request failed (HTTP ${res.status})`);
  }
  return parsed.data as T;
}

// Lightweight global trigger for the "Clone GitHub Repo…" workspace menu item
let activeCloneIntoTarget: ExistingWorkspaceTarget | null = null;
const overlayListeners = new Set<() => void>();

function openCloneIntoModal(target: ExistingWorkspaceTarget | null): void {
  activeCloneIntoTarget = target;
  for (const fn of overlayListeners) {
    try {
      fn();
    } catch {
      /* ignore */
    }
  }
}

const CSS = `
.dsh-ghs-pill-wrap{position:fixed;top:max(10px,calc(50dvh - 294px));left:50%;transform:translateX(-50%);z-index:1005;pointer-events:auto;display:inline-flex;gap:3px;padding:3px;border-radius:999px;background:var(--dsw-alias-bg-layer-2,#232326);border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.14));box-shadow:0 6px 20px rgba(0,0,0,0.35)}
.dsh-ghs-pill-btn{height:26px;padding:0 13px;border-radius:999px;border:none;background:transparent;color:var(--dsw-alias-label-secondary,#a0a0a5);font-size:12.5px;font-weight:500;font-family:inherit;cursor:pointer;display:inline-flex;align-items:center;gap:6px;transition:background .12s,color .12s}
.dsh-ghs-pill-btn:hover{color:var(--dsw-alias-label-primary,#ececec)}
.dsh-ghs-pill-active{background:var(--dsw-alias-bg-base,#161618);color:var(--dsw-alias-label-primary,#ececec);box-shadow:0 1px 3px rgba(0,0,0,0.28)}
.dsh-ghs-mask{pointer-events:auto;position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;padding:24px;background:var(--dsw-alias-bg-mask-1,rgba(0,0,0,0.55));backdrop-filter:var(--dsw-mask-blur,blur(4px))}
.dsh-ghs-dialog{box-sizing:border-box;width:min(560px,100%);height:min(460px,calc(100dvh - 84px));display:flex;flex-direction:column;border-radius:var(--dsw-radius-panel,14px);background:var(--dsw-alias-bg-layer-2,#222225);border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.1));box-shadow:var(--dsw-elevation-prominent,0 20px 50px rgba(0,0,0,0.48));color:var(--dsw-alias-label-primary,#ececec);overflow:hidden;font-family:inherit}
.dsh-ghs-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:16px 18px 12px;border-bottom:0.5px solid var(--dsw-alias-border-l3,rgba(255,255,255,0.08))}
.dsh-ghs-title{margin:0;font-size:15.5px;font-weight:500;display:flex;align-items:center;gap:8px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-ghs-acct{font-size:11.5px;color:var(--dsw-alias-label-secondary,#9b9b9b);background:rgba(255,255,255,0.05);padding:2px 8px;border-radius:999px;flex-shrink:0}
.dsh-ghs-search-box{padding:12px 18px 8px;display:flex;flex-direction:column;gap:8px}
.dsh-ghs-input{box-sizing:border-box;width:100%;height:34px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.14));background:var(--dsw-alias-bg-base,rgba(0,0,0,0.22));color:var(--dsw-alias-label-primary,#ececec);font-size:13px;font-family:inherit;padding:0 11px;outline:none}
.dsh-ghs-input:focus{border-color:var(--dsw-alias-brand-primary,#d97757)}
.dsh-ghs-authbar{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 11px;border-radius:8px;background:rgba(59,130,246,0.1);border:1px solid rgba(59,130,246,0.25);font-size:12px;color:var(--dsw-alias-label-primary,#ececec);flex-wrap:wrap}
.dsh-ghs-code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-weight:700;font-size:14px;letter-spacing:.08em}
.dsh-ghs-err{padding:7px 11px;border-radius:8px;background:rgba(239,68,68,0.12);border:1px solid rgba(239,68,68,0.28);color:#f87171;font-size:12px}
.dsh-ghs-list{flex:1 1 0;min-height:0;overflow-y:auto;padding:4px 10px 8px;display:flex;flex-direction:column;gap:2px}
.dsh-ghs-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:7px 10px;border-radius:7px;border:none;background:transparent;color:inherit;text-align:left;cursor:pointer;font-family:inherit}
.dsh-ghs-row:hover{background:var(--dsw-alias-bg-hover,rgba(255,255,255,0.06))}
.dsh-ghs-row-sel{background:rgba(217,119,87,0.16)}
.dsh-ghs-row-sel:hover{background:rgba(217,119,87,0.2)}
.dsh-ghs-row-main{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1}
.dsh-ghs-row-name{font-size:13px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-ghs-row-desc{font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8a8a8e);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-ghs-row-tags{display:flex;align-items:center;gap:6px;flex-shrink:0}
.dsh-ghs-tag{font-size:10.5px;padding:1px 6px;border-radius:5px;background:rgba(255,255,255,0.06);color:var(--dsw-alias-label-secondary,#9b9b9b)}
.dsh-ghs-tag-priv{background:rgba(245,158,11,0.14);color:#fbbf24}
.dsh-ghs-empty{flex:1;display:flex;align-items:center;justify-content:center;padding:20px;font-size:12.5px;color:var(--dsw-alias-label-tertiary,#8a8a8e);text-align:center}
.dsh-ghs-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 18px 14px;border-top:0.5px solid var(--dsw-alias-border-l3,rgba(255,255,255,0.08))}
.dsh-ghs-branch{width:130px;height:30px;font-size:12px}
.dsh-ghs-btns{display:flex;align-items:center;gap:8px}
.dsh-ghs-btn{height:30px;padding:0 12px;border-radius:7px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.14));background:transparent;color:var(--dsw-alias-label-primary,#ececec);font-size:12.5px;font-weight:500;font-family:inherit;cursor:pointer;display:inline-flex;align-items:center;gap:5px;text-decoration:none;white-space:nowrap}
.dsh-ghs-btn:hover:not(:disabled){background:var(--dsw-alias-bg-hover,rgba(255,255,255,0.08))}
.dsh-ghs-btn:disabled{opacity:.45;cursor:not-allowed}
.dsh-ghs-btn-primary{background:var(--dsw-alias-brand-primary,#d97757);border-color:transparent;color:#fff}
.dsh-ghs-btn-primary:hover:not(:disabled){filter:brightness(1.08);background:var(--dsw-alias-brand-primary,#d97757)}
.dsh-ghs-btn-xs{height:24px;padding:0 9px;font-size:11.5px;border-radius:6px}
`;

function installStyles(): () => void {
  if (typeof document === "undefined") return () => {};
  if (!document.getElementById(STYLE_ID)) {
    const el = document.createElement("style");
    el.id = STYLE_ID;
    el.textContent = CSS;
    (document.head ?? document.documentElement).appendChild(el);
  }
  return () => {
    try {
      document.getElementById(STYLE_ID)?.remove();
    } catch {
      /* ignore */
    }
  };
}

function GitHubGlyph({ size = 14 }: { size?: number }) {
  return h(
    "svg",
    { viewBox: "0 0 16 16", width: size, height: size, fill: "currentColor", "aria-hidden": "true" },
    h("path", {
      fillRule: "evenodd",
      d: "M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z",
    })
  );
}

function FolderGlyph({ size = 14 }: { size?: number }) {
  return h(
    "svg",
    {
      viewBox: "0 0 16 16",
      width: size,
      height: size,
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 1.4,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": "true",
    },
    h("path", { d: "M2 4.2A1.2 1.2 0 013.2 3h3.1l1.4 1.5h5.1A1.2 1.2 0 0114 5.7v6.6a1.2 1.2 0 01-1.2 1.2H3.2A1.2 1.2 0 012 12.3V4.2z" })
  );
}

function looksLikeDirectRepoRef(input: string): boolean {
  const s = input.trim();
  if (!s) return false;
  if (/^https?:\/\/github\.com\/[^/\s]+\/[^/\s]+/i.test(s)) return true;
  if (/^git@github\.com:[^/\s]+\/[^/\s]+/i.test(s)) return true;
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(s);
}

function ModeSwitchPill(props: {
  mode: "local" | "github";
  disabled?: boolean;
  onSelect: (mode: "local" | "github") => void;
}) {
  if (typeof document === "undefined") return null;
  return ReactDOM.createPortal(
    h(
      "div",
      {
        className: "dsh-ghs-pill-wrap",
        onMouseDown: (e: React.MouseEvent) => e.stopPropagation(),
        onClick: (e: React.MouseEvent) => e.stopPropagation(),
      },
      h(
        "button",
        {
          type: "button",
          disabled: props.disabled,
          className: `dsh-ghs-pill-btn ${props.mode === "local" ? "dsh-ghs-pill-active" : ""}`,
          onClick: () => props.onSelect("local"),
        },
        h(FolderGlyph, { size: 13 }),
        "Local Folder"
      ),
      h(
        "button",
        {
          type: "button",
          disabled: props.disabled,
          className: `dsh-ghs-pill-btn ${props.mode === "github" ? "dsh-ghs-pill-active" : ""}`,
          onClick: () => props.onSelect("github"),
        },
        h(GitHubGlyph, { size: 13 }),
        "GitHub Repo"
      )
    ),
    document.body
  );
}

function GitHubRepoDialog(props: {
  title: string;
  submitLabel: string;
  busyOuter?: boolean;
  onClose: () => void;
  onSubmitRepo: (repo: string, branch?: string) => Promise<void>;
}) {
  const [state, setState] = React.useState<GitHubSimpleState | null>(null);
  const [repos, setRepos] = React.useState<GhRepoItem[]>([]);
  const [loadingRepos, setLoadingRepos] = React.useState(false);

  const [query, setQuery] = React.useState("");
  const [selectedRepo, setSelectedRepo] = React.useState<string>("");
  const [branch, setBranch] = React.useState("");

  const [submitting, setSubmitting] = React.useState(false);
  const [authBusy, setAuthBusy] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const inputRef = React.useRef<HTMLInputElement | null>(null);

  const loadStateAndRepos = React.useCallback(async (checkRefresh = false) => {
    try {
      const st = await callApi<GitHubSimpleState>(checkRefresh ? "/state?refresh=1" : "/state");
      setState(st);
      if (st.auth.authenticated) {
        setLoadingRepos(true);
        const r = await callApi<{ repos: GhRepoItem[] }>("/repos");
        setRepos(r.repos || []);
      } else {
        setRepos([]);
      }
    } catch (err: any) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingRepos(false);
    }
  }, []);

  React.useEffect(() => {
    void loadStateAndRepos(true);
    window.setTimeout(() => inputRef.current?.focus(), 30);
  }, [loadStateAndRepos]);

  // Poll while `gh auth login --web` is awaiting device code approval
  const flowStatus = state?.loginFlow.status;
  React.useEffect(() => {
    if (flowStatus !== "pending") return;
    const t = window.setInterval(() => {
      void callApi<GitHubSimpleState>("/state?refresh=1")
        .then((st) => {
          setState(st);
          if (st.auth.authenticated) {
            void loadStateAndRepos(false);
          }
        })
        .catch(() => {});
    }, 2000);
    return () => window.clearInterval(t);
  }, [flowStatus, loadStateAndRepos]);

  // Escape key closes dialog
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting && !props.busyOuter) {
        e.preventDefault();
        e.stopPropagation();
        props.onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [submitting, props.busyOuter, props.onClose]);

  const filtered = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return repos;
    return repos.filter((r) => `${r.fullName} ${r.description}`.toLowerCase().includes(q));
  }, [repos, query]);

  const effectiveRepo =
    selectedRepo && (!query.trim() || selectedRepo.toLowerCase().includes(query.trim().toLowerCase()))
      ? selectedRepo
      : looksLikeDirectRepoRef(query)
        ? query.trim()
        : filtered.length === 1
          ? filtered[0].fullName
          : "";

  const triggerClone = async (repoToClone: string) => {
    if (!repoToClone.trim() || submitting || props.busyOuter) return;
    setSubmitting(true);
    setError(null);
    try {
      await props.onSubmitRepo(repoToClone.trim(), branch.trim() || undefined);
    } catch (err: any) {
      setError(err instanceof Error ? err.message : String(err));
      setSubmitting(false);
    }
  };

  const handleStartGhLogin = async () => {
    setAuthBusy(true);
    setError(null);
    try {
      const res = await callApi<{ loginFlow: GitHubSimpleState["loginFlow"]; state: GitHubSimpleState }>(
        "/auth/start",
        {
          method: "POST",
          headers: MUTATION_HEADERS,
          body: JSON.stringify({}),
        }
      );
      setState(res.state);
      if (res.loginFlow.verificationUri) {
        window.open(res.loginFlow.verificationUri, "_blank", "noopener,noreferrer");
      }
    } catch (err: any) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAuthBusy(false);
    }
  };

  const handleCancelGhLogin = async () => {
    setAuthBusy(true);
    try {
      const res = await callApi<{ state: GitHubSimpleState }>("/auth/cancel", {
        method: "POST",
        headers: MUTATION_HEADERS,
        body: JSON.stringify({}),
      });
      setState(res.state);
    } finally {
      setAuthBusy(false);
    }
  };

  const busy = submitting || Boolean(props.busyOuter);

  if (typeof document === "undefined") return null;

  return ReactDOM.createPortal(
    h(
      "div",
      {
        className: "dsh-ghs-mask",
        onMouseDown: (e: React.MouseEvent) => {
          if (e.target === e.currentTarget && !busy) props.onClose();
        },
      },
      h(
        "form",
        {
          className: "dsh-ghs-dialog",
          role: "dialog",
          "aria-modal": "true",
          onSubmit: (e: React.FormEvent) => {
            e.preventDefault();
            if (effectiveRepo) void triggerClone(effectiveRepo);
          },
        },
        h(
          "div",
          { className: "dsh-ghs-head" },
          h(
            "h3",
            { className: "dsh-ghs-title" },
            h(GitHubGlyph, { size: 16 }),
            props.title
          ),
          state?.auth.authenticated && state.auth.login
            ? h("span", { className: "dsh-ghs-acct" }, `@${state.auth.login}`)
            : null
        ),

        h(
          "div",
          { className: "dsh-ghs-search-box" },
          state && !state.auth.authenticated
            ? state.loginFlow.status === "pending"
              ? h(
                  "div",
                  { className: "dsh-ghs-authbar" },
                  h(
                    "span",
                    null,
                    "Code: ",
                    h("span", { className: "dsh-ghs-code" }, state.loginFlow.userCode || "…")
                  ),
                  h(
                    "div",
                    { className: "dsh-ghs-btns" },
                    state.loginFlow.userCode
                      ? h(
                          "button",
                          {
                            type: "button",
                            className: "dsh-ghs-btn dsh-ghs-btn-xs",
                            onClick: () => {
                              void navigator.clipboard?.writeText(state.loginFlow.userCode!);
                              setCopied(true);
                              window.setTimeout(() => setCopied(false), 1800);
                            },
                          },
                          copied ? "Copied ✓" : "Copy"
                        )
                      : null,
                    h(
                      "a",
                      {
                        className: "dsh-ghs-btn dsh-ghs-btn-xs dsh-ghs-btn-primary",
                        href: state.loginFlow.verificationUri || "https://github.com/login/device",
                        target: "_blank",
                        rel: "noopener noreferrer",
                      },
                      "Open GitHub ↗"
                    ),
                    h(
                      "button",
                      {
                        type: "button",
                        className: "dsh-ghs-btn dsh-ghs-btn-xs",
                        disabled: authBusy,
                        onClick: () => void handleCancelGhLogin(),
                      },
                      "Cancel"
                    )
                  )
                )
              : h(
                  "div",
                  { className: "dsh-ghs-authbar" },
                  h("span", null, "Sign in with `gh` to list private repos & share access with sandboxes"),
                  h(
                    "button",
                    {
                      type: "button",
                      className: "dsh-ghs-btn dsh-ghs-btn-xs dsh-ghs-btn-primary",
                      disabled: authBusy || !state.auth.available,
                      onClick: () => void handleStartGhLogin(),
                    },
                    authBusy ? "Starting…" : "Sign in with GitHub"
                  )
                )
            : null,

          error ? h("div", { className: "dsh-ghs-err" }, error) : null,

          h("input", {
            ref: inputRef,
            className: "dsh-ghs-input",
            value: query,
            disabled: busy,
            placeholder: state?.auth.authenticated
              ? "Filter your repositories or paste owner/repo or GitHub URL…"
              : "Paste owner/repo or https://github.com/owner/repo…",
            onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
              setQuery(e.target.value);
              setSelectedRepo("");
            },
          })
        ),

        state?.auth.authenticated
          ? loadingRepos
            ? h("div", { className: "dsh-ghs-empty" }, "Loading repositories…")
            : filtered.length === 0
              ? h(
                  "div",
                  { className: "dsh-ghs-empty" },
                  looksLikeDirectRepoRef(query)
                    ? `Press Enter or click "${props.submitLabel}" to clone ${query.trim()}`
                    : "No matching repositories."
                )
              : h(
                  "div",
                  { className: "dsh-ghs-list" },
                  filtered.map((r) => {
                    const isSelected = effectiveRepo === r.fullName;
                    return h(
                      "button",
                      {
                        key: r.fullName,
                        type: "button",
                        disabled: busy,
                        className: `dsh-ghs-row ${isSelected ? "dsh-ghs-row-sel" : ""}`,
                        onClick: () => {
                          setSelectedRepo(r.fullName);
                        },
                        onDoubleClick: () => {
                          setSelectedRepo(r.fullName);
                          void triggerClone(r.fullName);
                        },
                      },
                      h(
                        "div",
                        { className: "dsh-ghs-row-main" },
                        h("span", { className: "dsh-ghs-row-name" }, r.fullName),
                        r.description ? h("span", { className: "dsh-ghs-row-desc" }, r.description) : null
                      ),
                      h(
                        "div",
                        { className: "dsh-ghs-row-tags" },
                        r.private ? h("span", { className: "dsh-ghs-tag dsh-ghs-tag-priv" }, "Private") : null,
                        h("span", { className: "dsh-ghs-tag" }, r.defaultBranch)
                      )
                    );
                  })
                )
          : h(
              "div",
              { className: "dsh-ghs-empty" },
              looksLikeDirectRepoRef(query)
                ? `Ready to clone ${query.trim()}`
                : "Enter any public GitHub repo above, or sign in to browse all your repositories."
            ),

        h(
          "div",
          { className: "dsh-ghs-foot" },
          h("input", {
            className: "dsh-ghs-input dsh-ghs-branch",
            value: branch,
            disabled: busy,
            placeholder: "Branch (default)",
            onChange: (e: React.ChangeEvent<HTMLInputElement>) => setBranch(e.target.value),
          }),
          h(
            "div",
            { className: "dsh-ghs-btns" },
            h(
              "button",
              { type: "button", className: "dsh-ghs-btn", disabled: busy, onClick: props.onClose },
              "Cancel"
            ),
            h(
              "button",
              {
                type: "submit",
                className: "dsh-ghs-btn dsh-ghs-btn-primary",
                disabled: busy || !effectiveRepo,
              },
              busy ? "Cloning…" : props.submitLabel
            )
          )
        )
      )
    ),
    document.body
  );
}

function AddWorkspaceFlowSwitch(props: DirectoryFlowOwnerProps) {
  const { open, busy, onPicked, onCancel, onError, renderFactorySlot } = props;
  const [mode, setMode] = React.useState<"local" | "github">("local");

  React.useEffect(() => {
    if (!open) setMode("local");
  }, [open]);

  if (!open) return null;

  return h(
    React.Fragment,
    null,
    h(ModeSwitchPill, {
      mode,
      disabled: busy,
      onSelect: (next) => setMode(next),
    }),
    mode === "local"
      ? renderFactorySlot
        ? renderFactorySlot(
            "directory.browser",
            {
              open: true,
              busy,
              onPicked,
              onCancel,
              onError,
            },
            { fallback: null }
          )
        : null
      : h(GitHubRepoDialog, {
          title: "New Workspace from GitHub",
          submitLabel: "Clone & Open",
          busyOuter: busy,
          onClose: onCancel,
          onSubmitRepo: async (repo, branch) => {
            const res = await callApi<{ localPath: string }>("/clone-workspace", {
              method: "POST",
              headers: MUTATION_HEADERS,
              body: JSON.stringify({ repo, branch }),
            });
            onPicked(res.localPath);
          },
        })
  );
}

function CloneIntoWorkspaceOverlay(props: { notify?: (msg: string, ok?: boolean) => void }) {
  const [, bump] = React.useReducer((n: number) => n + 1, 0);

  React.useEffect(() => {
    const fn = () => bump();
    overlayListeners.add(fn);
    return () => {
      overlayListeners.delete(fn);
    };
  }, []);

  const target = activeCloneIntoTarget;
  if (!target) return null;

  return h(GitHubRepoDialog, {
    title: `Clone into "${target.displayTitle}"`,
    submitLabel: "Clone Here",
    onClose: () => openCloneIntoModal(null),
    onSubmitRepo: async (repo, branch) => {
      const res = await callApi<CloneResult>("/clone-into", {
        method: "POST",
        headers: MUTATION_HEADERS,
        body: JSON.stringify({
          repo,
          workspaceId: target.workspaceId,
          workspacePath: target.path,
          branch,
        }),
      });
      openCloneIntoModal(null);
      const dest = res.sandboxPath
        ? `${target.displayTitle} (${res.sandboxName}:${res.sandboxPath})`
        : target.displayTitle;
      props.notify?.(`${res.reusedExisting ? "Already in" : "Cloned"} ${res.repo} → ${dest}`, true);
    },
  });
}

export const name = "dsh-github-workspaces-client";
export const inject = ["slots", "locale"];

export function apply(ctx: ClientContext): void {
  const disposeStyle = installStyles();
  if (typeof ctx.effect === "function") {
    ctx.effect(() => disposeStyle, "dsh-github-workspaces: styles");
  }

  const registerLocale = () =>
    ctx.locale?.register?.(NS, {
      en: { title: "GitHub" },
      zh: { title: "GitHub" },
    });

  if (typeof ctx.effect === "function") {
    ctx.effect(() => registerLocale(), "dsh-github-workspaces: locale");
  } else {
    registerLocale();
  }

  let notifyFn: ((text: string, success?: boolean) => void) | undefined;

  // 1. Existing Workspace "..." / right-click menu: "Clone GitHub Repo…"
  if (typeof ctx.inject === "function") {
    try {
      ctx.inject(["contextMenus"], (scope: any) => {
        const menus = scope?.contextMenus;
        notifyFn = (text: string, ok = true) => menus?.notify?.(text, ok);
        if (!menus?.register) return;
        const unregister = menus.register({
          id: "dsh-github-workspaces:clone-into",
          target: "workspace",
          order: 35,
          resolve: (target: ExistingWorkspaceTarget) => [
            {
              id: "dsh-gh-clone-into",
              label: "Clone GitHub Repo…",
              separatorBefore: true,
              run: () => openCloneIntoModal(target),
            },
          ],
        });
        return () => {
          try {
            unregister?.();
          } catch {
            /* ignore */
          }
          notifyFn = undefined;
        };
      });
    } catch {
      /* optional */
    }
  }

  // 2. Overlay host for "Clone GitHub Repo…" modal
  const registerOverlay = () =>
    ctx.slots?.register(
      { name: "shell.overlay", id: "dsh-github-workspaces.clone-into", locale: NS },
      () => h(CloneIntoWorkspaceOverlay, { notify: (m, ok) => notifyFn?.(m, ok) })
    );

  if (typeof ctx.slots?.inject === "function") {
    ctx.slots.inject("shell.overlay", registerOverlay);
  } else {
    registerOverlay();
  }

  // 3. Add `[ Local Folder | GitHub Repo ]` switch to native "Add workspace…" flows
  const directoryFlowSlots = [
    "sidebar.workspaces.directoryFlow",
    "conversation.hero.workspace.directoryFlow",
    "workspace.picker.directoryFlow",
  ];
  for (const slotName of directoryFlowSlots) {
    const reg = () =>
      ctx.slots?.register(
        { name: slotName, priority: -10, locale: NS },
        (ownerProps: DirectoryFlowOwnerProps) => h(AddWorkspaceFlowSwitch, ownerProps)
      );
    if (typeof ctx.slots?.inject === "function") {
      ctx.slots.inject(slotName, reg);
    } else {
      reg();
    }
  }
}
