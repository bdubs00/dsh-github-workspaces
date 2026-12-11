export interface GhAuthStatus {
  available: boolean;
  authenticated: boolean;
  login?: string;
  syncedSandboxes: string[];
}

export interface GhLoginFlow {
  status: "idle" | "pending" | "authorized" | "cancelled" | "error";
  userCode?: string;
  verificationUri?: string;
  error?: string;
}

export interface GhRepoItem {
  fullName: string;
  owner: string;
  name: string;
  description: string;
  private: boolean;
  defaultBranch: string;
  updatedAt: string;
}

export interface GitHubSimpleState {
  auth: GhAuthStatus;
  loginFlow: GhLoginFlow;
  workspaceRoot: string;
}

export interface CloneResult {
  repo: string;
  localPath: string;
  sandboxName?: string;
  sandboxPath?: string;
  reusedExisting: boolean;
}
