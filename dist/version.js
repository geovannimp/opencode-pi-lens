/**
 * Bounded pi-lens update awareness.
 *
 * OpenCode's own plugin checker covers the bridge package; nothing watches
 * pi-lens itself, because it is user-installed. This lane closes that gap
 * without touching the conversation: one probe per 24-hour window, a
 * single-flight in-memory latch, and a log line when a newer pi-lens exists.
 */
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { isolatedNpm, npmExecutable } from "./npm.js";
import { sanitize } from "./security.js";
const run = promisify(execFile);
export const UPDATE_WINDOW_MS = 24 * 60 * 60 * 1000;
export const UPDATE_STORAGE_KEY = "pi-lens-update-check";
const NPM_VIEW_TIMEOUT_MS = 15_000;
const MAX_OUTPUT_BYTES = 4 * 1024;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
export function createUpdateLatch() {
    return {};
}
export function readInstalledVersion(packageRoot) {
    try {
        const manifest = JSON.parse(readFileSync(path.join(packageRoot, "package.json"), "utf8"));
        return typeof manifest.version === "string" && manifest.version.trim().length > 0
            ? manifest.version.trim()
            : undefined;
    }
    catch {
        return undefined;
    }
}
export async function fetchLatestVersion(command = [npmExecutable(), "view", "pi-lens", "version"], options = {}) {
    const [executable, ...rest] = command;
    if (executable === undefined)
        return undefined;
    const isolated = isolatedNpm(options.env, options.platform);
    try {
        const { stdout } = await run(executable, rest, {
            timeout: options.timeoutMs ?? NPM_VIEW_TIMEOUT_MS,
            maxBuffer: MAX_OUTPUT_BYTES,
            cwd: isolated.cwd,
            env: isolated.env,
            // npm.cmd is not directly executable through execFile on Windows.
            shell: (options.platform ?? process.platform) === "win32",
        });
        const version = stdout.trim().split("\n")[0]?.trim();
        return version !== undefined && VERSION.test(version) ? version : undefined;
    }
    catch {
        return undefined;
    }
    finally {
        isolated.dispose();
    }
}
export function isNewer(latest, installed) {
    const left = numericParts(latest);
    const right = numericParts(installed);
    for (let index = 0; index < 3; index += 1) {
        const a = left[index] ?? 0;
        const b = right[index] ?? 0;
        if (a !== b)
            return a > b;
    }
    return false;
}
export function windowElapsed(checkedAt, now, windowMs = UPDATE_WINDOW_MS) {
    return checkedAt === undefined || now - checkedAt >= windowMs;
}
/** Runs at most one probe per window; never throws, never speaks to the session. */
export async function checkForUpdate(deps) {
    const now = (deps.now ?? Date.now)();
    if (deps.latch?.inFlight !== undefined)
        return deps.latch.inFlight;
    if (deps.latch?.checkedAt !== undefined && !windowElapsed(deps.latch.checkedAt, now))
        return;
    const probe = runProbe(deps, now);
    if (deps.latch === undefined)
        return probe;
    const tracked = probe.finally(() => {
        if (deps.latch?.inFlight === tracked)
            deps.latch.inFlight = undefined;
    });
    deps.latch.inFlight = tracked;
    return tracked;
}
async function runProbe(deps, now) {
    const stamp = await readStamp(deps.storage);
    if (!windowElapsed(stamp?.checkedAt, now)) {
        if (deps.latch !== undefined)
            deps.latch.checkedAt = stamp?.checkedAt;
        return;
    }
    await deps.storage.set(UPDATE_STORAGE_KEY, { checkedAt: now });
    if (deps.latch !== undefined)
        deps.latch.checkedAt = now;
    if (deps.packageRoot === undefined)
        return;
    const installed = readInstalledVersion(deps.packageRoot);
    if (installed === undefined) {
        deps.log("update-check", `could not read the installed pi-lens version at ${deps.packageRoot}`);
        return;
    }
    const latest = await (deps.fetchLatest ?? (() => fetchLatestVersion()))();
    if (latest === undefined) {
        deps.log("update-check", "could not read pi-lens's latest version from npm");
        return;
    }
    if (!isNewer(latest, installed))
        return;
    console.error(sanitize(`[opencode-pi-lens] pi-lens ${latest} available (installed ${installed}) — update the plugin to bundle it`, 500));
}
async function readStamp(storage) {
    const value = await storage.get(UPDATE_STORAGE_KEY);
    if (typeof value !== "object" || value === null)
        return undefined;
    const checkedAt = value.checkedAt;
    if (typeof checkedAt !== "number" || !Number.isFinite(checkedAt))
        return undefined;
    const latest = value.latest;
    return typeof latest === "string" ? { checkedAt, latest } : { checkedAt };
}
function numericParts(version) {
    const core = version.split("-")[0] ?? version;
    return core.split(".").map((part) => {
        const value = Number.parseInt(part, 10);
        return Number.isFinite(value) ? value : 0;
    });
}
