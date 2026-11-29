import { Gamepad, Keyboard, Pointer } from "@typeonce/ritmo-browser"

const keys = { jump: [" "] } as const
const pad = { jump: ["south"] } as const
const mouse = { fire: ["primary"] } as const

// ---case Keyboard.recording---
export const keyboard = Keyboard.recording(Keyboard.scripted(keys, []))

// ---case Gamepad.recording---
export const gamepad = Gamepad.recording(Gamepad.scripted(pad, []))

// ---case Pointer.recording---
export const pointer = Pointer.recording(Pointer.scripted(mouse, []))

// ---case Keyboard.parseTimeline---
export const keyTimeline = Keyboard.parseTimeline(keys, [])

// ---case Gamepad.parseTimeline---
export const padTimeline = Gamepad.parseTimeline([])

// ---case Pointer.parseTimeline---
export const pointerTimeline = Pointer.parseTimeline([])

// ---case Recording type---
export type Kept = Keyboard.Recording<typeof keys>
