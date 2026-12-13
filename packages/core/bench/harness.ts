/**
 * Minimal benchmark harness shared by the runtime benchmark suite.
 *
 * Each case builds its world once, then times `run()` repeatedly.
 * `prepare()` runs before every `run()` and is not timed, so cases that consume
 * world state (spawn, despawn) can rebuild it without polluting the result.
 *
 * Timings of very short runs are dominated by timer resolution and scheduler
 * jitter, so cases without `prepare()` repeat `run()` inside one sample until
 * the sample lasts at least `minSampleMs`; the sample is the mean per run.
 *
 * `measureAllocations` counts the bytes one `run()` allocates instead. Run it
 * in its own process with `--single-threaded --expose-gc`: whether V8's
 * optimizing compiler removes short-lived objects depends on when its
 * background compiles finish, so with them on the count changes from one
 * process to the next. Even then V8 books some bytes to one run or the next
 * depending on load, and runs of one case can differ (each rollback frame
 * rolls back a different number of ticks), so the count is a mean over many
 * runs: within about 2% from one process to the next, where the fewest of
 * single runs moved by 28%.
 */
import v8 from "node:v8"

export interface BenchCase {
  readonly name: string
  readonly description: string
  /**
   * A per-frame hot path every game runs: CI gates its wall-clock time against
   * the base commit. Other cases gate only their allocations, and report time.
   */
  readonly critical?: true
  /**
   * V8 flags for every process that measures this case, on both sides of a comparison.
   * For a case V8 settles on several speeds from one process to the next, when a flag
   * pins it to one: the case then keeps the gate's normal limit. Prefer this to `timeTolerance`.
   */
  readonly v8Flags?: ReadonlyArray<string>
  /**
   * Replaces the gate's time limit for this case, as a fraction: 1 fails past +100%.
   * Only for a case V8 settles on several speeds from one process to the next, and that
   * no flag in `v8Flags` pins: a wider limit also lets a real slowdown of that size through.
   */
  readonly timeTolerance?: number
  readonly setup: () => BenchInstance
}

export interface BenchInstance {
  readonly prepare?: () => void
  readonly run: () => void
}

export interface BenchSample {
  readonly name: string
  readonly description: string
  readonly medianMs: number
  readonly minMs: number
  readonly samples: number
  readonly runsPerSample: number
}

export interface AllocationSample {
  readonly name: string
  /** Bytes one `run()` allocates on the JS heap, garbage included: the mean across the measured runs. */
  readonly bytesPerRun: number
}

export interface AllocationOptions {
  /** Runs before measuring, counted rather than timed so every process compiles the case the same way. */
  readonly warmupRuns: number
  /** Runs measured; the count is their mean. */
  readonly runs: number
}

export interface MeasureOptions {
  readonly warmupMs: number
  readonly budgetMs: number
  readonly minSamples: number
  readonly maxSamples: number
  readonly minSampleMs: number
  /** Minimum samples for cases with `prepare()`, which time one run per sample. */
  readonly minPreparedSamples: number
}

const collectGarbage = (): void => {
  const gc = (globalThis as { gc?: () => void }).gc
  if (gc) gc()
}

export const median = (values: ReadonlyArray<number>): number => {
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0
    ? (sorted[middle - 1]! + sorted[middle]!) / 2
    : sorted[middle]!
}

export const measure = (bench: BenchCase, options: MeasureOptions): BenchSample => {
  const instance = bench.setup()
  const prepare = instance.prepare
  const run = instance.run
  const timeBatch = (runs: number): number => {
    const start = performance.now()
    for (let index = 0; index < runs; index++) run()
    return (performance.now() - start) / runs
  }
  // Allocation-heavy prepared cases otherwise pay for whatever garbage the
  // previous run left, at a random point inside the timed region.
  const timePrepared = (): number => {
    prepare!()
    collectGarbage()
    const start = performance.now()
    run()
    return performance.now() - start
  }

  let runsPerSample = 1
  const warmupEnd = performance.now() + options.warmupMs
  if (prepare) {
    while (performance.now() < warmupEnd) timePrepared()
  } else {
    while (performance.now() < warmupEnd) {
      const perRun = timeBatch(runsPerSample)
      if (perRun * runsPerSample < options.minSampleMs) {
        runsPerSample = Math.max(runsPerSample, Math.ceil(options.minSampleMs / Math.max(perRun, 0.001)))
      }
    }
  }
  // A run long enough to fill a sample alone allocates enough that a collection
  // landing inside it decides the timing; collect before each one instead.
  const timeOne = prepare
    ? timePrepared
    : runsPerSample === 1
      ? () => {
        collectGarbage()
        return timeBatch(1)
      }
      : () => timeBatch(runsPerSample)

  collectGarbage()
  const samples: Array<number> = []
  const budgetEnd = performance.now() + options.budgetMs
  const minSamples = prepare ? options.minPreparedSamples : options.minSamples
  while (
    samples.length < minSamples
    || (samples.length < options.maxSamples && performance.now() < budgetEnd)
  ) {
    samples.push(timeOne())
  }

  return {
    name: bench.name,
    description: bench.description,
    medianMs: median(samples),
    minMs: Math.min(...samples),
    samples: samples.length,
    runsPerSample
  }
}

const usedHeap = (): number => v8.getHeapStatistics().used_heap_size

/**
 * Bytes `run` allocates: the heap growth across it plus what every collection
 * inside it freed, so runs that outgrow the young generation count in full.
 */
const allocatedBy = (run: () => void): number => {
  const profiler = new v8.GCProfiler()
  profiler.start()
  const before = usedHeap()
  run()
  const after = usedHeap()
  const profile = profiler.stop()
  let freed = 0
  for (const collection of profile?.statistics ?? []) {
    freed += collection.beforeGC.heapStatistics.usedHeapSize - collection.afterGC.heapStatistics.usedHeapSize
  }
  return after - before + freed
}

const noop = (): void => {}

/**
 * The mean bytes one `run()` allocates across `runs` runs, each after
 * `prepare()` and a full collection, minus what measuring an empty run
 * allocates.
 */
export const measureAllocations = (bench: BenchCase, options: AllocationOptions): AllocationSample => {
  const instance = bench.setup()
  for (let index = 0; index < options.warmupRuns; index++) {
    instance.prepare?.()
    instance.run()
  }
  collectGarbage()
  let overhead = Infinity
  for (let index = 0; index < 5; index++) overhead = Math.min(overhead, allocatedBy(noop))
  let total = 0
  for (let index = 0; index < options.runs; index++) {
    instance.prepare?.()
    collectGarbage()
    total += allocatedBy(instance.run)
  }
  return { name: bench.name, bytesPerRun: Math.max(0, Math.round(total / options.runs - overhead)) }
}

/**
 * Plain JavaScript work every score is divided by, so scores compare across
 * machines and across runs on a busy machine.
 */
export const calibration: BenchCase = {
  name: "calibration",
  description: "Plain JS map/object/array work used to normalize scores across machines",
  setup: () => ({
    run: () => {
      const map = new Map<number, { value: number }>()
      for (let index = 0; index < 50_000; index++) {
        map.set(index, { value: index })
      }
      let total = 0
      for (let index = 0; index < 50_000; index++) {
        total += map.get(index)!.value
      }
      const values: Array<number> = []
      for (const entry of map.values()) {
        values.push(entry.value * 2)
      }
      if (total + values.length < 0) throw new Error("unreachable")
    }
  })
}
