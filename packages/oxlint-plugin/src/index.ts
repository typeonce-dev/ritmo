/**
 * Oxlint rules for Ritmo games.
 *
 * Types catch wrong calls and devtools catch wrong runs; these rules catch
 * the source patterns neither can see: simulation code that reads the wall
 * clock, `Math.random`, engine-dependent math, or the page, plays sound, or
 * asks how a language orders, cases, or writes a value, timers counted in
 * floats, data that cannot be saved, casts that skip a brand's check, state
 * values that keep a previous state's fields, query batches and columns kept
 * past their run, a number of batches read as a number of entities, rows read
 * past a batch's count, runtime results that are dropped, and host key
 * listeners that take keys from the page's controls.
 * Every report names the Ritmo API to use instead.
 *
 * Register the plugin in `.oxlintrc.json` with `"jsPlugins":
 * ["@typeonce/oxlint-plugin-ritmo"]`. Its rules are named `ritmo/<rule>`.
 * Turn the simulation rules on only for the game's simulation files (with
 * `overrides`), so host, render, tool, and unrelated files keep using the
 * platform freely:
 *
 * {@link ruleScopes} says which rules go where.
 *
 * @module oxlint-plugin-ritmo
 */
import { definePlugin } from "@oxlint/plugins"

import checkStreamLagged from "./rules/check-stream-lagged.ts"
import handleRuntimeResult from "./rules/handle-runtime-result.ts"
import keepSimulationHeadless from "./rules/keep-simulation-headless.ts"
import noBatchCountAsEntityCount from "./rules/no-batch-count-as-entity-count.ts"
import noBrandCast from "./rules/no-brand-cast.ts"
import noDuplicateName from "./rules/no-duplicate-name.ts"
import noFloatTimers from "./rules/no-float-timers.ts"
import noInfinityInSimulationData from "./rules/no-infinity-in-simulation-data.ts"
import noKeptQueryValues from "./rules/no-kept-query-values.ts"
import noLocaleInSimulation from "./rules/no-locale-in-simulation.ts"
import noModuleStateInSimulation from "./rules/no-module-state-in-simulation.ts"
import noMutateAfterWrite from "./rules/no-mutate-after-write.ts"
import noObjectValuesOnInputSnapshot from "./rules/no-object-values-on-input-snapshot.ts"
import noRowIndexPastCount from "./rules/no-row-index-past-count.ts"
import noRowsInSystem from "./rules/no-rows-in-system.ts"
import noRuntimeCallInSystem from "./rules/no-runtime-call-in-system.ts"
import noStateSpread from "./rules/no-state-spread.ts"
import prefixDescriptorAndSystemNames from "./rules/prefix-descriptor-and-system-names.ts"
import useClockForTime from "./rules/use-clock-for-time.ts"
import useKeyboardForGameKeys from "./rules/use-keyboard-for-game-keys.ts"
import useOpsForMath from "./rules/use-ops-for-math.ts"
import useRandomForRandomness from "./rules/use-random-for-randomness.ts"

const rules = {
  "use-clock-for-time": useClockForTime,
  "use-random-for-randomness": useRandomForRandomness,
  "use-ops-for-math": useOpsForMath,
  "keep-simulation-headless": keepSimulationHeadless,
  "no-infinity-in-simulation-data": noInfinityInSimulationData,
  "no-float-timers": noFloatTimers,
  "no-brand-cast": noBrandCast,
  "no-locale-in-simulation": noLocaleInSimulation,
  "no-module-state-in-simulation": noModuleStateInSimulation,
  "no-mutate-after-write": noMutateAfterWrite,
  "no-rows-in-system": noRowsInSystem,
  "check-stream-lagged": checkStreamLagged,
  "handle-runtime-result": handleRuntimeResult,
  "prefix-descriptor-and-system-names": prefixDescriptorAndSystemNames,
  "no-duplicate-name": noDuplicateName,
  "no-state-spread": noStateSpread,
  "no-kept-query-values": noKeptQueryValues,
  "no-batch-count-as-entity-count": noBatchCountAsEntityCount,
  "no-row-index-past-count": noRowIndexPastCount,
  "no-runtime-call-in-system": noRuntimeCallInSystem,
  "no-object-values-on-input-snapshot": noObjectValuesOnInputSnapshot,
  "use-keyboard-for-game-keys": useKeyboardForGameKeys
}

/** A rule of this plugin, without the `ritmo/` prefix. */
export type RuleName = keyof typeof rules

/**
 * Where each rule is turned on in `.oxlintrc.json`: `"simulation"` rules in
 * the `overrides` entry that lists the game's simulation files, `"everywhere"`
 * rules in the top-level `rules`. `ritmo-devtools lint` reads it to say
 * where a rule missing from the config goes.
 */
export const ruleScopes: { readonly [Name in RuleName]: "simulation" | "everywhere" } = {
  "use-clock-for-time": "simulation",
  "use-random-for-randomness": "simulation",
  "use-ops-for-math": "simulation",
  "keep-simulation-headless": "simulation",
  "no-infinity-in-simulation-data": "simulation",
  "no-float-timers": "simulation",
  "no-brand-cast": "simulation",
  "no-locale-in-simulation": "simulation",
  "no-module-state-in-simulation": "simulation",
  "no-mutate-after-write": "simulation",
  "no-rows-in-system": "simulation",
  "check-stream-lagged": "simulation",
  "handle-runtime-result": "everywhere",
  "prefix-descriptor-and-system-names": "everywhere",
  "no-duplicate-name": "everywhere",
  "no-state-spread": "everywhere",
  "no-kept-query-values": "everywhere",
  "no-batch-count-as-entity-count": "everywhere",
  "no-row-index-past-count": "everywhere",
  "no-runtime-call-in-system": "everywhere",
  "no-object-values-on-input-snapshot": "everywhere",
  "use-keyboard-for-game-keys": "everywhere"
}

export default definePlugin({ meta: { name: "ritmo" }, rules })
