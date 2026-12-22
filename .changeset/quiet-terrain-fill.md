---
'@nerima-games/mc-render': patch
---

Select the animated atlas frame per vertex and compile the chunk shader's discard only for the alpha-tested layer, so software rasterisers shade fewer terrain pixels and do less work per pixel. Rendered pixels are unchanged.
