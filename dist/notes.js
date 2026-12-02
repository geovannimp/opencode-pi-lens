/**
 * One-line notices appended to a tool result.
 *
 * Every notice names the file and the actual registration state: a pending or
 * deferred analysis says whether turn-end will re-check it, and a failed one
 * never claims that it will. Repeated notices are aggregated so a wide patch
 * cannot turn one tool result into an unbounded transcript block.
 */
import { display } from "./files.js";
import { sanitize } from "./security.js";
const MAX_NOTE_CHARS = 4_000;
/** Total text one tool result may gain from the bridge. */
export const MAX_INJECTION_CHARS = 12_000;
const SAMPLE_SIZE = 5;
export function render(blocks) {
    if (blocks.length === 0)
        return undefined;
    const joined = blocks.map((block) => sanitize(block, MAX_NOTE_CHARS)).join("\n\n");
    return sanitize(joined, MAX_INJECTION_CHARS);
}
export function pendingNote(directory, files, registered, budgetMs) {
    const shown = sample(directory, files);
    if (files.length === 1) {
        const file = shown;
        return `pi-lens: analysis pending for ${file} — the edit result returned within the inline budget; ${registration(registered > 0)}`;
    }
    return `pi-lens: analysis pending for ${files.length} file(s): ${shown} — the edit result returned within the inline budget; ${registered} of ${files.length} registered for turn-end settlement; ${files.length - registered} not registered — run pilens_analyze for them (waited ${budgetMs}ms).`;
}
export function deferredNote(directory, cooldownMs, files, registered) {
    const shown = sample(directory, files);
    if (files.length === 1) {
        return `pi-lens: analysis deferred for ${shown} (edited again within ${cooldownMs}ms) — no inline findings; ${registration(registered > 0)}`;
    }
    return `pi-lens: analysis deferred for ${files.length} file(s): ${shown} (edited again within ${cooldownMs}ms) — no inline findings; ${registered} of ${files.length} registered for turn-end settlement; ${files.length - registered} not registered — run pilens_analyze for them.`;
}
export function overflowNote(total, registered) {
    const unregistered = total - registered;
    const parts = unregistered === 0
        ? [`${registered} registered for turn-end settlement`]
        : registered === 0
            ? [`${unregistered} not registered for turn-end settlement — run pilens_analyze for them`]
            : [
                `${registered} registered for turn-end settlement`,
                `${unregistered} not registered — run pilens_analyze for them`,
            ];
    return `pi-lens: ${total} more edited file(s) beyond the inline cap — ${parts.join(", ")}.`;
}
export function unregisteredListNote(directory, files) {
    return `pi-lens: not registered for turn-end settlement: ${sample(directory, files)} — run pilens_analyze for them.`;
}
export function unavailableNote(detail) {
    return `pi-lens: analysis unavailable (${detail}) — the edit result is unaffected.`;
}
export function failedNote(detail) {
    return `pi-lens: analysis failed (${detail}) — the edit result is unaffected.`;
}
export function warmUnavailableNote() {
    return "pi-lens: analysis unavailable (no warm pi-lens MCP server is connected) — cold analyzer fallback is disabled, so nothing was analyzed or registered; start the pi-lens server, or set coldFallback: true (with the host trust gate) to allow the cold analyzer. The warm check is best-effort: pi-lens may still cold-fall back internally if the server disconnects after this check.";
}
export function bridgeUnavailableNote(detail) {
    return `pi-lens: bridge unavailable (${sanitize(detail, 300)}) — the edit result is unaffected.`;
}
function registration(registered) {
    return registered
        ? "turn-end settlement re-checks it."
        : "it is not registered for turn-end settlement; run pilens_analyze for it.";
}
function sample(directory, files) {
    const shown = files.slice(0, SAMPLE_SIZE).map((file) => display(directory, file));
    const extra = files.length - shown.length;
    return extra > 0 ? `${shown.join(", ")} and ${extra} more` : shown.join(", ");
}
