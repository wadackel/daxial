import type { EncoderModel } from '../subsystems/dax-encoder'
import type { KeyPhysicalAttrs, Layer } from '../gen/keymap_pb.js'
import { type BindingTone, type DescribeContext, describeBinding, phraseOf } from './describe'
import { type KeyLegend, keyLegend } from './legend'
import { sensorLabel } from './names'

export interface SheetKey {
  kind: 'key'
  x: number
  y: number
  w: number
  h: number
  /** Degrees clockwise about a point of the sheet. */
  rotation?: { deg: number; ox: number; oy: number }
  tone: BindingTone
  legend: KeyLegend
  /** Font size of the large legend. */
  size: number
}

export interface SheetLabel {
  kind: 'title' | 'layer' | 'encoders'
  x: number
  y: number
  text: string
  maxWidth: number
}

/** Every layer of a keymap laid out as one picture, in CSS pixels. Painting it is someone else's job. */
export interface Sheet {
  width: number
  height: number
  items: (SheetKey | SheetLabel)[]
}

/** Physical layouts are in hundredths of a key; a key is as wide as the largest one on screen. */
const KEY_PX = 62
const MARGIN = 32
const TITLE_HEIGHT = 44
const LABEL_HEIGHT = 30
const ENCODERS_HEIGHT = 30
const LAYER_GAP = 30

const px = (hundredths: number) => (hundredths / 100) * KEY_PX

/** The same steps as the legends on screen: a long legend is set smaller instead of being cut off. */
const legendSize = (text: string) => (text.length <= 1 ? 15 : text.length <= 3 ? 13 : text.length <= 5 ? 11 : 10)

const corners = (key: KeyPhysicalAttrs) => {
  const points = [
    [key.x, key.y],
    [key.x + key.width, key.y],
    [key.x, key.y + key.height],
    [key.x + key.width, key.y + key.height],
  ] as const
  if (key.r === 0) return points
  const angle = (key.r / 100) * (Math.PI / 180)
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)]
  return points.map(([x, y]) => [key.rx + (x - key.rx) * cos - (y - key.ry) * sin, key.ry + (x - key.rx) * sin + (y - key.ry) * cos] as const)
}

type Turn = { behaviorId: number; param1: number; param2: number; tapMs: number } | undefined
const sameTurn = (a: Turn, b: Turn) => a?.behaviorId === b?.behaviorId && a?.param1 === b?.param1 && a?.param2 === b?.param2 && a?.tapMs === b?.tapMs

export function layoutSheet(input: {
  title: string
  keys: KeyPhysicalAttrs[]
  layers: Layer[]
  encoders: EncoderModel[] | null
  context: DescribeContext
}): Sheet {
  const { title, keys, layers, encoders, context } = input
  const points = keys.flatMap(corners)
  const left = Math.min(0, ...points.map(([x]) => x))
  const top = Math.min(0, ...points.map(([, y]) => y))
  const boardWidth = px(Math.max(100, ...points.map(([x]) => x)) - left)
  const boardHeight = px(Math.max(100, ...points.map(([, y]) => y)) - top)

  const turns = (layerId: number) => (encoders ?? []).map((encoder) => encoder.layers.find((each) => each.layer === layerId))
  const first = layers[0]
  // A layer that only marks something (it changes no key and no turn) would be a row of empty keys.
  const shown = layers.filter((layer, position) => {
    if (position === 0) return true
    const changesKey = layer.bindings.some((binding) => describeBinding(binding, context).tone !== 'transparent')
    const changesTurn = turns(layer.id).some((turn, index) => {
      const base = first ? turns(first.id)[index] : undefined
      return !sameTurn(turn?.cwBinding, base?.cwBinding) || !sameTurn(turn?.ccwBinding, base?.ccwBinding)
    })
    return changesKey || changesTurn
  })

  const items: Sheet['items'] = [{ kind: 'title', x: MARGIN, y: MARGIN, text: title, maxWidth: boardWidth }]
  let y = MARGIN + TITLE_HEIGHT
  for (const layer of shown) {
    const label = context.layers.find((each) => each.id === layer.id)?.label ?? ''
    items.push({ kind: 'layer', x: MARGIN, y, text: label, maxWidth: boardWidth })
    y += LABEL_HEIGHT
    const [originX, originY] = [MARGIN - px(left), y - px(top)]
    keys.forEach((key, position) => {
      const binding = layer.bindings[position]
      const description = binding ? describeBinding(binding, context) : { primary: '?', tone: 'unknown' as const }
      const legend = keyLegend(description)
      items.push({
        kind: 'key',
        x: originX + px(key.x),
        y: originY + px(key.y),
        w: px(key.width),
        h: px(key.height),
        rotation: key.r === 0 ? undefined : { deg: key.r / 100, ox: originX + px(key.rx), oy: originY + px(key.ry) },
        tone: description.tone,
        legend,
        size: legendSize(legend.sizeAs),
      })
    })
    y += boardHeight
    if (encoders && encoders.length > 0) {
      const text = encoders
        .map((encoder, index) => {
          const turn = turns(layer.id)[index]
          const phrase = (binding: Turn) => (binding ? phraseOf(describeBinding(binding, context)) : 'Nothing')
          return `${sensorLabel(encoder.sensor.name)}: cw ${phrase(turn?.cwBinding)}, ccw ${phrase(turn?.ccwBinding)}`
        })
        .join('  ·  ')
      items.push({ kind: 'encoders', x: MARGIN, y: y + 8, text, maxWidth: boardWidth })
      y += ENCODERS_HEIGHT
    }
    y += LAYER_GAP
  }
  return { width: boardWidth + MARGIN * 2, height: y - LAYER_GAP + MARGIN, items }
}
