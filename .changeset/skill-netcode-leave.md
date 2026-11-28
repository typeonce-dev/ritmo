---
"@typeonce/ritmo": patch
---

The `ritmo` skill's netcode playbook: a page that quits a match calls `session.leave()`, and one socket for a lobby and its match uses `WebSocketNetworkLink.shared(socket)`, with a relay that forwards the texts `isSession` names untouched.
