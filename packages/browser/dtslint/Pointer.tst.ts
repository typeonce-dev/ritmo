import { Descriptor, Result, Schema } from "@typeonce/ritmo"
import { Controls, Keyboard, Pointer } from "@typeonce/ritmo-browser"
import { describe, expect, it } from "tstyche"

declare const canvas: Pointer.PointerTarget
declare const blurHost: Pointer.BlurHost
declare const keyHost: Keyboard.KeyboardHost

const bindings = { fire: ["primary"], aim: ["secondary", "back"] } as const

const Root = Schema.defineRoot("PointerTypes")

describe("Pointer", () => {
  it("types snapshot actions by the bound action names, with raw buttons and the position", () => {
    const mouse = Pointer.actions(canvas, blurHost, bindings)
    const input = mouse.snapshot()
    expect(input).type.toBe<Pointer.Snapshot<typeof bindings>>()
    expect(input.actions.fire.pressed).type.toBe<boolean>()
    expect(input.buttons.forward.held).type.toBe<boolean>()
    expect(input.position).type.toBe<Pointer.Position>()
    expect(input.used).type.toBe<boolean>()
    // @ts-expect-error Property 'fier' does not exist
    input.actions.fier
    expect(Pointer.buttonNames).type.toBe<readonly ["primary", "middle", "secondary", "back", "forward", "wheelUp", "wheelDown", "wheelLeft", "wheelRight"]>()
  })

  it("binds only pointer buttons, at least one per action", () => {
    // @ts-expect-error Type '"primay"' is not assignable to type
    Pointer.actions(canvas, blurHost, { fire: ["primay"] })
    // @ts-expect-error Type '[]' is not assignable to type 'readonly [
    Pointer.actions(canvas, blurHost, { fire: [] })
    expect(Pointer.actions(canvas, blurHost, {}).snapshot().actions).type.toBe<{}>()
  })

  it("rebinds the same actions only", () => {
    const mouse = Pointer.actions(canvas, blurHost, bindings)
    expect(mouse.rebind).type.toBeCallableWith({ fire: ["middle"], aim: ["primary"] })
    expect(mouse.rebind).type.not.toBeCallableWith({ fire: ["middle"] })
    // @ts-expect-error jump is not an action of these bindings
    mouse.rebind({ fire: ["middle"], aim: ["primary"], jump: ["back"] })
  })

  it("parses saved bindings and timelines into typed values", () => {
    expect(Pointer.parseRebinding(bindings, {})).type.toBe<Result.Result<Pointer.Rebinding<typeof bindings>, Pointer.InvalidRebinding>>()
    expect(Pointer.parseTimeline([])).type.toBe<Result.Result<Pointer.Timeline, Pointer.InvalidTimeline>>()
  })

  it("idles, scripts, and records with the same bindings", () => {
    expect(Pointer.idle(bindings)).type.toBe<Pointer.Snapshot<typeof bindings>>()
    const scripted = Pointer.scripted(bindings, [{ frame: 0, press: ["back"] }])
    expect(scripted).type.toBe<Pointer.Scripted<typeof bindings>>()
    expect(Pointer.recording(scripted)).type.toBe<Pointer.Recording<typeof bindings>>()
    // @ts-expect-error Type '"left"' is not assignable to type
    Pointer.scripted(bindings, [{ frame: 0, press: ["left"] }])
  })

  it("takes snapshots only through consumeService", () => {
    const MouseInput = Descriptor.Service<Pointer.Actions<typeof bindings>>()("PointerTypes/Mouse")
    const Game = Schema.bind(Schema.fragment({}), Root)
    Game.System("PointerTypes/Settings", { services: { mouse: Game.System.service(MouseInput) } }, ({ services }) => {
      expect(services.mouse.rebind).type.toBeCallableWith({ fire: ["middle"], aim: ["primary"] })
      // @ts-expect-error snapshot() drains PointerTypes/Mouse
      services.mouse.snapshot()
    })
  })

  it("reports the wheel, raw motion, and the lock, and binds wheel pulses", () => {
    const mouse = Pointer.actions(canvas, blurHost, { next: ["wheelDown"], previous: ["wheelUp"] })
    const input = mouse.snapshot()
    expect(input.wheel).type.toBe<Pointer.Delta>()
    expect(input.movement).type.toBe<Pointer.Delta>()
    expect(input.locked).type.toBe<boolean>()
    expect(input.buttons.wheelLeft).type.toBe<Controls.ActionState>()
  })

  it("presses only physical buttons in a timeline", () => {
    expect(Pointer.scripted(bindings, [{ frame: 0, wheel: { x: 0, y: 100 }, press: ["primary"] }])).type.toBe<Pointer.Scripted<typeof bindings>>()
    // @ts-expect-error Type '"wheelUp"' is not assignable
    Pointer.scripted(bindings, [{ frame: 0, press: ["wheelUp"] }])
  })

  it("takes a DOM element and the document as hosts", () => {
    const element = {} as HTMLCanvasElement
    expect(Pointer.actions(element, window, bindings, { lock: document })).type.toBe<Pointer.Actions<typeof bindings>>()
  })

  it("reads the buttons bitmask of a real PointerEvent, optional for hosts that send none", () => {
    expect<PointerEvent>().type.toBeAssignableTo<Pointer.PointerEventLike>()
    expect<Pointer.PointerEventLike["buttons"]>().type.toBe<number | undefined>()
    const chord: Pointer.PointerEventLike = { clientX: 0, clientY: 0, button: 0, buttons: 3, pointerId: 1, preventDefault() {} }
    const old: Pointer.PointerEventLike = { clientX: 0, clientY: 0, button: 0, pointerId: 1, preventDefault() {} }
    void [chord, old]
    // @ts-expect-error Type 'string' is not assignable to type 'number'
    const named: Pointer.PointerEventLike = { clientX: 0, clientY: 0, button: 0, buttons: "primary", pointerId: 1, preventDefault() {} }
    void named
  })
})

describe("Pointer.analog", () => {
  it("types analog actions apart from buttons, on physical buttons only", () => {
    const mouse = Pointer.actions(canvas, window, { gas: Pointer.analog(["primary"]), fire: ["secondary"] })
    expect(mouse.snapshot().analogs).type.toBe<{ readonly gas: number }>()
    expect(Pointer.analog(["back"])).type.toBe<Pointer.AnalogBinding>()
    expect(mouse.rebind).type.toBeCallableWith({ gas: Pointer.analog(["middle"]), fire: ["primary"] })
    expect(mouse.rebind).type.not.toBeCallableWith({ gas: ["middle"], fire: ["primary"] })
    // @ts-expect-error Property 'gas' does not exist
    mouse.snapshot().actions.gas
    // @ts-expect-error Type '"wheelUp"' is not assignable to type
    Pointer.analog(["wheelUp"])
  })

  it("merges a pointer analog only into an analog action", () => {
    const Driving = Controls.actions({ buttons: ["fire"], analogs: ["gas"] })
    const keys = Keyboard.actions(keyHost, { gas: Keyboard.analog(["w"]), fire: [" "] })
    const mouse = Pointer.actions(canvas, window, { gas: Pointer.analog(["primary"]), fire: ["secondary"] })
    expect(Driving.merge({ desktop: Driving.group({ keys, mouse }) }).snapshot().devices.mouse.analogs.gas).type.toBe<number>()
    const gasAsButton = Pointer.actions(canvas, window, { gas: ["primary"], fire: ["secondary"] })
    // @ts-expect-error mouse binds gas as a button, but it is an analog action: bind it with analog(...)
    Driving.merge({ keys, mouse: gasAsButton })
    const fireAsAnalog = Pointer.actions(canvas, window, { gas: Pointer.analog(["primary"]), fire: Pointer.analog(["secondary"]) })
    // @ts-expect-error mouse binds fire as an analog, but it is a button action: bind it to keys or buttons
    Driving.merge({ keys, mouse: fireAsAnalog })
  })
})
