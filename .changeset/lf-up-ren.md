---
'@nerima-games/mc-render': minor
---

Add the surface a shipped host needs from the renderer:

- `createProductionPostProcessingFactory` (`./browser`): one composer with runtime quality, device pixel ratio capping and the water refraction pre-pass, without any pixel readback. `renderModule` also accepts a quality getter.
- `attachChunkStoreRenderer` / `makeChunkStoreMesher` accept `partialRemesh`, and the attachment reports `chunkStatistics` (LOD, full or partial re-mesh, quads per layer, ambient occlusion).
- Hit feedback (`applyHitFeedbackEvent`, `advanceHitFeedback`, `isHitStopped`) and `createTracerRenderer`.
- `advanceAdaptiveQuality` is now exported.

Rendered images change in two cases, both only in the `./browser` runtime. Stars and the moon shadow are now hidden behind terrain instead of drawing over it. After `setEnvironment`, the production renderer no longer draws the sky dome and horizon, so the environment's clear color is visible.
