import assert from "node:assert/strict"
import { test } from "node:test"
import { editedFiles } from "../src/files.ts"

test("edit still reads input.path", () => {
  assert.deepEqual(editedFiles({ tool: "edit", input: { path: "src/a.ts" }, output: {} }), [
    "src/a.ts",
  ])
})

test("write still reads input.path", () => {
  assert.deepEqual(editedFiles({ tool: "write", input: { path: "src/a.ts" }, output: {} }), [
    "src/a.ts",
  ])
})

test("patch reads legacy output.applied and filters deletes", () => {
  const files = editedFiles({
    tool: "patch",
    input: {},
    output: {
      applied: [
        { type: "add", target: "a.ts" },
        { type: "delete", target: "b.ts" },
      ],
    },
  })
  assert.deepEqual(files, ["a.ts"])
})

test("patch reads OpenCode 2.4.3 metadata.files and filters deletes", () => {
  const files = editedFiles({
    tool: "patch",
    input: {},
    output: {},
    metadata: {
      files: [
        { status: "added", file: "a.ts" },
        { status: "deleted", file: "b.ts" },
        { status: "modified", file: "c.ts" },
      ],
    },
  })
  assert.deepEqual(files, ["a.ts", "c.ts"])
})

test("patch unions legacy and metadata targets, deduped and delete-free", () => {
  const files = editedFiles({
    tool: "patch",
    input: {},
    output: { applied: [{ type: "update", target: "a.ts" }] },
    metadata: {
      files: [
        { status: "modified", file: "a.ts" },
        { status: "deleted", file: "b.ts" },
        { status: "added", file: "c.ts" },
      ],
    },
  })
  assert.deepEqual(files, ["a.ts", "c.ts"])
})

test("patch ignores an empty metadata file value", () => {
  const files = editedFiles({
    tool: "patch",
    input: {},
    output: {},
    metadata: {
      files: [
        { status: "modified", file: "" },
        { status: "added", file: "c.ts" },
      ],
    },
  })
  assert.deepEqual(files, ["c.ts"])
})

test("patch with neither carrier reports no files", () => {
  assert.deepEqual(editedFiles({ tool: "patch", input: {}, output: {} }), [])
})
