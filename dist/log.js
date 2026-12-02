/** Bounded diagnostics for the host log: one line per failure kind. */
import { sanitize } from "./security.js";
export function createLog() {
    const seen = new Set();
    return (kind, message) => {
        if (seen.has(kind))
            return;
        seen.add(kind);
        console.error(`[opencode-pi-lens] ${sanitize(message, 1_000)}`);
    };
}
export function describe(error) {
    return error instanceof Error ? error.message : String(error);
}
