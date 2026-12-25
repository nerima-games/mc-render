---
'@nerima-games/mc-render': minor
---

Particles spawned through `ParticleService` are visible again. They sampled a transparent corner of the atlas, and their mesh was culled whenever the world origin was off screen.

`ParticleRequest` accepts an optional `block`, and `particleRequestForDomainEvent` sets it for `BlockBroken`, so broken blocks throw particles with their own texture. Other particles use a plain pale tile, including those for `BlockChangedByWorld`, because that event does not name the block.
