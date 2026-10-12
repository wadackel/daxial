import type { Sheet, SheetKey, SheetLabel } from '../keymap/sheet'

/** Twice the layout's pixels, whatever the screen: the picture is the same from every machine. */
const SCALE = 2
/** Past this many pixels some browsers hand back an empty canvas; a very tall keymap is drawn smaller instead. */
const MAX_PIXELS = 16_000_000
const MONO = "'JetBrains Mono', ui-monospace, monospace"
const SANS = "Manrope, system-ui, sans-serif"

const KEY_INSET = 2
const KEY_FILL: Record<SheetKey['tone'], string> = { key: '#f1f2f6', layer: '#e3e5ee', action: '#e3e5ee', transparent: '#f7f8fa', none: '#f7f8fa', unknown: '#fbe9e7' }
const KEY_TEXT: Record<SheetKey['tone'], string> = { key: '#1b1d27', layer: '#1b1d27', action: '#1b1d27', transparent: '#a2a7b4', none: '#a2a7b4', unknown: '#b3261e' }
const LABEL: Record<SheetLabel['kind'], { font: string; fill: string }> = {
  title: { font: `700 22px ${SANS}`, fill: '#1b1d27' },
  layer: { font: `700 15px ${SANS}`, fill: '#1b1d27' },
  encoders: { font: `500 12px ${MONO}`, fill: '#646a7a' },
}

const keyFont = (size: number) => `600 ${size}px ${MONO}`
const SUB_FONT = `500 9px ${MONO}`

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
    want(keyFont(item.size), item.primary)
    if (item.secondary) want(SUB_FONT, item.secondary)
  }
  // Without the fonts (offline, or a browser that will not say) the fallbacks draw the same picture.
  await Promise.all([...wanted].map(([font, text]) => document.fonts?.load(font, text).catch(() => undefined)))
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

  context.textAlign = 'center'
  context.textBaseline = 'middle'
  const room = w - 6
  context.fillStyle = KEY_TEXT[key.tone]
  context.font = keyFont(key.size)
  context.fillText(fit(context, key.primary, room), x + w / 2, y + h / 2 - (key.secondary ? 6 : 0))
  if (key.secondary) {
    context.fillStyle = '#646a7a'
    context.font = SUB_FONT
    context.fillText(fit(context, key.secondary, room), x + w / 2, y + h / 2 + 9)
  }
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
