/**
 * Verifies the published shape of every package, the way a user installs it.
 *
 * 1. Builds the packages from a clean `dist`.
 * 2. Packs each one with `pnpm pack`, which applies `publishConfig` and turns
 *    `workspace:` ranges into real versions.
 * 3. Installs the tarballs into a fresh consumer project outside the
 *    workspace (internal dependencies are overridden to the tarballs, since
 *    the new version is not on npm yet).
 * 4. Type-checks a consumer file with `skipLibCheck: false` under
 *    `moduleResolution: nodenext` with TypeScript 7 and 6, runs it with
 *    plain Node, and checks that `internal/*` paths are not exported.
 * 5. Runs oxlint with the published plugin over a file that breaks its rules.
 * 6. Runs the published `ritmo-tools` CLI, and checks the core package ships
 *    the skills that point agents at it.
 *
 *   pnpm pack:check
 */
import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("..", import.meta.url))
const packages = ["core", "math", "browser", "render", "pixi", "netcode", "devtools", "oxlint-plugin", "tools"] as const
/** Packages that publish a command line and no modules: no `index`, and no source. */
const commandLineOnly = new Set<string>(["tools"])

const run = (command: string, args: ReadonlyArray<string>, cwd: string): string =>
  execFileSync(command, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] })

const step = (message: string) => console.log(`\n> ${message}`)

step("build")
run("pnpm", ["build"], root)

const work = mkdtempSync(path.join(os.tmpdir(), "ritmo-pack-"))
const tarballs = path.join(work, "tarballs")
mkdirSync(tarballs)

step("pack")
const tarballByName = new Map<string, string>()
for (const directory of packages) {
  const packageRoot = path.join(root, "packages", directory)
  const manifest = JSON.parse(readFileSync(path.join(packageRoot, "package.json"), "utf8")) as { readonly name: string }
  const before = new Set(readdirSync(tarballs))
  run("pnpm", ["pack", "--pack-destination", tarballs], packageRoot)
  const created = readdirSync(tarballs).find((file) => !before.has(file))
  if (created === undefined) throw new Error(`pnpm pack produced no tarball for ${manifest.name}`)
  tarballByName.set(manifest.name, path.join(tarballs, created))
  const listing = run("tar", ["-tzf", path.join(tarballs, created)], work).split("\n")
  const shipped = commandLineOnly.has(directory)
    ? ["package/LICENSE", "package/README.md", "package/CHANGELOG.md", "package/dist/cli.js", "package/dist/pixel/page/index.html", "package/dist/sound/page/index.html", "package/dist/music/page/index.html", "package/dist/fx/page/index.html"]
    : ["package/LICENSE", "package/README.md", "package/CHANGELOG.md", "package/dist/index.js", "package/dist/index.d.ts", "package/src/index.ts"]
  for (const required of shipped) {
    if (!listing.includes(required)) throw new Error(`${manifest.name} tarball is missing ${required}`)
  }
  if (listing.some((file) => file.includes("/test/") || file.includes("tsbuildinfo"))) {
    throw new Error(`${manifest.name} tarball contains test or build-info files`)
  }
  if (directory === "core") {
    for (const required of ["package/skills/ritmo/SKILL.md", "package/skills/ritmo/playbooks/mechanic.md", "package/skills/ritmo/references/spatial-grid.ts", "package/skills/ritmo/playbooks/languages.md", "package/skills/ritmo/references/wording.ts", "package/skills/ritmo-prototype/SKILL.md", "package/skills/ritmo-onboarding/SKILL.md", "package/skills/ritmo-polish/SKILL.md", "package/skills/ritmo-pixel-art/SKILL.md", "package/skills/ritmo-sounds/SKILL.md", "package/skills/ritmo-music/SKILL.md", "package/skills/ritmo-fx/SKILL.md", "package/SETUP.md"]) {
      if (!listing.includes(required)) throw new Error(`${manifest.name} tarball is missing ${required}`)
    }
    for (const repoOnly of ["PROTOTYPE.md", "ONBOARDING.md", "POLISH.md", "FX.md", "PIXEL-ART.md"]) if (listing.includes(`package/${repoOnly}`)) throw new Error(`${manifest.name} tarball contains the repo-only ${repoOnly}`)
    if (listing.some((file) => file.startsWith("package/genres/"))) throw new Error(`${manifest.name} tarball contains the repo-only genres/`)
  }
  if (commandLineOnly.has(directory) && listing.some((file) => file.startsWith("package/src/") || file.startsWith("package/bin/") || file.startsWith("package/dist/pixel/ui/") || file.startsWith("package/dist/pixel/review/") || file.startsWith("package/dist/sound/ui/") || file.startsWith("package/dist/music/ui/") || file.startsWith("package/dist/fx/ui/"))) {
    throw new Error(`${manifest.name} tarball contains its source, its in-repo launcher, or the website's page`)
  }
  if (directory === "pixi" && listing.some((file) => /\/(NodeRegistry|RenderSync)\.(ts|js|d\.ts)$/.test(file))) {
    throw new Error("Pixi tarball contains removed compatibility modules")
  }
  const packed = JSON.parse(run("tar", ["-xzOf", path.join(tarballs, created), "package/package.json"], work)) as {
    readonly exports: Record<string, unknown>
    readonly dependencies?: Record<string, string>
  }
  if (JSON.stringify(packed.exports).includes("./src/")) throw new Error(`${manifest.name} publishes source exports`)
  for (const [dependency, range] of Object.entries(packed.dependencies ?? {})) {
    if (range.startsWith("workspace:")) throw new Error(`${manifest.name} publishes ${dependency}@${range}`)
  }
  console.log(`${manifest.name}: ${created}`)
}

step("install into a consumer project")
const consumer = path.join(work, "consumer")
mkdirSync(consumer)
const fileSpec = (name: string) => `file:${tarballByName.get(name)!}`
writeFileSync(path.join(consumer, "package.json"), JSON.stringify({
  name: "ritmo-consumer",
  private: true,
  type: "module",
  dependencies: Object.fromEntries([...tarballByName.keys()].map((name) => [name, fileSpec(name)])),
  overrides: Object.fromEntries([...tarballByName.keys()].map((name) => [name, fileSpec(name)]))
}, null, 2))
run("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], consumer)

writeFileSync(path.join(consumer, "tsconfig.json"), JSON.stringify({
  compilerOptions: {
    target: "ES2022",
    module: "NodeNext",
    moduleResolution: "NodeNext",
    strict: true,
    exactOptionalPropertyTypes: true,
    noEmit: true,
    skipLibCheck: false,
    types: []
  },
  include: ["main.ts"]
}, null, 2))

const program = `
import { Clock, Debug, Descriptor, Entity, FixedLoop, HostClock, Ops, Random, Schema, Snapshot } from "@typeonce/ritmo"
import * as Result from "@typeonce/ritmo/Result"
import { Angle, Collide2, FlowField, Segment2, Vec2 } from "@typeonce/ritmo-math"
import { BrowserHostClock, BrowserTickSource, Controls, Keyboard } from "@typeonce/ritmo-browser"
import * as Browser from "@typeonce/ritmo-browser"
import { NodeRegistry } from "@typeonce/ritmo-render"
import { PixiNodeRegistry } from "@typeonce/ritmo-pixi"
import * as Pixi from "@typeonce/ritmo-pixi"
import { Desync, Determinism, Session } from "@typeonce/ritmo-devtools"
import { MemoryNetworkLink, Netcode, WebSocketNetworkLink } from "@typeonce/ritmo-netcode"

const step = Clock.hz(60)
const Time = Clock.resource("Consumer/Time", step)
const SimRoot = Schema.defineRoot("Consumer/Sim")
const Sim = Schema.bind(Schema.fragment({ resources: { Time } }), SimRoot)
const AdvanceTime = Clock.system(Sim, { name: "Consumer/AdvanceTime", resource: Time })
const repeated = Determinism.check(({ hostClock }) => {
  const made = Sim.Runtime.make({ services: Sim.Runtime.services(), resources: { Time: Clock.start(step) }, debug: Debug.enable({ hostClock }) })
  if (!made.ok) throw new Error("initial clock must be valid")
  return { runtime: made.value, schedules: { update: Sim.Schedule(AdvanceTime) } }
}, { schedule: "update", frames: Clock.duration(step, 0.5).steps, hostClock: HostClock.test() })
if (!repeated.ok) throw new Error(JSON.stringify(repeated))

const Seed = Descriptor.ConstructedComponent(Random.codec)("Consumer/Seed")
const Root = Schema.defineRoot("Consumer")
const Game = Schema.bind(Schema.fragment({ components: { Seed } }), Root)
const Spawn = Game.System("Consumer/Spawn", { commands: Game.System.commands(Game.System.spawns(Seed)) }, ({ commands }) => {
  const draft = Game.Command.spawn(Game.Command.entryRaw(Seed, 7))
  if (draft.ok) commands.spawn(draft.value)
})
const hostClock = HostClock.test()
const runtime = Game.Runtime.make({ services: Game.Runtime.services(), debug: Debug.enable({ hostClock }) }).value
const session = Session.make(runtime, { hostClock, schedules: { setup: Game.Schedule(Spawn, Game.Schedule.applyDeferred()) } })
const ran = session.run("setup")
const controls = Controls.actions({ buttons: ["jump"] }).merge({ keyboard: Keyboard.scripted({ jump: [" "] }, [{ frame: 0, press: ["jump"] }]) })
const registry = NodeRegistry.make<string>({ attach: () => {}, detach: () => {} })
interface PixiNode { destroy(): void; addChild(child: PixiNode): void; removeChild(child: PixiNode): void }
const sprites = PixiNodeRegistry.make<PixiNode>({ addChild: () => {}, removeChild: () => {} })
const field = FlowField.make(8)
if (field.ok) field.value.setWalls([{ minX: 0, minY: 0, maxX: 16, maxY: 4 }], 1)
const moved = Collide2.moveCircle({ x: 0, y: 10 }, { x: 0, y: -20 }, 2, { boxes: [{ minX: -8, minY: 0, maxX: 8, maxY: 4 }], segments: [Segment2.between({ x: 20, y: 0 }, { x: 30, y: 10 })] })
if (BrowserHostClock.make({ performance: { now: () => 7 } }).now() !== 7) throw new Error("BrowserHostClock misbehaves when packed")
const frames: Array<(timestamp: number) => void> = []
let loopUpdates = 0
const loop = FixedLoop.start({
  source: BrowserTickSource.make({ requestAnimationFrame: (callback) => frames.push(callback), cancelAnimationFrame: () => {} }),
  step: Clock.hz(100),
  maxFrameSeconds: 0.1,
  maxStepsPerFrame: 5,
  update: () => { loopUpdates += 1; return Result.success(undefined) },
  render: () => {},
  onFailure: () => {}
})
frames.shift()?.(0)
frames.shift()?.(20)
if (!loop.ok || loopUpdates !== 2) throw new Error("FixedLoop with BrowserTickSource misbehaves when packed")
loop.value.stop()
if ("FixedLoop" in Browser) throw new Error("Browser publishes the moved FixedLoop")
if (!moved.blocked || !field.ok || FlowField.make(0).ok || Angle.wrap(Math.PI) !== -Math.PI || Vec2.angle({ x: 0, y: 0 }) !== 0 || Random.make(42).next() !== 0.6011037519201636 || Ops.hypot(3, 4) !== 5 || Ops.sin(0) !== 0) throw new Error("math helpers misbehave when packed")
if ("NodeRegistry" in Pixi || "RenderSync" in Pixi) throw new Error("Pixi publishes removed compatibility exports")
if ("makeEntityId" in Entity || "makeHandle" in Entity || "draft" in Entity) throw new Error("core publishes the runtime's entity constructors")
const seats = Netcode.seats({ "~standard": { version: 1, vendor: "consumer", validate: (value: unknown) => ({ value: value as { readonly fire: boolean } }) } }, { count: 2, idle: { fire: false } })
const links = MemoryNetworkLink.make({ peers: 2, hostClock, seed: 1, latencyMS: 16 })
const saved = Snapshot.save(runtime)
if (!seats.ok || !links.ok || !saved.ok || typeof WebSocketNetworkLink.make !== "function" || Desync.compare(saved.value, saved.value).data.length !== 0) throw new Error("netcode misbehaves when packed")
console.log(JSON.stringify({
  ok: ran.data.ok && Result.success(1).ok,
  entities: session.dump().data.entityCount,
  jump: controls.snapshot().actions.jump.pressed,
  nodes: registry.size + sprites.size
}))
`
writeFileSync(path.join(consumer, "main.ts"), program)

step("type-check the consumer with TypeScript 7 (skipLibCheck: false)")
run(path.join(root, "node_modules", ".bin", "tsc"), ["-p", "tsconfig.json", "--pretty", "false"], consumer)

step("type-check the consumer with TypeScript 6 (skipLibCheck: false)")
run("node", [path.join(root, "node_modules", "typescript6", "lib", "tsc.js"), "-p", "tsconfig.json", "--pretty", "false"], consumer)

step("run the consumer with Node")
execFileSync(path.join(root, "node_modules", ".bin", "tsc"), ["-p", "tsconfig.json", "--noEmit", "false", "--outDir", "out"], { cwd: consumer, stdio: "inherit" })
const output = run("node", ["out/main.js"], consumer).trim()
const expected = JSON.stringify({ ok: true, entities: 1, jump: true, nodes: 0 })
if (output !== expected) throw new Error(`consumer printed ${output}, expected ${expected}`)
console.log(output)

step("run the published devtools CLI")
writeFileSync(path.join(consumer, "lint.mjs"), `import { Debug, HostClock, Schema } from "@typeonce/ritmo"; const Game = Schema.bind(Schema.fragment({}), Schema.defineRoot("Pack")); export const lintTarget = () => ({ runtime: Game.Runtime.make({ services: Game.Runtime.services(), debug: Debug.enable({ hostClock: HostClock.test() }) }).value, schedules: { update: Game.Schedule() } });\n`)
const lintOutput = run(path.join(consumer, "node_modules", ".bin", "ritmo-devtools"), ["lint", "lint.mjs"], consumer)
if (!lintOutput.includes("0 warnings")) throw new Error(`published lint CLI failed: ${lintOutput}`)

// Node alone: the consumer installs neither playwright nor vite, the optional peers browser engines need.
writeFileSync(path.join(consumer, "verify.mjs"), [
  `import { writeFileSync } from "node:fs"`,
  `import { Clock, Debug, HostClock, Schema } from "@typeonce/ritmo"`,
  `import { Replay } from "@typeonce/ritmo-devtools"`,
  `const step = Clock.hz(1)`,
  `const Time = Clock.resource("Pack/Time", step)`,
  `const Root = Schema.defineRoot("Pack")`,
  `const Game = Schema.bind(Schema.fragment({ resources: { Time } }), Root)`,
  `const update = Game.Schedule(Clock.system(Game, { name: "Pack/Clock", resource: Time }))`,
  `const make = (hostClock) => Game.Runtime.make({ services: Game.Runtime.services(), resources: { Time: Clock.start(step) }, debug: Debug.enable({ hostClock }) }).value`,
  `export const replayTarget = () => { const hostClock = HostClock.test(); return { runtime: make(hostClock), schedules: { update }, hostClock } }`,
  `if (process.argv[2] === "record") {`,
  `  const runtime = make(HostClock.test())`,
  `  const recorder = Replay.recorder(runtime, { schedule: update, name: "update", keep: 10, step, every: 2, sink: Replay.memorySink(), hostClock: HostClock.test() })`,
  `  for (let tick = 0; tick < 6; tick++) runtime.tick(update)`,
  `  writeFileSync("replay.json", JSON.stringify(recorder.save("pack check")))`,
  `}`
].join("\n"))
run("node", ["verify.mjs", "record"], consumer)
const verifyOutput = run(path.join(consumer, "node_modules", ".bin", "ritmo-devtools"), ["verify", "verify.mjs", "replay.json", "--engines", "node"], consumer)
if (!verifyOutput.includes("verified 6 ticks of update on node")) throw new Error(`published verify CLI failed: ${verifyOutput}`)

step("run the published oxlint plugin")
writeFileSync(path.join(consumer, ".oxlintrc.json"), JSON.stringify({
  jsPlugins: ["@typeonce/oxlint-plugin-ritmo"],
  categories: { correctness: "off" },
  rules: { "ritmo/use-random-for-randomness": "error", "ritmo/use-ops-for-math": "error", "ritmo/handle-runtime-result": "error" }
}))
writeFileSync(path.join(consumer, "simulation.ts"), "export const roll = Math.random()\nexport const turn = Math.sin(roll)\ndeclare const runtime: { tick(s: unknown): unknown }\nruntime.tick(0)\n")
const linted = spawnSync(path.join(consumer, "node_modules", ".bin", "oxlint"), ["--format", "unix", "simulation.ts"], { cwd: consumer, encoding: "utf8" })
for (const rule of ["use-random-for-randomness", "use-ops-for-math", "handle-runtime-result"]) {
  if (!linted.stdout.includes(`ritmo(${rule})`)) throw new Error(`published plugin did not report ritmo/${rule}:\n${linted.stdout}${linted.stderr}`)
}
console.log(linted.stdout.split("\n").filter((line) => line.includes("ritmo(")).map((line) => line.replace(/: .*\[/, " [")).join("\n"))

step("run the published ritmo-tools CLI")
const toolsBin = path.join(consumer, "node_modules", ".bin", "ritmo-tools")
const toolsVersion = run(toolsBin, ["--version"], consumer).trim()
if (!toolsVersion.includes(JSON.parse(readFileSync(path.join(root, "packages", "tools", "package.json"), "utf8")).version)) throw new Error(`ritmo-tools --version printed ${toolsVersion}`)
const palettes = run(toolsBin, ["pixel", "palettes"], consumer)
if (!palettes.includes("PICO-8")) throw new Error(`ritmo-tools pixel palettes printed ${palettes}`)
run(toolsBin, ["sound", "init", "game.sounds.json"], consumer)
const checked = run(toolsBin, ["sound", "check", "game.sounds.json"], consumer)
if (!checked.includes('"verdict": "clean"')) throw new Error(`ritmo-tools sound check printed ${checked}`)
run(toolsBin, ["music", "init", "theme.song.json"], consumer)
const song = run(toolsBin, ["music", "check", "theme.song.json"], consumer)
if (!song.includes('"verdict": "clean"')) throw new Error(`ritmo-tools music check printed ${song}`)
run(toolsBin, ["fx", "init", "game.fx.json"], consumer)
const effects = run(toolsBin, ["fx", "check", "game.fx.json"], consumer)
if (!effects.includes('"verdict": "clean"')) throw new Error(`ritmo-tools fx check printed ${effects}`)
console.log(`${toolsVersion}: pixel palettes, sound check, music check, and fx check ok`)

step("internal modules are not exported")
writeFileSync(path.join(consumer, "internal.mjs"), `import("@typeonce/ritmo/internal/world").then(() => process.exit(1), (error) => { if (error.code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") process.exit(2) })\n`)
run("node", ["internal.mjs"], consumer)

if (process.env.PACK_CHECK_KEEP) console.log(`kept ${work}`)
else rmSync(work, { recursive: true, force: true })
console.log("\npack check passed")
