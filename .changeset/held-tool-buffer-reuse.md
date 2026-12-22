---
"@nerima-games/mc-render": patch
---

Stop allocating a new GPU position buffer for the held tool on every update. The buffers are now rewritten in place when the field of view or aspect ratio changes.
