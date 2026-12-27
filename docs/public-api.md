# 公開API

plan.md §3.9 は主要な公開APIを

> `WorldRenderer`（chunk ダーティ購読→メッシュ更新）、ポストFXチェーン、`InputService`、
> グラフィックス品質プリセット適用

と書いている。本書はそれを、**参照実装の実コードと突き合わせて**具体化したもの。
参照実装のパスは `takeokunn/ts-minecraft` リポジトリルート相対。本リポジトリの
パスは mc-render ルート相対。

## 0. 参照実装のサービス定義方式

参照実装は `Effect.Service` クラスを主に使い、一部で `Context.GenericTag` を使う
（`packages/game/domain/physics-port.ts:14,22,29`）。
Tag 名は `@minecraft/...`。

**新実装は `Context.Tag` + 明示的な `Layer` に統一する**（`application/input-service.ts` 参照）。
理由は mc-sim の `docs/public-api.md` §0 と同じで、加えてこのリポジトリ固有の理由がある:
**kit がプレビューを 2 枚並べる**ので、レンダラも入力サービスも複数インスタンス作れる必要がある。
参照実装の `entity-renderer.ts:39-41` が scratch をモジュールロード時ではなく
サービスファクトリ内で作っているのは、テストのモック都合だが結果として同じ性質を得ている。

Tag 名は `@nerima-games/mc-render/XxxService`。

## 1. ポストFXチェーン

### 1.1 公開するもの

```typescript
// domain/post-processing.ts
const POST_PROCESSING_PASS_ORDER: readonly [
  'render', 'gtao', 'godRays', 'bloom', 'bokeh', 'composite', 'colorCorrection', 'smaa', 'output',
]
type PostProcessingPass = (typeof POST_PROCESSING_PASS_ORDER)[number]

type ComposerRenderTarget = 'ldr' | 'hdr'
type GraphicsQuality = {
  readonly composerRenderTarget: ComposerRenderTarget
  readonly godRaysSamples: number
  readonly bloomStrength: number
  readonly refractionThrottleFrames: number
  readonly refractionMinScreenRatio: number
  readonly pixelRatioCap: number
  readonly ssaoEnabled: boolean
  readonly godRaysEnabled: boolean
  readonly bloomEnabled: boolean
  readonly dofEnabled: boolean
  readonly smaaEnabled: boolean
  readonly useCompositePass: boolean
}
const QUALITY_PRESETS: Record<'low' | 'medium' | 'high' | 'ultra', GraphicsQuality>

const isCompositeActive: (quality: GraphicsQuality) => boolean

// チェーンの要素は「パス」と「そのパスが実行するエフェクト」。
// 通常のパスでは effects === [pass]。`composite` では包摂したパスの一覧で、
// それが `high` と `ultra` を区別する唯一の値である（パス順は同じ）。
type PostProcessingStep = {
  readonly pass: PostProcessingPass
  readonly effects: ReadonlyArray<PostProcessingPass>
}
type ColorVisionCorrection = 'off' | 'protanopia' | 'deuteranopia' | 'tritanopia'
type ColorFilterInput = {
  readonly colorVisionCorrection: ColorVisionCorrection
  readonly underwater: boolean
}
const buildPostProcessingChain: (quality: GraphicsQuality, colorFilter?: ColorFilterInput) => ReadonlyArray<PostProcessingStep>
const chainPasses: (chain: ReadonlyArray<PostProcessingStep>) => ReadonlyArray<PostProcessingPass>
const chainEffects: (chain: ReadonlyArray<PostProcessingStep>) => ReadonlyArray<PostProcessingPass>
const validatePostProcessingChain: (chain: ReadonlyArray<PostProcessingPass>) => ReadonlyArray<ChainViolation>
const isCanonicalChain: (chain: ReadonlyArray<PostProcessingPass>) => boolean
```

`ColorVisionCorrection` uses the mc-sim setting values `off`, `protanopia`,
`deuteranopia`, and `tritanopia`. `ColorVisionCorrectionSchema`,
`ColorFilterInputSchema`, `decodeColorFilterInput`, `planColorCorrection`,
`makeColorCorrectionShader`, `makeColorCorrectionPass`, and
`updateColorCorrectionPass` are exported from the root entry. The browser entry
installs the `colorCorrection` pass when the color or underwater filter is
active (`src/domain/post-processing.ts:434`, `src/browser.ts:796`). Setters
refresh the active pass uniforms for the next draw (`src/browser.ts:1001,1927-1930`).

### 1.2 参照実装との照合

| 事項 | 参照実装 | 新実装 |
| --- | --- | --- |
| 構築箇所 | `packages/app/application/main/session-post-processing.ts:33-154`（**mc-app にあった**） | mc-render 内。合成層に描画設定を置かない |
| パス順序 | `addPass` の文の並び（:51, :63, :76, :94, :110, :127, :137, :142） | 配列 `POST_PROCESSING_PASS_ORDER` + 検証関数 |
| 無効パス | 作って `enabled = false`（composite 有効時） | **作らない**。無効パスもレンダーターゲットは確保する（:53-56） |
| プリセット解決 | `resolvePreset`（`packages/game/application/settings-service.config.ts`） | `QUALITY_PRESETS`。ポストFX・屈折間引き・DPR上限は転写済み |
| 定数 | `packages/app/application/main.config.ts:30-32` `GTAO_BLEND_INTENSITY = 0.8`、`BLOOM_*`、`BOKEH_*` | 未移植 |

### 1.3 プリセット項目の現況

`GraphicsQuality` は 12 フィールドを持ち、各プリセットを `QUALITY_PRESETS` に定義する
（`src/domain/post-processing.ts:141-165,241-298`）。次の品質項目はブラウザ経路で使う:

- `composerRenderTarget` は描画先の LDR/HDR を選び、Three.js の texture type に写す
  （`src/domain/browser-render-policy.ts:795-810`、`src/browser.ts:569`）
- `bloomStrength` は `UnrealBloomPass` に渡す
  （`src/browser.ts:515-522`）
- `godRaysSamples` は God rays shader のサンプル数に使う
  （`src/browser.ts:787-794`）
- `pixelRatioCap` は browser DPR の上限を決める
  （`src/domain/browser-render-policy.ts:747-784`、`src/browser.ts:1444-1446,2067`）

影解像度は未対応である。実時間の影を描く THREE ライトがないためである。

視界距離はプリセットと独立したホスト入力である。mc-sim の `renderDistance` は
`WorldRendererOptions` にホスト入力として公開し、チャンク範囲制限とメッシュ LOD に使う。
`world.renderDistance` と LOD 用 `renderDistance` はホストが同じ値を渡す
（`src/application/world-renderer.ts:908,1761-1765`、
`src/application/chunk-store-mesher.ts:368-376`）。

`ColorVisionCorrection` は mc-sim の `Settings['colorVisionCorrection']` を参照し、
`off | protanopia | deuteranopia | tritanopia` を受け付ける。
`ColorFilterInputSchema` は色補正と水中状態を余剰プロパティも拒否して検証する。
ブラウザ runtime は `colorVisionCorrection` を初期値として受け取り、
`setColorVisionCorrection` と `setUnderwater` で動作中のパスを更新する。

### 1.4 THREE.js アダプタへの契約

- `buildPostProcessingChain` の出力を**その順で**歩いて `composer.addPass` する
- 各パスの構築は「チェーンに含まれるときだけ」行う
- **`composite` を組み立てるときは、そのステップの `effects` を入力として使う。**
  `GraphicsQuality` を読み直してはならない —— チェーンをデータにした意味が消える。
  `effects` が無かった頃、`high` と `ultra` は同一の配列で、ドキュメント通りに
  歩いたアダプタは両方に同じコンポーザを作り、ultra のプレイヤーには
  god ray も被写界深度も出なかった
- 起動時に `validatePostProcessingChain(chainPasses(chain))` を通し、違反があれば
  開発ビルドで大声で落ちる

### 1.4.1 出荷用のアダプタ（`./browser`）

`createProductionPostProcessingFactory({ getQuality, getViewport, getColorFilter?, onRefraction? })`
は `makeProductionWorldRenderer` に渡す `postProcessing` を返す。`getQuality` は描画のたびに読み、
返るオブジェクトが前回と別なら composer を作り直すので、プリセットは同じオブジェクトを返し続ける。
パスの並びは `setPostProcessingChain` で渡されたチェーンであり、初期値は空（何も描かない）。
同じ getter を渡した `renderModule` の `render:post-fx` が毎フレーム渡すので、`renderModule` を使わないホストは自分で渡す。
水面の屈折プリパスもこのアダプタが持ち、`onRefraction` が毎フレームの実行有無と水面の画面占有率を通知する。
参照描画、`readPixels`、SSIM、GPU 時間の計測はしない。

`advanceAdaptiveQuality` はプリセットを 1 段ずつ上げ下げする純粋関数で、切り替えは getter の返り値を差し替えて反映する。
毎フレーム、先に `recordAdaptiveFrameTime(state, frameSecs)` を呼ぶと、遅いフレーム（50 FPS 未満）が続いて合計 2 秒に達したときにも 1 段下がる。
1 フレームの加算は 0.5 秒までなので、1 回の停止では下がらない。呼ばなければ、下がる条件は 20 フレームの連続だけである。

### 1.4.2 ヒット演出（`domain/hit-feedback`、`createTracerRenderer`）

`applyHitFeedbackEvent(state, event)` と `advanceHitFeedback(state, deltaSecs)` は hit-stop と弾道を値で持つ。
ホストは `isHitStopped(state)` の間 `draw` を呼ばない（シミュレーションは進める）。
弾道は `createTracerRenderer(surface)` の `sceneObject` を scene に追加し、`update` に表示中の dimension の
tracer を渡して描く。
粒子は §1.6、被弾方向の表示は interaction renderer の `damageDirection` / `damageIntensity` が担う。

## 1.5 Particle requests and pools

`ParticleService` accepts requests with dimension-aware world positions through
`spawn(request): Effect.Effect<0 | 1, ParticlePoolInputError>`. It validates the
kind, world position, optional block, optional RGB color, lifetime, direction,
and followed entity with `ParticleRequestSchema` and the decode option
`onExcessProperty: 'error'`. Color channels must be finite values in `[0, 1]`,
and lifetime must be finite and positive. Invalid requests fail with
`ParticlePoolInputError` tagged `request` and reason `invalid-request`. Hosts
should also decode untrusted serialized data at their input boundary.

The supported kinds are `block-break`, `entity-hit`, `explosion`, `fire`,
`level-up`, `smoke`, and `water-splash`. Provide `ParticleService` with
`ParticleServiceLive`; each layer instance creates one `ParticlePool`. A request
returns `1` when accepted and `0`
when its dimension does not match the active render dimension or its followed
entity is unavailable.
When the pool is full, it evicts the oldest live particles and still accepts the
request. A followed particle tracks the entity each frame. A frame from another
dimension hides the particle while retaining its follow target. If the entity
disappears from a matching-dimension frame, the particle detaches at its last
position and continues for its remaining lifetime.

`block`, when supplied, is a kernel `BlockId`, and the particles show the side
texture of that block, multiplied by the tint. Without it, or for air and
unregistered ids, they show a plain pale tile.

`direction`, when supplied, is multiplied by the kind's base speed without
normalization. Without it, particles keep the pool's randomized burst velocity.
The following defaults apply when a request omits its color or lifetime:

| Kind | Count | Base speed (m/s) | RGB tint | Lifetime (s) |
| --- | ---: | ---: | --- | ---: |
| `block-break` | 6 | 2 | `(1, 1, 1)` | 0.5 |
| `entity-hit` | 4 | 1.5 | `(1, 0.35, 0.25)` | 0.5 |
| `explosion` | 16 | 3 | `(1, 0.55, 0.2)` | 0.5 |
| `level-up` | 8 | 1 | `(0.45, 1, 0.4)` | 0.5 |

`ParticleService` uses the listed count for each request kind. The low-level
`spawnBurst` function accepts an optional count override.

```typescript
import type { DeltaTimeSecs, PositionAxis } from '@nerima-games/mc-kernel'
import { Effect, Result, Schema } from 'effect'
import {
  PARTICLE_KIND_DEFAULTS,
  ParticleRequestSchema,
  ParticleService,
  ParticleServiceLive,
  ParticlePoolInputErrorSchema,
  ParticlePoolInputResultSchema,
  ParticleFrameSnapshotSchema,
  ParticleWorldCoordinateSchema,
  ParticleUvCoordinateSchema,
  ParticleBurstCountSchema,
  ParticleTileIndexSchema,
  ParticleDeltaSecsSchema,
  type ParticlePool,
  type ParticlePoolInputError,
  type ParticlePoolOptions,
  type ParticleFrameSnapshot,
  type ParticleBurstCount,
  type ParticleServiceLiveOptions,
  type ParticleSpawnSpec,
  type ParticleSpawnSpecEncoded,
  type ParticleTileIndex,
  type ParticleUvCoordinate,
  makeParticlePool,
  ParticleSpawnSpecSchema,
  spawnParticle,
  spawnBurst,
  spawnBlockBurst,
  advanceParticles,
  clearParticles,
  type ParticleRequest,
} from '@nerima-games/mc-render'
```

`ParticleServiceApi` has this service shape. Low-level pool operations return
typed `Result` values when options or numeric inputs are invalid. Their failure
shape is checked by `ParticlePoolInputErrorSchema` and
`ParticlePoolInputResultSchema`:

```typescript
type ParticleServiceApi = {
  readonly spawn: (request: ParticleRequest) => Effect.Effect<0 | 1, ParticlePoolInputError>
}

const makeParticlePool: (options?: ParticlePoolOptions) => Result.Result<ParticlePool, ParticlePoolInputError>
const ParticleSpawnSpecSchema: Schema.Codec<ParticleSpawnSpec, ParticleSpawnSpecEncoded>
const spawnParticle: (pool: ParticlePool, spawn: ParticleSpawnSpecEncoded) => Result.Result<boolean, ParticlePoolInputError>
const spawnBurst: (
  pool: ParticlePool,
  positionX: PositionAxis,
  positionY: PositionAxis,
  positionZ: PositionAxis,
  uvU: ParticleUvCoordinate,
  uvV: ParticleUvCoordinate,
  count?: ParticleBurstCount,
) => Result.Result<number, ParticlePoolInputError>
const spawnBlockBurst: (
  pool: ParticlePool,
  positionX: PositionAxis,
  positionY: PositionAxis,
  positionZ: PositionAxis,
  tileIndex: ParticleTileIndex,
  count?: ParticleBurstCount,
) => Result.Result<number, ParticlePoolInputError>
const advanceParticles: (
  pool: ParticlePool,
  dtSecs: DeltaTimeSecs,
  frame?: ParticleFrameSnapshot,
) => Result.Result<number, ParticlePoolInputError>
const clearParticles: (pool: ParticlePool) => Result.Result<void, ParticlePoolInputError>
const ParticlePoolInputErrorSchema
const ParticlePoolInputResultSchema
const ParticleFrameSnapshotSchema
type ParticleServiceLiveOptions = {
  readonly pool?: ParticlePoolOptions
  readonly renderContext?: () => ParticleFrameSnapshot
}
```

`PositionAxis` and `DeltaTimeSecs` come from `@nerima-games/mc-kernel`.
`ParticleUvCoordinate`, `ParticleBurstCount`, and `ParticleTileIndex` are
mc-render brands. `ParticleSpawnSpecEncoded` is the input type for
`spawnParticle`; its position, UV, lifetime, and optional velocity values are
plain numbers. `ParticleSpawnSpecSchema` decodes that input into the branded
`ParticleSpawnSpec` before writing to pool buffers.

The other low-level operations require branded values in their TypeScript
signatures. For example,
`Schema.decodeUnknownResult(ParticleWorldCoordinateSchema)(rawX)` returns a
`Result`; check it with `Result.isFailure` before passing its `success` value as
a `PositionAxis`. Use `ParticleWorldCoordinateSchema`,
`ParticleUvCoordinateSchema`, `ParticleBurstCountSchema`,
`ParticleTileIndexSchema`, and `ParticleDeltaSecsSchema` to decode the other
numeric inputs. At runtime, pool operations validate arguments again and return
`ParticlePoolInputError` when a value is outside its supported range.

The service decodes the value returned by `renderContext` with
`ParticleFrameSnapshotSchema` before each request. An invalid frame fails with
`ParticlePoolInputError` (`operation: 'render-context'`, `reason: 'invalid-frame'`);
a callback exception fails with `reason: 'render-context-failed'`.

`ParticlePool` is a branded value built by `makeParticlePool`. It exposes fixed
typed render buffers and read-only `activeCount`, `seed`, and `evictionCount`
diagnostics. The generator state, eviction sequence, and follow offsets remain
internal. Use the pool operations for low-level rendering; game code should
request particles through `ParticleService`.

### 1.6 Kernel DomainEvent particle mapping

`particleRequestForDomainEvent(event, context?)` is a pure mapper from the
mc-kernel 0.11.0 `DomainEvent` vocabulary to a `ParticleRequest`. It returns
`undefined` when a known event has no render particle or its entity position
cannot be resolved. It returns `UnhandledParticleEvent` only if a value from a
newer runtime carries an event tag outside mc-kernel 0.11.0's typed vocabulary.
The mc-kernel 0.11.0 `DomainEvent` union is handled exhaustively across all 20
tags. The mapper does not subscribe to the mc-sim event bus; the host owns that
subscription and passes each event to this mapper.

```typescript
export type ParticleEventContext = Readonly<{
  readonly positionOfEntity?: (entity: EntityId) => WorldPosition | undefined
}>

export type UnhandledParticleEvent = Readonly<{
  readonly _tag: 'UnhandledParticleEvent'
  readonly eventTag: string
}>

export type ParticleEventResult = ParticleRequest | UnhandledParticleEvent | undefined

export const particleRequestForDomainEvent: (
  event: DomainEvent,
  context?: ParticleEventContext,
) => ParticleEventResult
```

Block addresses become requests at the block center. Events without a captured position use
`ParticleEventContext.positionOfEntity` to resolve their actor or entity. If
that lookup has no position, the mapper returns `undefined` instead of
inventing a world coordinate. Requests for a resolved entity follow that entity
through `ParticleService`. Callers should treat `UnhandledParticleEvent` as an
unrecognized runtime tag that needs handling when the kernel vocabulary grows.

| Kernel event tag | ParticleRequest mapping |
| --- | --- |
| `EntityDamaged` | `entity-hit` at the event position, following the damaged entity |
| `BlockBroken` | `block-break` at the block center, with the broken block's texture |
| `Explosion` | `explosion` at the event position; creeper uses green tint and TNT uses red tint |
| `LevelUp` | `level-up` at the captured entity position, following the entity |
| `AchievementUnlocked` | No particle; achievement feedback belongs to the UI notification surface |
| `BlockPlaced` | Cyan-tinted `level-up` at the block center |
| `BlockChangedByWorld` | `fire` at the block center when the cause is fire, otherwise `block-break`; the event does not name the block, so the plain tile is used |
| `EntityDied` | `entity-hit` at the captured death position |
| `EntityHealed` | `level-up` at the resolved entity position |
| `EntitySpawned` | `level-up` at the captured spawn position, following the entity |
| `EntityTeleported` | `level-up` at the destination position, following the entity |
| `ItemDropped` | `block-break` at the dropped item's position |
| `ItemPickedUp` | `level-up` at the resolved actor position |
| `ItemConsumed` | `level-up` at the resolved actor position |
| `WeatherGameplayEffect` | Lightning uses a pale explosion tint; creeper charge uses the creeper tint; transformation uses a magenta `level-up` tint. Entity effects require a resolved position. |
| `ProjectileLaunched` | `entity-hit` at the origin, directed by the initial velocity and following the shooter |
| `ProjectileImpacted` | `entity-hit` at the impact position; entity hits follow the target |
| `ShieldBlocked` | Cyan-tinted `entity-hit` at the shield position, following the defender |
| `ExperienceCollected` | `level-up` at the resolved player position |
| `VehicleTransition` | No particle; mc-render has no mount-transition effect |

The public package entry exports `particleRequestForDomainEvent` and the
`ParticleEventContext` type:

```typescript
import {
  particleRequestForDomainEvent,
  type ParticleEventContext,
  type ParticleEventResult,
  type UnhandledParticleEvent,
} from '@nerima-games/mc-render'
```

## 2. InputService

### 2.1 公開するもの

```typescript
// domain/input-bindings.ts
type InputAction =
  | 'moveForward' | ... | 'attack' | 'use' | 'pickBlock'
  | 'hotbarSlot1' | ... | 'hotbarSlot9'     // Digit1..Digit9
  | 'escape'
type KeyCode = string                       // KeyboardEvent.code
type MouseButton = 'MouseLeft' | 'MouseMiddle' | 'MouseRight'
type InputCode = KeyCode | MouseButton      // バインドできるものすべて
const MOUSE_BUTTONS / MOUSE_BUTTON_BY_INDEX
type InputValidationError = { readonly _tag: 'InputValidationError'; ... }
const mouseButtonForIndex: (index: unknown) => Result.Result<MouseButton, InputValidationError>
const isMouseButton: (code: InputCode) => code is MouseButton
type KeyDisplayName = Brand.Branded<string, 'KeyDisplayName'>
const keyDisplayName: (code: InputCode) => KeyDisplayName  // 画面上のキー名（Esc / Ctrl / W / Left ...）
const DEFAULT_BINDINGS: Record<Exclude<InputAction, 'escape'>, InputCode>
const ESCAPE_OWNER: 'frame-handler'
const ESCAPE_KEY_CODE: 'Escape'
const isGameReservedKeyCode: (code: InputCode) => boolean  // F1 / F2 / F3 / F5（ゲーム機能が予約）
const GAMEPLAY_LISTENER_TARGET: 'window'
const MODAL_LISTENER_TARGET: 'document'
const bindingFor / actionForKey / remap / modalConsumedKeyReachesGameplay
const suppressesBrowserContextMenu: (pointerLocked: boolean) => boolean
const suppressesBrowserScroll: (pointerLocked: boolean) => boolean

// ホイール（§2.7）——InputCode ではない。デルタである
type WheelDeltaMode = 'pixel' | 'line' | 'page'
const WHEEL_DELTA_MODES / WHEEL_DELTA_MODE_BY_INDEX
const wheelDeltaModeForIndex: (index: unknown) => Result.Result<WheelDeltaMode, InputValidationError>
const WHEEL_PIXELS_PER_NOTCH: 100 / WHEEL_LINES_PER_NOTCH: 3 / WHEEL_PAGES_PER_NOTCH: 1
const notchesForWheelDelta: (deltaY: unknown, mode: unknown) => Result.Result<number, InputValidationError>
const wrapHotbarSelection: (current: unknown, steps: unknown, size: unknown) => Result.Result<number, InputValidationError>
const InputValidationErrorSchema
const MouseButtonForIndexResultSchema / WheelDeltaModeForIndexResultSchema
const WheelNotchesResultSchema / HotbarSelectionResultSchema

// ポインタロック（§2.8）
type PointerLockState = 'unlocked' | 'requested' | 'locked' | 'refused'
const POINTER_LOCK_STATES
const POINTER_LOCK_ACQUIRE_BUTTON: 'MouseLeft'
// クリックが**どこに落ちたか**（§2.11）。ロック対象 = ホストが名指しした canvas
type ClickLanding = 'lock-target' | 'ui' | 'elsewhere'
const CLICK_LANDINGS
const POINTER_LOCK_ACQUIRE_LANDING: 'lock-target'
const acquiresPointerLock: (
  button: MouseButton,
  state: PointerLockState,
  landing: ClickLanding,
) => boolean

// application/input-service.ts
type InputEvent =
  | { kind: 'keydown' | 'keyup'; code: KeyCode; target: ListenerTarget }
  // `landing` は mousedown だけ。ロック中は参照されず、解放は無条件（§2.11）
  | { kind: 'mousedown'; button: MouseButton; target: ListenerTarget; landing: ClickLanding }
  | { kind: 'mouseup'; button: MouseButton; target: ListenerTarget }
  | { kind: 'contextmenu'; target: ListenerTarget }
  | { kind: 'pointermove'; deltaX: number; deltaY: number }
  | { kind: 'wheel'; deltaY: number; deltaMode: WheelDeltaMode }
  | { kind: 'pointerlockchange'; locked: boolean }
  | { kind: 'pointerlockerror' }
  | { kind: 'blur' }
  | { kind: 'gamepadpress' | 'gamepadrelease'; action: InputAction; target: ListenerTarget }
  | { kind: 'gamepadtick'; axes: GamepadAxes }

type InputSequence = Brand.Branded<number, 'InputSequence'>
const INITIAL_INPUT_SEQUENCE: InputSequence

type InputSnapshot = {
  readonly sequence: InputSequence              // この reading の入力境界
  readonly bindings: Bindings                    // この reading のアクション対応
  readonly pressed: ReadonlySet<InputCode>       // キー + ロック中に押されたボタン
  readonly justPressed: ReadonlySet<InputCode>   // sequence までの未消費エッジ
  readonly heldActions: ReadonlySet<InputAction>      // pressed を現在のバインドで射影。escape を含まない
  readonly justTriggeredActions: ReadonlySet<InputAction> // justPressed を現在のバインドで射影。escape を含まない
  readonly uiClicks: ReadonlySet<MouseButton>    // sequence までの非ロック中のクリック
  // 同じクリックを「ボタン + 落ちた先」の対で。uiClicks はこれの射影（§2.11）
  readonly uiClickLandings: ReadonlyArray<UiClick>
  readonly pointerDelta: { x: number; y: number }
  readonly wheelNotches: number                  // 端数込みの累積ノッチ
  readonly wheelSteps: number                    // 整数ノッチ。ホットバーが読むのはこれ
  readonly pointerLocked: boolean                // pointerLockState === 'locked' の派生
  readonly pointerLockState: PointerLockState
  readonly gamepadAxes: GamepadAxes
}

// domain/gamepad-input.ts
type GamepadAxes = {
  readonly leftX: number; readonly leftY: number
  readonly rightX: number; readonly rightY: number
}
type GamepadSnapshot = {
  readonly connected: boolean
  readonly buttons: ReadonlyArray<{ readonly pressed: boolean; readonly value: number }>
  readonly axes: ReadonlyArray<number>
}
type GamepadAxesInputError = { readonly _tag: 'GamepadAxesInputError'; ... }
const normalizeGamepadAxes: (axes: unknown, deadzone?: unknown) => Result.Result<GamepadAxes, GamepadAxesInputError>
const GamepadAxesResultSchema

// application/gamepad-input-adapter.ts
type GamepadSource = () => ReadonlyArray<GamepadSnapshot | null>
type GamepadInputAdapter = { readonly poll: Effect<void>; readonly reset: Effect<void> }
const makeGamepadInputAdapter: (
  input: InputServiceApi,
  source: GamepadSource,
  bindings?: GamepadBindings,
) => GamepadInputAdapter

// ポインタロックの「要求」の出口。DOM 型は使わない（§2.8）
type UiClick = { readonly button: MouseButton; readonly landing: ClickLanding }

type PointerLockRequestOutcome = 'sent' | 'unavailable'
type PointerLockPort = { readonly request: Effect.Effect<PointerLockRequestOutcome> }
const UNAVAILABLE_POINTER_LOCK: PointerLockPort

type InputServiceApi = {
  readonly dispatch: (event: InputEvent) => Effect.Effect<void>
  readonly snapshot: Effect.Effect<InputSnapshot>
  readonly isActionActive: (action: InputAction, reading?: InputSnapshot) => Effect.Effect<boolean>
  readonly wasActionJustTriggered: (action: InputAction, reading: InputSnapshot) => Effect.Effect<boolean>
  readonly isButtonDown: (button: MouseButton, reading?: InputSnapshot) => Effect.Effect<boolean>
  readonly wasButtonJustPressed: (button: MouseButton, reading: InputSnapshot) => Effect.Effect<boolean>
  readonly wasUiClick: (button: MouseButton, reading: InputSnapshot) => Effect.Effect<boolean>
  readonly shouldSuppressContextMenu: Effect.Effect<boolean>
  readonly shouldSuppressWheelScroll: Effect.Effect<boolean>
  readonly pointerLockState: Effect.Effect<PointerLockState>
  readonly requestPointerLock: Effect.Effect<PointerLockState>
  // reading の sequence までを消費する。後着入力と wheel の端数は残す。
  // 省略時は現在のエッジ・クリック・pointer delta・wheel 全量を消費する。§2.7
  readonly endFrame: (frame?: InputSnapshot | undefined) => Effect.Effect<void>
  readonly clearHeld: Effect.Effect<void>
  readonly bindings: Effect.Effect<Bindings>
  readonly rebind: (action, key: InputCode) => Effect.Effect<RemapOutcome>
  readonly resetBindings: Effect.Effect<void>
}

const makeInputService: (bindings?: Bindings, pointerLock?: PointerLockPort) => Effect<InputServiceApi>
const InputServiceLayer: (bindings?: Bindings, pointerLock?: PointerLockPort) => Layer<InputService>

const LISTENER_PLAN: ReadonlyArray<{ event: string; target: ListenerTarget; note: string }>
const ESCAPE_POLICY
```

### フレームの reading と移行

`snapshot` は入力を消費せず、単調に進む入力境界 `sequence` と、その時点の
`bindings` を含む reading を返す。フレームごとに 1 つの reading を取得し、入力判定で共有する。
エッジの問い合わせ 3 種は reading が必須で、それを消費せず、現在のサービスの状態も読まない。
`isActionActive` と `isButtonDown` もフレーム内では reading を渡す。
引数を省略したレベルの問い合わせは、フレーム外で現在の押下状態を調べるために残す。

```ts
const reading = yield* input.snapshot
const opened = yield* input.wasActionJustTriggered('openInventory', reading)
const clicked = yield* input.wasButtonJustPressed('MouseLeft', reading)
const uiClicked = yield* input.wasUiClick('MouseLeft', reading)
const forward = yield* input.isActionActive('moveForward', reading)
yield* input.endFrame(reading)
```

以前の `wasActionJustTriggered(action)`、`wasButtonJustPressed(button)`、
`wasUiClick(button)` の呼び出しには reading を追加する必要がある。
手作りの `InputSnapshot` にも `sequence` と `bindings` が必要になる。

`sequence` は `InputSequence` 型で、初期 fixture には値 0 の `INITIAL_INPUT_SEQUENCE` を使う。
フレームでは同じ service インスタンスの `snapshot` が返した reading を渡す。
sequence の構築用 factory は公開しない。

```ts
import { INITIAL_INPUT_SEQUENCE, type InputSequence } from '@nerima-games/mc-render'

const sequence: InputSequence = INITIAL_INPUT_SEQUENCE
```

`endFrame(reading)` は、その sequence までに届いた未消費のエッジ・UI click・
pointer delta と整数ノッチだけを消費し、後着入力を次のフレームへ残す。
同じ sequence の reading を再び `endFrame` に渡しても二重に消費しない。
`{ ...reading }` や `structuredClone(reading)` も受け付け、元の object の同一性を要求しない。

`endFrame()` は実行時にあるエッジ・UI click・pointer delta・wheel をすべて消費し、
wheel の端数も残さない。どちらの形式も押下レベル、gamepad axes、pointer lock、
keyboard focus は維持する。`clearHeld` などのリセットは即時に適用され、
sequence を巻き戻さない。

非ロック中の同じボタン・同じ landing の重複 `mousedown` は `mouseup` まで抑止する。
landing が変われば、前の `mouseup` が届かなくても次のクリックを受け付ける。
ロック取得時はこの UI 押下記録を消し、ゲーム中の attack を抑止しない。

An omitted gamepad axis is treated as neutral. A present axis with an invalid,
non-finite, or out-of-range value returns `GamepadAxesInputError`.

### 2.2 参照実装との照合

参照実装 `packages/presentation/input/input-service.ts`（337 LOC）+ 周辺
（`virtual-input-state.ts` 64 / `gamepad-input-state.ts` 152 / `screenshot-service.ts` 50 /
`input-service-test-utils.ts` 75 / `index.ts` 3、計 **681 LOC**）。

| 事項 | 参照実装 | 新実装 |
| --- | --- | --- |
| DOM への接続 | `window` / `document` に直接 `addEventListener`（:178-190）、`typeof window !== 'undefined'` でガード（:171） | 注入された `InputEvent` を `dispatch` で受ける。`window` アダプタは別 Layer |
| 状態の保持 | `MutableRef` + `HashSet` / `HashMap`（`packages/entity/...` と同じ流儀） | `Ref` + 素の `Set`。**フレーム毎の一時集合ではない**ので永続構造の必要が無い |
| 押下エッジ | `justPressedKeysRef` を別に持つ（:161） | `justPressed`。同じ設計 |
| blur クリア | `handleBlur`（:159-168） | `clearHeld` / `dispatch({kind:'blur'})` |
| ポインタロック | `requestPointerLock`（:252-269）、`pointerlockchange`（:184）、`pointerlockerror`（:185, :150-153 は `console.warn` のみ） | `PointerLockPort` 越しに要求し、`pointerlockchange` / `pointerlockerror` の 2 つで答えを受ける 4 状態機械。§2.8 |
| ロック要求の失敗 | `pointerLockFallbackRef`（:52）。feature policy が拒否したら**ロック済みと嘘をつく**（:263-266, :282-284） | `refused` 状態。嘘をつかない。**未移植**（§2.8） |
| ホイール | 生の `event.deltaY` を累積（:130-133）。`deltaMode` を見ない | ノッチに正規化して累積。`endFrame(reading)` で reading の整数ノッチを消費し、端数と後着入力は持ち越す。§2.7 |
| ホットバー | 1-9 キーは `KeyMappings.HOTBAR_SLOT_*`、循環は `hotbar-service.ts:74-80` が符号だけ見る | `hotbarSlot1`..`9` は普通のバインド。循環幅は `wheelSteps`、剰余は `wrapHotbarSelection`。§2.7 |
| マウスボタン | `HashMap<number, boolean>` + `HashSet<number>`（:46-48）。`isMouseDown(2)` のように**番号で**読む | 名前（`MouseLeft` / `MouseMiddle` / `MouseRight`）でキーと**同じコード空間**に入れる。§2.5 |
| クリックのエッジ | `consumeMouseClick`（:286）。**読んだら消える** | `wasButtonJustPressed(button, reading)` は reading を問い合わせる。`endFrame(reading)` がその入力境界まで消費する。§2.5 |
| `contextmenu` | 無条件 `preventDefault`（:140-142） | ロック中のみ抑止。`suppressesBrowserContextMenu`。§2.6 |
| ゲームパッド | `domain/gamepad-input.ts` + `application/gamepad-input-adapter.ts` | 実装済み。ホストが `GamepadSource` を注入し、毎フレーム `poll` する |
| タッチ / 仮想入力 | `domain/input-bindings.ts` + `application/browser-input-adapter.ts` | 実装済み。DOM のタッチイベントを `InputEvent` に変換する |
| スクリーンショット | `screenshot-service.ts`（50 LOC） | Browser entry は canvas の PNG capture と F2 download を提供する。QA workflow の管理は host の責務 |
| キーリマッピング | 参照実装では UI 側（`packages/presentation/settings`） | `remap`。**規則（Escape 不可・重複不可）をここに持つ**のが差分 |

### 2.3 拒否を throw ではなく値で返す

`remap` は `RemapOutcome`（`ok` / `rejected` + 理由）を返す。
設定画面（mx-ui）から駆動されるものであり、リバインドの拒否は**通常の結果**であって例外ではない。
プレイヤーに理由を見せる必要がある。

拒否理由は優先順に:

1. `escape-is-not-bindable` — アクションとしても**キーとしても**不可。第 2 の所有者を作らせない
2. `unknown-action` — 壊れた永続設定 blob から実行時に到達しうる
3. `invalid-key` — キーが空でない文字列でない
4. `key-reserved-by-user-agent` — Tab。ブラウザがキーボードフォーカス移動に使う
5. `key-reserved-by-game` — F1 / F2 / F3 / F5。ゲーム機能（HUD・スクリーンショット・デバッグ・視点）が予約
6. `key-already-bound` — 1 キー 1 アクション。黙って奪うと、プレイヤーは実行できなくなった
   アクションと、その理由の手がかりの無さを同時に得る

`key-reserved-by-game` の予約は**新規割り当て（`remap`）だけ**に効く。ルールができる前に
保存された設定 blob が F キーをバインドしていても decode はそれを拒否せず、
既存の F キーは他キーのリマップを妨げない。

### 2.4 `.code` であって `.key` ではない

`DEFAULT_BINDINGS` は `KeyboardEvent.code`（`'KeyW'`）を持つ。`.key`（`'w'`）ではない。
`code` はレイアウト非依存なので、AZERTY でも Dvorak でも WASD は同じ指の下にある。
`.key` をバインドすると、フランス語配列のプレイヤーは前に進めなくなる。

## 2.5 マウスボタン — 公開モデルは番号ではなく名前

縦切りスパイクが「プレイヤーがブロックを壊す」を表現できず、破壊を `KeyB` に縛って回避した。
`InputEvent` にボタンの場合が無く、`INPUT_ACTIONS` に `attack` / `use` が無かったためである。
意図は半分実装されていた——`LISTENER_PLAN` は `contextmenu` を
「右クリックでブロックを置けるように」という注記付きで既に登録していた。

### 決定: `'MouseLeft' | 'MouseMiddle' | 'MouseRight'`

DOM はボタンを番号で渡す（`MouseEvent.button`: 0 左 / 1 中 / 2 右）。参照実装はその番号を
最後まで運び（`HashMap<number, boolean>`、`input-service.ts:46`）、呼び出し側は
`isMouseDown(2)`（`.../frame/stages/interaction-stage.ts:76`）と書く。
`camera-stage.ts:52` がその結果を `rightClickHeld` という名前に受け直しているのは、
名前があれば要らなかった注釈である。

名前を選んだ決め手はアダプタの都合ではなく、**バインドが永続化され、リマップされる**ことである。

- `{"attack": 2}` という設定 blob はキーコードと区別がつかず、人間が編集できない
- `remap` の重複検査が「番号の空間」と「文字列の空間」の 2 つを跨ぐことになる

名前にするとボタンはキーと**同じコード空間**（`InputCode`）に入り、キーボード経路が既に持っている
機構——1 コード 1 アクション、`justPressed` エッジ、`blur` クリア、`endFrame`——が
そのままボタンに効く。並行機構を作らない、が最も重要な性質である。
`InputCode` が 1 つで済むのは `KeyboardEvent.code` に `Mouse` で始まる値が**無い**からで、
`isMouseButton` はその前提の上でコードを見るだけで種別を判定できる。

番号→名前の変換は `mouseButtonForIndex` **1 箇所だけ**が知っている。
3 / 4（親指ボタン）は `undefined` を返して境界で落とす。参照実装は
`event.button` をそのまま記録していた（:120）ので、何にも読まれない状態が溜まっていた。

### ロック状態がクリックの意味を変える

ロック中のクリックはゲーム操作、非ロック中のクリックは UI 操作である。
サービスは既に `pointerlockchange` を追っているので、`dispatch` の時点で判定できる。

| 状態 | `mousedown` の行き先 | 読み口 |
| --- | --- | --- |
| ロック中 | `pressed` / `justPressed`（キーと同じ） | `isActionActive('attack', reading)` / `wasButtonJustPressed(button, reading)` |
| 非ロック中 | `uiClicks` のみ（**落ちた先つき**。§2.11） | `wasUiClick(button, reading)` / `reading.uiClickLandings` |

非ロック中も `mouseup` までの重複 `mousedown` は 1 エッジとして扱う。
UI の押下は、ロック状態が変わっても gameplay の attack エッジに変換しない。

非ロック中のクリックを**捨てない**のは、ポインタロックを取り直すクリックがまさにそれであり、
かつ 1 フレーム後にブロックを壊すのと同じ左クリックだからである。
`pressed` に入れないのは、`pressed` の中身が「ゲームプレイに使ってよいコード」であるという
不変条件を保つため。

参照実装はこの区別を持たない。`handleMouseDown`（:119-123）はロック状態に関係なく全部記録し、
ゲームプレイ側は `gamePausedRef`（`interaction-stage-snapshot.ts:56-62`）で止めている。
それは「非ロック = ポーズ」が常に成り立つ間だけ正しい。ロックを**取り直す**クリックが反例で、
フレームが状態変化を知る前に届く。

### ロックを失うと保持中のボタンは離される

DN-09（デルタを捨てる）と同型の理由。左ボタンを押しっぱなしで破壊中に Escape を押すと
ブラウザはロックを解除し、次のクリックはメニューに行くので `mouseup` は**来ない**。
キーは離さない——チャット入力もフレームハンドラの Escape も非ロック中に届く必要がある。

## 2.6 `contextmenu` の抑止

右クリックが `use` である以上、抑止しないとブロックを置くたびにブラウザのメニューが開き、
ポインタロックも持って行かれる。

参照実装は**無条件**に `preventDefault()` する（`input-service.ts:140-142`、登録は :183）。
本実装は `suppressesBrowserContextMenu(pointerLocked)` で**ロック中のみ**に絞る。
非ロック中は DOM UI（チャット行のコピー、テキスト欄のスペルチェック）が動いている場面であり、
そこでブラウザの既定動作を飲み込むのはプラットフォームの挙動を壊すことである。

抑止判定を純粋関数にしてあるのは、これが `environment: 'node'` でしか押さえられないためである。
plan.md §3.10 のとおり Playwright（SwiftShader）はヘッドレスでポインタロックを扱えないので、
**ロック中の分岐を通るブラウザテストは存在しえない**。

もう 1 つ、参照実装が :137-139 に残している罠を機構化してある:

```
// Do NOT add to justClickedButtons here — handleMouseDown already captures button 2.
// Adding it here would cause a spurious second right-click if consumeMouseClick(2)
// is called between the mousedown and contextmenu events.
```

`contextmenu` は `InputEvent` の 1 ケースとして受けるが、**ボタン状態を一切変えない**。
イベントとして受けるのは、「何もしない」がテストで assert できる性質になるからである
（省略は誰にも見えない）。

## 2.7 ホイール — エッジでもレベルでもなく**デルタ**

`LISTENER_PLAN` は `wheel` を「ホットバー循環のため `passive: false`」という注記付きで
登録していた。しかし `InputEvent` に `wheel` の場合が無く、`INPUT_ACTIONS` にホットバーの
アクションも無かった——**§2.5 のマウスボタンとまったく同じ形の穴**である
（リスナは計画済み、それを運ぶイベント型が無い）。

### 決定 1: ホイールは `InputCode` に**しない**

ホイールは押されない（`pressed` に入らない）し、エッジでもない（`justPressed` に入らない）。
`WheelUp` / `WheelDown` という擬似コードを作れば既存機構にそのまま乗るが、
**2 ノッチが 1 エッジに潰れる**。それは参照実装のバグそのもので、
`hotbar-service.ts:76` が累積デルタを `wheelDelta > 0 ? 1 : -1` に落としているため、
素早く 3 ノッチ回しても 1 スロットしか動かない。

したがってホイールは `pointerDelta` と同じ**アナログ状態**であり、
蓄積して `endFrame(reading)` で読取時の入力境界までを消費する。
`pointerDelta` との対応は次のとおり。

| 規則 | `pointerDelta` | `wheelNotches` |
| --- | --- | --- |
| 非ロック中は無視 | する（DN-09） | する。非ロック中のホイールはチャット欄のスクロールである |
| ロック喪失で捨てる | する（DN-09） | する。ポーズ前の半回転が復帰後にホットバーを動かしてはならない |
| `endFrame(reading)` で消費 | reading の境界まで。後着分は残す | reading の境界までの**整数ノッチだけ**。端数と後着分は持ち越す（下記） |
| `endFrame()` で消費 | 現在の全量 | 端数を含む現在の全量 |

端数の持ち越しだけが差分である。トラックパッドは 1 イベント数ピクセルしか送らないので、
毎フレーム全部捨てると常に 0 ノッチに丸まり、**ノート PC でホットバーが操作不能になる**。
持ち越す端数は必ず 1 ノッチ未満で、ロック喪失・`blur` で消え、逆回しで相殺されるので、
幻のステップにはならない。

### 決定 2: 正規化は**ドメイン**で行う

`WheelEvent.deltaY` の単位は `deltaMode` で決まる（ピクセル / 行 / ページ）。
同じ 1 ノッチが Chrome では `100`、Firefox（Windows・クラシックホイール）では `3` になる。
アダプタがやるのは `MouseEvent.button` と同じ**番号→名前**の変換
（`wheelDeltaModeForIndex`）だけで、「何ピクセルが 1 ノッチか」という**方針**は
`notchesForWheelDelta` に置く。理由は `suppressesBrowserContextMenu` と同じで、
plan.md §3.10 によりロック中の分岐を通るブラウザテストが存在しえない以上、
アダプタに置いた方針は**どのテストからも押さえられない**。

正規化は**dispatch の時点**で効かせる。トラックパッド（ピクセル）とホイール（行）は
同一フレーム内に両方届きうるので、生の値を足すと `3 + 100` になって意味を失う。

### 決定 3: 循環の**剰余算**はここ、**スロット数**は消費側

`wrapHotbarSelection(current, steps, size)` は `size` を引数に取る。
ホットバーの長さはインベントリを所有する側の事実であり、このリポジトリが
2 つ目の答えになってはならない。一方で剰余算は罠なので、ここに 1 つだけ置く。

```
参照実装: (SlotIndex.toNumber(cur) + direction + HOTBAR_SIZE) % HOTBAR_SIZE
          <reference-impl>/packages/inventory/application/hotbar-service.ts:77-79
```

JavaScript の `%` は被除数の符号を保つので、`+ HOTBAR_SIZE` 1 回で足りるのは
`direction` が ±1 に潰されているからである。本実装はフリックの大きさをそのまま運ぶので、
`steps = -12` で**負のスロット番号**を返す。`((x % size) + size) % size` なら任意の歩幅で正しい。

`hotbarSlot1`..`hotbarSlot9` は `Digit1`..`Digit9` に**普通のバインドとして**入れた。
9 という数はキーボードの事実（数字段は 9 個）であって、ホットバーの長さではない。
消費側が 5 スロットなら `hotbarSlot6` を無視するだけでよい。
`hotbarNext` / `hotbarPrev` は**作っていない**——循環は `wheelSteps` が既に表現しており、
アクションとしても持つと 1 つの意図に 2 つの機構ができる。

## 2.8 ポインタロックは**要求**であり、拒否されうる

§2.2 が過去の監査で「要求側（`requestPointerLock`）は未実装」と記録していた穴は、現行実装で閉じている。
`uiClicks`（§2.5）は「ロックを取り直すクリック」を記録するのに、それを受ける側が無かったので、
**当時のプレビューはマウスルックに入れなかった。**

### 状態は boolean ではなく 4 つ

| 状態 | 意味 | UI |
| --- | --- | --- |
| `unlocked` | 誰も要求していない | 何も出さない |
| `requested` | 要求済み、返事待ち | **二重に要求しない**（保留中の要求は拒否理由の 1 つ） |
| `locked` | 許可された | マウスルック中。クリックはゲーム操作（§2.5） |
| `refused` | `pointerlockerror` が来た | 「クリックで視点操作」を**出す**。これが boolean では言えない |

`pointerlockchange { locked: false }` は `unlocked` に落とす。`refused` にはしない——
Escape でロックが切れるたびに「ブラウザに拒否された」と表示することになる。
`refused` は sticky で、次に要求するまで残る（描画フレームが読めなければ意味が無い）。

参照実装は 4 つを 1 つの boolean に潰し、拒否は `console.warn` に出すだけである
（`input-service.ts:150-153`）。プレイヤーが開いたことのない場所である。

### 要求は `PointerLockPort` から出す

```typescript
type PointerLockPort = { readonly request: Effect.Effect<'sent' | 'unavailable'> }
```

`canvas.requestPointerLock()` をここで呼ばないのは、このリポジトリが `lib.DOM` を持たないからで、
それこそが入力モデルを `environment: 'node'` で検査可能にしている当のものである。
しかも plan.md §3.10 のとおり **Playwright はポインタロックを扱えない**ので、
DOM を直接叩けばそれは「どのテストからも押さえられない挙動」になる。

`request` が返すのは「**要求が出たか**」だけである。許可されたかは返せない——
ブラウザもまだ知らないからで、答えは後から `pointerlockchange` / `pointerlockerror` として
`dispatch` に届く。要求を答えのように扱えないことが、この Port 形状の目的である。

`unavailable` が別値なのは、**答えが永久に来ない**場合があるからである
（canvas が無い、`requestPointerLock` が無い、feature policy が禁じている:
参照実装 :258-266）。これを `requested` のまま放置すると状態機械がセッション中ずっと固まる。
サービスは即座に `refused` に落とす。

参照実装は同じ状況で `pointerLockFallbackRef` を立てて**ロック済みだと嘘をつく**（:263-266, :282-284）。
DN-12 のクリック判定はすべてその boolean の上に建っているので、**移植しない**。

### 誰がいつ要求するか

- **どのクリックか**: `acquiresPointerLock(button, state, landing)`。左ボタンのみ、
  `unlocked` / `refused` のみ、そして**ロック対象（canvas）に落ちたクリックのみ**（§2.11）。
  非ロック中の右クリックはブラウザのコンテキストメニュー（§2.6）、中クリックはペーストや
  オートスクロールであり、そこからポインタを奪うとプレイヤーは開こうとしていたメニューを失う。
  `refused` を含めるのが要点で、拒否の典型的な原因はユーザジェスチャの欠如であり、
  クリックはまさにそれを満たす。
- **どこで**: `render:input` stage（`stages/registration.ts`）。サンプル後・`endFrame` 前。
  `dispatch` ではない——`dispatch` は DOM イベントハンドラの中で走る記録係であり、
  ロックを取るのは判断である。サービスが勝手にポインタを掴むと、
  入力を覗きたいだけのプレビューからポインタを奪うことになる。

```
unlocked ──requestPointerLock──▶ requested ──pointerlockchange(true)──▶ locked
   ▲                                │                                      │
   │                                └──pointerlockerror──▶ refused         │
   └──────────────pointerlockchange(false)──────────────────────────────────┘
                          （refused からもクリックで再要求できる）
```

## 2.9 `window` 入力アダプタ — **DOM を `lib` ではなく型で受ける**

§2.2 の表がずっと「`window` アダプタは別 Layer」とだけ書いていた穴。
§7 の表にも「`window` 入力アダプタ: 未実装、消費者は全プレビュー」とあった。**実装済み。**

### 2.9.1 公開するもの

```typescript
// application/dom-surface.ts —— このリポジトリの DOM 依存の全部（メンバ 8 個）
type DomListenerOptions = { readonly capture?: boolean; readonly passive?: boolean }
type DomInputEvent = {
  readonly preventDefault: () => void         // 必須。これが weak type を防ぐ
  readonly code?: string                      // KeyboardEvent.code
  readonly button?: number                    // MouseEvent.button
  readonly movementX?: number
  readonly movementY?: number
  readonly deltaY?: number                    // WheelEvent.deltaY（生）
  readonly deltaMode?: number                 // WheelEvent.deltaMode
  readonly target?: unknown                   // Event.target。**比較するだけ**（§2.10）
}
type DomListener = (event: DomInputEvent) => void
type DomEventTarget = { addEventListener; removeEventListener }
type DomDocument = DomEventTarget & { readonly pointerLockElement: unknown }
type PointerLockTarget = { readonly requestPointerLock?: () => unknown }
const isPointerLockHeld: (document: DomDocument) => boolean

// application/browser-input-adapter.ts
type BrowserInputTargets = { readonly window: DomEventTarget; readonly document: DomDocument }
type PlannedListener = { readonly event: string; readonly target: ListenerTarget }
type ListenerRegistration = { event; target; listener; options }
type InstalledInputListeners = { registrations: ReadonlyArray<ListenerRegistration>; remove: () => void }
type FocusTargetForElement = (target: unknown) => FocusTarget | undefined
type ClickLandingForTarget = (target: unknown) => ClickLanding
type FocusNavigationHandler = (direction: FocusNavigationDirection) => void

type DomEventContext = {
  readonly pointerLockHeld: boolean
  readonly focusTargetForElement?: FocusTargetForElement
  readonly clickLandingForTarget?: ClickLandingForTarget
  readonly pointerLockTarget?: unknown
  readonly onFocusNavigationDirection?: FocusNavigationHandler
  readonly touchControls?: ReadonlyArray<TouchControlTarget>
}

const PREVENT_DEFAULT_EVENTS: ReadonlyArray<string>   // ['wheel', 'contextmenu']
const mayPreventDefault: (eventName: string) => boolean
const listenerOptionsFor: (eventName: string) => DomListenerOptions
const TRANSLATED_DOM_EVENTS: ReadonlyArray<string>

const translateDomEvent: (planned, event: DomInputEvent, context) => InputEvent | undefined
type InstallInputListenersOptions = {
  runSync: typeof Effect.runSync
  focusTargetForElement?; clickLandingForTarget?; onFocusNavigationDirection?
  pointerLockTarget?; touchControls?
}
const installInputListeners: (targets, input: InputServiceApi, options: InstallInputListenersOptions) => InstalledInputListeners
const scopedInputListeners: (targets, input, options: InstallInputListenersOptions) => Effect<InstalledInputListeners, never, Scope>

type BrowserPointerLockOptions = { canvas: PointerLockTarget; allowsPointerLock?: () => boolean }
const makeBrowserPointerLockPort: (options) => PointerLockPort

type BrowserInputOptions = {
  targets; runSync: typeof Effect.runSync; canvas?; allowsPointerLock?; bindings?
  focusTargetForElement?; clickLandingForTarget?; onFocusNavigationDirection?
  touchControls?
}
const browserInputLayer: (options: BrowserInputOptions) => Layer<InputService>
```

The host supplies `Effect.runSync` so DOM handlers can dispatch input and read
scroll-suppression state before the browser processes the event. The adapter
passes only synchronous effects with no typed error channel to the runner.

```typescript
// The renderer compares the target with the canvas and delegates UI membership
// classification to the host.
const resolveClickLanding: (
  pointerLockTarget: unknown,
  target: unknown,
  clickLandingForTarget?: ClickLandingForTarget
) => ClickLanding
```

### 2.9.2 `lib` に `"DOM"` を入れなかった理由

正本は [design-notes.md](./design-notes.md) DN-15。要点だけ:

`lib: ["ES2024"]` / `types: []` は**ポストFXの順序・ホイールのモデル・ロック状態機械を
`environment: 'node'` で検査可能にしている当の機構**であり、
plan.md §3.10（Playwright は SwiftShader でポインタロック不可）により
ブラウザ側にも逃げ場が無い。1 つのアダプタのために全ファイルからその歯止めを外すのは高すぎる。

アダプタ専用の 2 つ目の tsconfig プロジェクトも採れない。
`tsconfig.build.json` が package の唯一の出力プロジェクトであり、
`tsconfig.test.json` と `tsconfig.preview.json` は検証専用である。
公開 declaration とアダプタの型検証を別の出力境界に分けると、package の公開面と
実際に検証した面がずれるため、DOM アダプタは構造的な型で build project に留めている。

代入可能性はテストで証明してある（§8.1 相当は [testing.md](./testing.md) §8.1）。
`test/fixtures/dom-surface.ts` を**本物の `lib.dom.d.ts`** に対してコンパイルし、
実物の `Window` / `Document` / `HTMLCanvasElement` が**キャスト無しで**適合することを assert する。
`strictFunctionTypes` によりリスナの引数は反変なので、`DomInputEvent` を狭めると
実物が代入できなくなり、消費者は `as unknown as` に手を伸ばす——型安全が失われるのはそこである。

### 2.9.3 アダプタが決めてよいこと / いけないこと

**いけない**（ここでの判断は**どのテストからも押さえられない**判断になるため）:

| 事項 | 正はどこか |
| --- | --- |
| どのイベントをどこに登録するか | `LISTENER_PLAN`。アダプタはそれを `map` する |
| `preventDefault()` するか | `shouldSuppressWheelScroll` / `shouldSuppressContextMenu`（§2.6 / §2.7） |
| 何ピクセルが 1 ノッチか | `notchesForWheelDelta`（§2.7） |
| いつロックを要求するか | `acquiresPointerLock` + `render:input` stage（§2.8） |

**よい**——すべて**番号→名前**の同型の変換である:

| 変換 | 1 箇所 |
| --- | --- |
| `MouseEvent.button` → `MouseButton` | `mouseButtonForIndex` |
| `WheelEvent.deltaMode` → `WheelDeltaMode` | `wheelDeltaModeForIndex` |
| DOM のイベント名 → `InputEvent` の case | `translateDomEvent`（`mousemove` → `pointermove`） |
| `document.pointerLockElement` → `locked: boolean` | `isPointerLockHeld` |

名前を付けられない値は**境界で落とす**（親指ボタン、未知の `deltaMode`、`NaN` の `movementX`）。
イベントハンドラは throw してはならず、推測はもっと悪い。

### 2.9.4 解除は正確でなければならない

`installInputListeners` は登録した内容（登録先・イベント名・リスナ**関数**・オプション**オブジェクト**）を
返し、`remove` は**その同じ配列**を歩く。「足したものが全部外れる」は
読み手が 2 つのリストを見比べて信じる約束ではなく、1 つのリストを 2 回歩く事実である。

`removeEventListener` は type / 関数同一性 / **capture フラグ**の 3 つで照合し、
1 つでも外れると**黙って何もしない**。だから `capture: false` を既定に任せず明示し、
同じオブジェクトを両方に渡している。

漏らした場合の症状は plan.md §3.8 が参照実装の最悪バグ群として記録している
「2 回目のワールドロード」と同型である: 1 回目のハンドラが生き残って 2 回目と並走し、
キーが 2 つのことをする。kit はプレビューを 2 枚並べるので、**このリポジトリは 2 個目を先に見る**。
だから `browserInputLayer` が既定の入口であり、解除は Scope に結ばれている。

### 2.9.5 `passive: false` は 2 つだけ

`preventDefault()` を呼びうるリスナだけが `passive: false` で登録される
（`PREVENT_DEFAULT_EVENTS` = `wheel` / `contextmenu`）。
スクロール経路上の非 passive リスナは実際にフレーム時間を食う——
ブラウザはスクロールしてよいかを知るためにハンドラの復帰を待たなければならない。

厳密に**必要**なのは `wheel` だけである（ブラウザが既定で passive にするのは
`wheel` / `mousewheel` / `touchstart` / `touchmove` であり、`contextmenu` は元から非 passive）。
`contextmenu` も列挙してあるのは、この 1 つのリストが
「既定を抑止しうる」と「非 passive で登録する」の両方を表しており、
既に非 passive なものに `passive: false` を明示しても挙動もフレーム時間も変わらないからである。

## 2.10 Keyboard focus boundary

mc-render owns the focus DTO and the key-to-intent vocabulary. mx-ui owns DOM
membership and resolves a focused element to that DTO. The dependency points
from mx-ui to mc-render; mc-render does not import mx-ui or inspect its DOM.

### Public DTO

```typescript
// domain/input-bindings.ts
export type FocusTarget = {
  readonly group: string
  readonly index: number // zero-based within the group
}

// application/input-service.ts
type InputEvent =
  | { readonly kind: 'focuschange'; readonly focus: FocusTarget | undefined }

type InputSnapshot = {
  readonly keyboardFocus: FocusTarget | undefined
}

type InputServiceApi = {
  readonly dispatch: (event: InputEvent) => Effect.Effect<void>
  readonly keyboardFocus: Effect.Effect<FocusTarget | undefined>
}
```

The root entry exports `FocusTarget`, `InputEvent`, `InputSnapshot`, and
`InputServiceApi`. When using `browserInputLayer`, mx-ui provides a
`focusTargetForElement` callback; the adapter dispatches its result as a
`focuschange` event. The DTO contains only the group name and its zero-based member index. It carries
no element, selector, or mx-ui-specific type. `undefined` means that focus is
outside the managed groups; index `0` remains a valid focused member.

### Reading focus

`InputServiceApi.keyboardFocus` and `InputSnapshot.keyboardFocus` expose the
same retained focus value. They return `undefined` while pointer lock is held,
so gameplay keys do not leave a UI focus indicator active. Releasing pointer
lock reveals the retained value again. A consumer can read the service directly
or use the snapshot.

### Keyboard intent

The root entry also exports `FocusNavigationDirection`,
`focusNavigationDirectionForCode`, `FocusStep`,
`focusStepForDirection`, and `focusNavigationStepForCode`. These map keyboard
codes to navigation intent and an index step. Focus-group lookup, DOM membership,
and moving focus between mx-ui elements belong to mx-ui. The adapter emits arrow
intent only while pointer lock is not held. It still dispatches the raw key to
the input service, and it does not suppress the browser default.

Tab remains owned by the browser. mc-render does not prevent its default action
or move DOM focus. `FOCUS_NAVIGATION_POLICY.preventDefault` is `false`;
keyboard intent conversion does not change that policy.

## 2.11 Click landing and pointer-lock acquisition

An unlocked click can both activate UI and reach the input service. Pointer lock
must be requested only when the click lands on the canvas that will receive the
lock. `acquiresPointerLock` requires the configured mouse button, an unlocked or
refused state, and the `lock-target` landing:

```typescript
type ClickLanding = 'lock-target' | 'ui' | 'elsewhere'
const POINTER_LOCK_ACQUIRE_LANDING: ClickLanding = 'lock-target'
const acquiresPointerLock = (button, state, landing) =>
  button === POINTER_LOCK_ACQUIRE_BUTTON &&
  landing === POINTER_LOCK_ACQUIRE_LANDING &&
  (state === 'unlocked' || state === 'refused')
```

The browser adapter identifies the configured canvas by object identity. For
other targets it calls the optional mx-ui-owned `clickLandingForTarget` mapper,
which returns `ui` or `elsewhere`. If no mapper is supplied, non-canvas clicks
are `elsewhere`. mc-render does not maintain or inspect a UI element roster.

| Landing | Meaning | Requests pointer lock |
| --- | --- | --- |
| `lock-target` | The canvas passed to `BrowserInputOptions.canvas` | Yes |
| `ui` | The host classifies the target as UI | No |
| `elsewhere` | Any other target | No |

A click's landing does not remove it from `uiClicks`. The snapshot keeps the
button set and ordered `uiClickLandings` so a menu can react to clicks while
pointer-lock acquisition uses the landing.

`resolveClickLanding(pointerLockTarget, target, clickLandingForTarget?)` is
exported for hosts and tests. A missing or null target resolves to `elsewhere`;
a target identical to the non-null canvas resolves to `lock-target` before the
host mapper is consulted.

## 2.12 Crack stage（`interaction-visuals`）

root entry（`src/index.ts`）は `planCrackStage` と `CrackStageIndex`、
`CrackStagePlan`、`InteractionVisualInputError` を再 export する
（`src/domain/interaction-visuals.ts`）。selection-outline / first-person-pose /
damage-feedback のプランナは root entry から再 export しない。`progress = 0` は
ひび割れなし（stage 0）、`progress > 0` は 1..10 の 10 段階（stage 1..10）に写像する。

## 3. WorldRenderer — **実装済**

`makeWorldRenderer` は注入された THREE surface と canvas から renderer、scene、camera を
取得し、chunk mesh、描画、resize、破棄を所有する。環境表現は入力を Schema で検証する
`planRenderEnvironment(daylight, farPlane, dimension)` と副作用境界の
`WorldRenderer.setEnvironment(plan)` に分ける。有効な入力は `Result` で plan を返し、
不正な入力は `Schema.SchemaError` で失敗する。

```ts
const shader = makeChunkShaderMaterial(three, atlasTexture)
const renderer = yield* makeWorldRenderer(three, canvas, {
  material: () => shader.material,
  applyMaterialEnvironment: (environment) =>
    applyChunkShaderEnvironment(shader.uniforms, environment),
})

const plan = yield* Effect.fromResult(planRenderEnvironment(daylight, farPlane))
yield* renderer.setEnvironment(plan)
```

同じ plan が canvas の clear color と chunk shader の sunlight / fog uniforms を更新する。
uniform box は material と共有したまま更新するため GPU resource を再生成しない。
resize listener と renderer/material の解放責務は従来どおり scope finalizer が所有し、
環境更新は listener や resource を追加しない。

チャンクの scene key は `@nerima-games/mc-kernel` の branded `ChunkKey` である。
`ChunkGeometryUpdate.key`、`WorldRenderer.setChunk`、`removeChunk`、`chunkKeys` はこの型を
共有し、文字列を直接渡す API ではない。worldgen の `chunkKeyOf` が返す key をそのまま使う。

`RenderEnvironmentInputSchema` は日照を `[0, 1]`、`farPlane` を有限の正数、次元を
`'overworld' | 'nether' | 'end'` に検証する。`daylight` は必須で、`farPlane` の省略時は
`300`、`dimension` の省略時は `'overworld'` を使う。明示した範囲外の値、`null`、不正な
次元は既定値に置き換えず `Schema.SchemaError` を返す。`Dimension` は
`@nerima-games/mc-kernel` の型である。`nether`（太陽も昼夜サイクルも無い、閉じた霧）と
`end`（暗い、太陽の無い虚空）は `daylight` を無視し、`RenderEnvironmentPlan.dimension` に
解決済みの次元を返す。`WorldRendererOptions.dimension`、`WorldWeatherSnapshot.dimension`、
`WeatherRenderer.stop(daylight?, dimension?)` の 3 箇所がこの planner を呼ぶ。無効な値は
`Schema.SchemaError` として返る。`Dimension` 自体は
再エクスポートしない — `src/index.ts` 末尾に書かれている既存方針
（「Kernel and meshing vocabulary are not re-exported from this package」）どおり、
呼び出し側は `@nerima-games/mc-kernel` から直接 import する。恒星（`end` の星空）は
色の差し替えではなく新規のジオメトリなので、この変更には含めていない — 次の変更のための
フックとして `RenderEnvironmentPlan.dimension` フィールドだけが値に残る。

### 持ち物の道具の描画

root の `createHeldToolRenderer` は Three.js 互換の構造を受け取り、`HeldToolRenderer` を返す。`object` を `WorldRenderer.attachCameraObject` で取り付け、各フレームで `update` に道具の view、回転角、実効視野角、画面の縦横比を渡す。`update` の失敗は `Result` で返る。不要になったら object を取り外し、`dispose` で資源を解放する。

Three.js の namespace を渡す場合は、`BufferGeometry` を `THREE.BufferGeometry<THREE.NormalBufferAttributes>` のサブクラスに置き換えた構造を使う。これは browser entry と同じ型の取り扱いである。

### 3.1 購読先は決まった — mc-sim ではなく mc-worldgen

これは長らく「購読先が設計されていないから書けない」と書かれていた。**その障害は無くなった。**

購読先は `ChunkStore`（`@nerima-games/mc-worldgen/ChunkStore`、
`mc-worldgen/application/chunk-store.ts`）である。mc-sim ではない:
plan.md はブロック書き込み経路の所有者を §3.7 と §3.8 の間で決めておらず、
mc-worldgen に決着した。根拠は `mc-worldgen/docs/public-api.md` §6-0。

`render → worldgen` は plan.md §2.1 に既にあるエッジなので、
**依存グラフの変更は要らない。**

```typescript
// render:chunk-sync stage の骨格
const subscription = yield* chunkStore.subscribeDirtyScoped   // 登録時に一度だけ
// ...毎フレーム:
const { changed, removed } = yield* subscription.drain
for (const coord of removed) { /* BufferGeometry を dispose */ }
for (const coord of changed) {
  const chunk = yield* chunkStore.peek(coord)
  const neighbours = yield* chunkStore.neighbours(coord)   // mc-meshing の ChunkNeighbours に構造的に適合
  // → ワーカープールへ mesh(chunk, neighbours, config)
}
```

3 点、設計が答えている:

- **push か pull か**（下記 §3.3 の問い）: **購読者ごとに集合を溜める pull**。
  コストは push と同じ O(変更量) で、かつ mc-worldgen が消費者を知らなくてよい
  （worldgen は render も sim も import できない）。
- **重複排除**: 落下する砂の柱は 1 tick に同じチャンクを 32 回汚す。集合なので drain は 1 座標であり、
  メッシュは 1 回である。Stream / `PubSub` なら 32 回メッシュしていた。
- **`changed` と `removed` が別**: 要求される動作が正反対（メッシュする / dispose する）だから。
  同じ窓で変更されてからアンロードされたチャンクは `removed` にだけ現れる。

`ChunkStore.neighbours(coord)` は `mc-meshing` の `ChunkNeighbours` に**構造的に**適合する
（4 つの optional な `{ blocks }`、`yPos`/`yNeg` は無し）。mc-worldgen は mc-meshing を import できないので
名前的な適合ではない。両方に依存する本リポジトリがそのまま渡す。

In mc-worldgen 0.7.0, `peek` and `neighbours` return `ReadonlyChunk`. The mesher
copies each `blocks` buffer into a new `Uint16Array` before passing it to
mc-meshing, so meshing does not mutate worldgen-owned chunk data.

### 3.2 参照実装の該当箇所

| ファイル | LOC | 内容 |
| --- | ---: | --- |
| `packages/rendering/infrastructure/renderer/world-renderer.ts` | — | 本体。:52-58 に scratch 再利用のコメント |
| `packages/rendering/infrastructure/renderer/world-renderer-chunk-sync.ts` | — | チャンク同期（:28 に増分更新の margin 判定） |
| `packages/rendering/infrastructure/renderer/world-renderer-pose-cache.ts` | — | :49 に scratch 埋め |
| `packages/rendering/infrastructure/renderer/world-renderer-refraction*.ts` | — | 屈折プリパス。:119「allocation-free on both paths」 |
| `packages/rendering/infrastructure/renderer/` 合計 | **1,429** | |

### 3.3 設計時に決めること

- ~~ダーティ通知は push か pull か~~ → **決着済み。§3.1 を見よ。**
  「毎フレーム全チャンク走査になるから pull は不可」という指摘はそのまま正しく、
  採用された設計はその指摘を満たしている（購読者ごとの集合を drain するので O(変更量)）
- メッシュ生成をワーカーに投げる境界（mc-meshing は純粋関数、実行はワーカープール）
- ジオメトリの破棄タイミング（THREE の `BufferGeometry` は明示 dispose が要る）

### 3.4 mc-sim 0.6.0 rendering API

The mc-sim 0.6.0 root exports `PlayerService`, `PlayerServiceLayer`,
`PlayerServiceApi`, and `PlayerPose`. mc-render uses these exports to mirror
sim-owned pose into rendering. `PlayerServiceApi.restore(pose, dimension)`
requires a dimension, and `setDimension` changes the dimension independently.
Pose update operations fail with `PlayerServiceInputError`. The `cameraPose`
Effect requires `ClockPort` and fails with `CameraPoseError`.

Pure pose functions are available from the root as well. `applyLook` and
`cameraPoseOf(pose, capturedAtSecs)` return `Result` values, while
`withFeetPosition` returns an updated `PlayerPose` directly. The root also
exports `INITIAL_PLAYER_POSE`, `INITIAL_PLAYER_DIMENSION`, and
`DEFAULT_TICK_DURATION`. `OccupantId`, `VehicleId`, `Vehicle`, and `VehicleType`
are mc-kernel types re-exported from the mc-sim root; import
`VehicleVelocityComponent` from mc-kernel.

### 3.5 LOD selection inputs

LOD selection functions reject invalid runtime values with typed `Result` failures:

```typescript
const lodThresholdsForRenderDistance: (renderDistance: number) => Result.Result<LodThresholds, LodInputError>
const lodForDistance: (distanceChunks: number, thresholds: LodThresholds) => Result.Result<LodLevel, LodInputError>
const lodTierCensus: (renderDistance: number, thresholds: LodThresholds) => Result.Result<LodTierCensus, LodInputError>
const unreachableLodTiers: (renderDistance: number, thresholds: LodThresholds) => Result.Result<ReadonlyArray<LodLevel>, LodInputError>
```

LOD functions decode thresholds with `LodThresholdsSchema` and excess-property
rejection. The corresponding Result schemas validate success values and
`LodInputError` failures.

`makeChunkStoreMesher` applies these functions while meshing when the host passes
both `renderDistance` and `cameraChunk`. The browser world renderer accepts the
same host-owned distance for visibility culling and far-plane sizing:

```typescript
const mesher = makeChunkStoreMesher(store, config, {
  cameraChunk: () => cameraChunk,
  renderDistance: settings.renderDistance,
  workerPool,
})
const runtime = await Effect.runPromise(makeBrowserWorldRuntime({
  canvas,
  world: { renderDistance: settings.renderDistance },
}))
```

When the camera moves to another chunk, resident chunks whose LOD tier changes
are re-meshed. LOD selection runs in
`src/application/chunk-store-mesher.ts:389-405`; the refresh tracker is applied
by `src/application/world-sync.ts:428-432` and also removes unloaded chunks.
The renderer hides chunks outside the same Chebyshev radius in
`src/application/world-renderer.ts:1772-1776`. The browser runtime forwards
`world` options in `src/browser.ts:1513-1532`.

`partialRemesh: true` を `makeChunkStoreMesher` か `attachChunkStoreRenderer` に渡すと、LOD 0 のチャンクは
変更されたセルとその周囲 1 セルだけを再メッシュする。部分再メッシュは呼び出し元のスレッドで走り、
初回、LOD 変更、隣接チャンクの出入りでは全体を作り直す。面の集合は全体メッシュと同じだが、quad の分割は異なる。

`attachment.chunkStatistics(coord)` は直近のメッシュの LOD、`full` / `partial`（再メッシュした範囲つき）、
層ごとの quad 数、面の向きごとの ambient occlusion の分布を返す。
quad 数の `water` は水、`fluid` は水以外の fluid を数える。

### 3.6 エンティティ描画の入力

`EntityRenderFrameInputSchema` は入力フレームの検証に使う。ホストは
`WorldRenderer.syncEntityFrame(input)` に入力を渡す。このAPIは `unknown` を受け取り、
`sampleEntityRenderFrame` で厳密にデコードしてから、既存の `syncEntities` に渡して
エンティティを同期する。デコードまたはフレーム時計の検証に失敗すると、Effectは
`Schema.SchemaError | AnimationClockInputError` で失敗する。

```ts
decodeEntityRenderFrameInput(input: unknown): Result.Result<EntityRenderFrameInput, Schema.SchemaError>
sampleEntityRenderFrame(input: unknown): Result.Result<SampledEntityRenderFrame, Schema.SchemaError | AnimationClockInputError>
WorldRenderer.syncEntityFrame(input: unknown): Effect.Effect<void, Schema.SchemaError | AnimationClockInputError>
```

```ts
yield* renderer.syncEntityFrame({
  simulationTick: 320,
  partialTick: 0.5,
  timeOfDayTicks: 7500,
  entities: [{
    id: 'zombie-1',
    kind: 'zombie',
    position: { dimension: 'overworld', x: 4, y: 64, z: -2 },
    bodyYawRadians: 0,
    headYawRadians: Math.PI / 4,
    pitchRadians: 0,
    blockLight: 0,
    skyLight: 15,
    walkPhaseRadians: Math.PI / 2,
    walkAmount: 1,
    attackProgress: 0,
    hurtProgress: 0,
    deathProgress: 0,
  }],
})
```

各位置は `@nerima-games/mc-kernel` の `WorldPosition` と同じく次元を持つ。
レンダラーは `WorldRendererOptions.dimension` と一致するエンティティだけを表示する。
体と頭のyawはラジアンの `[-π, π]`、pitchはラジアンの `[-π/2, π/2]` で指定する。
体のyawはモデル全体の向きを、頭のyawは頭パーツの向きを決め、pitchはモデルの姿勢に使う。
光レベルはブロック光と天空光を別々の整数 `[0, 15]` で受け取る。
歩行位相は `[0, 2π)`、歩行量と攻撃・被ダメージ・死亡の進行度は `[0, 1]` である。
フレームには `simulationTick`、`partialTick`、`timeOfDayTicks` を含める。
`sampleEntityRenderFrame` は `{ frame, animationSeconds }` を返し、
`animationSeconds` は `(simulationTick + partialTick) / 20` で求める。
`syncEntityFrame` はフレーム内の `walkPhaseRadians` と進行度を描画アニメーションに使う。

`syncEntityFrame` はホストのフレーム入力を受け取る公開APIである。現行の
`mc-host-web` は `playerSessionRuntime.syncRenderedEntities` から
`worldRenderer.syncEntities` を呼ぶ。`syncEntities(entities)` はrenderer DTOへ
変換済みの値を渡すAPIとして残り、既存のホスト呼び出しとの互換性を保つ。
パッケージrootは `EntityRenderFrameInputSchema`、`EntityRenderEntityInputSchema`、
`decodeEntityRenderFrameInput`、`decodeEntityRenderEntityInput`、`sampleEntityRenderFrame`、
`EntityRenderFrameInput`、`EntityRenderEntityInput`、`SampledEntityRenderFrame` をexportする。

### 3.7 エンティティモデルと未対応 kind

ホストは各エンティティの `kind` を `syncEntityFrame` の `entities` に渡すか、
renderer DTO の `kind` として `syncEntities` に渡す。モデルカタログはその値を
`EntityModelKindSchema` で空でない文字列かを検証し、`resolveEntityModel` が登録の有無を判定する。
`ENTITY_MODEL_CATALOG`、`ENTITY_MODEL_KINDS`、`UNSUPPORTED_ENTITY_MODEL_KINDS`、
`EntityModelKindSchema`、`decodeEntityModelKind`、`entityModelForKind`、`resolveEntityModel`、
`EntityModelResolutionIssueSchema` はパッケージrootからimportできる。
`ENTITY_MODEL_TEXTURE_ATLAS`、`entityTextureAtlasPixels`、`entityTextureUvForKind`、
`EntityTextureUvCoordinatesSchema`、`EntityTextureResolutionIssueSchema` もrootからimportできる。
関連型として `EntityModelKind`、`EntityModelDescriptor`、
`EntityModelPartDescriptor`、`EntityModelPartIdentifier`、`EntityModelPartRole`、
`EntityModelColor`、`EntityModelVector`、`UnsupportedEntityModel`、`InvalidEntityModelKind`、
`EntityModelResolutionIssue`、`EntityTextureUvCoordinates`、`EntityTextureResolutionIssue`、
`WorldRendererEntityModelDiagnostic` をrootからimportできる。

```ts
ENTITY_MODEL_CATALOG: ReadonlyArray<EntityModelDescriptor>
ENTITY_MODEL_KINDS: ReadonlyArray<EntityModelKind>
UNSUPPORTED_ENTITY_MODEL_KINDS: ReadonlyArray<EntityModelKind> // 現在は空
resolveEntityModel(input: unknown): Result.Result<EntityModelDescriptor, EntityModelResolutionIssue>
WorldRenderer.entityModelDiagnostics: Effect.Effect<ReadonlyArray<WorldRendererEntityModelDiagnostic>>
```

カタログは現行 `mc-kernel` の128種類すべてを収録し、`UNSUPPORTED_ENTITY_MODEL_KINDS` は空である。
各種類にはパーツを持つ個別モデルがあり、形状・配置・部位・配色の署名は種類ごとに異なる。
歩行位相と量は脚・腕・翼・尾の対応するパーツを動かし、攻撃は腕、被ダメージと死亡はモデルの傾きに反映する。

`WorldRenderer.entityModelDiagnostics` は直近の同期処理でモデルまたはテクスチャを解決できなかったエンティティを、
`{ entityId, issue }` の配列で返す。モデルの `UnsupportedEntityModel` と `InvalidEntityModelKind`、
テクスチャの `UnsupportedEntityTexture` と `InvalidEntityTextureCoordinates` を記録する。
診断されたエンティティは描画せず、既定モデルで代用しない。
`category: 'item'` の値は既存のアイテム描画経路で処理する。

モデルの元データは `scripts/entity-models/source/` にあり、
`scripts/entity-models/generate.ts` が8グループのモデル記述子、128タイルのテクスチャ atlas、
PNGを決定的に生成する。各モデルの幅と高さは元の形状を基準に決め、
`scripts/entity-models/model-design-dimensions.json` に記録する。`--check` は生成物とマニフェストが元データに一致するかを検証する。
`assets/entity-models/manifest.json` は独自の生成スクリプト、寸法設計表、モデル・テクスチャ生成物にCC0-1.0を適用する。
それ以外のリポジトリ所有ファイルはMITである。モデルとテクスチャの素材は独自制作で、
外部のモデル・テクスチャ・ゲームアートは使っていない。

ブラウザホストはThree.jsのtextureを `entityMaterial` factoryから渡す。画像ファイルの読み込みに失敗した場合は、
パッケージrootから出る画素データを `DataTexture` に使える。

```ts
const atlas = new THREE.DataTexture(
  entityTextureAtlasPixels(),
  ENTITY_MODEL_TEXTURE_ATLAS.width,
  ENTITY_MODEL_TEXTURE_ATLAS.height,
  THREE.RGBAFormat,
  THREE.UnsignedByteType,
)
atlas.colorSpace = THREE.SRGBColorSpace
atlas.flipY = true
atlas.magFilter = THREE.NearestFilter
atlas.minFilter = THREE.NearestFilter
atlas.generateMipmaps = false
atlas.needsUpdate = true

makeWorldRenderer(THREE, canvas, viewport, {
  entityMaterial: () => new THREE.MeshBasicMaterial({ map: atlas, vertexColors: true }),
})
```

開発時は次のコマンドで生成し、`--check` を付けると出力の一致を確認できる。

```sh
pnpm exec tsx scripts/entity-models/generate.ts
pnpm exec tsx scripts/entity-models/generate.ts --check
```

### 3.8 `syncEntities` の入力検証

`syncEntities(entities)` はrenderer DTOの配列を `RenderEntitySchema` で実行時検証し、
`Effect.Effect<void, Schema.SchemaError>` を返す。DTOや `animation`、`endermanState`、`witherState`、
`witherSkullProjectile` に定義のないキーを含めると失敗する。不正な入力はメッシュの照合前に
`Schema.SchemaError` となり、その呼び出しではエンティティとモデル診断を更新しない。

`id` は空でない文字列、`feetPosition` と Wither・projectileの位置や方向ベクトルは有限値である。
体yaw、頭yaw、`facingRadians` はラジアン `[-π, π]`、pitchは `[-π/2, π/2]` に収める。
アニメーションの位相は `[0, 2π)`、`progress`、歩行量、攻撃・被ダメージ・死亡の進行度は `[0, 1]` である。
Witherのチャージ残り時間と体力、projectileの爆発力と速度は、有限かつ0以上でなければならない。

ブロック光と天空光は両方とも省略するか、両方を指定する。指定値はそれぞれ整数 `[0, 15]` であり、
両方省略した場合は全輝度で描画する。体yawがなければ旧形式の `facingRadians` を使い、両方なければ0とする。
頭yawの省略時は体の向き、pitchの省略時は0を使う。`animation` を省略すると静止状態になる。
指定する場合は `state` が必須で、位相は0、歩行量は `state: 'walk'` のとき1、それ以外は0を既定値とする。
攻撃進行度は0、`progress` は `hurt` または `death` の状態なら1、それ以外なら0を既定値とし、
明示した被ダメージ・死亡の進行度は `progress` より優先する。

`kind: 'enderman'` の `endermanState` は `{ angry: boolean }` である。省略時は怒っていない状態で描画する。

`kind: 'wither'` の `witherState` を省略すると、チャージ残り時間0、体力300、状態 `airborne`、
エンティティ位置と向きから求めた速度を使う。`kind: 'wither_skull'` の `witherSkullProjectile` を省略すると、
通常型、爆発力と速度0、耐性ブロック破壊なし、エンティティ位置と向きから求めた起点・方向を使う。

## 4. マテリアル方針

```typescript
// domain/material-policy.ts
type MaterialSpec = {
  readonly name: string
  readonly transparent: boolean
  readonly side: 'front' | 'back' | 'double'
  readonly alphaTest: number
  readonly shared: boolean
}
const requiresForceSinglePass: (material: MaterialSpec) => boolean
const describeMaterialPolicy: (material: MaterialSpec) => MaterialPolicyVerdict
const auditMaterials: (materials) => ReadonlyArray<{ material; verdict }>
```

`MaterialSpec` は `THREE.Material` の構造的部分集合なので、実マテリアルがそのまま適合する。
アダプタは起動時に共有マテリアルを全部 `auditMaterials` に通し、
開発ビルドで大声で落ちるようにすること（[design-notes.md](./design-notes.md) DN-02）。

## 5. フレーム毎スクラッチ

```typescript
// domain/frame-scratch.ts
import { Effect } from 'effect'

type ScratchMap<Key, Value> // opaque, branded reusable map
type ScratchViolation = { readonly rule: 're-entrant-borrow' | 'escaped-buffer' | 'foreign-scratch'; readonly message: string }
type ScratchMisuseError = { readonly _tag: 'ScratchMisuseError'; readonly violation: ScratchViolation; readonly message: string }
type ScratchMapView<Key, Value> = {
  size(): Effect.Effect<number, ScratchMisuseError>
  clear(): Effect.Effect<void, ScratchMisuseError>
  delete(key: Key): Effect.Effect<boolean, ScratchMisuseError>
  entries(): Effect.Effect<ReadonlyArray<readonly [Key, Value]>, ScratchMisuseError>
  forEach(callback: (value: Value, key: Key, view: ScratchMapView<Key, Value>) => void, thisArg?: unknown): Effect.Effect<void, ScratchMisuseError>
  get(key: Key): Effect.Effect<Value | undefined, ScratchMisuseError>
  has(key: Key): Effect.Effect<boolean, ScratchMisuseError>
  keys(): Effect.Effect<ReadonlyArray<Key>, ScratchMisuseError>
  set(key: Key, value: Value): Effect.Effect<void, ScratchMisuseError>
  values(): Effect.Effect<ReadonlyArray<Value>, ScratchMisuseError>
}
const makeScratchMap: <Key, Value>(name: string, initialCapacity?: number) => ScratchMap<Key, Value>
const withScratch: <Key, Value, A, R>(scratch: ScratchMap<Key, Value>, use: (view: ScratchMapView<Key, Value>) => Effect.Effect<A, ScratchMisuseError, R>) => Effect.Effect<A, ScratchMisuseError, R>
const snapshotScratch: <Key, Value>(view: ScratchMapView<Key, Value>) => Effect.Effect<ReadonlyMap<Key, Value>, ScratchMisuseError>
type FrameScratch = {
  readonly visibleChunks: ScratchMap<string, number>
  readonly entityInstances: ScratchMap<string, number>
  readonly lightUpdates: ScratchMap<string, number>
}
const makeFrameScratch: () => FrameScratch
```

`withScratch` checks and acquires the lease when its Effect runs, clears the
reusable map at acquisition, and releases it after the supplied Effect
completes, fails, or is interrupted. A nested or concurrent borrow returns
`ScratchMisuseError`. Operations on the view return Effects and fail with the
same error outside the active lease.
`entries`, `keys`, `values`, and `snapshotScratch` materialize collections;
reusing the backing map does not make those snapshots allocation-free.

`FrameScratch` contains per-frame maps for visible chunks, entity instances,
and light updates.

## 6. カメラミラー

```typescript
// domain/camera-mirror.ts
type ViewOffset = { right: number; up: number; rollRadians: number }
type MirroredCameraState = {
  readonly position: Position
  readonly rotation: { x: number; y: number; z: number; order: 'YXZ' }
  readonly sourceCapturedAtSecs: MonotonicTimeSecs | undefined
}
const mirroredCameraState: (snapshot: CameraPoseSnapshot | undefined, offset?: ViewOffset) => MirroredCameraState
const forwardVector: (snapshot: CameraPoseSnapshot) => Position
const mirrorLagSecs / isMirrorStale // 未初期化時は undefined / false
```

**`CameraPoseSnapshot` を受け取る口しかない。書き戻す口は無く、作ってはならない**
（[design-notes.md](./design-notes.md) DN-06）。

## 6-2. フレーム stage 登録（`stages/`）

```typescript
const RENDER_STAGE_IDS: {
  input: StageId          // 'render:input'
  cameraMirror: StageId   // 'render:camera-mirror'
  chunkSync: StageId      // 'render:chunk-sync'
  draw: StageId           // 'render:draw'
  postFx: StageId         // 'render:post-fx'
}

const renderModule: (quality?: GraphicsQuality | (() => GraphicsQuality)) => GameModule<InputService, never, never, InputService | PlayerService>
const renderStages: (options: RenderStagesOptions) => ReadonlyArray<StageRegistration>
const makeRenderFrameState: (quality?) => Effect<RenderFrameState>
const makeRenderStagesForPreview: (quality?) => Effect<{state, stages}, never, InputService | PlayerService>
```

### なぜここに置いたのか

縦切りスパイクが「描画 stage をどこに置くか」を決めた。候補は「新しい体験モジュール」と
「mc-render」で、3 つの根拠で mc-render になった。

1. 描画 stage の完全な import 集合は `mc-kernel` + `mc-sim`(読み取りのみ) + `mc-render` +
   `mc-meshing` で、**これは既に mc-render の行そのもの**である。
2. 描画 stage には**ゲームルールが 1 つも無い**。体験モジュール（plan.md §2.2）が所有するのは
   VERB であり、これらを抱えたモジュールは VERB を 1 つも所有しない。
3. **mc-render はどのみち stage を登録しなければならない。** 入力を読む consumer は
   フレームの reading を共有し、読み終えた後に `InputService.endFrame(reading)` を呼ぶ。
   mc-render の入力 stage は、その読取と消費の入口になる。
   それまでロスター全体で登録されていた入力 stage は `mc-playground-kit` の `input:sample` だけで、
   kit は開発時専用だった。つまり**出荷ビルドには入力 stage が存在しなかった** —
   `justPressed` が永久にクリアされず、インベントリキーを 1 回押すと押しっぱなしのフレーム全部で
   再発火する。plan.md §2.3-2 が防ぐために書かれた失敗そのものである。

### id はすべて `render:` 接頭辞

骨格の phase 名と同じ裸の名前（`camera-mirror` / `chunk-sync` / `post-fx`）ではなく、
plan.md §4.1 の `<owning-repo-suffix>:<stage>` 規約に従っている。
mx-ui が phase 名 `hud-sync` に対して `ui:hud-sync` を登録しているのと同じである。理由は 2 つ:

- `mc-compose/domain/modding.ts` が裸の名前を mod に対して**予約**している。
  一次モジュールが裸の名前を登録するのは合法だが、予約 id を無駄に消費する。
- 解決済みのフレーム順序を読んだレビュアが、どのリポジトリを開けばよいかを一目で判断できる。

mc-compose の phase membership は id の**名前側**（最後のコロン以降）で照合するので、
`render:camera-mirror` は `camera-mirror` phase に、`render:draw` は `render` phase に落ちる。
`render:input` は複数 phase に一致しうるが、mc-compose の `domain/stage-order.ts` が
「複数一致した stage は**最も早い** phase に属する」と定めており、意図どおり input になる。

### `frameStages` が Effect である理由は、このリポジトリが作った

`renderModule` の型引数がその議論そのものである。

```
ROut      = InputService   — mc-render が提供する
RIn       = never          — その Layer を組むのに与えられる必要のあるものは無い
RRegister = InputService | PlayerService — render の登録に必要
```

`InputService` は `ROut` と `RRegister` にあり、`PlayerService` は `RRegister` にある。
どちらも `RIn` には無い。
`RRegister` を `RIn` に畳むと「自分が出荷するサービスをホストが供給しろ」と言うことになる。
経緯は mc-kernel `docs/freeze-checklist.md` (b)。

### カメラ姿勢の所有権

**フレーム位置と順序制約は確定**である。mc-compose が必要とするのはそれであり、
本体が埋まっても変わらない。

`render:camera-mirror` は登録時に要求した `PlayerService` の
`cameraPose: Effect<CameraPoseSnapshot, never, ClockPort>` を読み、
`RenderFrameState` に pose を保存しない。`authoritativePose` と `initialPose` は公開 API に無く、
時計は compose 側が `FrameServices` として供給する。

## 7. 参照実装の API 棚卸し（初期設計時の履歴）

This is the original pre-implementation inventory, retained as historical context.
It is not a list of current API gaps: several rows, including `WorldRenderer`,
are implemented and documented above. The shipped root and browser entries are
listed in §§8–9.

| 領域 | 参照実装 | LOC | 主な消費者 |
| --- | --- | ---: | --- |
| **`WorldRenderer`** | `infrastructure/renderer/` | 1,429 | kit / compose |
| エンティティ描画 | `infrastructure/entity/` | 2,080 | mx-gameplay 経由 |
| テクスチャアトラス | `infrastructure/textures/` | 555 | 全描画 |
| パーティクル | `infrastructure/particles/` | 414 | mx-gameplay |
| 水面 / 屈折 | `infrastructure/post-processing/water-material.ts` ほか | 587 | — |
| プレイヤー描画（一人称の手など） | `infrastructure/player/` | 384 | — |
| 性能計測 HUD | `infrastructure/perf/` + `presentation/` | 698 | 開発時 |
| レイキャスト（描画側の当たり） | `infrastructure/raycasting/` | 89 | **要検討**: voxel-DDA は mc-physics（plan.md §3.4） |
| ワーカープール実装 | `src/application/worker-pool.ts` | 実装済み | mc-worldgen / mc-meshing の Port を消費 |
| ~~`window` 入力アダプタ~~ | ~~`input-service.ts:171-205`~~ | — | **実装済。§2.9** |
| ゲームパッド / タッチ | `domain/gamepad-input.ts` / `application/gamepad-input-adapter.ts` / `application/browser-input-adapter.ts` | 実装済み | ホストがゲームパッドの読み取りと毎フレーム `poll` を担当 |

`raycasting-service.ts`（89 LOC）に注意。plan.md §3.4 は
「ブロック狙撃はレイキャストではなく voxel-DDA（参照実装で 2.3ms→0.09ms、25倍）」として
**mc-physics** に置いている。mc-render 側に残るのは THREE の `Raycaster` を使う
**描画専用**の用途（マウスピッキング等）だけのはずである。**実装時に切り分けること。**

## 8. 公開 API と package 検証

The public package surface is defined by the entry points listed in
`package.json#exports`. The root entry is `src/index.ts`; the browser entry is
`src/browser.ts`. Review the emitted declarations and both package export paths
when changing the public API.

| Check | Guarantees |
| --- | --- |
| `pnpm typecheck` | build / test / preview / browser TypeScript projects resolve successfully |
| `pnpm build` | Removes stale `dist/` output and emits declarations and ESM for both entries |
| `pnpm package:verify` | Packs and installs the archive in a scratch consumer, then checks every declared export at runtime and through its declarations |
| `pnpm pack --dry-run` | Archive contents follow `package.json#files` |
| `pnpm test` | Behavior tests |
| `pnpm test:coverage` | Behavior tests and 100% statements / branches / functions / lines for Node coverage scope; browser runtime behavior is checked by `pnpm test:browser` |

This repository does not maintain an API lock file or API lock commands. Review
the source entry points and declaration diffs in pull requests. Tests and the
browser fixtures verify runtime rendering behavior.

## 9. Browser entry

Import `@nerima-games/mc-render/browser` in a browser host that owns a canvas.
This entry depends on Three.js and is built with DOM types; the root entry stays
portable and DOM-free.

```typescript
import { Effect } from 'effect'
import {
  PARTICLE_KINDS,
  makeChunkStoreMesher,
  type ColorVisionCorrection,
} from '@nerima-games/mc-render'
import {
  createPostProcessingFactory,
  GpuTimerService,
  GpuTimerServiceLayer,
  makeBrowserWorldRuntime,
  makeGpuTimerService,
  startBrowserMeshingWorkerPool,
  type BrowserFrame,
  type BrowserMeshingWorkerPool,
  type BrowserMeshingWorkerPoolOptions,
  type BrowserWorldRuntime,
  type BrowserWorldRuntimeOptions,
  type GpuTimerServiceApi,
  type GpuTimerServiceFailure,
  type MeshingWorkerPoolStartupError,
} from '@nerima-games/mc-render/browser'
```

`makeBrowserWorldRuntime(options)` asynchronously creates a runtime for the
provided `HTMLCanvasElement`. The returned runtime exposes its Three.js
renderer, scene, perspective camera, world renderer, resize and frame
operations, water surface attachment, screenshot capture, animation controls,
and disposal. Its live `quality` and `qualityPreset` values reflect adaptive
quality changes; `latestGpuTimeMs`, `gpuTimingSupported`, and `latestSsim`
expose the most recent measurements.

`BrowserWorldRuntimeOptions` accepts an optional texture atlas, quality preset
or custom quality, pixel ratio limit, resize behavior, water geometry, initial
`colorVisionCorrection`, and world renderer options. `BrowserFrame` combines
mirrored camera state with an optional production frame; its shape is unchanged.
The setters return `Effect<void, BrowserRuntimeFailure>` and reject invalid
runtime values with `BrowserRenderPolicyError` (`operation: 'color-filter'`).

```typescript
const workerOptions: BrowserMeshingWorkerPoolOptions = {}
const workerPool: BrowserMeshingWorkerPool = await Effect.runPromise(startBrowserMeshingWorkerPool(workerOptions))
const chunkMesher = makeChunkStoreMesher(store, meshConfig, {
  cameraChunk: () => currentCameraChunk,
  renderDistance: settings.renderDistance,
  workerPool,
})
const colorVisionCorrection: ColorVisionCorrection = settings.colorVisionCorrection
const runtimeOptions: BrowserWorldRuntimeOptions = {
  canvas,
  colorVisionCorrection,
  world: {
    renderDistance: settings.renderDistance,
    weather: { particleCapacity: weatherParticleCapacity },
  },
}
const runtime: BrowserWorldRuntime = await Effect.runPromise(makeBrowserWorldRuntime(runtimeOptions))

await Effect.runPromise(runtime.world.particleService.spawn({ kind: 'water-splash', position }))
await Effect.runPromise(runtime.setColorVisionCorrection(settings.colorVisionCorrection))
await Effect.runPromise(runtime.setUnderwater(isUnderwater))
await Effect.runPromise(runtime.world.weather.frame(weatherSnapshot, cameraPosition))
await Effect.runPromise(runtime.advanceFrame(frame))
await Effect.runPromise(runtime.dispose())
await Effect.runPromise(workerPool.shutdown)
```

この例の `settings`、`store`、`meshConfig`、`currentCameraChunk`、`position`、
`weatherSnapshot`、`cameraPosition` はホストが持つ値です。

`PARTICLE_KINDS` exports all seven supported kinds. The browser runtime exposes
`particleService` through `world` (`src/application/world-renderer-production.ts:113`).
`particleRequestForDomainEvent` maps supported domain events, including fire-caused
block changes; hosts can request `smoke` and `water-splash` directly.
`startBrowserMeshingWorkerPool` creates the browser worker slots
(`src/browser-meshing-workers.mts:25-29,55-63`), and the browser entry exports it
(`src/browser.ts:2116-2123`). If neither `workerCount` nor
`hardwareConcurrency` is supplied, the browser entry reads
`navigator.hardwareConcurrency` and leaves one logical processor available to
the host. An explicit `workerCount` uses the `WorkerCount` brand; use
`makeWorkerCount` or `WorkerCountSchema` to validate a host number. Missing or
invalid hardware concurrency returns `WorkerParallelismError`.
The root
`startMeshingWorkerPool` accepts a host-provided worker factory. Worker startup
effects can fail with `WorkerParallelismError`, `MeshingWorkerPoolStartupError`,
or `WorkerPoolFailure`.

`WorldRenderer.weather.frame(snapshot, camera)` advances precipitation, the
environment, and lightning for a host snapshot. Invalid `seed` or
`lightningSequence` values fail with `Schema.SchemaError`; the renderer does not
update its state or weather resources for that frame. The planning and frame
handling are in `src/domain/weather-rendering.ts:481-541` and
`src/application/weather-renderer.ts:126-133`. The browser world exposes the
renderer at `src/application/world-renderer.ts:838-840`; it is created at
`src/application/world-renderer.ts:1810-1825` and returned at
`src/application/world-renderer.ts:1912`. The root also exports
`LightningBoltInputSchema` and `planLightningBolt` for deterministic pure bolt
plans. Runtime updates to correction or underwater state do not change the
existing `advanceFrame` and `start` call shapes.

`GpuTimerService` measures elapsed GPU time through the WebGL timer query
extension. `GpuTimerServiceLayer(gl)` provides it as an Effect service, and
`makeGpuTimerService(gl)` creates its API directly. A poll returns elapsed
milliseconds when a query is available and valid; unsupported, pending, or
disjoint queries return `undefined`. GPU failures use
`GpuTimerServiceFailure`.

`createPostProcessingFactory(options)` returns the root entry's
`PostProcessingRendererFactory`, which a host passes as the `postProcessing`
option of `makeProductionWorldRenderer`. The options are the host callbacks
`getPixelRatio`, `getViewport`, `getColorFilter`, `getQuality`, `onSurface`,
`captureRefraction`, `onGpuTiming`, `onPresentedImage`, and `onSsim`.
`captureRefraction(surface)` runs on every draw, so a host that renders no
water refraction passes a no-op. `onSurface` receives the resolved Three.js
renderer, scene, and camera. `onGpuTiming` receives
`{ service, latestGpuTimeMs }`, where `service` is a `GpuTimerService` created
over the surface's WebGL2 context, and reports `supported: false` when the
timer query extension is absent. `onPresentedImage` receives each presented
frame's pixels and `onSsim` its structural similarity against the reference
chain; the readback and the comparison run on every draw. The option type is
not exported as a name; derive it with
`Parameters<typeof createPostProcessingFactory>[0]` when an annotation is
needed.

This entry uses the package's pinned Three.js dependency. Applications must
provide a WebGL2-capable browser for rendering. The browser test job exercises
shader compilation, the composite and refraction paths, GPU timer support and
fallback, adaptive quality, and rendered pixels on Chromium with software WebGL.
