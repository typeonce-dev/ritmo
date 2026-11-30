/**
 * Simulation coverage for the `ritmo-devtools lint` CLI (Node only): which
 * modules the simulation loads that the oxlint simulation rules
 * (`ritmo/keep-simulation-headless` and its neighbours) do not cover.
 *
 * @internal
 */
import { readFileSync, realpathSync } from "node:fs"
import * as Module from "node:module"
import { dirname, isAbsolute, join, matchesGlob, relative, sep } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const configName = ".oxlintrc.json"
const rule = "ritmo/keep-simulation-headless"
const pluginPackage = "@typeonce/oxlint-plugin-ritmo"

/** Starts recording every `file:` module Node loads from now on. `undefined` when this Node has no `module.registerHooks` (before 22.15). */
export const recordLoads = (): (() => ReadonlyArray<string>) | undefined => {
  if (typeof Module.registerHooks !== "function") return undefined
  const urls = new Set<string>()
  Module.registerHooks({
    load: (url, context, nextLoad) => {
      if (url.startsWith("file:")) urls.add(url)
      return nextLoad(url, context)
    }
  })
  return () => [...urls]
}

/**
 * One `ritmo/*` rule the installed plugin has, and where it belongs in the
 * config (the plugin's `ruleScopes`; `undefined` from a plugin that does not
 * export them).
 */
export interface InstalledRule {
  readonly name: string
  readonly scope: "simulation" | "everywhere" | undefined
}

/** Resolves `@typeonce/oxlint-plugin-ritmo` from `cwd` (or this workspace) and returns its `ritmo/*` rules, sorted by name. */
export const installedRules = async (cwd: string): Promise<ReadonlyArray<InstalledRule> | undefined> => {
  const here = fileURLToPath(import.meta.url)
  const candidates = [
    join(cwd, "package.json"),
    here,
    join(dirname(here), "../../../../package.json")
  ]
  for (const from of candidates) {
    try {
      const pkgPath = Module.createRequire(from).resolve(`${pluginPackage}/package.json`)
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
        readonly exports?: { readonly "."?: string | { readonly import?: string } }
      }
      const rootExport = pkg.exports?.["."]
      const entry = typeof rootExport === "string" ? rootExport : rootExport?.import
      if (entry === undefined) continue
      const mod = (await import(pathToFileURL(join(dirname(pkgPath), entry)).href)) as {
        readonly default?: { readonly rules?: Record<string, unknown> }
        readonly ruleScopes?: Record<string, unknown>
      }
      const rules = mod.default?.rules
      if (rules !== undefined && typeof rules === "object") {
        return Object.keys(rules).sort().map((name) => {
          const scope = mod.ruleScopes?.[name]
          return { name: `ritmo/${name}`, scope: scope === "simulation" || scope === "everywhere" ? scope : undefined }
        })
      }
    } catch {
      // Try next resolution anchor.
    }
  }
  return undefined
}

export type Coverage =
  | { readonly checked: false; readonly reason: string; readonly missingRules: ReadonlyArray<InstalledRule> }
  | { readonly checked: true; readonly uncovered: ReadonlyArray<string>; readonly missingRules: ReadonlyArray<InstalledRule> }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** Removes `//` and `/* *\/` comments outside strings, then trailing commas before `}` or `]`. */
const stripJsonc = (text: string): string => {
  let out = ""
  let index = 0
  while (index < text.length) {
    const char = text[index]!
    if (char === "\"") {
      let end = index + 1
      while (end < text.length && text[end] !== "\"") end += text[end] === "\\" ? 2 : 1
      out += text.slice(index, end + 1)
      index = end + 1
    } else if (char === "/" && text[index + 1] === "/") {
      while (index < text.length && text[index] !== "\n") index++
    } else if (char === "/" && text[index + 1] === "*") {
      const end = text.indexOf("*/", index + 2)
      index = end === -1 ? text.length : end + 2
    } else {
      out += char
      index++
    }
  }
  return out.replace(/("(?:[^"\\]|\\.)*")|,(\s*[}\]])/g, (match, string: string | undefined, close: string | undefined) =>
    string !== undefined ? match : close!)
}

/** `true` on, `false` off, `undefined` when the value does not set the rule. */
const severity = (value: unknown): boolean | undefined => {
  const level = Array.isArray(value) ? value[0] : value
  if (level === "error" || level === "warn" || level === 1 || level === 2) return true
  if (level === "off" || level === 0) return false
  return undefined
}

const globs = (value: unknown): ReadonlyArray<string> =>
  Array.isArray(value) ? value.filter((glob): glob is string => typeof glob === "string") : []

const matches = (file: string, patterns: ReadonlyArray<string>): boolean =>
  patterns.some((pattern) => matchesGlob(file, pattern))

const configuredRitmoRules = (config: Record<string, unknown>): Set<string> => {
  const configured = new Set<string>()
  const collect = (rules: unknown): void => {
    if (!isRecord(rules)) return
    for (const [name, value] of Object.entries(rules)) {
      if (name.startsWith("ritmo/") && severity(value) !== undefined) configured.add(name)
    }
  }
  collect(config["rules"])
  for (const override of Array.isArray(config["overrides"]) ? config["overrides"] : []) {
    if (isRecord(override)) collect(override["rules"])
  }
  return configured
}

const usesRitmoPlugin = (config: Record<string, unknown>, configured: ReadonlySet<string>): boolean => {
  if (configured.size > 0) return true
  const plugins = config["jsPlugins"]
  return Array.isArray(plugins) && plugins.some((entry) =>
    entry === pluginPackage || (isRecord(entry) && entry["specifier"] === pluginPackage)
  )
}

/**
 * Reads `.oxlintrc.json` in `cwd` and returns the loaded modules inside its
 * directory (outside `node_modules`, not the entry) where `ritmo/keep-simulation-headless`
 * is not on, as posix paths relative to the config, sorted, plus any installed
 * `ritmo/*` rules omitted from the config.
 */
export const check = (
  cwd: string,
  entry: string,
  loaded: ReadonlyArray<string>,
  knownRules?: ReadonlyArray<InstalledRule>
): Coverage => {
  const configPath = join(cwd, configName)
  let text: string
  try {
    text = readFileSync(configPath, "utf8")
  } catch {
    return { checked: false, reason: `no ${configName} in ${cwd}`, missingRules: [] }
  }
  let config: unknown
  try {
    config = JSON.parse(stripJsonc(text))
  } catch {
    return { checked: false, reason: `${configName} is not valid JSON with comments`, missingRules: [] }
  }
  if (!isRecord(config)) return { checked: false, reason: `${configName} is not an object`, missingRules: [] }
  if (config["extends"] !== undefined) return { checked: false, reason: `${configName} uses "extends", which this check does not follow`, missingRules: [] }
  const configured = configuredRitmoRules(config)
  const missingRules = knownRules !== undefined && usesRitmoPlugin(config, configured)
    ? knownRules.filter((known) => !configured.has(known.name))
    : []
  const topLevel = isRecord(config["rules"]) ? severity(config["rules"][rule]) : undefined
  const overrides = (Array.isArray(config["overrides"]) ? config["overrides"] : []).filter(isRecord).map((override) => ({
    files: globs(override["files"]),
    setting: isRecord(override["rules"]) ? severity(override["rules"][rule]) : undefined
  }))
  if (topLevel !== true && !overrides.some((override) => override.setting === true)) {
    return { checked: false, reason: `no rules in ${configName} turn on ${rule}`, missingRules }
  }
  const ignored = globs(config["ignorePatterns"])
  const root = realpathSync(dirname(configPath))
  const entryPath = realpathSync(entry)
  const uncovered = new Set<string>()
  for (const url of loaded) {
    let file: string
    try {
      file = realpathSync(fileURLToPath(url))
    } catch {
      continue
    }
    const path = relative(root, file)
    if (file === entryPath || path === "" || path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path)) continue
    const posix = path.split(sep).join("/")
    if (posix.split("/").includes("node_modules")) continue
    let on = topLevel === true
    for (const override of overrides) {
      if (override.setting !== undefined && matches(posix, override.files)) on = override.setting
    }
    if (!on || matches(posix, ignored)) uncovered.add(posix)
  }
  return { checked: true, uncovered: [...uncovered].sort(), missingRules }
}

/** The CLI text for a coverage result: uncovered modules, missing plugin rules, or why coverage was skipped. */
export const format = (coverage: Coverage): string => {
  const blocks: Array<string> = []
  if (!coverage.checked) {
    blocks.push(`simulation coverage not checked: ${coverage.reason}`)
  } else {
    for (const file of coverage.uncovered) {
      blocks.push(
        `uncovered-simulation-module  ${file}\n`
        + `  The simulation loads this file, but the simulation rules in ${configName} do not cover it.\n`
        + `  Add it to the simulation override's "files", or stop importing values from it.\n`
        + `  A host module (render, input glue) imported at the top of the lint entry is loaded too: import it inside lintTarget instead.`
      )
    }
  }
  for (const missing of coverage.missingRules) {
    const where = missing.scope === "simulation"
      ? `to the "rules" of the overrides entry whose "files" list the game's simulation (it is a simulation rule: host, render, and tool files may do what it reports)`
      : missing.scope === "everywhere"
        ? `to the top-level "rules" (it checks every file)`
        : `(its README's Setup says whether it goes in the top-level "rules" or the simulation override)`
    blocks.push(
      `missing-oxlint-rule  ${missing.name}\n`
      + `  ${pluginPackage} ships this rule, but ${configName} does not configure it.\n`
      + `  Add "${missing.name}": "error" ${where} in ${configName}.`
    )
  }
  return blocks.join("\n")
}
