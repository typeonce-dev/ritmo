---
"@typeonce/ritmo-browser": patch
---

The `Controls` and `Gamepad` docs send a pedal to an analog action: gameplay reads `snapshot.analogs.<name>`, which merges a trigger's pull, held buttons, and other devices by the highest value, instead of rebuilding it from `devices.gamepad.rightTrigger`. Each device's raw snapshot in `devices` is for what an action cannot express (one device's stick shaped differently, capturing a button to rebind, a settings-screen meter). No API change.
