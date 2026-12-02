/**
 * MCP environment launcher.
 *
 * OpenCode merges the host environment into an MCP child, so registering an
 * `environment` map alone cannot remove provider tokens. The bridge registers
 * this launcher instead; it starts the real pi-lens server with the analyzer
 * allowlist and proxies stdio. `PILENS_BRIDGE_INHERIT_ENV=1` is the explicit
 * full-environment opt-in.
 */
import { spawn } from "node:child_process";
import { analyzerEnvironment } from "./security.js";
const server = process.argv[2];
if (server === undefined || server.length === 0) {
    process.stderr.write("pi-lens launcher: missing server entrypoint\n");
    process.exit(1);
}
const inherit = process.env.PILENS_BRIDGE_TRUSTED_OPTIONS === "1" && process.env.PILENS_BRIDGE_INHERIT_ENV === "1";
const env = inherit ? { ...process.env } : analyzerEnvironment(false);
const child = spawn(process.execPath, [server], {
    stdio: "inherit",
    env,
    windowsHide: true,
});
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
    process.on(signal, () => {
        child.kill(signal);
    });
}
child.on("error", (error) => {
    process.stderr.write(`pi-lens launcher: ${error.message}\n`);
    process.exit(1);
});
child.on("exit", (code, signal) => {
    process.exit(signal === null ? (code ?? 1) : 1);
});
