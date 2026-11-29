import type { Netcode } from "@typeonce/ritmo-netcode"

// ---case exhaustive LeftReason without "left"---
export const describeReason = (reason: Netcode.LeftReason): string => {
  switch (reason) {
    case "timeout":
      return "timed out"
    case "closed":
      return "disconnected"
    case "dropped":
      return "dropped"
    case "restarted":
      return "restarted"
  }
}
