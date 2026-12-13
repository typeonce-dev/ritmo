import { reference, sizes, inputTape } from "./oracle.ts"

const ports = import.meta.glob("./*/game.ts")
const canvas = document.querySelector("canvas")
const ctx = canvas.getContext("2d", { alpha: false })
const params = new URLSearchParams(location.search)
const kind = params.get("kind") || "catch"
const tag = params.get("tag") || "ritmo1"
const seed = Number(params.get("seed") || 41717)
const frames = Number(params.get("frames") || 600)
const warmup = Number(params.get("warmup") || 60)
const n = sizes[kind]

function draw(rows, score, input) {
  ctx.fillStyle = "#101828"
  ctx.fillRect(0, 0, 1024, 576)
  ctx.fillStyle = "#c5edff"
  ctx.font = "bold 17px monospace"
  ctx.fillText(`${kind.toUpperCase()}   SCORE ${score}   ACTORS ${rows.length}`, 18, 26)
  ctx.fillStyle = "#fdcd75"
  ctx.fillRect(input * 32 - 15, 550, 31, 10)
  for (let i = 0; i < rows.length; i++) {
    const [id, x, v] = rows[i]
    ctx.fillStyle = v > 3 ? "#58eacb" : "#aa9dff"
    ctx.fillRect(x, 42 + (id * 127 % 493), v + 2, 5)
  }
}

const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve))
async function play() {
  const beforeLoad = performance.now()
  const { make } = await ports[`./${tag}/game.ts`]()
  const beforeSetup = performance.now()
  const game = make(kind, n, seed)
  const setup = performance.now() - beforeSetup
  const tape = inputTape(seed, frames + warmup)
  let last = await nextFrame()
  const samples = []
  for (const [i, input] of tape.entries()) {
    const rollback = kind === "arena" && (i % 79 === 0 || i % 120 === 29)
    const start = performance.now()
    if (rollback) {
      game.step(input ^ 31)
      game.rewind()
    }
    game.step(input)
    const simulated = performance.now()
    const rows = game.rows()
    const ready = performance.now()
    draw(rows, game.score(), input)
    const submitted = performance.now()
    const next = await nextFrame()
    if (i >= warmup) samples.push({
      frame: next - last, simulation: simulated - start, extract: ready - simulated,
      draw: submitted - ready, total: submitted - start, rollback, checksum: kind === "arena" && (i + 1) % 30 === 0
    })
    last = next
  }

  // The independent oracle and pixel readback run outside all timed frames.
  const expected = reference(kind, n, seed)
  for (const input of tape) expected.step(input)
  if (game.score() !== expected.score() || JSON.stringify(game.rows()) !== JSON.stringify(expected.rows())) {
    throw new Error(`Incorrect ${tag} ${kind}`)
  }
  const pixels = ctx.getImageData(0, 40, 1024, 500).data
  let lit = 0
  for (let i = 0; i < pixels.length; i += 4) if (pixels[i] !== 16) lit++
  if (lit === 0) throw new Error("No actors rendered")
  return {
    tag, kind, seed, warmup, n, lit, score: game.score(), load: beforeSetup - beforeLoad, setup, samples,
    userAgent: navigator.userAgent, dpr: devicePixelRatio, visibility: document.visibilityState
  }
}

globalThis.result = play()
globalThis.result.then(result => {
  document.querySelector("pre").textContent = JSON.stringify(result)
}, error => { document.querySelector("pre").textContent = String(error) })
