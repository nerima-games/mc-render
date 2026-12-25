---
'@nerima-games/mc-render': patch
---

Simplified terrain (LOD 1 and 2) keeps its light. Each quad now samples light at the corner it had before simplification. The snapped corner could lie inside higher ground, which drew sunlit distant faces at 45% brightness.
