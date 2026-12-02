// @bun
// src/tui.tsx
import { memo as _$memo } from "@opentui/solid";
import { use as _$use } from "@opentui/solid";
import { setProp as _$setProp } from "@opentui/solid";
import { effect as _$effect } from "@opentui/solid";
import { insert as _$insert } from "@opentui/solid";
import { createTextNode as _$createTextNode } from "@opentui/solid";
import { insertNode as _$insertNode } from "@opentui/solid";
import { createElement as _$createElement } from "@opentui/solid";
import { createComponent as _$createComponent } from "@opentui/solid";
import { createMemo, createSignal, For, Show } from "solid-js";

// src/rpc.ts
var RUNS_RPC_ID = "pi-lens.runs";
var runRecord = {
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
    sessionID: { type: "string" }
  },
  required: ["id", "directory", "lane", "tool", "language", "outcome", "at"],
  additionalProperties: false
};
var RunsRpc = {
  id: RUNS_RPC_ID,
  methods: {
    snapshot: {
      input: {
        type: "object",
        properties: { directory: { type: "string" } },
        required: ["directory"],
        additionalProperties: false
      },
      output: {
        type: "object",
        properties: { records: { type: "array", items: runRecord } },
        required: ["records"],
        additionalProperties: false
      }
    }
  },
  events: {
    run: { schema: runRecord }
  }
};

// src/runs.ts
import path from "path";

// src/security.ts
import os from "os";
var SYNTHETIC_TEXT_CAP = 4000;
function stripControls(text) {
  let cleaned = "";
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code === 10 || code === 9) {
      cleaned += char;
      continue;
    }
    if (code < 32 || code >= 127 && code <= 159)
      continue;
    if (code >= 8203 && code <= 8207)
      continue;
    if (code >= 8234 && code <= 8238)
      continue;
    if (code >= 8288 && code <= 8297)
      continue;
    if (code === 65279)
      continue;
    cleaned += char;
  }
  return cleaned;
}
var PEM_BLOCK = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g;
var BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;
var JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
var PREFIXED = [
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g
];
var ASSIGNMENT = /\b(password|passwd|secret|token|api[_-]?key|access[_-]?key|authorization)\b(\s*[:=]\s*)(["']?)([^\s"'`,;]{4,})\3/gi;
function redact(text) {
  let redacted = text.replace(PEM_BLOCK, "[redacted private key]");
  redacted = redacted.replace(BEARER, "Bearer [redacted]");
  redacted = redacted.replace(JWT, "[redacted token]");
  for (const pattern of PREFIXED)
    redacted = redacted.replace(pattern, "[redacted]");
  return redacted.replace(ASSIGNMENT, "$1$2$3[redacted]$3");
}
function bounded(text, cap = SYNTHETIC_TEXT_CAP) {
  if (text.length <= cap)
    return text;
  const marker = `
\u2026 (truncated)`;
  const end = Math.max(0, cap - marker.length);
  const last = text.charCodeAt(end - 1);
  const safe = last >= 55296 && last <= 56319 ? end - 1 : end;
  return `${text.slice(0, safe)}${marker}`;
}
function sanitize(text, cap = SYNTHETIC_TEXT_CAP) {
  return bounded(redact(stripControls(text)), cap);
}
function homeDirectory(source = process.env) {
  if (process.platform === "win32") {
    return source.USERPROFILE ?? source.HOME ?? os.homedir();
  }
  return source.HOME ?? os.homedir();
}

// src/runs.ts
var RUN_LIMIT = 20;
var RUN_REASON_CAP = 160;
var RUN_TOOL_CAP = 80;
var RUN_FILE_CAP = 120;
var LANGUAGE_NONE = "--";
var LANES = new Set(["edit", "turnend", "agent"]);
var OUTCOMES = new Set(["findings", "clean", "error", "skipped"]);
function restoreRunRecords(value, directory, limit = RUN_LIMIT) {
  const raw = recordsArray(value);
  const restored = [];
  for (const item of raw) {
    const record = restoreRecord(item, directory);
    if (record !== undefined)
      restored.push(record);
  }
  return restored.slice(Math.max(0, restored.length - Math.max(1, limit)));
}
function sameDirectory(left, right) {
  try {
    return path.resolve(left) === path.resolve(right);
  } catch {
    return left === right;
  }
}
function languageToken(value) {
  if (typeof value !== "string")
    return LANGUAGE_NONE;
  const token = value.replace(/^\./, "").toLowerCase();
  if (/^[a-z0-9+#]{1,12}$/.test(token))
    return token;
  return LANGUAGE_NONE;
}
function fileToken(value) {
  if (typeof value !== "string")
    return;
  const name = value.split(/[\\/]/).pop() ?? "";
  if (name.length === 0 || name === "." || name === "..")
    return;
  return cleanText(name, RUN_FILE_CAP);
}
function mergeRunRecords(current, incoming, limit = RUN_LIMIT) {
  const byID = new Map;
  for (const record of current)
    byID.set(record.id, record);
  for (const record of incoming)
    byID.set(record.id, record);
  const merged = [...byID.values()].sort(compare);
  return merged.slice(Math.max(0, merged.length - Math.max(1, limit)));
}
function compare(left, right) {
  if (left.at !== right.at)
    return left.at - right.at;
  if (left.id < right.id)
    return -1;
  if (left.id > right.id)
    return 1;
  return 0;
}
function normalize(input, directory, id, at) {
  if (!LANES.has(input.lane))
    return;
  if (!OUTCOMES.has(input.outcome))
    return;
  const tool = cleanText(input.tool, RUN_TOOL_CAP);
  if (tool === undefined)
    return;
  const reason = cleanText(input.reason, RUN_REASON_CAP);
  const file = fileToken(input.file);
  const sessionID = cleanText(input.sessionID, RUN_TOOL_CAP);
  const count = validCount(input.count);
  return {
    id,
    directory,
    lane: input.lane,
    tool,
    language: languageToken(input.language),
    outcome: input.outcome,
    ...count === undefined ? {} : { count },
    ...file === undefined ? {} : { file },
    ...reason === undefined ? {} : { reason },
    at,
    ...sessionID === undefined ? {} : { sessionID }
  };
}
function restoreRecord(value, directory) {
  if (!isRecord(value))
    return;
  if (typeof value.id !== "string" || value.id.length === 0)
    return;
  if (typeof value.at !== "number" || !Number.isFinite(value.at) || value.at < 0)
    return;
  if (typeof value.directory !== "string" || value.directory.length === 0)
    return;
  const target = directory ?? value.directory;
  if (!sameDirectory(value.directory, target))
    return;
  if (typeof value.lane !== "string" || !LANES.has(value.lane))
    return;
  if (typeof value.outcome !== "string" || !OUTCOMES.has(value.outcome))
    return;
  return normalize({
    lane: value.lane,
    outcome: value.outcome,
    tool: typeof value.tool === "string" ? value.tool : "pi-lens",
    ...typeof value.language === "string" ? { language: value.language } : {},
    ...typeof value.count === "number" ? { count: value.count } : {},
    ...typeof value.file === "string" ? { file: value.file } : {},
    ...typeof value.reason === "string" ? { reason: value.reason } : {},
    ...typeof value.sessionID === "string" ? { sessionID: value.sessionID } : {}
  }, target, value.id, value.at);
}
function recordsArray(value) {
  if (Array.isArray(value))
    return value;
  if (!isRecord(value))
    return [];
  if (Array.isArray(value.records))
    return value.records;
  return [];
}
function validCount(value) {
  if (typeof value !== "number")
    return;
  if (!Number.isInteger(value) || value < 0)
    return;
  return value;
}
function cleanText(value, cap) {
  if (typeof value !== "string")
    return;
  const text = sanitize(value, cap).replace(/\s+/g, " ").trim();
  if (text.length === 0)
    return;
  return text;
}
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// src/runs-view.ts
var LANE_SYMBOL = {
  edit: "\u2022",
  turnend: "\u25AA",
  agent: "\u2726"
};
var LANE_ORDER = ["edit", "turnend", "agent"];
var RUN_FILE_LIMIT = 5;
var EMPTY_STATE = "No pi-lens runs recorded in this directory yet.";
var AMOUNT_CLEAN = "0";
var AMOUNT_ERROR = "\xD7";
var AMOUNT_UNKNOWN = "?";
var TOOL_NAMESPACE = "pi-lens_";
var TOOL_WORD = "pilens_";
function toolShortName(tool) {
  const namespaced = tool.startsWith(TOOL_NAMESPACE) ? tool.slice(TOOL_NAMESPACE.length) : tool;
  const short = namespaced.startsWith(TOOL_WORD) ? namespaced.slice(TOOL_WORD.length) : namespaced;
  return short.length === 0 ? tool : short;
}
function resultText(record) {
  if (record.outcome === "findings") {
    return record.count === undefined ? AMOUNT_UNKNOWN : String(record.count);
  }
  if (record.outcome === "clean")
    return AMOUNT_CLEAN;
  if (record.outcome === "error")
    return AMOUNT_ERROR;
  return record.reason ?? "skipped";
}
function sidebarText(row) {
  if (row.overflow !== undefined)
    return `${row.symbol} \u2026 +${row.overflow} more files`;
  if (row.lane === "turnend")
    return `${row.symbol} ${row.language} ${row.result}`;
  return `${row.symbol} ${row.language} ${row.tool} ${row.file} ${row.result}`;
}
function toneOf(outcome) {
  if (outcome === "findings")
    return "info";
  if (outcome === "clean")
    return "success";
  if (outcome === "error")
    return "error";
  return "muted";
}
function rowOf(record) {
  return {
    id: record.id,
    lane: record.lane,
    symbol: LANE_SYMBOL[record.lane],
    language: record.language,
    tool: toolShortName(record.tool),
    file: record.file ?? LANGUAGE_NONE,
    result: resultText(record),
    ...record.outcome === "error" && record.reason !== undefined ? { reason: record.reason } : {},
    tone: toneOf(record.outcome),
    at: record.at,
    time: clockTime(record.at)
  };
}
function latestRows(records) {
  const latest = new Map;
  for (const record of records) {
    const key = groupOf(record);
    const current = latest.get(key);
    if (current === undefined || isNewer(record, current))
      latest.set(key, record);
  }
  const rows = [];
  for (const lane of LANE_ORDER) {
    const selected = [...latest.values()].filter((record) => record.lane === lane).sort(compare2);
    if (lane === "turnend") {
      const record = selected[0];
      if (record !== undefined)
        rows.push(rowOf(record));
      continue;
    }
    const shown = selected.slice(0, RUN_FILE_LIMIT);
    for (const record of shown)
      rows.push(rowOf(record));
    const hidden = selected.length - shown.length;
    if (hidden > 0)
      rows.push(overflowRow(lane, hidden));
  }
  return rows;
}
function groupOf(record) {
  if (record.lane === "turnend")
    return record.lane;
  return `${record.lane}\x00${record.file ?? LANGUAGE_NONE}`;
}
function isNewer(candidate, current) {
  if (candidate.at !== current.at)
    return candidate.at > current.at;
  return candidate.id > current.id;
}
function overflowRow(lane, count) {
  return {
    id: `overflow:${lane}`,
    lane,
    symbol: LANE_SYMBOL[lane],
    language: LANGUAGE_NONE,
    tool: "",
    file: LANGUAGE_NONE,
    result: `+${count} more files`,
    overflow: count,
    tone: "muted",
    at: 0,
    time: ""
  };
}
function historyRows(records) {
  return [...records].sort(compare2).map(rowOf);
}
function clockTime(at) {
  const date = new Date(at);
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  const seconds = String(date.getSeconds()).padStart(2, "0");
  return `${hours}:${minutes}:${seconds}`;
}
function compare2(left, right) {
  if (left.at !== right.at)
    return right.at - left.at;
  if (left.id < right.id)
    return 1;
  if (left.id > right.id)
    return -1;
  return 0;
}

// src/runs-file.ts
import { mkdir, readFile, rename, unlink, writeFile } from "fs/promises";
import path2 from "path";
var RUNS_FILE_VERSION = 1;
function runsFilePath(env = process.env) {
  return path2.join(homeDirectory(env), ".pi-lens", "bridge", "runs.json");
}
async function readRunsFile(file, directory) {
  try {
    const text = await readFile(file, "utf8");
    return recordsFromFile(text, directory);
  } catch {
    return;
  }
}
function recordsFromFile(text, directory) {
  try {
    const parsed = JSON.parse(text);
    if (!isRecord2(parsed) || parsed.version !== RUNS_FILE_VERSION)
      return;
    if (!isRecord2(parsed.directories))
      return;
    const records = parsed.directories[directory];
    if (records === undefined)
      return [];
    return restoreRunRecords(records, directory);
  } catch {
    return;
  }
}
function isRecord2(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// src/tui.tsx
var PANEL = "pilens-runs";
var REFRESH_MS = 1000;
var tui_default = {
  id: "pi-lens.runs",
  setup(context) {
    const [records, setRecords] = createSignal([]);
    const directory = context.location?.directory ?? "";
    const where = directory.length > 0 ? context.ui.format.path(directory) : "this location";
    const file = runsFilePath();
    let disposed = false;
    const merge = (incoming) => {
      if (disposed || incoming.length === 0)
        return;
      setRecords((current) => mergeRunRecords(current, incoming));
    };
    const refresh = async () => {
      const next = await readRunsFile(file, directory);
      if (next !== undefined)
        merge(next);
    };
    refresh();
    const timer = setInterval(() => {
      refresh();
    }, REFRESH_MS);
    let off;
    try {
      const rpc = context.client.rpc(RunsRpc);
      off = rpc.events.on("run", (event) => {
        merge(restoreRunRecords([event.data], directory.length > 0 ? directory : undefined));
      });
      const scoped = directory.length > 0 ? {
        location: {
          directory
        }
      } : undefined;
      rpc.snapshot({
        directory
      }, scoped === undefined ? undefined : scoped).then((value) => merge(restoreRunRecords(value, directory.length > 0 ? directory : undefined))).catch(() => {
        return;
      });
    } catch {}
    context.keymap.layer(() => ({
      mode: "global",
      commands: [{
        id: "pilens.runs.open",
        title: "Show pi-lens runs",
        description: "Recent pi-lens analysis activity for this directory",
        group: "PI-LENS",
        palette: true,
        slash: {
          name: PANEL
        },
        run() {
          if (context.ui.panel.current()?.name === PANEL) {
            context.ui.panel.close();
            return;
          }
          const opened = context.ui.panel.open(PANEL, {
            presentation: "fullscreen"
          });
          if (!opened)
            context.ui.toast.show({
              message: "Open a session first",
              variant: "warning"
            });
        }
      }]
    }));
    context.ui.slot({
      append: "sidebar.content",
      render: () => _$createComponent(Sidebar, {
        context,
        records
      })
    });
    context.ui.slot({
      append: "session.panel",
      render: (panel) => _$createComponent(Show, {
        get when() {
          return panel.name === PANEL;
        },
        get children() {
          return _$createComponent(RunsPanel, {
            context,
            panel,
            records,
            where
          });
        }
      })
    });
    return () => {
      disposed = true;
      clearInterval(timer);
      off?.();
    };
  }
};
function Sidebar(props) {
  const rows = createMemo(() => latestRows(props.records()));
  const theme = props.context.theme;
  return _$createComponent(Show, {
    get when() {
      return rows().length > 0;
    },
    get children() {
      var _el$ = _$createElement("box"), _el$2 = _$createElement("text"), _el$3 = _$createElement("b");
      _$insertNode(_el$, _el$2);
      _$insertNode(_el$2, _el$3);
      _$insertNode(_el$3, _$createTextNode(`PI-LENS`));
      _$insert(_el$, _$createComponent(For, {
        get each() {
          return rows();
        },
        children: (row) => (() => {
          var _el$5 = _$createElement("text");
          _$setProp(_el$5, "wrapMode", "none");
          _$setProp(_el$5, "truncate", true);
          _$insert(_el$5, () => sidebarText(row));
          _$effect((_$p) => _$setProp(_el$5, "fg", colorOf(theme, row.tone), _$p));
          return _el$5;
        })()
      }), null);
      _$effect((_$p) => _$setProp(_el$2, "fg", theme.text.base, _$p));
      return _el$;
    }
  });
}
function RunsPanel(props) {
  const rows = createMemo(() => historyRows(props.records()));
  const theme = props.context.theme;
  let scroll;
  props.context.keymap.layer(() => ({
    enabled: () => props.panel.focused,
    commands: [{
      id: "pilens.runs.close",
      bind: "escape",
      run: () => props.panel.close()
    }, {
      id: "pilens.runs.down",
      bind: "down",
      run: () => scroll?.scrollBy(1)
    }, {
      id: "pilens.runs.up",
      bind: "up",
      run: () => scroll?.scrollBy(-1)
    }, {
      id: "pilens.runs.page.down",
      bind: "pagedown",
      run: () => scroll?.scrollBy(10)
    }, {
      id: "pilens.runs.page.up",
      bind: "pageup",
      run: () => scroll?.scrollBy(-10)
    }]
  }));
  return (() => {
    var _el$6 = _$createElement("box"), _el$7 = _$createElement("box"), _el$8 = _$createElement("text"), _el$9 = _$createElement("b"), _el$1 = _$createElement("text"), _el$11 = _$createElement("text");
    _$insertNode(_el$6, _el$7);
    _$insertNode(_el$6, _el$11);
    _$setProp(_el$6, "width", "100%");
    _$setProp(_el$6, "height", "100%");
    _$setProp(_el$6, "flexDirection", "column");
    _$setProp(_el$6, "paddingLeft", 2);
    _$setProp(_el$6, "paddingRight", 2);
    _$setProp(_el$6, "paddingTop", 1);
    _$setProp(_el$6, "gap", 1);
    _$insertNode(_el$7, _el$8);
    _$insertNode(_el$7, _el$1);
    _$setProp(_el$7, "flexDirection", "row");
    _$setProp(_el$7, "justifyContent", "space-between");
    _$setProp(_el$7, "flexShrink", 0);
    _$insertNode(_el$8, _el$9);
    _$insertNode(_el$9, _$createTextNode(`PI-LENS runs`));
    _$insert(_el$1, () => props.where);
    _$insert(_el$6, _$createComponent(Show, {
      get when() {
        return rows().length > 0;
      },
      get fallback() {
        return (() => {
          var _el$13 = _$createElement("text");
          _$insert(_el$13, EMPTY_STATE);
          _$effect((_$p) => _$setProp(_el$13, "fg", theme.text.muted, _$p));
          return _el$13;
        })();
      },
      get children() {
        var _el$10 = _$createElement("scrollbox");
        _$use((element) => scroll = element, _el$10);
        _$setProp(_el$10, "flexGrow", 1);
        _$setProp(_el$10, "minHeight", 0);
        _$setProp(_el$10, "verticalScrollbarOptions", {
          visible: false
        });
        _$setProp(_el$10, "horizontalScrollbarOptions", {
          visible: false
        });
        _$insert(_el$10, _$createComponent(For, {
          get each() {
            return rows();
          },
          children: (row) => (() => {
            var _el$14 = _$createElement("box"), _el$15 = _$createElement("text"), _el$16 = _$createElement("text"), _el$17 = _$createElement("text"), _el$18 = _$createElement("text"), _el$19 = _$createElement("text"), _el$21 = _$createElement("text");
            _$insertNode(_el$14, _el$15);
            _$insertNode(_el$14, _el$16);
            _$insertNode(_el$14, _el$17);
            _$insertNode(_el$14, _el$18);
            _$insertNode(_el$14, _el$19);
            _$insertNode(_el$14, _el$21);
            _$setProp(_el$14, "flexDirection", "row");
            _$setProp(_el$14, "gap", 1);
            _$setProp(_el$15, "width", 1);
            _$setProp(_el$15, "flexShrink", 0);
            _$insert(_el$15, () => row.symbol);
            _$setProp(_el$16, "width", 4);
            _$setProp(_el$16, "flexShrink", 0);
            _$insert(_el$16, () => row.language);
            _$setProp(_el$17, "flexShrink", 0);
            _$insert(_el$17, () => row.tool);
            _$setProp(_el$18, "flexShrink", 0);
            _$insert(_el$18, () => row.file);
            _$setProp(_el$19, "flexShrink", 0);
            _$insert(_el$19, () => row.result);
            _$insert(_el$14, _$createComponent(Show, {
              get when() {
                return row.reason !== undefined;
              },
              get fallback() {
                return (() => {
                  var _el$22 = _$createElement("box");
                  _$setProp(_el$22, "flexGrow", 1);
                  return _el$22;
                })();
              },
              get children() {
                var _el$20 = _$createElement("text");
                _$setProp(_el$20, "flexGrow", 1);
                _$setProp(_el$20, "minWidth", 0);
                _$setProp(_el$20, "wrapMode", "none");
                _$setProp(_el$20, "truncate", true);
                _$insert(_el$20, () => row.reason ?? "");
                _$effect((_$p) => _$setProp(_el$20, "fg", theme.text.muted, _$p));
                return _el$20;
              }
            }), _el$21);
            _$setProp(_el$21, "flexShrink", 0);
            _$insert(_el$21, () => row.time);
            _$effect((_p$) => {
              var _v$4 = colorOf(theme, row.tone), _v$5 = theme.text.muted, _v$6 = theme.text.muted, _v$7 = theme.text.muted, _v$8 = colorOf(theme, row.tone), _v$9 = theme.text.muted;
              _v$4 !== _p$.e && (_p$.e = _$setProp(_el$15, "fg", _v$4, _p$.e));
              _v$5 !== _p$.t && (_p$.t = _$setProp(_el$16, "fg", _v$5, _p$.t));
              _v$6 !== _p$.a && (_p$.a = _$setProp(_el$17, "fg", _v$6, _p$.a));
              _v$7 !== _p$.o && (_p$.o = _$setProp(_el$18, "fg", _v$7, _p$.o));
              _v$8 !== _p$.i && (_p$.i = _$setProp(_el$19, "fg", _v$8, _p$.i));
              _v$9 !== _p$.n && (_p$.n = _$setProp(_el$21, "fg", _v$9, _p$.n));
              return _p$;
            }, {
              e: undefined,
              t: undefined,
              a: undefined,
              o: undefined,
              i: undefined,
              n: undefined
            });
            return _el$14;
          })()
        }));
        return _el$10;
      }
    }), _el$11);
    _$insertNode(_el$11, _$createTextNode(`esc close \xB7 \u2191/\u2193 scroll`));
    _$setProp(_el$11, "flexShrink", 0);
    _$effect((_p$) => {
      var _v$ = theme.text.base, _v$2 = theme.text.muted, _v$3 = theme.text.muted;
      _v$ !== _p$.e && (_p$.e = _$setProp(_el$8, "fg", _v$, _p$.e));
      _v$2 !== _p$.t && (_p$.t = _$setProp(_el$1, "fg", _v$2, _p$.t));
      _v$3 !== _p$.a && (_p$.a = _$setProp(_el$11, "fg", _v$3, _p$.a));
      return _p$;
    }, {
      e: undefined,
      t: undefined,
      a: undefined
    });
    return _el$6;
  })();
}
function colorOf(theme, tone) {
  if (tone === "info")
    return theme.text.feedback.info.base;
  if (tone === "success")
    return theme.text.feedback.success.base;
  if (tone === "error")
    return theme.text.feedback.error.base;
  return theme.text.muted;
}
export {
  tui_default as default
};
