import type { KeyLegend } from '../keymap/legend'
import type { Sheet, SheetKey, SheetLabel } from '../keymap/sheet'

/** Twice the layout's pixels, whatever the screen: the picture is the same from every machine. */
const SCALE = 2
/** Past this many pixels some browsers hand back an empty canvas; a very tall keymap is drawn smaller instead. */
const MAX_PIXELS = 16_000_000
const MONO = "'JetBrains Mono', ui-monospace, monospace"
const SANS = "Manrope, system-ui, sans-serif"

/** The colors and sizes of `.key` and `.band` in index.css and of KeyboardView's own styles, at the largest the screen draws a key. */
const KEY_INSET = 3.5
const KEY_FILL: Record<SheetKey['tone'], string> = { key: '#f1f2f6', layer: '#e3e5ee', action: '#e3e5ee', transparent: '#f1f2f6', none: '#f1f2f6', unknown: '#f9edec' }
const KEY_TEXT: Record<SheetKey['tone'], string> = { key: '#1b1d27', layer: '#1b1d27', action: '#1b1d27', transparent: '#a2a7b4', none: '#a2a7b4', unknown: '#b3261e' }
const LABEL: Record<SheetLabel['kind'], { font: string; fill: string }> = {
  title: { font: `700 22px ${SANS}`, fill: '#1b1d27' },
  layer: { font: `700 15px ${SANS}`, fill: '#1b1d27' },
  encoders: { font: `500 12px ${MONO}`, fill: '#646a7a' },
}

const keyFont = (size: number) => `600 ${size}px ${MONO}`
const SUB_SIZE = 10
const SUB_FONT = `500 ${SUB_SIZE}px ${MONO}`
const SUB_TEXT = '#646a7a'
/** `tracking-tight` in pixels: a canvas may resolve an em against the font set before it. */
const tracking = (size: number) => `${-0.025 * size}px`
const LINE_HEIGHT = 1.25
const SHADOW = 'rgb(27 29 39 / 0.07)'
const BAND_SHARE = 0.26
const BAND_FILL = 'rgb(27 29 39 / 0.07)'
const BAND_TEXT = '#3d4150'
/** Lucide's Layers icon in its 24-unit box: a canvas cannot draw the icon component the screen uses. */
const LAYERS_ICON = [
  'M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z',
  'M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12',
  'M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17',
]

/** The text, or as much of it as fits with an ellipsis. */
const fit = (context: CanvasRenderingContext2D, text: string, width: number) => {
  if (context.measureText(text).width <= width) return text
  let cut = text
  while (cut.length > 1 && context.measureText(`${cut}…`).width > width) cut = cut.slice(0, -1)
  return `${cut}…`
}

/**
 * A web font is fetched in pieces, each when a character in it is first needed, and a canvas does
 * not wait for one: every font is asked for with the very text it will draw.
 */
async function loadFonts(sheet: Sheet) {
  const wanted = new Map<string, string>()
  const want = (font: string, text: string) => wanted.set(font, (wanted.get(font) ?? '') + text)
  for (const item of sheet.items) {
    if (item.kind !== 'key') {
      want(LABEL[item.kind].font, item.text)
      continue
    }
    want(keyFont(item.size), item.legend.main)
    want(SUB_FONT, (item.legend.sub ?? '') + (item.legend.band?.text ?? ''))
  }
  // Without the fonts (offline, or a browser that will not say) the fallbacks draw the same picture.
  await Promise.all([...wanted].map(([font, text]) => document.fonts?.load(font, text).catch(() => undefined)))
}

/** The hold along the bottom of a key: the layers icon for a layer, then the hold, centered together. */
function paintBand(context: CanvasRenderingContext2D, band: NonNullable<KeyLegend['band']>, area: { x: number; y: number; w: number; h: number }) {
  context.fillStyle = BAND_FILL
  context.fillRect(area.x, area.y, area.w, area.h)
  const icon = Math.min(12, area.h * 0.8)
  const iconRoom = band.layer ? icon + 3 : 0
  context.font = SUB_FONT
  context.letterSpacing = '0px'
  const text = fit(context, band.text, area.w - 6 - iconRoom)
  const left = area.x + (area.w - iconRoom - context.measureText(text).width) / 2
  const middle = area.y + area.h / 2
  if (band.layer) {
    context.save()
    context.translate(left, middle - icon / 2)
    context.scale(icon / 24, icon / 24)
    context.strokeStyle = BAND_TEXT
    context.lineWidth = 1.75
    context.lineCap = 'round'
    context.lineJoin = 'round'
    // Path2D is made here, not when the module loads: jsdom, which the app's tests run in, has none.
    for (const path of LAYERS_ICON) context.stroke(new Path2D(path))
    context.restore()
  }
  context.fillStyle = BAND_TEXT
  context.textAlign = 'left'
  context.fillText(text, left + iconRoom, middle)
}

function paintKey(context: CanvasRenderingContext2D, key: SheetKey) {
  context.save()
  if (key.rotation) {
    context.translate(key.rotation.ox, key.rotation.oy)
    context.rotate((key.rotation.deg * Math.PI) / 180)
    context.translate(-key.rotation.ox, -key.rotation.oy)
  }
  const [x, y, w, h] = [key.x + KEY_INSET, key.y + KEY_INSET, key.w - KEY_INSET * 2, key.h - KEY_INSET * 2]
  context.fillStyle = KEY_FILL[key.tone]
  context.beginPath()
  context.roundRect(x, y, w, h, 6)
  context.fill()
  // The shadow and the band follow the key's rounded corners.
  context.clip()
  context.fillStyle = SHADOW
  context.fillRect(x, y + h - 2, w, 2)

  const { main, sub, band } = key.legend
  const bandHeight = band ? h * BAND_SHARE : 0
  const room = w - 6
  const mainLine = key.size * LINE_HEIGHT
  const subLine = sub ? SUB_SIZE * LINE_HEIGHT : 0
  // The two lines sit together in the middle of what the band leaves, 1px apart.
  const top = y + (h - bandHeight - mainLine - (sub ? subLine + 1 : 0)) / 2
  context.textAlign = 'center'
  context.textBaseline = 'middle'
  context.fillStyle = KEY_TEXT[key.tone]
  context.font = keyFont(key.size)
  context.letterSpacing = tracking(key.size)
  context.fillText(fit(context, main, room), x + w / 2, top + mainLine / 2)
  if (sub) {
    context.fillStyle = SUB_TEXT
    context.font = SUB_FONT
    context.letterSpacing = tracking(SUB_SIZE)
    context.fillText(fit(context, sub, room), x + w / 2, top + mainLine + 1 + subLine / 2)
  }
  if (band) paintBand(context, band, { x, y: y + h - bandHeight, w, h: bandHeight })
  context.restore()
}

export async function paintSheet(canvas: HTMLCanvasElement, sheet: Sheet) {
  await loadFonts(sheet)
  const scale = Math.min(SCALE, Math.sqrt(MAX_PIXELS / (sheet.width * sheet.height)))
  canvas.width = Math.floor(sheet.width * scale)
  canvas.height = Math.floor(sheet.height * scale)
  const context = canvas.getContext('2d')
  if (!context) return
  context.scale(scale, scale)
  context.fillStyle = '#fff'
  context.fillRect(0, 0, sheet.width, sheet.height)
  for (const item of sheet.items) {
    if (item.kind === 'key') {
      paintKey(context, item)
      continue
    }
    context.textAlign = 'left'
    context.textBaseline = 'top'
    context.font = LABEL[item.kind].font
    context.fillStyle = LABEL[item.kind].fill
    context.fillText(fit(context, item.text, item.maxWidth), item.x, item.y)
  }
}
