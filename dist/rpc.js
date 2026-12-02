/**
 * Wire contract shared by the server recorder and the TUI reader.
 *
 * Plain JSON Schema keeps the definition portable across the plugin boundary
 * without pulling a runtime schema dependency into the bridge. `Rpc.define` is
 * an identity helper; the object is registered directly so the server bundle
 * needs no runtime import from `@opencode/plugin`.
 */
export const RUNS_RPC_ID = "pi-lens.runs";
const runRecord = {
    type: "object",
    properties: {
        id: { type: "string" },
        directory: { type: "string" },
        lane: { type: "string", enum: ["edit", "turnend", "agent"] },
        tool: { type: "string" },
        language: { type: "string" },
        outcome: { type: "string", enum: ["findings", "clean", "error", "skipped"] },
        count: { type: "integer", minimum: 0 },
        file: { type: "string" },
        reason: { type: "string" },
        at: { type: "number" },
        sessionID: { type: "string" },
    },
    required: ["id", "directory", "lane", "tool", "language", "outcome", "at"],
    additionalProperties: false,
};
export const RunsRpc = {
    id: RUNS_RPC_ID,
    methods: {
        snapshot: {
            input: {
                type: "object",
                properties: { directory: { type: "string" } },
                required: ["directory"],
                additionalProperties: false,
            },
            output: {
                type: "object",
                properties: { records: { type: "array", items: runRecord } },
                required: ["records"],
                additionalProperties: false,
            },
        },
    },
    events: {
        run: { schema: runRecord },
    },
};
