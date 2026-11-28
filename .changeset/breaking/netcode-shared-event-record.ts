import { Netcode } from "@typeonce/ritmo-netcode"

// ---case Netcode.EventRecord removed---
export type OldRecord = Netcode.EventRecord<{ readonly amount: number }>

// ---case Netcode.eventWindow removed---
export const oldWindow = Netcode.eventWindow
