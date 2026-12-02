/**
 * Terminates a child and every process it spawned.
 *
 * A hung analyzer is usually waiting on a tool it started itself (a compiler,
 * a test runner, a language server). Killing only the direct child leaves that
 * grandchild running, so both lanes spawn a process group and tear the whole
 * group down.
 */
import { spawn } from "node:child_process";
export function terminate(child) {
    const pid = child.pid;
    if (pid === undefined) {
        child.kill("SIGKILL");
        return;
    }
    if (process.platform === "win32") {
        // Windows has no process groups for this purpose; taskkill /T walks the tree.
        try {
            const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
                stdio: "ignore",
                windowsHide: true,
            });
            killer.on("error", () => child.kill("SIGKILL"));
            killer.unref();
        }
        catch {
            child.kill("SIGKILL");
        }
        return;
    }
    try {
        process.kill(-pid, "SIGKILL");
    }
    catch {
        child.kill("SIGKILL");
    }
}
