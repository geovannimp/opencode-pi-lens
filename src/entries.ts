/**
 * Spawned-launcher resolution.
 *
 * The bridge registers an MCP entry that spawns its own launcher in front of
 * the external pi-lens server. Repository-path installs execute the TypeScript
 * launcher directly; a package-manager store cannot, because Node refuses type
 * stripping under any `node_modules` tree, so store installs execute the
 * packaged JavaScript emitted by the dist build.
 */

import path from "node:path"

export function pickLauncherUrl(packageRoot: string): string {
  const root = path.resolve(packageRoot)
  if (isStoreInstalled(root)) {
    return path.join(root, "dist", "mcp-launch.js")
  }
  return path.join(root, "src", "mcp-launch.ts")
}

function isStoreInstalled(root: string): boolean {
  return root.split(/[\\/]/).includes("node_modules")
}
