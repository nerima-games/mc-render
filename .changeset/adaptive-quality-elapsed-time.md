---
'@nerima-games/mc-render': minor
---

Lower the graphics preset sooner on very slow machines. `recordAdaptiveFrameTime` records how long each frame took, and `advanceAdaptiveQuality` then also lowers the preset after 2 seconds of consecutive slow frames. At 2 frames per second that is 4 frames instead of 20. A single long stall does not lower it, and hosts that do not record frame times see no change.
