import type { AtlasTileIndex } from './texture-atlas.js'
import type { BlockTextureLookupError } from './block-texture-map.js'
import type { PlantTextureStage } from '@nerima-games/mc-meshing'
import { Result } from 'effect'

type VariantLookupContext = Pick<BlockTextureLookupError, 'blockName' | 'role'>

const NETHER_WART_VARIANT_BY_AGE = [0, 1, 1, 2] as const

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
