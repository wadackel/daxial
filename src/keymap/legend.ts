import { legendGlyph } from '../keys/keycodes'
import type { BindingDescription } from './describe'

/** What a key shows where: the screen draws it as elements, the keymap image on a canvas. */
export interface KeyLegend {
  /** The large legend. */
  main: string
  /** The text whose length picks the size of `main`: a glyph such as R⇧ is sized as one character. */
  sizeAs: string
  /** A smaller second line under `main`. */
  sub?: string
  /** The hold half of a hold-tap, along the bottom of the key. */
  band?: { text: string; layer: boolean }
}

/** The hold half of a hold-tap: a layer by its number when it has no name of its own, a modifier by its glyph and word. */
const holdText = ({ secondary = '', tone }: BindingDescription) => {
  if (tone === 'layer') return /^Layer (\d+)$/.exec(secondary)?.[1] ?? secondary
  const glyph = legendGlyph(secondary)
  return glyph ? `${glyph} ${secondary}` : secondary
}

export function keyLegend(description: BindingDescription): KeyLegend {
  const glyph = legendGlyph(description.primary)
  if (description.holdTap) {
    return { main: glyph ?? description.primary, sizeAs: glyph ? 'x' : description.primary, band: { text: holdText(description), layer: description.tone === 'layer' } }
  }
  if (description.tone === 'key' && !description.secondary && glyph) return { main: glyph, sizeAs: 'x', sub: description.primary }
  return { main: description.primary, sizeAs: description.primary, ...(description.secondary && { sub: description.secondary }) }
}
