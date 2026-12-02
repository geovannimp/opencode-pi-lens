/**
 * Isolated npm probes.
 *
 * npm resolves configuration from the nearest project `.npmrc`, so running a
 * probe with the workspace as cwd lets repository-controlled registry,
 * proxy, or credential settings steer a bridge-owned request. Every probe runs
 * from a neutral temporary directory with an empty user config, and uses the
 * shim name Windows actually installs.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"

export function npmExecutable(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "npm.cmd" : "npm"
}

export interface IsolatedNpm {
  readonly cwd: string
  readonly env: NodeJS.ProcessEnv
  readonly dispose: () => void
}

export function isolatedNpm(
  source: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): IsolatedNpm {
  const directory = mkdtempSync(path.join(os.tmpdir(), "opencode-pi-lens-npm-"))
  const userconfig = path.join(directory, "npmrc")
  writeFileSync(userconfig, "")
  const env: NodeJS.ProcessEnv = {
    ...source,
    npm_config_userconfig: userconfig,
    // A project config cannot be picked up from a temporary cwd, but be
    // explicit about the two settings that would otherwise reintroduce noise.
    npm_config_update_notifier: "false",
    npm_config_fund: "false",
  }
  if (platform === "win32") env.npm_config_script_shell = env.ComSpec ?? "cmd.exe"
  return {
    cwd: directory,
    env,
    dispose: () => rmSync(directory, { recursive: true, force: true }),
  }
}
