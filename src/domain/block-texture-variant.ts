import type { AtlasTileIndex } from './texture-atlas.js'
import type { BlockTextureLookupError } from './block-texture-map.js'
import type { PlantTextureStage } from '@nerima-games/mc-meshing'
import { Result } from 'effect'

type VariantLookupContext = Pick<BlockTextureLookupError, 'blockName' | 'role'>

const NETHER_WART_SPROUT_VARIANT = 0
const NETHER_WART_GROWING_VARIANT = 1
const NETHER_WART_MATURE_VARIANT = 2
const NETHER_WART_VARIANT_BY_AGE = [
  NETHER_WART_SPROUT_VARIANT,
  NETHER_WART_GROWING_VARIANT,
  NETHER_WART_GROWING_VARIANT,
  NETHER_WART_MATURE_VARIANT,
] as const

const variantIndexOf = (textureStage: PlantTextureStage): number => {
  if (textureStage.blockType === 'nether_wart_crop') {
    return NETHER_WART_VARIANT_BY_AGE[textureStage.stage]
  }
  return textureStage.stage
}

export const tileIndexForVariantStage = (
  variants: ReadonlyArray<AtlasTileIndex>,
  textureStage: PlantTextureStage,
  context: VariantLookupContext,
): Result.Result<AtlasTileIndex, BlockTextureLookupError> => {
  const variant = variants[variantIndexOf(textureStage)]
  if (variant === undefined) {
    return Result.fail({
      _tag: 'BlockTextureLookupError',
      blockName: context.blockName,
      reason: 'missing-texture-variant',
      role: context.role,
    })
  }
  return Result.succeed(variant)
}
