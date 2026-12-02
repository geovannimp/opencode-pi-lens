/**
 * Delivery decision for one partial-coverage report.
 *
 * pi-lens reports a partial analysis through a synthetic notice in the CLI
 * output; the bridge must disclose it rather than dropping the whole report.
 * Keeping the decision here lets the ledger outcome, the rendered block, and
 * the zero-finding fallback be tested without running an analyzer.
 */

import { display } from "./files.ts"
import { parseReport, renderReport } from "./report.ts"

export type PartialDelivery =
  | { readonly outcome: "findings"; readonly count: number; readonly block: string }
  | { readonly outcome: "clean"; readonly block: string }

export function partialDelivery(
  file: string,
  directory: string,
  stdout: string,
  maxFindings: number,
): PartialDelivery {
  const report = parseReport(stdout)
  const count = report.findings.length + report.hidden
  const rendered = renderReport(report, maxFindings, { partial: true })
  const block =
    rendered ??
    `pi-lens: ${display(directory, file)} not fully checked — diagnostics are incomplete (no findings reported).`
  return count > 0 ? { outcome: "findings", count, block } : { outcome: "clean", block }
}
