import { Result } from "@typeonce/ritmo"
import { Controls, Gamepad } from "@typeonce/ritmo-browser"
import { describe, expect, it } from "tstyche"

declare const host: Gamepad.GamepadHost

describe("Gamepad", () => {
  it("types snapshot actions by the bound action names", () => {
    const input = Gamepad.actions(host, { attack: ["west"], dash: ["south", "rightBumper"] })
    expect(input.snapshot().actions.attack.pressed).type.toBe<boolean>()
    expect(input.snapshot().buttons.dpadUp.held).type.toBe<boolean>()
    expect(input.snapshot().left).type.toBe<Controls.Vector>()
    expect(input.snapshot().standard).type.toBe<boolean>()
    expect(Gamepad.idle({ jump: ["south"] }).standard).type.toBe<boolean>()
    // @ts-expect-error Property 'jump' does not exist
    input.snapshot().actions.jump
  })

  it("binds only standard mapping buttons, at least one per action", () => {
    // @ts-expect-error Type '"A"' is not assignable to type
    Gamepad.actions(host, { attack: ["A"] })
    // @ts-expect-error Type '[]' is not assignable to type 'readonly [
    Gamepad.actions(host, { attack: [] })
  })

  it("rebinds the same actions only", () => {
    const input = Gamepad.actions(host, { attack: ["west"], dash: ["south"] })
    expect(input.rebind).type.toBeCallableWith({ attack: ["north"], dash: ["east"] })
    expect(input.rebind).type.not.toBeCallableWith({ attack: ["north"] })
    expect(input.rebind).type.not.toBeCallableWith({ attack: ["north"], dash: ["east"], jump: ["south"] })
  })

  it("rejects extra actions even from an object that is not written inline", () => {
    const input = Gamepad.actions(host, { attack: ["west"], dash: ["south"] })
    const next = { attack: ["north"], dash: ["east"], jump: ["south"] } as const
    // @ts-expect-error jump is not an action of these bindings
    input.rebind(next)
    const wide: Record<string, readonly ["north"]> = {}
    expect(input.rebind).type.not.toBeCallableWith(wide)
    let current: Gamepad.Rebinding<{ readonly attack: readonly ["west"]; readonly dash: readonly ["south"] }> = { attack: ["west"], dash: ["south"] }
    current = { ...current, attack: ["north"] }
    expect(input.rebind).type.toBeCallableWith(current)
    expect(Gamepad.recording(input).rebind).type.not.toBeCallableWith(next)
  })

  it("accepts the browser's window as a host", () => {
    expect<Window>().type.toBeAssignableTo<Gamepad.GamepadHost>()
    // @ts-expect-error is missing the following properties from type 'GamepadHost': navigator
    Gamepad.actions(navigator, { attack: ["west"] })
  })

  it("has no poll(): the pads are read on every animation frame", () => {
    // @ts-expect-error Property 'poll' does not exist
    Gamepad.actions(host, { attack: ["west"] }).poll()
  })

  it("narrows stored names with isButton", () => {
    const name: unknown = "south"
    if (Gamepad.isButton(name)) expect(name).type.toBe<Gamepad.Button>()
  })
})

describe("Gamepad.isButtonName", () => {
  it("narrows unknown or string values to Gamepad.Button without casting buttonNames", () => {
    const raw: string = "south"
    if (Gamepad.isButtonName(raw)) {
      expect(raw).type.toBe<Gamepad.Button>()
    }
    expect(Gamepad.isButtonName).type.toBe<(value: unknown) => value is Gamepad.Button>()
  })
})

describe("Gamepad.parseRebinding", () => {
  it("parses into a rebinding for the same actions", () => {
    const bindings = { attack: ["west"], dash: ["south"] } as const
    expect(Gamepad.parseRebinding(bindings, null)).type.toBe<
      Result.Result<Gamepad.Rebinding<{ readonly attack: readonly ["west"]; readonly dash: readonly ["south"] }>, Gamepad.InvalidRebinding>
    >()
    const parsed = Gamepad.parseRebinding(bindings, null)
    if (parsed.ok) Gamepad.actions(host, bindings).rebind(parsed.value)
  })

  it("rejects a rebinding parsed for other actions", () => {
    const parsed = Gamepad.parseRebinding({ attack: ["west"] }, null)
    if (parsed.ok) {
      // @ts-expect-error Property 'dash' is missing
      Gamepad.actions(host, { attack: ["west"], dash: ["south"] }).rebind(parsed.value)
    }
  })

  it("binds a vector to a stick, the four directions, or both", () => {
    const input = Gamepad.actions(host, { move: Gamepad.vector({ stick: "left" }), jump: ["south"] }).snapshot()
    expect(input.vectors.move).type.toBe<Controls.Vector>()
    expect(Gamepad.vector({ up: ["dpadUp"], down: ["dpadDown"], left: ["dpadLeft"], right: ["dpadRight"] })).type.toBe<Gamepad.VectorBinding>()
    // @ts-expect-error Type '"middle"' is not assignable
    Gamepad.vector({ stick: "middle" })
    // @ts-expect-error Property 'left' is missing
    Gamepad.vector({ up: ["dpadUp"], down: ["dpadDown"], right: ["dpadRight"] })
  })
})

describe("Gamepad.pads", () => {
  it("reads up to a whole number literal of pads", () => {
    const pads = Gamepad.pads(host, { jump: ["south"] }, 4)
    expect(pads.max).type.toBe<number>()
    expect(pads.snapshot()[0]?.actions.jump.pressed).type.toBe<boolean | undefined>()
  })

  it("rejects a count that is not a whole number of 1 or more", () => {
    // @ts-expect-error max must be a whole number of pads, 1 or more
    Gamepad.pads(host, { jump: ["south"] }, 0)
    // @ts-expect-error max must be a whole number of pads, 1 or more
    Gamepad.pads(host, { jump: ["south"] }, -2)
    // @ts-expect-error max must be a whole number of pads, 1 or more
    Gamepad.pads(host, { jump: ["south"] }, 2.5)
    const count: number = 4
    // @ts-expect-error max must be a number literal
    Gamepad.pads(host, { jump: ["south"] }, count)
  })
})

describe("Gamepad.analog", () => {
  it("types analog actions apart from buttons and vectors", () => {
    const input = Gamepad.actions(host, { gas: Gamepad.analog(["rightTrigger", "south"]), jump: ["south"] })
    expect(input.snapshot().analogs).type.toBe<{ readonly gas: number }>()
    expect(Gamepad.idle({ gas: Gamepad.analog(["rightTrigger"]) }).analogs.gas).type.toBe<number>()
    expect(Gamepad.analog(["leftTrigger"])).type.toBe<Gamepad.AnalogBinding>()
    // @ts-expect-error Property 'gas' does not exist
    input.snapshot().actions.gas
    // @ts-expect-error Property 'jump' does not exist
    input.snapshot().analogs.jump
    // @ts-expect-error Type '"pedal"' is not assignable to type
    Gamepad.analog(["pedal"])
    // @ts-expect-error Source has 0 element(s) but target requires 1
    Gamepad.analog([])
  })

  it("rebinds an analog action only to an analog binding", () => {
    const input = Gamepad.actions(host, { gas: Gamepad.analog(["rightTrigger"]), jump: ["south"] })
    expect(input.rebind).type.toBeCallableWith({ gas: Gamepad.analog(["leftTrigger"]), jump: ["east"] })
    expect(input.rebind).type.not.toBeCallableWith({ gas: ["leftTrigger"], jump: ["east"] })
    expect(input.rebind).type.not.toBeCallableWith({ gas: Gamepad.vector({ stick: "left" }), jump: ["east"] })
  })
})

describe("Gamepad rumble", () => {
  it("rumbles the followed pad, a place of pads, or a scripted pad, and says whether it was sent", () => {
    const input = Gamepad.actions(host, { jump: ["south"] })
    expect(input.rumble({ duration: 200, strong: 1, weak: 0.5 })).type.toBe<Gamepad.RumbleResult>()
    expect(input.rumble).type.not.toBeCallableWith({ duration: 200 })
    expect(input.rumble).type.not.toBeCallableWith({ duration: 200, strong: 1, weak: 0.5, type: "trigger-rumble" })
    const result = input.rumble({ duration: 200, strong: 1, weak: 0.5 })
    if (result.ok) expect(result.value).type.toBe<Gamepad.Rumble>()
    else expect(result.error.reason).type.toBe<"no-pad" | "no-motor">()
    const pads = Gamepad.pads(host, { jump: ["south"] }, 4)
    expect(pads.rumble(0, { duration: 100, strong: 0, weak: 1 })).type.toBe<Gamepad.RumbleResult>()
    expect(pads.rumble).type.not.toBeCallableWith({ duration: 100, strong: 0, weak: 1 })
    const scripted = Gamepad.scripted({ jump: ["south"] }, [])
    expect(scripted.rumbles()).type.toBe<ReadonlyArray<Gamepad.RumbleRequest>>()
    expect(Gamepad.scriptedPads({ jump: ["south"] }, [[]]).rumbles(0)).type.toBe<ReadonlyArray<Gamepad.RumbleRequest>>()
  })

  it("reads a browser window as a host with motors", () => {
    expect(Gamepad.actions).type.toBeCallableWith(window, { jump: ["south"] })
  })
})

describe("Gamepad scripted motors", () => {
  it("takes whether a scripted pad has motors", () => {
    expect(Gamepad.scripted).type.toBeCallableWith({ jump: ["south"] }, [], { motors: false })
    expect(Gamepad.scripted).type.not.toBeCallableWith({ jump: ["south"] }, [], { motors: "no" })
    expect(Gamepad.scriptedPads).type.toBeCallableWith({ jump: ["south"] }, [[], []], { motors: [true, false] })
    expect(Gamepad.scriptedPads).type.not.toBeCallableWith({ jump: ["south"] }, [[]], { motors: false })
  })
})
