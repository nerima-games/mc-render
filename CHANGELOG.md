# @nerima-games/mc-render

## 0.24.0

### Minor Changes

- Keep rendering responsive while worker meshes are pending and support dynamic render distances.

### Patch Changes

- Reduce allocations while collecting light samples for chunk meshes.

## 0.23.2

### Patch Changes

- Align kernel, meshing, simulation, and worldgen pins for the W5 portal piston release chain.

## 0.23.1

### Patch Changes

- Fix outward winding on entity cubes and provide face normals for rendered entities and held items.

## 0.23.0

### Minor Changes

- Render an open mouth when an enderman is angry.

### Patch Changes

- Improve the visibility of early wheat and all nether wart growth stages, including mature nether wart.

- Generate and select redstone wire atlas variants for each power level.

- Render cutout special block faces with the cutout material and use texture coordinates and roles supplied by meshing.

- Add textures and item icons for spruce, jungle, and acacia logs and leaves.

## 0.22.2

### Patch Changes

- Draw the smoker, the blast furnace, and the smooth stone item, and turn the front of both stations toward their facing state. Upgrade together with mc-kernel 0.24.0 and mc-meshing 0.7.6: loading throws when the icon count and the kernel's item count differ, and older mc-meshing versions reject chunks once the kernel has the new blocks.

- Fix texture mip selection at repeated block boundaries.

## 0.22.1

### Patch Changes

- Close the seams between merged terrain faces, where dots of sky showed through.

  Chunks at full detail get more vertices and indices for it. Simplified chunks and non-cube shapes such as stairs keep their seams.

## 0.22.0

### Minor Changes

- Lower the graphics preset sooner on very slow machines. `recordAdaptiveFrameTime` records how long each frame took, and `advanceAdaptiveQuality` then also lowers the preset after 2 seconds of consecutive slow frames. At 2 frames per second that is 4 frames instead of 20. A single long stall does not lower it, and hosts that do not record frame times see no change.

- Add the `milk_bucket` item icon and move to the mc-kernel release that defines the item. The item icon atlas requires the 314 item types of that release.

### Patch Changes

- Pick each face image from the block's facing state, so pistons, furnaces, dispensers, droppers, observers and chests that differ only in direction no longer look identical.

## 0.21.0

### Minor Changes

- Particles spawned through `ParticleService` are visible again. They sampled a transparent corner of the atlas, and their mesh was culled whenever the world origin was off screen.

  `ParticleRequest` accepts an optional `block`, and `particleRequestForDomainEvent` sets it for `BlockBroken`, so broken blocks throw particles with their own texture. Other particles use a plain pale tile, including those for `BlockChangedByWorld`, because that event does not name the block.

## 0.20.1

### Patch Changes

- Simplified terrain (LOD 1 and 2) keeps its light. Each quad now samples light at the corner it had before simplification. The snapped corner could lie inside higher ground, which drew sunlit distant faces at 45% brightness.

- Fully grown nether wart no longer fails its chunk. The four ages now use the three existing images: ages 1 and 2 share the middle one, and age 3 uses the last.

## 0.20.0

### Minor Changes

- Add the surface a shipped host needs from the renderer:

  - `createProductionPostProcessingFactory` (`./browser`): one composer with runtime quality, device pixel ratio capping and the water refraction pre-pass, without any pixel readback. `renderModule` also accepts a quality getter.
  - `attachChunkStoreRenderer` / `makeChunkStoreMesher` accept `partialRemesh`, and the attachment reports `chunkStatistics` (LOD, full or partial re-mesh, quads per layer, ambient occlusion).
  - Hit feedback (`applyHitFeedbackEvent`, `advanceHitFeedback`, `isHitStopped`) and `createTracerRenderer`.
  - `advanceAdaptiveQuality` is now exported.

  Rendered images change in two cases, both only in the `./browser` runtime. Stars and the moon shadow are now hidden behind terrain instead of drawing over it. After `setEnvironment`, the production renderer no longer draws the sky dome and horizon, so the environment's clear color is visible.

## 0.19.0

### Minor Changes

- Add a touch movement stick (`advanceTouchStick`, `resetTouchStick`, `TOUCH_STICK_IDLE`), a latching sneak button (`TouchControlTarget.mode`, the `touchtoggle` input event) and `createTouchStickControlRoster`. Existing touch APIs behave as before.

## 0.18.2

### Patch Changes

- Select the animated atlas frame per vertex and compile the chunk shader's discard only for the alpha-tested layer, so software rasterisers shade fewer terrain pixels and do less work per pixel. Rendered pixels are unchanged.

## 0.18.1

### Patch Changes

- Stop allocating a new GPU position buffer for the held tool on every update. The buffers are now rewritten in place when the field of view or aspect ratio changes.

## 0.18.0

### Minor Changes

- Export the held-tool renderer from the root entry and draw camera-attached objects in the production path. The browser production presentation now displays the first-person arm.

- Custom Three.js surfaces must expose a boolean `visible` property on their camera type.

## 0.17.0

### Minor Changes

- Add chunk visibility statistics, a reduced-motion option, and default gamepad trigger bindings.

- Add opt-in per-column geometry upload observations to renderer attachments.

- Add held-tool presentation and spyglass view scaling with validated branded codecs and plain encoded host inputs.

### Patch Changes

- Update vulnerable Vite and semver dependencies.

## 0.16.0

### Minor Changes

- Add the action-level sets, `keyDisplayName`, and re-export of `planCrackStage`, `CrackStageIndex`, `CrackStagePlan`, `InteractionVisualInputError` from the root entry; reserve F1/F2/F3/F5 in `remap` with `key-reserved-by-game` for NEW assignments only, and note that settings already binding an F-key still decode.

- Export `createPostProcessingFactory` from the `./browser` entry. A host that builds its own production renderer can pass the returned `PostProcessingRendererFactory` as `postProcessing` and read GPU timings through `onGpuTiming`.

### Patch Changes

- Combine opaque and cutout geometry in 2×2 chunk regions.

## 0.15.1

### Patch Changes

- Correct the moon phase cycle to advance once per simulation day.

- Update mc-kernel to 0.19.0 and add map, slime ball, and copper block artwork.

## 0.15.0

### Minor Changes

- Change the public frame-input contract to sequence-based readings. InputSnapshot now requires sequence and bindings. Pass a reading to wasActionJustTriggered, wasButtonJustPressed, and wasUiClick; their live forms are removed. Frame consumers also pass the same reading to level queries.
  
  Brand `InputSnapshot.sequence` as `InputSequence` and export `INITIAL_INPUT_SEQUENCE` for initial fixtures. Use readings from the same service instance; no sequence constructor is public.
  
  endFrame(reading) consumes unread input through that sequence, preserves later arrivals and fractional wheel travel, and accepts spread or structuredClone copies. Use one reading per frame. Ending a reading with the same sequence again does not consume input twice. endFrame() consumes all current edges, clicks, pointer movement, and wheel travel, including fractional notches, while retaining input levels, axes, lock, and focus. Unlocked duplicate mousedown events for the same button and landing produce one click edge until mouseup or a landing change. Acquiring pointer lock clears UI press tracking so a missed UI mouseup cannot suppress gameplay clicks.
  
  Remove the consumption watermark so an out-of-range reading cannot prevent later valid readings from consuming input. Coalesce pointer and wheel contributions between sampled boundaries instead of storing each event separately.
  
  This changes the published contract rather than restoring the previous clearing behavior. It is a minor release under the [0.x versioning policy](../docs/versioning.md#0x-semver-policy).

## 0.14.1

### Patch Changes

- Fix duplicate uniforms and the missing animation varying in the composed translucent chunk shader.

## 0.14.0

### Minor Changes

- Align gamepad button indices with the browser's Standard Gamepad layout. The 0.13.0 table omitted both
  trigger slots, shifting later buttons by two: Start was at 7 instead of 9, and D-pad up was at 10
  instead of 12.

## 0.13.0

### Minor Changes

- Add `ParticleServiceForPool(pool, { renderContext })` to provide a particle service over an existing pool. The package root's `makeProductionWorldRenderer` exposes `particlePool` without a particle service; hosts can use this layer to spawn requests into that pool. The required getter supplies the host's current dimension and entity snapshot for request validation and follow resolution.
  
  `ParticleServiceLive` retains its existing optional render context. Both entrypoints share request validation and spawning behavior.

## 0.12.0

### Minor Changes

- [#73](https://github.com/nerima-games/mc-render/pull/73) [`98b4c68`](https://github.com/nerima-games/mc-render/commit/98b4c683bcd19aaf105f3e5bb434df37597a5ec3) Thanks [@takeokunn](https://github.com/takeokunn)! - Preserve resolver error types in `trackChunkLightColor`.

## 0.11.0

### Minor Changes

- [#60](https://github.com/nerima-games/mc-render/pull/60) [`5bb3d5c`](https://github.com/nerima-games/mc-render/commit/5bb3d5c5971cf277ccb5373cc516c85552115e2b) Thanks [@takeokunn](https://github.com/takeokunn)! - The browser frame payload carries `simulationTick`, `partialTick`, and `timeOfDayTicks`. `animationTimeSeconds` derives animation seconds from `(simulationTick + partialTick) / 20`; this calculation does not accumulate frame elapsed time or use `timeOfDayTicks`.
  Invalid clock fields return `AnimationClockInputError` before uniforms update. Per-vertex `ChunkAnimationKind` tags follow block identity: water, lava, fire, Nether portals, and End portals animate, while ice stays static even when it shares lava's atlas tile.
  The package root exports `ChunkAnimationKind` and the clock types `AnimationClockInput`, `AnimationClockInputError`, `AnimationSeconds`, `PartialTick`, and `TimeOfDayTicks`.

- [#59](https://github.com/nerima-games/mc-render/pull/59) [`9661955`](https://github.com/nerima-games/mc-render/commit/9661955468258966871085344f50a64498dedd21) Thanks [@takeokunn](https://github.com/takeokunn)! - Render nonempty opaque, cutout, blended, and water chunk layers with separate meshes and materials. Discard cutout fragments below the alpha threshold. Let Three.js sort blended and water meshes back-to-front by the projected depth of each chunk-layer mesh's bounding-sphere center. Route water block and fluid geometry through the water shader material.

- [#65](https://github.com/nerima-games/mc-render/pull/65) [`3a2fc40`](https://github.com/nerima-games/mc-render/commit/3a2fc40ff97c3bdfea0f44e0a5ac414c0b3a3583) Thanks [@takeokunn](https://github.com/takeokunn)! - Add original generated CC0 entity textures and atlas mappings, then expose the atlas through the world renderer's entity material factory.

- [#67](https://github.com/nerima-games/mc-render/pull/67) [`1811d35`](https://github.com/nerima-games/mc-render/commit/1811d356d820f712eb076c1d849f14abc1415dad) Thanks [@takeokunn](https://github.com/takeokunn)! - Align renderer dependency pins with mc-kernel 0.17.0, add textures for its new block types, and propagate typed light queue failures from mc-worldgen.

- [#65](https://github.com/nerima-games/mc-render/pull/65) [`3a2fc40`](https://github.com/nerima-games/mc-render/commit/3a2fc40ff97c3bdfea0f44e0a5ac414c0b3a3583) Thanks [@takeokunn](https://github.com/takeokunn)! - Add strict entity and frame input schemas for dimension-aware position, orientation, light, movement, and combat animation state, deriving animation time from the shared simulation clock. Add a typed catalog of distinctive cuboid models for the pinned kernel entity kinds, with unsupported kinds represented explicitly.

- [#61](https://github.com/nerima-games/mc-render/pull/61) [`2ccf9c9`](https://github.com/nerima-games/mc-render/commit/2ccf9c920b4cfa991f5ec3f484e6a13e7799c941) Thanks [@takeokunn](https://github.com/takeokunn)! - Add the sky, block selection and mining feedback, hand animation, and damage response.

- [#62](https://github.com/nerima-games/mc-render/pull/62) [`c353baa`](https://github.com/nerima-games/mc-render/commit/c353baa9d3b2f77fe35a921a95c21155507a6ae3) Thanks [@takeokunn](https://github.com/takeokunn)! - Add original mipmapped block textures and typed atlas mappings.

- [#66](https://github.com/nerima-games/mc-render/pull/66) [`c9b5d67`](https://github.com/nerima-games/mc-render/commit/c9b5d6725d816eca8adbf2832c9bb911ce12c50f) Thanks [@takeokunn](https://github.com/takeokunn)! - Use mc-meshing 0.7.0 with mc-kernel 0.17.0 to mesh block states, fluid flow, and rail shapes. State-bearing chunks select their block models and crop texture stages from the encoded per-cell state. A typed texture lookup failure skips only the affected chunk; repeated faults are counted and can be drained through `WorldRendererAttachment.drainFaults`.

- [#64](https://github.com/nerima-games/mc-render/pull/64) [`c307445`](https://github.com/nerima-games/mc-render/commit/c307445babc32f92292a77ee4d99f97ab5a4a884) Thanks [@takeokunn](https://github.com/takeokunn)! - Expose host-controlled render distance, LOD meshing, worker startup, particles, color correction, and weather rendering.

- [#63](https://github.com/nerima-games/mc-render/pull/63) [`fc42a24`](https://github.com/nerima-games/mc-render/commit/fc42a24f5f492405422c70392cf653b6d80f49de) Thanks [@takeokunn](https://github.com/takeokunn)! - Add a deterministic item icon atlas and type-specific visuals for dropped items, arrows, and eye projectiles.

### Patch Changes

- [#71](https://github.com/nerima-games/mc-render/pull/71) [`a8ad9be`](https://github.com/nerima-games/mc-render/commit/a8ad9beefacd62e36b9440fb8cb119957890b584) Thanks [@takeokunn](https://github.com/takeokunn)! - Update mc-sim to 0.11.1 and mc-worldgen to 0.9.1.

## 0.10.0

### Minor Changes

- Pin mc-kernel to 0.14.0, mc-meshing to 0.5.0, mc-sim to 0.9.0, and mc-worldgen to 0.8.0.

## 0.9.0

### Minor Changes

- Publish the browser runtime from `@nerima-games/mc-render/browser` with its own
  DOM-aware release build. Expose the typed `ParticleService` request API and the
  exhaustive `DomainEvent` particle mapper from the package root. Migrate to
  mc-sim 0.6.0 and mc-worldgen 0.7.0, and validate public rendering inputs with
  typed failures. Use the kernel brands `PositionAxis` and `DeltaTimeSecs` with
  mc-render's `ParticleUvCoordinate`, `ParticleBurstCount`, and `ParticleTileIndex`
  in the low-level particle API. Accept `ParticleSpawnSpecEncoded` for low-level
  spawns and decode it with `ParticleSpawnSpecSchema` before writing to pool
  buffers. The `spawnBurst`, `spawnBlockBurst`, and `advanceParticles` signatures
  require branded values; callers that start from numbers must decode them with
  the exported schemas.

## 0.8.0

### Minor Changes

- [#42](https://github.com/nerima-games/mc-render/pull/42) [`5cd99c8`](https://github.com/nerima-games/mc-render/commit/5cd99c887480dd8773086c67d046d9a72682f5df) Thanks [@takeokunn](https://github.com/takeokunn)! - Follow mc-kernel 0.8.0, mc-meshing 0.3.0, mc-worldgen 0.5.0, and mc-sim 0.5.0. The renderer now requires the published versions and reads the authoritative camera pose from mc-sim's `PlayerService.cameraPose`; the `authoritativePose` and `initialPose` render inputs are removed. Chunk keys and chunk block storage now use the kernel and meshing contracts, and the fixed-step simulation quantities remain owned by their upstream packages.

- [#41](https://github.com/nerima-games/mc-render/pull/41) [`18a597c`](https://github.com/nerima-games/mc-render/commit/18a597c799ab702f9ce92b90ab8a12d5a8dc5497) Thanks [@takeokunn](https://github.com/takeokunn)! - Harden the renderer's strict TypeScript and browser input boundaries, including runtime decoding for persisted input settings and worker responses. ScratchMap and ParticlePool construction now use opaque brands, so hand-built values are rejected by the public types.

## 0.7.0

### Minor Changes

- [#31](https://github.com/nerima-games/mc-render/pull/31) [`1232943`](https://github.com/nerima-games/mc-render/commit/1232943cd7a3588a83ebb5a1a5dd206918e911b7) Thanks [@takeokunn](https://github.com/takeokunn)! - Thread `@nerima-games/mc-kernel`'s `Dimension` through the environment planner and the weather environment builder, so the sky, fog and sun depend on which dimension the camera is in. `overworld` — the day/night sky driven by `daylight` — stays the default everywhere, so every existing caller's output is unchanged byte-for-byte; the two new presets are the nether (a fixed, sunless haze that ignores `daylight`, with a much tighter fog interval so it closes in well short of the far plane) and the end (a dark, sunless clear colour, deliberately not pure black — see `END_VOID_COLOR`'s note on why). Neither preset drives `sunIntensity` from `daylight`: there is no day/night cycle without an open sky.
  
  `RenderEnvironmentPlan` gains a `dimension: Dimension` field echoing the resolved dimension, so a host can branch on it later (e.g. an end starfield, which is real rendering work — new geometry, not a colour swap — and is deliberately not part of this change).
  
  Threaded through three existing entry points, each via a new optional parameter/field so nothing already calling them needs to change:
  
  - `WorldRendererOptions.dimension?: Dimension` — the renderer's startup sky, alongside the existing `daylight` option.
  - `WorldWeatherSnapshot.dimension?: Dimension` — the sky a planned weather frame renders, alongside the existing `daylight` field.
  - `WeatherRenderer.stop(daylight?, dimension?)` — the sky restored when precipitation stops.
  
  Also exports `planRenderEnvironment`, `NETHER_FOG_COLOR`, `END_VOID_COLOR`, and `DEFAULT_DIMENSION` from the package root, alongside the existing `DAY_SKY_COLOR`/`NIGHT_SKY_COLOR`/`DEFAULT_ENVIRONMENT_FAR_PLANE`. `Dimension` itself is not re-exported — consumers already import it from `@nerima-games/mc-kernel` directly, per this package's existing "vocabulary is not mirrored" policy (`src/index.ts`'s own closing note).

## 0.6.0

### Minor Changes

- [#26](https://github.com/nerima-games/mc-render/pull/26) [`bd5b4c1`](https://github.com/nerima-games/mc-render/commit/bd5b4c11aa250aeb9aec4e7cff69e67170ac56af) Thanks [@takeokunn](https://github.com/takeokunn)! - Add arrow-key navigation WITHIN a keyboard focus group (DN-16 §5(a)), the one piece the observation feature (`focusin`/`focusout` → `InputSnapshot.keyboardFocus`) shipped without: `ArrowLeft`/`ArrowUp` move to the previous member, `ArrowRight`/`ArrowDown` to the next, wrapping at both ends the same way the mouse wheel already cycles the hotbar (`wrapHotbarSelection`, reused rather than re-derived). Disabled while the pointer is locked, on the same argument `reportsKeyboardFocus` already states for the read side: the same arrow may be steering the avatar, and `document.activeElement` does not move on lock, so the mask has to apply to the write side too.
  
  `application/dom-surface.ts` gains `DomDocument.activeElement` and a new `FocusableTarget` type (`{ focus(): void }`) — the first member in that file the adapter WRITES rather than only compares — and `FocusGroupTargets.targets` narrows from `ReadonlyArray<unknown>` to `ReadonlyArray<FocusableTarget>` accordingly; a real `HTMLElement.focus()` satisfies it without a cast (`test/fixtures/dom-surface.ts`). `domain/focus-navigation.ts` gains `focusStepForDirection` / `focusNavigationStepForCode`, composing with the arrow-code vocabulary already there.
  
  No host wiring changes: `installInputListeners` picks this up automatically wherever `focusGroups` is already provided, and `event.preventDefault()` is never called for it — `mayPreventDefault('keydown')` stays `false`, on purpose, so a `keydown` exception for arrows could not also become one for Tab.
  
  Verified against a real browser (Chrome via CDP), not only the Node-side fakes: a real `HTMLElement.focus()` call, triggered by a real `KeyboardEvent('keydown', { code: 'ArrowRight' })` dispatched at `window`, moves `document.activeElement` and round-trips through the existing `focusin`/`focusout` listeners back into `InputSnapshot.keyboardFocus`, with `event.defaultPrevented` staying `false`.

## 0.5.2

### Patch Changes

- [#24](https://github.com/nerima-games/mc-render/pull/24) [`840485c`](https://github.com/nerima-games/mc-render/commit/840485c51e603f9747d406d17f2c16e23c1f8530) Thanks [@takeokunn](https://github.com/takeokunn)! - Align internal pins to the current published versions
  
  - `@nerima-games/mc-meshing` to 0.1.6
  - `@nerima-games/mc-sim` to 0.4.2
  - `@nerima-games/mc-worldgen` to 0.3.2
  Each of these upstream releases contained a pin change and no source change,
  so no behaviour moves with this bump.

## 0.5.1

### Patch Changes

- [#22](https://github.com/nerima-games/mc-render/pull/22) [`3155686`](https://github.com/nerima-games/mc-render/commit/3155686070077fe672f97f3576210f31dfbeceb0) Thanks [@takeokunn](https://github.com/takeokunn)! - Align pinned dependencies to the current published set: `@nerima-games/mc-kernel` 0.4.0 → 0.7.0, `@nerima-games/mc-sim` 0.2.1 → 0.4.1, `@nerima-games/mc-worldgen` 0.2.0 → 0.3.1. No source change was required: every kernel property this package reads (`opacity`, `collisionShape`, `renderKind`, `fluid`) is still consumed as its full multi-valued union rather than narrowed to a boolean, and this package never reads `BLOCK_ID_MAX` as a bitmask or storage bound. `pnpm verify`, `pnpm test:coverage` (100% on all four axes), `pnpm build`, and `pnpm package:verify` all pass against the new pins.

## 0.5.0

### Minor Changes

- [`253baa0`](https://github.com/nerima-games/mc-render/commit/253baa0a07f8092334fd678788a6d0a271051d3a) Thanks [@takeokunn](https://github.com/takeokunn)! - Move mc-compose's `apps/render-preview` and `apps/shader-probe` fixture/probe pages into this repository's own `apps/`, now importing this package's source directly and built with a new `vite` dev/build setup (`pnpm dev:web` / `pnpm build:web` / `pnpm preview:web`). Also lowers the game-rule logic mc-compose carried alongside them (Wave 1, W1-L5): a multi-finger touch-look controller and touch-control roster builder in `browser-input-adapter.ts`, a native mouse-click queue in `input-service.ts`, a chunk-light resolution tracker in `domain/voxel-lighting.ts`, a software-rasterizer quality helper in `domain/post-processing.ts`, and a frame-budgeted `DirtySource` decorator (`makeBudgetedDirtySource`) in `application/world-sync.ts`.

## 0.4.0

### Minor Changes

- [#18](https://github.com/nerima-games/mc-render/pull/18) [`8da0ca0`](https://github.com/nerima-games/mc-render/commit/8da0ca01aac7062033fdce1d7ab10fc5fe363815) Thanks [@takeokunn](https://github.com/takeokunn)! - Repoint the LOD vocabulary (`CHUNK_SIZE`, `LOD_LEVELS`, `LodLevel`, `LodLevelSchema`, `STEP_FOR_LOD`) from the local `domain/lod-vocabulary.ts` mirror to `@nerima-games/mc-meshing`, now that mc-meshing has published it. The barrel no longer re-exports these names; consumers import them from `@nerima-games/mc-meshing` directly.

### Patch Changes

- [#17](https://github.com/nerima-games/mc-render/pull/17) [`d0e146e`](https://github.com/nerima-games/mc-render/commit/d0e146e3c5d9c0b615de2b41b5bf333f5b2dbf0d) Thanks [@takeokunn](https://github.com/takeokunn)! - Complete the org toolchain devDependency pin set: knip 6.33.0 (its verify gate arrives in Wave 3; the pin belongs to the Wave 0 table) plus @effect/vitest 0.30.0 where it was missing.

## 0.3.0

### Minor Changes

- [#10](https://github.com/nerima-games/mc-render/pull/10) [`8bc3635`](https://github.com/nerima-games/mc-render/commit/8bc363520789c1a054d9c1b0f75f2f0db1b54b2e) Thanks [@takeokunn](https://github.com/takeokunn)! - Clear every `oxlint --deny-warnings` violation across `src/`, `apps/`, `scripts/`, and `test/`, and close the coverage gate (all four metrics now above the 99% threshold, up from below it since the 2026-08-01 org rollout).
  
  `.oxlintrc.json` gained a small number of narrow, evidence-based base-rule refinements rather than per-file suppressions: an `id-length` exception for the graphics-domain vector/color vocabulary (`x`/`y`/`z`/`u`/`v`/`r`/`g`/`b`/`a`, matching Three.js's own field names), a `no-underscore-dangle` allowance for Effect's `_tag` discriminated-union field, and file-scoped `max-params` exemptions for published entry points confirmed (by inspecting the sibling `mc-compose` checkout) to be called positionally by real external code — `makeWorldRenderer`, `makeProductionWorldRenderer`, `syncWorld`, `buildChunkGeometry` — plus `src/domain/particle-pool.ts`, whose already-documented zero-allocation frame-path design predates this change.
  
  Two previously-unused exported functions had their signatures reshaped from long positional argument lists into an options object, with zero known external callers (verified against this repo and the sibling `mc-compose`/`mc-playground-kit` checkouts):
  
  - `attachChunkStoreRenderer(renderer, store, options?, config?)` → `attachChunkStoreRenderer(renderer, store, options?)`, where `options.config` now carries the mesh config.
  - `preparePerspectiveFrustum(camera, verticalFovDegrees, aspect, nearPlane, farPlane)` → `preparePerspectiveFrustum(frustum: PerspectiveFrustum)`, reusing the file's own existing `PerspectiveFrustum` type.
  
  No other exported function's signature or runtime behavior changed. The coverage work added real behavioral tests for previously-untested branches across `src/application/**` and `src/domain/**`; a handful of branches that proved genuinely unreachable through any public call path (documented in each case, e.g. `worker-pool.ts`'s post-`shift()` guard on a provably non-empty queue) remain uncovered rather than forced with `v8 ignore`.

- [#14](https://github.com/nerima-games/mc-render/pull/14) [`89eaff2`](https://github.com/nerima-games/mc-render/commit/89eaff22c579d2876d8581566bf1828a6a19d876) Thanks [@takeokunn](https://github.com/takeokunn)! - Land the local main: renderer implementation, browser runtime boundary, and the uninitialized mirrored-camera state and ThreeMaterialSide exports.

### Patch Changes

- [#15](https://github.com/nerima-games/mc-render/pull/15) [`0e443ec`](https://github.com/nerima-games/mc-render/commit/0e443ecd69f92e56572aa3f39e88af3fab3ba462) Thanks [@takeokunn](https://github.com/takeokunn)! - Toolchain frozen to org pin set (TypeScript 7.0.2, vitest 4.1.11, effect 3.22.1, node 24, pnpm 11.24.0); build switched to tsc emit; release workflow added

## 0.2.0

### Minor Changes

- Add deterministic daylight environment planning and synchronize the sky clear
  colour, chunk sunlight, and distance fog through `WorldRenderer`.

### Patch Changes

- [`86996da`](https://github.com/nerima-games/mc-render/commit/86996da57dea437e2dc3d5a1558717a9c54f78e6) Thanks [@takeokunn](https://github.com/takeokunn)! - Integrate worldgen sky and block light into chunk vertex colours, including dirty re-sync and boundary-safe sampling.

- [#1](https://github.com/nerima-games/mc-render/pull/1) [`5ab0fde`](https://github.com/nerima-games/mc-render/commit/5ab0fdebd4a950dc642e7f79270c35852f1c6c23) Thanks [@takeokunn](https://github.com/takeokunn)! - Migrate to the org's `src/` package layout (PACKAGE_STANDARD.md) and add the
  previously-undeclared `@nerima-games/mc-sim` runtime dependency, aligning
  `package.json#dependencies` with the Tier2 dependency graph declared in
  DEPENDENCY_POLICY.md and `docs/architecture.md` §3.1. No shipped import from
  `mc-sim` exists yet (the `CameraPoseSnapshot` type it conceptually owns is
  still provisionally mirrored in `src/domain/kernel-vocabulary.ts`); this only
  corrects the declared dependency to match the documented graph ahead of that
  mirror being retired.
