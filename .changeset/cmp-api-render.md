---
"@nerima-games/mc-render": minor
---

Add `InputSnapshot.heldActions` and `InputSnapshot.justTriggeredActions` (derived action-level sets), a `keyDisplayName` helper for on-screen key names, and re-export the crack-stage planner (`planCrackStage`, `CrackStageIndex`) from the root entry. Reserve the F1/F2/F3/F5 keys in `remap` with a new `key-reserved-by-game` rejection reason.
