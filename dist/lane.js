/**
 * Agent-lane recognition.
 *
 * pi-lens MCP tools are namespaced by OpenCode as `<server>_<tool>`. The bridge
 * owns one server name, so the namespace prefix is exact, not a substring
 * match. Language attribution is a bounded, path-like argument heuristic: it
 * never reads pi-lens tool schemas or output, and falls back to `--`.
 */
import path from "node:path";
import { MCP_SERVER_NAME } from "./mcp-register.js";
import { LANGUAGE_NONE, fileToken } from "./runs.js";
import { stripControls } from "./security.js";
export const AGENT_TOOL_PREFIX = `${MCP_SERVER_NAME}_`;
const MAX_DEPTH = 4;
const MAX_ITEMS = 64;
const MAX_STRINGS = 256;
const MAX_PATH_CHARS = 512;
const MAX_OUTPUT_CHARS = 16_384;
const ANALYZE_COUNTS = /(\d+)\s+blocking,\s*(\d+)\s+warning\(s\),\s*\d+\s+advisory\(ies\)/g;
export function isAgentTool(tool) {
    return tool.startsWith(AGENT_TOOL_PREFIX);
}
/** Verifies the effective name belongs to a tool registered in the bridge's namespace. */
export function registeredAgentTool(tools, tool) {
    if (!isAgentTool(tool))
        return false;
    return tools.some((candidate) => {
        if (candidate.options?.namespace !== MCP_SERVER_NAME)
            return false;
        const name = candidate.name.replace(/[^a-zA-Z0-9_-]/g, "_");
        return `${MCP_SERVER_NAME}_${name}` === tool;
    });
}
export function agentRun(completion, attributeExtensions) {
    if (!isAgentTool(completion.tool))
        return undefined;
    const attribution = languageFromInput(completion.input, attributeExtensions);
    const base = {
        lane: "agent",
        tool: completion.tool,
        language: attribution.language,
        ...(attribution.file === undefined ? {} : { file: attribution.file }),
    };
    if (completion.status === "completed") {
        const count = countFromOutput(completion.output, completion.content);
        if (count !== undefined && count > 0)
            return { ...base, outcome: "findings", count };
        return { ...base, outcome: "clean", ...(count === undefined ? {} : { count }) };
    }
    return {
        ...base,
        outcome: "error",
        reason: completion.errorText ?? "tool call failed",
    };
}
/**
 * First covered, path-like string value in an argument object. The same
 * argument supplies the language extension and the file basename; `--` with no
 * file when nothing matches.
 */
export function languageFromInput(input, extensions) {
    const seen = new Set();
    let visited = 0;
    let found;
    const visit = (value, depth) => {
        if (found !== undefined || depth > MAX_DEPTH || visited >= MAX_STRINGS)
            return;
        if (typeof value === "string") {
            visited += 1;
            const language = extensionOf(value, extensions);
            if (language !== undefined) {
                const file = fileToken(value);
                found = { language, ...(file === undefined ? {} : { file }) };
            }
            return;
        }
        if (Array.isArray(value)) {
            for (const item of value.slice(0, MAX_ITEMS))
                visit(item, depth + 1);
            return;
        }
        if (typeof value !== "object" || value === null)
            return;
        if (seen.has(value))
            return;
        seen.add(value);
        for (const item of Object.values(value).slice(0, MAX_ITEMS))
            visit(item, depth + 1);
    };
    visit(input, 0);
    return found ?? { language: LANGUAGE_NONE };
}
/**
 * Findings count from a completed call's result text. Only exactly one
 * single-file analyze-style header counts; advisories are excluded and the
 * text is never persisted. Unrecognized or multi-file output yields no count.
 */
export function countFromOutput(...values) {
    for (const value of values) {
        try {
            const count = countInText(outputText(value));
            if (count !== undefined)
                return count;
        }
        catch {
            // Extraction is a side channel; try the next candidate source.
        }
    }
    return undefined;
}
function countInText(text) {
    const matches = [...text.matchAll(ANALYZE_COUNTS)];
    if (matches.length !== 1)
        return undefined;
    const blocking = Number(matches[0]?.[1]);
    const warnings = Number(matches[0]?.[2]);
    if (!Number.isSafeInteger(blocking) || !Number.isSafeInteger(warnings))
        return undefined;
    return blocking + warnings;
}
/** Bounded text collected from an arbitrary result payload. */
function outputText(value) {
    const seen = new Set();
    let visited = 0;
    let total = 0;
    const parts = [];
    const visit = (item, depth) => {
        if (depth > MAX_DEPTH || visited >= MAX_STRINGS || total >= MAX_OUTPUT_CHARS)
            return;
        if (typeof item === "string") {
            visited += 1;
            const text = stripControls(item).slice(0, MAX_OUTPUT_CHARS - total);
            parts.push(text);
            total += text.length;
            return;
        }
        if (Array.isArray(item)) {
            for (const child of item.slice(0, MAX_ITEMS))
                visit(child, depth + 1);
            return;
        }
        if (typeof item !== "object" || item === null)
            return;
        if (seen.has(item))
            return;
        seen.add(item);
        for (const child of Object.values(item).slice(0, MAX_ITEMS))
            visit(child, depth + 1);
    };
    visit(value, 0);
    return parts.join("\n");
}
function extensionOf(value, extensions) {
    if (value.length === 0 || value.length > MAX_PATH_CHARS)
        return undefined;
    if (/\s/.test(value))
        return undefined;
    const extension = path.extname(value).toLowerCase();
    if (!extensions.has(extension))
        return undefined;
    return extension.slice(1);
}
