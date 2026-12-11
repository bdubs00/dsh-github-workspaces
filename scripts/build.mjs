import { rename, rm, mkdir } from "node:fs/promises";
import { resolve, join } from "node:path";
import { build } from "esbuild";

const outDir = resolve("lib");
const stageDir = resolve(".lib-stage");

await rm(stageDir, { recursive: true, force: true });
await mkdir(stageDir, { recursive: true });

try {
  await build({
    entryPoints: [
      "src/index.ts",
      "src/types.ts",
      "src/host-types.ts",
      "src/gh.ts",
      "src/connector-account.ts",
    ],
    outdir: stageDir,
    outbase: "src",
    bundle: false,
    format: "esm",
    platform: "node",
    target: "node22",
  });

  await build({
    entryPoints: ["src/client.ts"],
    outfile: join(stageDir, "client.js"),
    bundle: true,
    format: "cjs",
    platform: "browser",
    target: "es2022",
    external: [
      "react",
      "react-dom",
      "react/jsx-runtime",
      "react-dom/client",
      "@deepseek-ai/cordis",
      "@deepseek-ai/dsh-client-store",
      "@deepseek-ai/dsh-client-ui-slots",
      "@deepseek-ai/dsh-client-ui-primitives",
      "@deepseek-ai/dsh-client-ui-dockkit",
    ],
    minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
    banner: {
      js: 'window.__ModuleLoader__.load({ id: "dsh-github-workspaces", factory: (require) => {\nvar module = { exports: {} };\nvar exports = module.exports;\nObject.defineProperty(exports, Symbol.toStringTag, { value: "Module" });',
    },
    footer: {
      js: "return module.exports;\n} });",
    },
  });

  await rm(outDir, { recursive: true, force: true });
  await rename(stageDir, outDir);
  console.log("[dsh-github-workspaces] Built host ESM and client bundle into lib/");
} catch (err) {
  await rm(stageDir, { recursive: true, force: true }).catch(() => {});
  throw err;
}
