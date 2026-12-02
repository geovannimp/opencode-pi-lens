import assert from "node:assert/strict"
import { test } from "node:test"
import { parseReport, renderReport } from "../src/report.ts"

const OUTPUT = [
  "🔎 pi-lens: a.ts — 1 blocking, 0 warning(s), 0 advisory(ies)",
  "  🔴 L1 dart:return_of_invalid_type: A value of type 'bool' can't be returned from a function with return type 'int'.",
].join("\n")

test("partial coverage is labelled in the heading and keeps the findings", () => {
  const block = renderReport(parseReport(OUTPUT), 10, { partial: true })
  assert.ok(block?.startsWith("pi-lens findings (partial coverage) — a.ts:"))
  assert.match(block ?? "", /return_of_invalid_type/)
})

test("a full report keeps the plain heading", () => {
  const block = renderReport(parseReport(OUTPUT), 10)
  assert.ok(block?.startsWith("pi-lens findings — a.ts:"))
})

test("an empty report stays silent even when coverage is partial", () => {
  assert.equal(renderReport(parseReport(""), 10, { partial: true }), undefined)
})
