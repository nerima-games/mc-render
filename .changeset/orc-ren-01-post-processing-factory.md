---
"@nerima-games/mc-render": minor
---

Export `createPostProcessingFactory` from the `./browser` entry. A host that builds its own production renderer can pass the returned `PostProcessingRendererFactory` as `postProcessing` and read GPU timings through `onGpuTiming`.
