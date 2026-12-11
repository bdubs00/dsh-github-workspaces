# dsh-github-workspaces

Minimal GitHub repository integration for [DeepSeek Harness (`dsh`)](https://github.com/deepseek-ai/deepseek-harness), powered by `gh` CLI and shared automatically with OpenShell sandboxed agents.

## What It Does

1. **Shared `gh` Login (Host + OpenShell Sandboxes)**:
   - Sign in once via **Plugins → `dsh-github-workspaces`** (or inline when adding a repo) using `gh auth login --web` (device code — no OAuth App Client ID or PAT setup).
   - Automatically configures `git` on the host (`gh auth setup-git`) **and** shares your `gh` session into running and newly started OpenShell sandboxes (`ag-*`) while globally ignoring `/.config/` and `/.gitconfig` inside `/workspace`.
2. **Start a New Workspace from a GitHub Repo**:
   - Clicking DSH's native **`+` Add workspace** button opens the standard Local Folder picker with a **`Local Folder | GitHub Repo`** toggle pill above it.
   - Pick any of your repositories (or paste `owner/repo` / URL) and click **Clone & Open**.
3. **Clone into Any Existing Workspace (or OpenShell Agent Workspace)**:
   - Open the **`...`** / right-click menu on **any Workspace** → **Clone GitHub Repo…** to clone directly into `<workspace>/<repo>` (and into `/workspace/<repo>` inside the agent's OpenShell sandbox if it's an OpenShell Agent Workspace).
   - Or run `/clone <owner/repo> [branch]` from any chat composer.
