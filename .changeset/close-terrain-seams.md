---
"@nerima-games/mc-render": patch
---

Close the seams between merged terrain faces, where dots of sky showed through.

Chunks at full detail get more vertices and indices for it. Simplified chunks,
blended blocks such as glass, and non-cube shapes such as stairs keep their seams.
