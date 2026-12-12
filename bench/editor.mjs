// node bench/editor.mjs /path/to/reference > editor.jsonl
// Wall time seen by the local TS 6 language service. No editor UI,
// filesystem watchers, remote extension host or network is involved.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { performance } from "node:perf_hooks"
import { fileURLToPath } from "node:url"

const fixture = "packages/core/bench/types/stress.ts"
const root = process.cwd()
const file = resolve(root, fixture)
const source = readFileSync(file, "utf8")
if (process.argv[2]) {
  const base = resolve(process.argv[2])
  assert.notEqual(root, base)
  assert.equal(readFileSync(resolve(base, fixture), "utf8"), source)
  const script = fileURLToPath(import.meta.url)
  for (const [trial, first] of ["base", "candidate", "candidate", "base", "candidate", "base"].entries()) {
    const order = first === "base" ? [base, root] : [root, base]
    for (const cwd of order) {
      const result = JSON.parse(execFileSync(process.execPath, [script], { cwd, encoding: "utf8" }))
      console.log(JSON.stringify({ ...result, trial, side: cwd === root ? "candidate" : "base" }))
    }
  }
} else {
  const ts = createRequire(resolve(root, "package.json"))("typescript6")
  const config = resolve(root, "packages/core/bench/types/tsconfig.json")
  const raw = ts.readConfigFile(config, ts.sys.readFile)
  assert.equal(raw.error, undefined)
  const project = ts.parseJsonConfigFileContent(raw.config, ts.sys, resolve(config, ".."), {}, config)
  assert.deepEqual(project.errors, [])
  const snapshots = new Map()
  let version = 0
  let text = source
  let snapshot = ts.ScriptSnapshot.fromString(source)
  const host = {
    ...ts.sys,
    getDefaultLibFileName: ts.getDefaultLibFilePath,
    getCompilationSettings: () => project.options,
    getScriptFileNames: () => project.fileNames,
    getScriptVersion: name => name === file ? String(version) : "0",
    getScriptSnapshot(name) {
      if (name === file) return snapshot
      if (!snapshots.has(name)) {
        const content = ts.sys.readFile(name)
        if (content !== undefined) snapshots.set(name, ts.ScriptSnapshot.fromString(content))
      }
      return snapshots.get(name)
    },
    useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames
  }
  const service = ts.createLanguageService(host)
  const begin = performance.now()
  assert.deepEqual(service.getSemanticDiagnostics(file), [])
  const coldMs = performance.now() - begin
  const editMs = []
  const hoverMs = []
  const completionMs = []
  const token = "v28: 15"
  const edit = source.lastIndexOf(token)
  assert(edit > 0)
  const pos = source.lastIndexOf("runtime.tick(") + "runtime.".length
  assert(pos > edit)
  for (let i = 0; i < 3; i++) {
    text = source.slice(0, edit) + (i % 2 ? token : "v28: 16") + source.slice(edit + token.length)
    const previous = snapshot
    snapshot = ts.ScriptSnapshot.fromString(text)
    const change = ts.createTextChangeRange(ts.createTextSpan(edit + token.length - 1, 1), 1)
    snapshot.getChangeRange = old => old === previous ? change : undefined
    version++
    const start = performance.now()
    const diagnostics = service.getSemanticDiagnostics(file)
    const checked = performance.now()
    const hover = service.getQuickInfoAtPosition(file, pos + 1)
    const hovered = performance.now()
    const completion = service.getCompletionsAtPosition(file, pos, {})
    const completed = performance.now()
    assert.deepEqual(diagnostics, [])
    assert(ts.displayPartsToString(hover?.displayParts).includes("tick"))
    assert(completion?.entries.some(entry => entry.name === "tick"))
    editMs.push(checked - start)
    hoverMs.push(hovered - checked)
    completionMs.push(completed - hovered)
  }
  console.log(JSON.stringify({ typescript: ts.version, coldMs, editMs, hoverMs, completionMs, memory: process.memoryUsage() }))
  service.dispose()
}
