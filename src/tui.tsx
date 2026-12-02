/**
 * TUI surface for pi-lens run metrics.
 *
 * The sidebar block shows one row per file per lane (capped, with an overflow
 * line); `/pilens-runs` opens the full retained history. Both read one merged
 * store fed by two sources: live RPC events/snapshot and the bridge's atomic
 * state file. The merge is by record id, so a channel outage or a late file
 * write cannot duplicate rows.
 */

import type { ScrollBoxRenderable } from "@opentui/core"
import type { Plugin } from "@opencode/plugin/tui"
import type { PanelInput } from "@opencode/plugin/tui/context"
import { createMemo, createSignal, For, Show } from "solid-js"
import { RunsRpc } from "./rpc.ts"
import { type RunRecord, mergeRunRecords, restoreRunRecords } from "./runs.ts"
import { EMPTY_STATE, historyRows, latestRows, type RunTone, sidebarText } from "./runs-view.ts"
import { readRunsFile, runsFilePath } from "./runs-file.ts"

const PANEL = "pilens-runs"
const REFRESH_MS = 1_000

export default {
  id: "pi-lens.runs",
  setup(context) {
    const [records, setRecords] = createSignal<readonly RunRecord[]>([])
    const directory = context.location?.directory ?? ""
    const where = directory.length > 0 ? context.ui.format.path(directory) : "this location"
    const file = runsFilePath()
    let disposed = false

    const merge = (incoming: readonly RunRecord[]) => {
      if (disposed || incoming.length === 0) return
      setRecords((current) => mergeRunRecords(current, incoming))
    }

    const refresh = async () => {
      const next = await readRunsFile(file, directory)
      if (next !== undefined) merge(next)
    }

    void refresh()
    const timer = setInterval(() => {
      void refresh()
    }, REFRESH_MS)

    let off: (() => void) | undefined
    try {
      const rpc = context.client.rpc(RunsRpc)
      off = rpc.events.on("run", (event) => {
        merge(restoreRunRecords([event.data], directory.length > 0 ? directory : undefined))
      })
      const scoped = directory.length > 0 ? { location: { directory } } : undefined
      void rpc
        .snapshot({ directory }, scoped === undefined ? undefined : scoped)
        .then((value) => merge(restoreRunRecords(value, directory.length > 0 ? directory : undefined)))
        .catch(() => undefined)
    } catch {
      // The file poll is the fallback; an unavailable RPC channel is not an error.
    }

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "pilens.runs.open",
          title: "Show pi-lens runs",
          description: "Recent pi-lens analysis activity for this directory",
          group: "PI-LENS",
          palette: true,
          slash: { name: PANEL },
          run() {
            if (context.ui.panel.current()?.name === PANEL) {
              context.ui.panel.close()
              return
            }
            const opened = context.ui.panel.open(PANEL, { presentation: "fullscreen" })
            if (!opened) context.ui.toast.show({ message: "Open a session first", variant: "warning" })
          },
        },
      ],
    }))

    context.ui.slot({
      append: "sidebar.content",
      render: () => <Sidebar context={context} records={records} />,
    })

    context.ui.slot({
      append: "session.panel",
      render: (panel) => (
        <Show when={panel.name === PANEL}>
          <RunsPanel context={context} panel={panel} records={records} where={where} />
        </Show>
      ),
    })

    return () => {
      disposed = true
      clearInterval(timer)
      off?.()
    }
  },
} satisfies Plugin.Definition

function Sidebar(props: { context: Plugin.Context; records: () => readonly RunRecord[] }) {
  const rows = createMemo(() => latestRows(props.records()))
  const theme = props.context.theme
  return (
    <Show when={rows().length > 0}>
      <box>
        <text fg={theme.text.base}>
          <b>PI-LENS</b>
        </text>
        <For each={rows()}>
          {(row) => (
            <text fg={colorOf(theme, row.tone)} wrapMode="none" truncate>
              {sidebarText(row)}
            </text>
          )}
        </For>
      </box>
    </Show>
  )
}

function RunsPanel(props: {
  context: Plugin.Context
  panel: PanelInput
  records: () => readonly RunRecord[]
  where: string
}) {
  const rows = createMemo(() => historyRows(props.records()))
  const theme = props.context.theme
  let scroll: ScrollBoxRenderable | undefined

  props.context.keymap.layer(() => ({
    enabled: () => props.panel.focused,
    commands: [
      { id: "pilens.runs.close", bind: "escape", run: () => props.panel.close() },
      { id: "pilens.runs.down", bind: "down", run: () => scroll?.scrollBy(1) },
      { id: "pilens.runs.up", bind: "up", run: () => scroll?.scrollBy(-1) },
      { id: "pilens.runs.page.down", bind: "pagedown", run: () => scroll?.scrollBy(10) },
      { id: "pilens.runs.page.up", bind: "pageup", run: () => scroll?.scrollBy(-10) },
    ],
  }))

  return (
    <box
      width="100%"
      height="100%"
      flexDirection="column"
      paddingLeft={2}
      paddingRight={2}
      paddingTop={1}
      gap={1}
    >
      <box flexDirection="row" justifyContent="space-between" flexShrink={0}>
        <text fg={theme.text.base}>
          <b>PI-LENS runs</b>
        </text>
        <text fg={theme.text.muted}>{props.where}</text>
      </box>
      <Show when={rows().length > 0} fallback={<text fg={theme.text.muted}>{EMPTY_STATE}</text>}>
        <scrollbox
          ref={(element: ScrollBoxRenderable) => (scroll = element)}
          flexGrow={1}
          minHeight={0}
          verticalScrollbarOptions={{ visible: false }}
          horizontalScrollbarOptions={{ visible: false }}
        >
          <For each={rows()}>
            {(row) => (
              <box flexDirection="row" gap={1}>
                <text fg={colorOf(theme, row.tone)} width={1} flexShrink={0}>
                  {row.symbol}
                </text>
                <text fg={theme.text.muted} width={4} flexShrink={0}>
                  {row.language}
                </text>
                <text fg={theme.text.muted} flexShrink={0}>
                  {row.tool}
                </text>
                <text fg={theme.text.muted} flexShrink={0}>
                  {row.file}
                </text>
                <text fg={colorOf(theme, row.tone)} flexShrink={0}>
                  {row.result}
                </text>
                <Show when={row.reason !== undefined} fallback={<box flexGrow={1} />}>
                  <text fg={theme.text.muted} flexGrow={1} minWidth={0} wrapMode="none" truncate>
                    {row.reason ?? ""}
                  </text>
                </Show>
                <text fg={theme.text.muted} flexShrink={0}>
                  {row.time}
                </text>
              </box>
            )}
          </For>
        </scrollbox>
      </Show>
      <text fg={theme.text.muted} flexShrink={0}>
        esc close · ↑/↓ scroll
      </text>
    </box>
  )
}

function colorOf(theme: Plugin.Context["theme"], tone: RunTone) {
  if (tone === "info") return theme.text.feedback.info.base
  if (tone === "success") return theme.text.feedback.success.base
  if (tone === "error") return theme.text.feedback.error.base
  return theme.text.muted
}
