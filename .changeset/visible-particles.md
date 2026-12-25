---
'@nerima-games/mc-render': patch
---

Particles spawned through `ParticleService` are visible again. They sampled a transparent corner of the atlas, and their mesh was culled whenever the world origin was off screen. They now use a plain pale tile, so block-break particles do not show the broken block's texture.
