/**
 * Parses `pi-lens-analyze` stdout and renders the block appended to an edit's
 * tool result.
 *
 * The binary's contract (mcp/analyze-cli.ts `formatReport`):
 *
 *   🔎 pi-lens: <path> — N blocking, M warning(s), K advisory(ies)
 *     🔴 L12 rule: message
 *     ⚠ L34 tool: message
 *     … N more
 *     (note)
 *
 * It prints nothing for a clean file and caps its own list at 30 findings.
 * Unrecognized lines are preserved verbatim so a format change cannot silently
 * drop evidence.
 */

export interface Finding {
  readonly severity: "blocking" | "warning"
  readonly line?: number
  readonly label: string
  readonly message: string
}

export interface Report {
  readonly file?: string
  readonly counts?: string
  readonly findings: readonly Finding[]
  /** Findings the binary itself did not print (it stops at 30). */
  readonly hidden: number
  readonly notes: readonly string[]
  readonly extras: readonly string[]
}

const HEADER = /^🔎 pi-lens: (.+?) — (.+)$/
const FINDING = /^ {2}(🔴|⚠) L(\d+|\?) (.+?): (.*)$/
const MORE = /^ {2}… (\d+) more$/
const NOTE = /^ {2}\((.+)\)$/
const MAX_BLOCK_CHARS = 4_000

export function parseReport(stdout: string): Report {
  let file: string | undefined
  let counts: string | undefined
  let hidden = 0
  const findings: Finding[] = []
  const notes: string[] = []
  const extras: string[] = []

  for (const line of stdout.split("\n")) {
    if (line.trim().length === 0) continue
    const header = HEADER.exec(line)
    if (header) {
      file = header[1]
      counts = header[2]
      continue
    }
    const finding = FINDING.exec(line)
    if (finding) {
      findings.push({
        severity: finding[1] === "🔴" ? "blocking" : "warning",
        ...(finding[2] === "?" ? {} : { line: Number(finding[2]) }),
        label: finding[3] ?? "pi-lens",
        message: finding[4] ?? "",
      })
      continue
    }
    const more = MORE.exec(line)
    if (more) {
      hidden += Number(more[1])
      continue
    }
    const note = NOTE.exec(line)
    if (note) {
      notes.push(note[1] ?? "")
      continue
    }
    extras.push(line.trim())
  }

  return {
    ...(file === undefined ? {} : { file }),
    ...(counts === undefined ? {} : { counts }),
    findings,
    hidden,
    notes,
    extras,
  }
}

/**
 * Returns the injection block, or `undefined` when the report carries nothing
 * worth saying. A clean file reaches this function as empty stdout, which is
 * the one case that must stay silent.
 */
export function renderReport(
  report: Report,
  maxFindings: number,
  options?: { readonly partial?: boolean },
): string | undefined {
  if (report.findings.length === 0 && report.notes.length === 0 && report.extras.length === 0)
    return undefined

  const label = options?.partial === true ? "pi-lens findings (partial coverage)" : "pi-lens findings"
  const heading = report.file === undefined ? label : `${label} — ${report.file}`
  const lines = [report.counts === undefined ? heading : `${heading}: ${report.counts}`]

  const shown = report.findings.slice(0, Math.max(0, maxFindings))
  for (const finding of shown) {
    const marker = finding.severity === "blocking" ? "🔴" : "⚠"
    const location = finding.line === undefined ? "" : ` L${finding.line}`
    lines.push(`  ${marker}${location} (${finding.label}): ${finding.message}`)
  }

  const omitted = report.findings.length - shown.length + report.hidden
  if (omitted > 0) lines.push(`  … ${omitted} more finding(s); run pilens_analyze for the full list.`)

  for (const note of report.notes) lines.push(`  (${note})`)
  for (const extra of report.extras) lines.push(`  ${extra}`)

  const block = lines.join("\n")
  if (block.length <= MAX_BLOCK_CHARS) return block
  return `${block.slice(0, MAX_BLOCK_CHARS)}\n  … (truncated)`
}
