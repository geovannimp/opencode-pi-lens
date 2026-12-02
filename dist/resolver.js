/**
 * Finds the user-installed pi-lens package and derives both commands from it.
 *
 * Ladder: an explicit command, the executable on PATH (including Windows shims),
 * then the npm global root. Both the analysis CLI and the MCP server come from
 * the resolved package's public `bin` metadata (falling back to the historical
 * `dist/mcp` layout), so the warm side-channel can never meet a differently
 * built server and an internal file move does not turn the bridge off.
 *
 * Resolution runs in the background. A failure is not an error: it means the
 * bridge is off, with an explicit remedy, until a bounded recheck succeeds.
 */
import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { isolatedNpm, npmExecutable } from "./npm.js";
import { isInside } from "./runtime.js";
import { defaultNodeExecutable, packageRootAt, packageRootOf, resolutionAt, } from "./package.js";
const run = promisify(execFile);
const NPM_ROOT_TIMEOUT_MS = 5_000;
const BACKOFF_FACTORS = [1, 5, 15];
export function createResolver(input = {}) {
    const base = input.recheckMs ?? 60_000;
    const node = input.node ?? defaultNodeExecutable();
    const probes = input.probes ?? defaultProbes(input.directory === undefined ? {} : { directory: input.directory });
    const schedule = input.schedule ??
        ((callback, delayMs) => {
            const timer = setTimeout(callback, delayMs);
            timer.unref?.();
            return () => clearTimeout(timer);
        });
    let cached;
    let phase = "unknown";
    let failures = 0;
    let started = false;
    let stopped = false;
    let probing;
    let cancelRetry;
    const clearRetry = () => {
        cancelRetry?.();
        cancelRetry = undefined;
    };
    const recordFailure = () => {
        failures += 1;
        const wasActive = cached !== undefined || phase === "active" || phase === "recovering";
        cached = undefined;
        phase = wasActive ? "recovering" : "off";
        clearRetry();
        const factor = BACKOFF_FACTORS[Math.min(failures - 1, BACKOFF_FACTORS.length - 1)] ?? 1;
        cancelRetry = schedule(() => {
            cancelRetry = undefined;
            void probe();
        }, base * factor);
    };
    const probe = () => {
        if (stopped)
            return Promise.resolve();
        if (probing !== undefined)
            return probing;
        probing = (async () => {
            const located = await locate(probes, input.commandOverride, node);
            if (stopped)
                return;
            if (located === undefined) {
                recordFailure();
                return;
            }
            const active = phase === "active" && cached?.packageRoot === located.packageRoot;
            cached = withOverride(located, input.commandOverride);
            phase = "active";
            failures = 0;
            clearRetry();
            if (!active) {
                try {
                    input.onActive?.(cached);
                }
                catch {
                    // The resolver owns retries; a failing activation is reported by the
                    // callback itself and must not turn a successful probe into a failure.
                }
            }
        })()
            .catch(() => {
            if (!stopped)
                recordFailure();
        })
            .finally(() => {
            probing = undefined;
        });
        return probing;
    };
    return {
        start() {
            if (stopped || started)
                return;
            started = true;
            void probe();
        },
        stop() {
            stopped = true;
            clearRetry();
        },
        snapshot: () => cached,
        status: () => phase,
        invalidate() {
            if (stopped || (cached === undefined && phase !== "active"))
                return;
            cached = undefined;
            phase = "recovering";
            failures = 0;
            clearRetry();
            void probe();
        },
    };
}
async function locate(probes, commandOverride, node) {
    // An explicit command points inside the same package as the MCP server we
    // must register; derive the root from the script path before the ladder, so
    // non-standard npm prefixes (a custom `npm config prefix`) still resolve.
    const script = commandOverride?.findLast((part) => part.endsWith(".js"));
    if (script !== undefined) {
        const root = packageRootOf(path.resolve(script));
        if (root !== undefined) {
            const resolution = resolutionAt(root, node);
            if (resolution !== undefined)
                return resolution;
        }
    }
    const candidate = probes.pathCandidate?.();
    if (candidate !== undefined) {
        const root = packageRootOf(candidate);
        if (root !== undefined) {
            const resolution = resolutionAt(root, node);
            if (resolution !== undefined)
                return resolution;
        }
    }
    const npmRoot = await probes.npmRoot?.();
    if (npmRoot !== undefined) {
        const root = packageRootAt(path.join(npmRoot, "pi-lens"));
        if (root !== undefined)
            return resolutionAt(root, node);
    }
    return undefined;
}
function withOverride(base, commandOverride) {
    if (commandOverride === undefined)
        return base;
    return { ...base, analyze: commandOverride };
}
export function defaultProbes(deps = {}) {
    const platform = deps.platform ?? process.platform;
    const env = deps.env ?? process.env;
    const execute = deps.run ?? run;
    const workspace = deps.directory;
    return {
        pathCandidate() {
            const segments = (env.PATH ?? env.Path ?? "").split(path.delimiter);
            for (const segment of segments) {
                if (segment.length === 0)
                    continue;
                for (const name of binNames(platform)) {
                    const candidate = path.join(segment, name);
                    // Same invariant runtime.ts enforces for node: a project-local
                    // candidate must never become the analyzer or MCP source.
                    if (workspace !== undefined && isInside(workspace, candidate))
                        continue;
                    try {
                        statSync(candidate);
                        return candidate;
                    }
                    catch { }
                }
            }
            return undefined;
        },
        async npmRoot() {
            const isolated = isolatedNpm(env, platform);
            try {
                const { stdout } = await execute(npmExecutable(platform), ["root", "-g"], {
                    cwd: isolated.cwd,
                    env: isolated.env,
                    timeout: NPM_ROOT_TIMEOUT_MS,
                    // Node cannot execFile a .cmd directly on Windows; the shell resolves
                    // the shim. Arguments are fixed, so no untrusted quoting is involved.
                    shell: platform === "win32",
                });
                const root = stdout.trim();
                return root.length > 0 ? root : undefined;
            }
            catch {
                return undefined;
            }
            finally {
                isolated.dispose();
            }
        },
    };
}
function binNames(platform) {
    return platform === "win32"
        ? ["pi-lens-analyze.cmd", "pi-lens-analyze.exe", "pi-lens-analyze.ps1", "pi-lens-analyze"]
        : ["pi-lens-analyze"];
}
