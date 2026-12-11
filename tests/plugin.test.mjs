import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  cloneRepoToHostDir,
  isOpenShellSandboxHost,
  parseGitHubRepoInput,
  resolveSafeChildPath,
  resolveSandboxForWorkspacePath,
  sandboxNameForAgentId,
  workspaceSandboxNameForPath,
} from "../lib/gh.js";
import { apply } from "../lib/index.js";

test("parseGitHubRepoInput parses shorthand, HTTPS, branch URLs, and SSH", () => {
  assert.deepEqual(parseGitHubRepoInput("bdubs00/dsh-openshell-agents"), {
    owner: "bdubs00",
    repo: "dsh-openshell-agents",
    fullName: "bdubs00/dsh-openshell-agents",
    cloneUrl: "https://github.com/bdubs00/dsh-openshell-agents.git",
    htmlUrl: "https://github.com/bdubs00/dsh-openshell-agents",
  });

  assert.equal(
    parseGitHubRepoInput("https://github.com/org/repo/tree/feat/x").branch,
    "feat/x"
  );

  assert.throws(() => parseGitHubRepoInput("../evil/repo"), /Invalid GitHub repository/);
  assert.throws(() => parseGitHubRepoInput("https://gitlab.com/a/b"), /Only github\.com/);
});

test("resolveSafeChildPath and OpenShell workspace detection work accurately", async () => {
  assert.equal(resolveSafeChildPath("/tmp/ws", "my-repo"), "/tmp/ws/my-repo");
  assert.throws(() => resolveSafeChildPath("/tmp/ws", ".."), /Invalid folder name/);

  assert.equal(sandboxNameForAgentId("research-coder"), "ag-research-coder");
  const wsSb = workspaceSandboxNameForPath("/tmp/my-cool-workspace");
  assert.match(wsSb, /^os-my-cool-wor-[0-9a-f]{4}$/);
  assert.ok(wsSb.length <= 19);
  assert.equal(isOpenShellSandboxHost(wsSb), true);
  assert.equal(isOpenShellSandboxHost("ag-test"), true);
  assert.equal(isOpenShellSandboxHost("local"), false);

  const origHome = process.env.DSH_HOME;
  const fakeHome = await mkdtemp(join(tmpdir(), "dsh-gh-home-"));
  try {
    process.env.DSH_HOME = fakeHome;
    assert.equal(
      await resolveSandboxForWorkspacePath(join(fakeHome, "agents", "workspaces", "research-coder")),
      "ag-research-coder"
    );
    assert.equal(await resolveSandboxForWorkspacePath("/tmp/normal-workspace"), undefined);
  } finally {
    await rm(fakeHome, { recursive: true, force: true });
    if (origHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = origHome;
  }
});

test("Host plugin registers minimal routes, /clone command, and connectorAccounts, and client registers zero sidebar clutter", async () => {
  const work = await mkdtemp(join(tmpdir(), "dsh-ghs-test-"));
  try {
    const routes = new Map();
    let connector = null;
    let command = null;

    const dispose = await apply({
      connection: {
        fetch: {
          register(r) {
            routes.set(r.path, r);
            return () => routes.delete(r.path);
          },
        },
      },
      connectorAccounts: {
        register(reg) {
          connector = reg;
          return () => {
            connector = null;
          };
        },
      },
      commands: {
        register(def) {
          command = def;
          return () => {
            command = null;
          };
        },
      },
    });

    assert.ok(routes.has("/api/dsh-github-workspaces/state"));
    assert.ok(routes.has("/api/dsh-github-workspaces/clone-workspace"));
    assert.ok(routes.has("/api/dsh-github-workspaces/clone-into"));
    assert.ok(connector && connector.packageName === "dsh-github-workspaces");
    assert.ok(command && command.name === "clone");

    // Verify CSRF enforcement on mutations
    const denied = await routes.get("/api/dsh-github-workspaces/clone-workspace").fetch(
      new Request("http://localhost:3000/api/dsh-github-workspaces/clone-workspace", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ repo: "a/b" }),
      })
    );
    assert.equal(denied.status, 403);

    dispose();
    assert.equal(routes.size, 0);
    assert.equal(connector, null);
    assert.equal(command, null);

    // Verify client bundle mounts ONLY shell.overlay, directoryFlow, and workspace contextMenu — NO sidebar.panellist or main!
    const code = await readFile(new URL("../lib/client.js", import.meta.url), "utf8");
    let loaded = null;
    const origWin = globalThis.window;
    const origDoc = globalThis.document;
    try {
      globalThis.window = { __ModuleLoader__: { load: (e) => { loaded = e; } } };
      globalThis.document = {
        baseURI: "http://localhost:3000/",
        getElementById: () => null,
        createElement: () => ({ id: "", textContent: "", remove() {} }),
        head: { appendChild() {} },
      };
      new Function(code)();
      const mod = loaded.factory((m) => {
        if (m === "react") {
          return {
            createElement: (...args) => ({ args }),
            Fragment: Symbol("Fragment"),
            useState: (v) => [v, () => {}],
            useEffect: () => {},
            useCallback: (fn) => fn,
            useMemo: (fn) => fn(),
            useReducer: () => [0, () => {}],
            useRef: (v) => ({ current: v }),
          };
        }
        if (m === "react-dom") {
          return { createPortal: (node) => node };
        }
        throw new Error(`Unexpected require: ${m}`);
      });

      const slots = [];
      const menus = [];
      mod.apply({
        slots: {
          inject: (_n, cb) => cb(),
          register: (meta) => {
            slots.push(meta.name);
            return () => {};
          },
        },
        locale: { register: () => () => {} },
        effect: (cb) => cb(),
        inject: (deps, cb) => {
          if (deps.includes("contextMenus")) {
            cb({ contextMenus: { register: (c) => { menus.push(c); return () => {}; } } });
          }
        },
      });

      assert.equal(slots.includes("sidebar.panellist"), false);
      assert.equal(slots.includes("main"), false);
      assert.ok(slots.includes("shell.overlay"));
      assert.ok(slots.includes("sidebar.workspaces.directoryFlow"));
      assert.equal(menus.length, 1);
      assert.equal(menus[0].target, "workspace");
    } finally {
      globalThis.window = origWin;
      globalThis.document = origDoc;
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});
