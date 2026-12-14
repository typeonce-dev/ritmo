/**
 * Shared symbols for opt-in feature attachment between descriptors/builders
 * and `Game` / `WorldState` / `Runtime`. Zero runtime imports so referencing a
 * symbol never pulls in the optional feature module.
 */
export const relationAttachSymbol = Symbol("ritmo/relationAttach")
export const eventAttachSymbol = Symbol("ritmo/eventAttach")
export const scopeAttachSymbol = Symbol("ritmo/scopeAttach")
export const lifecycleAttachSymbol = Symbol("ritmo/lifecycleAttach")
export const machineAttachSymbol = Symbol("ritmo/machineAttach")
export const transitionEventAttachSymbol = Symbol("ritmo/transitionEventAttach")
export const phaseAttachSymbol = Symbol("ritmo/phaseAttach")
export const conditionAttachSymbol = Symbol("ritmo/conditionAttach")
export const commandAttachSymbol = Symbol("ritmo/commandAttach")
export const commandVerbSymbol = Symbol("ritmo/commandVerb")
export const gameInternalsSymbol = Symbol("ritmo/gameInternals")
export const entityStateAttachSymbol = Symbol("ritmo/entityStateAttach")
export const queryFilteredAttachSymbol = Symbol("ritmo/queryFilteredAttach")
export const queryHandleInternalsSymbol = Symbol("ritmo/queryHandleInternals")
