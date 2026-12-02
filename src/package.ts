/**
 * pi-lens package discovery and entrypoint validation.
 *
 * Both commands come from the package's public `bin` metadata, with the
 * historical `dist/mcp` layout as a fallback, so an internal file move does not
 * turn the bridge off. PATH shims (Windows `.cmd`, POSIX symlinks) are followed
 * back to the package that owns them.
 */

import { readFileSync, realpathSync, statSync } from "node:fs"
import path from "node:path"

const MAX_ANCESTORS = 8
const SHIM_SCAN_BYTES = 8 * 1024

export interface Resolution {
  readonly packageRoot: string
  /** Trusted Node executable used for the analysis CLI and MCP server. */
  readonly node: string
  /** argv prefix for the analysis CLI. */
  readonly analyze: readonly string[]
  /** Absolute path to the MCP server entry. */
  readonly server: string
}

/** Walks up from a PATH hit to the package that owns it. */
export function packageRootOf(candidate: string): string | undefined {
  const direct = walkToPackage(candidate)
  if (direct !== undefined) return direct

  // Windows npm installs a `.cmd` shim rather than a symlink; it names the
  // script it forwards to. This is a fallback, not a parser for arbitrary
  // shell code: the npm-global-root probe is the primary Windows path.
  const shim = shimTarget(candidate)
  return shim === undefined ? undefined : walkToPackage(shim)
}

export function packageRootAt(directory: string): string | undefined {
  return isPiLensRoot(directory) ? directory : undefined
}

export function resolutionAt(
  packageRoot: string,
  node: string = defaultNodeExecutable(),
): Resolution | undefined {
  const entries = entriesAt(packageRoot)
  if (entries === undefined) return undefined
  return {
    packageRoot,
    node,
    analyze: [node, entries.analyze],
    server: entries.server,
  }
}

export function defaultNodeExecutable(): string {
  if (process.versions.node !== undefined && process.versions.bun === undefined) return process.execPath
  return process.platform === "win32" ? "node.exe" : "node"
}

function walkToPackage(candidate: string): string | undefined {
  let real: string
  try {
    real = realpathSync(candidate)
  } catch {
    return undefined
  }
  let directory = path.dirname(real)
  for (let step = 0; step < MAX_ANCESTORS; step += 1) {
    if (isPiLensRoot(directory)) return directory
    const parent = path.dirname(directory)
    if (parent === directory) break
    directory = parent
  }
  return undefined
}

function shimTarget(candidate: string): string | undefined {
  if (!/\.(cmd|ps1)$/i.test(candidate)) return undefined
  let text: string
  try {
    text = readFileSync(candidate, "utf8").slice(0, SHIM_SCAN_BYTES)
  } catch {
    return undefined
  }
  const found = text.match(/[^\s"']*analyze-cli\.js/i)?.[0]
  if (found === undefined) return undefined
  const relative = found.replace(/^%~dp0[\\/]/i, "").replace(/^%dp0%[\\/]/i, "")
  return path.isAbsolute(relative)
    ? path.normalize(relative)
    : path.resolve(path.dirname(candidate), relative)
}

function isPiLensRoot(directory: string): boolean {
  return entriesAt(directory) !== undefined
}

function entriesAt(directory: string): { analyze: string; server: string } | undefined {
  let manifest: { name?: unknown; bin?: unknown }
  try {
    manifest = JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8")) as typeof manifest
  } catch {
    return undefined
  }
  if (manifest.name !== "pi-lens") return undefined
  const analyze =
    binEntry(directory, manifest.bin, "pi-lens-analyze") ??
    existing(path.join(directory, "dist", "mcp", "analyze-cli.js"))
  const server =
    binEntry(directory, manifest.bin, "pi-lens-mcp") ??
    existing(path.join(directory, "dist", "mcp", "server.js"))
  if (analyze === undefined || server === undefined) return undefined
  return { analyze, server }
}

function binEntry(root: string, bin: unknown, name: string): string | undefined {
  if (typeof bin !== "object" || bin === null) return undefined
  const value = (bin as Record<string, unknown>)[name]
  if (typeof value !== "string" || value.trim().length === 0) return undefined
  if (path.isAbsolute(value)) return undefined
  const target = path.resolve(root, value)
  if (!target.startsWith(`${root}${path.sep}`)) return undefined
  return existing(target)
}

function existing(file: string): string | undefined {
  try {
    statSync(file)
    return file
  } catch {
    return undefined
  }
}
