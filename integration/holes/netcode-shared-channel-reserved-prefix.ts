// Rule (packages/netcode/src/WebSocketNetworkLink.ts:160): "channel.send throws for a text starting with \u0001."
import { WebSocketNetworkLink } from "@typeonce/ritmo-netcode"

declare const socket: WebSocketNetworkLink.Socket
const { channel } = WebSocketNetworkLink.shared(socket)
// Breaking the rule: sending text with the reserved prefix compiles and throws at runtime.
channel.send("\u0001reserved")
