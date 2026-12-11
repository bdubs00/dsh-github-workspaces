import { randomUUID } from "node:crypto";
import type {
  ConnectorAccountDisplayLike,
  ConnectorAccountsServiceLike,
} from "./host-types.js";
import type { GhAuthStatus, GhLoginFlow } from "./types.js";

export type GhConnectorOpKind = "login" | "sync-sandboxes" | "logout";

export interface GhConnectorSnapshot {
  auth: GhAuthStatus;
  loginFlow: GhLoginFlow;
}

interface GhConnectorView {
  account: GhConnectorSnapshot;
  operation?: {
    id: string;
    kind: GhConnectorOpKind;
    phase: string;
    cancellable: boolean;
    authorizationUrl?: string;
  };
  result?: {
    id: string;
    kind: GhConnectorOpKind;
    outcome: "succeeded" | "cancelled" | "failed";
    failure?: { message: string };
  };
}

export class GhConnectorAccountBridge {
  private readonly listeners = new Set<() => void>();
  private operation: GhConnectorView["operation"];
  private result: GhConnectorView["result"];

  constructor(
    private readonly callbacks: {
      getSnapshot(): GhConnectorSnapshot;
      refresh(): Promise<void>;
      startLogin(): Promise<GhLoginFlow>;
      cancelLogin(): Promise<void>;
      syncSandboxes(): Promise<string[]>;
      logout(): Promise<void>;
    }
  ) {}

  notify(): void {
    const snap = this.callbacks.getSnapshot();
    if (this.operation?.kind === "login") {
      if (snap.auth.authenticated && snap.loginFlow.status === "authorized") {
        this.result = { id: this.operation.id, kind: "login", outcome: "succeeded" };
        this.operation = undefined;
      } else if (snap.loginFlow.status === "cancelled") {
        this.result = { id: this.operation.id, kind: "login", outcome: "cancelled" };
        this.operation = undefined;
      } else if (snap.loginFlow.status === "error") {
        this.result = {
          id: this.operation.id,
          kind: "login",
          outcome: "failed",
          failure: { message: snap.loginFlow.error || "GitHub sign-in failed." },
        };
        this.operation = undefined;
      } else if (snap.loginFlow.status === "pending" && snap.loginFlow.verificationUri) {
        this.operation = {
          ...this.operation,
          phase: "waiting-approval",
          authorizationUrl: snap.loginFlow.verificationUri,
        };
      }
    }

    for (const fn of this.listeners) {
      try {
        fn();
      } catch {
        /* ignore */
      }
    }
  }

  register(connectorAccounts: ConnectorAccountsServiceLike): () => void {
    return connectorAccounts.register({
      key: "dsh-github-workspaces",
      packageName: "dsh-github-workspaces",
      source: {
        snapshot: (): GhConnectorView => ({
          account: this.callbacks.getSnapshot(),
          ...(this.operation ? { operation: this.operation } : {}),
          ...(this.result ? { result: this.result } : {}),
        }),
        observe: (listener) => {
          this.listeners.add(listener);
          return () => this.listeners.delete(listener);
        },
        refresh: () => {
          void this.callbacks.refresh().finally(() => this.notify());
        },
        start: async (rawKind: string) => {
          const kind = rawKind as GhConnectorOpKind;
          if (this.operation) throw new Error("A GitHub operation is already running.");
          const opId = `gh-${randomUUID().slice(0, 8)}`;

          if (kind === "login") {
            this.operation = { id: opId, kind, phase: "starting", cancellable: true };
            this.result = undefined;
            this.notify();
            try {
              const flow = await this.callbacks.startLogin();
              this.operation = {
                id: opId,
                kind,
                phase: "waiting-approval",
                cancellable: true,
                authorizationUrl: flow.verificationUri || "https://github.com/login/device",
              };
              this.notify();
            } catch (err: any) {
              this.operation = undefined;
              this.result = {
                id: opId,
                kind,
                outcome: "failed",
                failure: { message: err instanceof Error ? err.message : String(err) },
              };
              this.notify();
            }
            return opId;
          }

          if (kind === "sync-sandboxes") {
            this.operation = { id: opId, kind, phase: "syncing", cancellable: false };
            this.result = undefined;
            this.notify();
            void this.callbacks
              .syncSandboxes()
              .then(() => {
                this.operation = undefined;
                this.result = { id: opId, kind, outcome: "succeeded" };
              })
              .catch((err: any) => {
                this.operation = undefined;
                this.result = {
                  id: opId,
                  kind,
                  outcome: "failed",
                  failure: { message: err instanceof Error ? err.message : String(err) },
                };
              })
              .finally(() => this.notify());
            return opId;
          }

          if (kind === "logout") {
            this.operation = { id: opId, kind, phase: "logging-out", cancellable: false };
            this.result = undefined;
            this.notify();
            void this.callbacks
              .logout()
              .then(() => {
                this.operation = undefined;
                this.result = { id: opId, kind, outcome: "succeeded" };
              })
              .catch((err: any) => {
                this.operation = undefined;
                this.result = {
                  id: opId,
                  kind,
                  outcome: "failed",
                  failure: { message: err instanceof Error ? err.message : String(err) },
                };
              })
              .finally(() => this.notify());
            return opId;
          }

          throw new Error(`Unknown operation "${rawKind}".`);
        },
        cancel: async (id: string) => {
          if (!this.operation || this.operation.id !== id || !this.operation.cancellable) return;
          await this.callbacks.cancelLogin();
          this.operation = undefined;
          this.result = { id, kind: "login", outcome: "cancelled" };
          this.notify();
        },
      },
      operations: [
        { kind: "login", notice: { en: "Signed in to GitHub (`gh`) and synced OpenShell sandboxes." } },
        { kind: "sync-sandboxes", notice: { en: "Synced `gh` login to active OpenShell sandboxes." } },
        { kind: "logout", notice: { en: "Signed out of GitHub (`gh`)." } },
      ],
      copy: {
        title: { en: "GitHub (`gh`)", zh: "GitHub (`gh`)" },
        hint: {
          en: "Shared across host Workspaces and OpenShell sandboxed agents.",
          zh: "在宿主机工作区与 OpenShell 沙盒智能体之间共享 GitHub 登录状态。",
        },
        activation: {
          title: { en: "Sign in to GitHub", zh: "登录 GitHub" },
          body: {
            en: "Sign in once with GitHub CLI (`gh`) to clone repositories into new or existing Workspaces and share access with OpenShell sandboxes.",
            zh: "使用 GitHub CLI (`gh`) 登录一次，即可克隆仓库并与 OpenShell 沙盒共享权限。",
          },
          connect: { en: "Sign in with GitHub", zh: "使用 GitHub 登录" },
        },
      },
      present: (view: GhConnectorView): ConnectorAccountDisplayLike => {
        const { auth, loginFlow } = view.account;
        const failure =
          view.result?.outcome === "failed" && view.result.failure
            ? { text: { en: view.result.failure.message } }
            : undefined;

        if (!auth.available) {
          return {
            phase: "unavailable",
            status: { en: "GitHub CLI (`gh`) is not installed on the host" },
            buttons: [],
            notes: [],
          };
        }

        if (view.operation?.kind === "login" || loginFlow.status === "pending") {
          return {
            phase: "connecting",
            status: { en: "Waiting for GitHub approval…" },
            badge: { en: "Authorizing" },
            detail: {
              en: loginFlow.userCode
                ? `One-time code: ${loginFlow.userCode} — enter at ${loginFlow.verificationUri || "https://github.com/login/device"}`
                : "Requesting one-time code from GitHub…",
            },
            buttons: [
              { label: { en: "Open GitHub" }, command: { kind: "open" }, variant: "primary" },
              { label: { en: "Cancel" }, command: { kind: "cancel" }, variant: "ghost" },
            ],
            notes: [],
          };
        }

        if (auth.authenticated) {
          const sbText =
            auth.syncedSandboxes.length > 0
              ? `Shared with host git/gh & OpenShell (${auth.syncedSandboxes.join(", ")})`
              : "Shared with host git/gh & OpenShell sandboxes";
          return {
            phase: "connected",
            status: { en: auth.login ? `Signed in as @${auth.login}` : "Signed in to GitHub" },
            badge: auth.login ? { en: `@${auth.login}` } : { en: "Connected" },
            detail: { en: sbText },
            buttons: [
              {
                label: { en: "Sync Sandboxes" },
                command: { kind: "start", operation: "sync-sandboxes" },
              },
              {
                label: { en: "Sign out" },
                command: { kind: "start", operation: "logout" },
                variant: "ghost",
                confirm: {
                  title: { en: "Sign out of GitHub?" },
                  body: { en: "Logs `gh` out on the host and inside running OpenShell sandboxes." },
                  label: { en: "Sign out" },
                },
              },
            ],
            notes: [],
            ...(failure ? { failure } : {}),
          };
        }

        return {
          phase: "disconnected",
          status: { en: "Not signed in" },
          connect: { kind: "start", operation: "login" },
          buttons: [
            {
              label: { en: "Sign in with GitHub" },
              command: { kind: "start", operation: "login" },
              variant: "primary",
            },
          ],
          notes: [],
          ...(failure ? { failure } : {}),
        };
      },
    });
  }
}
