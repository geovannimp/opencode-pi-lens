/**
 * Turn-end settlement: `pi-lens-analyze --turn-end` rides the warm workspace
 * socket of the running `pi-lens-mcp` server and drives the real per-turn pass
 * (knip/madge, cascade, tests, actionable warnings).
 *
 * Warm-only by design on pi-lens's side: with no server listening it prints a
 * `skipped (<reason>)` line and exits 0. That is reported, never treated as a
 * clean turn.
 */
import { spawn } from "node:child_process";
import { terminate } from "./process.js";
import { analyzerEnvironment, sanitize } from "./security.js";
const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_CHARS = 256 * 1024;
const MAX_DETAIL_CHARS = 400;
export function runTurnEnd(input) {
    return new Promise((resolve) => {
        const [executable, ...rest] = input.command;
        if (executable === undefined) {
            return resolve({ kind: "failed", detail: "no analysis command configured" });
        }
        let settled = false;
        let timedOut = false;
        let stdout = "";
        let stderr = "";
        const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
        const child = spawn(executable, [...rest, "--turn-end", `--cwd=${input.directory}`], {
            cwd: input.directory,
            stdio: ["ignore", "pipe", "pipe"],
            env: input.env ?? analyzerEnvironment(false),
            detached: process.platform !== "win32",
            windowsHide: true,
        });
        const timer = setTimeout(() => {
            timedOut = true;
            terminate(child);
        }, timeoutMs);
        timer.unref?.();
        const settle = (outcome) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            resolve(outcome);
        };
        child.stdout.setEncoding("utf8");
        child.stdout.on("data", (chunk) => {
            if (stdout.length < MAX_OUTPUT_CHARS)
                stdout += chunk;
        });
        child.stderr.setEncoding("utf8");
        child.stderr.on("data", (chunk) => {
            if (stderr.length < MAX_OUTPUT_CHARS)
                stderr += chunk;
        });
        child.on("error", (error) => settle({ kind: "failed", detail: detail(error.message) }));
        child.on("close", (code) => {
            if (timedOut)
                return settle({ kind: "failed", detail: `timed out after ${timeoutMs}ms` });
            if (code !== 0) {
                return settle({ kind: "failed", detail: firstLine(stderr) ?? `exit ${code ?? "unknown"}` });
            }
            const text = stdout.trim();
            if (text.length === 0)
                return settle({ kind: "empty" });
            if (text.startsWith("🔎 pi-lens turn-end skipped"))
                return settle({ kind: "skipped", detail: text });
            if (text.startsWith("pi-lens-analyze failed:"))
                return settle({ kind: "failed", detail: text });
            settle({ kind: "report", text });
        });
    });
}
function firstLine(value) {
    const line = value.split("\n").find((candidate) => candidate.trim().length > 0);
    return line === undefined ? undefined : detail(line.trim());
}
function detail(value) {
    return sanitize(value, MAX_DETAIL_CHARS).replace(/\s+/g, " ").trim();
}
