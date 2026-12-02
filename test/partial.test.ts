import assert from "node:assert/strict"
import { test } from "node:test"
import { partialDelivery } from "../src/partial.ts"

const FINDINGS = [
  "🔎 pi-lens: a.ts — 1 blocking, 0 warning(s), 0 advisory(ies)",
  "  🔴 L1 dart:return_of_invalid_type: A value of type 'bool' can't be returned from a function with return type 'int'.",
].join("\n")

test("partial coverage with findings records a finding outcome", () => {
  const delivery = partialDelivery("a.ts", "/repo", FINDINGS, 10)
  assert.equal(delivery.outcome, "findings")
  assert.equal(delivery.outcome === "findings" ? delivery.count : undefined, 1)
  assert.match(delivery.block, /\(partial coverage\)/)
  assert.match(delivery.block, /return_of_invalid_type/)
})

test("partial coverage with no findings but a note stays clean and renders the note", () => {
  const stdout = [
    "🔎 pi-lens: a.ts — 0 blocking, 0 warning(s), 0 advisory(ies)",
    "  (diagnostics are incomplete for one tool)",
  ].join("\n")
  const delivery = partialDelivery("a.ts", "/repo", stdout, 10)
  assert.equal(delivery.outcome, "clean")
  assert.ok(!("count" in delivery))
  assert.ok(delivery.block.startsWith("pi-lens findings (partial coverage) — a.ts:"))
  assert.doesNotMatch(delivery.block, /not fully checked/)
})

test("an empty partial report falls back to the not-fully-checked note", () => {
  const delivery = partialDelivery("/repo/dart/lib/bad.dart", "/repo", "", 10)
  assert.equal(delivery.outcome, "clean")
  assert.match(delivery.block, /not fully checked/)
  assert.match(delivery.block, /dart\/lib\/bad\.dart/)
  assert.doesNotMatch(delivery.block, /\/repo\//)
})
