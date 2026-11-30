/**
 * Renders the pictures the README shows, from the built app and its demo keyboard, so they never
 * show an old screen: CI runs this on every change and publishes the result with the app.
 *
 * usage: pnpm build && pnpm readme-images [out dir, default dist/readme]
 *
 * Fails when a screen no longer reaches the state it is pictured in, when the app throws, or when
 * a font did not load (a fallback font would be published without anyone noticing).
 */
import { mkdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { type Browser, type Page, chromium } from 'playwright-core'
import { preview } from 'vite'

/** The mark and its two colors come from the favicon, so a change to the mark reaches the README. */
const FAVICON = await readFile(new URL('../public/favicon.svg', import.meta.url), 'utf8')

function fillOf(element: 'rect' | 'circle') {
  const fill = new RegExp(`<${element}\\b[^>]*\\bfill="(#[0-9a-fA-F]{6})"`).exec(FAVICON)?.[1]
  if (!fill) throw new Error(`public/favicon.svg has no ${element} with a fill: the mark changed shape`)
  return fill
}

const INK = fillOf('rect')
const ACCENT = fillOf('circle')

interface Screen {
  name: string
  tab: string
  /** Leaves the screen with something selected. */
  select?(page: Page): Promise<void>
  /** Where the README tile is cut from: the main panel's left edge, or the inspector's right edge. */
  tileFrom?: 'main' | 'inspector'
}

const SCREENS: Screen[] = [
  { name: 'keymap', tab: 'Keymap', select: (page) => page.getByRole('button', { name: /^Key 40:/ }).click() },
  {
    name: 'encoders',
    tab: 'Encoders',
    select: (page) => page.getByRole('button', { name: /^Left encoder, Layer 3, Clockwise:/ }).click(),
  },
  {
    name: 'trackball',
    tab: 'Trackball',
    // Nothing to select, so wait for the sensor's editor, which appears only once its value is read.
    select: (page) => page.getByRole('region', { name: 'Sensor' }).waitFor(),
  },
  {
    name: 'gestures',
    tab: 'Gestures',
    select: async (page) => {
      await page.getByRole('button', { name: /^Mac\b/ }).click()
      await page.getByRole('button', { name: /^Gesture →:/ }).click()
    },
    // The drawn shape is in the inspector; cut from the left, the tile would halve it.
    tileFrom: 'inspector',
  },
  {
    name: 'combos',
    tab: 'Combos',
    // Picked, not left to the default: an empty first slot would picture a blank draft. A combo's
    // row reads "name keys · binding"; New combo and Timing have no dot.
    select: (page) => page.getByRole('navigation', { name: 'Combos' }).getByRole('button', { name: / · / }).first().click(),
  },
  { name: 'macros', tab: 'Macros', select: (page) => page.getByRole('button', { name: /^Step 1:/ }).click() },
]

const VIEWPORT = { width: 1280, height: 800 }

/** A README tile is cut at a panel's edge, at 16:10, so it follows the panels when the layout changes. */
const TILE = { width: 860, height: 537.5, margin: 12 }

interface Capture {
  full: Buffer
  tile: Buffer
}

/** How long a font may take to arrive; `document.fonts.ready` alone never settles on a stalled request. */
const FONT_WAIT_MS = 15_000

/** Throws unless every family has a face the page actually loaded. */
async function assertFonts(page: Page, families: string[]) {
  await page.evaluate((ms) => Promise.race([document.fonts.ready, new Promise((resolve) => setTimeout(resolve, ms))]), FONT_WAIT_MS)
  const missing = await page.evaluate(
    (wanted) =>
      wanted.filter((family) => ![...document.fonts].some((face) => face.family.replaceAll('"', '') === family && face.status === 'loaded')),
    families,
  )
  if (missing.length > 0) throw new Error(`fonts did not load: ${missing.join(', ')}`)
}

/**
 * Throws when the screen shows something other than an editor: a loading or empty placeholder
 * (`main.center`), an error banner, or an inspector waiting for a selection.
 */
async function assertPictured(page: Page, screen: Screen) {
  const problems = await page.evaluate(() =>
    [
      document.querySelector('main.center') ? 'a placeholder in place of the screen' : '',
      document.querySelector('[role="alert"]') ? 'an error banner' : '',
      document.querySelector('.insp .empty-tile') ? 'an inspector with nothing selected' : '',
    ].filter(Boolean),
  )
  if (problems.length > 0) throw new Error(`${screen.tab} shows ${problems.join(' and ')}`)
}

async function box(page: Page, selector: string, what: string) {
  const found = await page.locator(selector).boundingBox()
  if (!found) throw new Error(`no ${what} on the screen`)
  return found
}

async function tileClip(page: Page, screen: Screen) {
  const main = await box(page, 'main', `main panel in ${screen.tab}`)
  const y = main.y - TILE.margin
  if (screen.tileFrom !== 'inspector') return { x: main.x - TILE.margin, y, width: TILE.width, height: TILE.height }
  const inspector = await box(page, '.insp', `inspector in ${screen.tab}`)
  return { x: inspector.x + inspector.width + TILE.margin - TILE.width, y, width: TILE.width, height: TILE.height }
}

async function captureScreens(browser: Browser, url: string) {
  const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 2, colorScheme: 'light', reducedMotion: 'reduce' })
  const errors: Error[] = []
  page.on('pageerror', (error) => errors.push(error))
  await page.goto(url)
  await page.getByRole('button', { name: 'Open the demo keyboard' }).click()
  await page.getByRole('tab', { name: 'Keymap', selected: true }).waitFor()
  await assertFonts(page, ['Manrope', 'JetBrains Mono'])

  const shots = new Map<string, Capture>()
  for (const screen of SCREENS) {
    await page.getByRole('tab', { name: screen.tab }).click()
    await page.getByRole('tab', { name: screen.tab, selected: true }).waitFor()
    await screen.select?.(page)
    // A pointer left over the last click would picture a hover state.
    await page.mouse.move(4, VIEWPORT.height - 4)
    await assertFonts(page, ['Manrope', 'JetBrains Mono'])
    await assertPictured(page, screen)
    shots.set(screen.name, { full: await page.screenshot(), tile: await page.screenshot({ clip: await tileClip(page, screen) }) })
  }
  if (errors.length > 0) throw new Error(`the app threw: ${errors.map((error) => error.message).join('; ')}`)
  await page.close()
  return shots
}

/** The home screen's orbit motif: rings of dots spreading from a point above the picture. */
function orbit(theme: 'light' | 'dark') {
  const dark = theme === 'dark'
  const ink = dark ? '#c9cbe0' : INK
  const parts = [`<circle cx="800" cy="40" r="300" fill="none" stroke="${ACCENT}" stroke-width="1.5" opacity="${dark ? 0.35 : 0.22}"/>`]
  for (let y = 12; y < 940; y += 28) {
    for (let x = 12; x < 1600; x += 28) {
      const d = Math.hypot(x - 800, y - 40)
      if (Math.abs(d - 430) < 13) parts.push(`<circle cx="${x}" cy="${y}" r="2.2" fill="${ACCENT}" opacity="${dark ? 0.8 : 0.55}"/>`)
      else if (Math.abs(d - 600) < 13) parts.push(`<circle cx="${x}" cy="${y}" r="2.2" fill="${ink}" opacity="${dark ? 0.35 : 0.28}"/>`)
      else {
        const opacity = 0.24 - d / 3600
        if (opacity > 0.04) parts.push(`<circle cx="${x}" cy="${y}" r="1.5" fill="${ink}" opacity="${opacity.toFixed(3)}"/>`)
      }
    }
  }
  return `<svg viewBox="0 0 1600 940" preserveAspectRatio="xMidYMin slice" aria-hidden="true">${parts.join('')}</svg>`
}

/** The favicon with its bar recolored for a dark page; the logo's CSS gives it its size. */
function mark(bar: string) {
  const recolored = FAVICON.replace(`fill="${INK}"`, `fill="${bar}"`)
  if (bar !== INK && recolored === FAVICON) throw new Error('public/favicon.svg: the bar could not be recolored')
  return recolored
}

const dataUrl = (png: Buffer) => `data:image/png;base64,${png.toString('base64')}`

function compositions(shots: Map<string, Capture>) {
  const shot = (name: string, part: keyof Capture) => {
    const capture = shots.get(name)
    if (!capture) throw new Error(`no capture of ${name}`)
    return dataUrl(capture[part])
  }
  const logo = (theme: 'light' | 'dark') =>
    `<div class="logo ${theme}" id="logo-${theme}">${mark(theme === 'dark' ? '#f0f6fc' : INK)}<span>daxial</span></div>`
  const hero = (theme: 'light' | 'dark') =>
    `<div class="stage ${theme}" id="hero-${theme}">${orbit(theme)}<div class="win"><img src="${shot('keymap', 'full')}" alt=""></div></div>`
  const crop = (screen: Screen) => `<div class="crop" id="crop-${screen.name}"><img src="${shot(screen.name, 'tile')}" alt=""></div>`
  return `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Manrope:wght@800&display=block">
<style>
html,body{margin:0;background:transparent}
body{display:flex;flex-direction:column;align-items:flex-start;gap:24px;padding:24px}
.logo{display:flex;flex-direction:column;align-items:center;gap:8px;padding:8px 20px;font:800 34px/1 Manrope,sans-serif;letter-spacing:-.03em}
.logo svg{width:84px;height:84px}
.logo.light{color:${INK}}
.logo.dark{color:#f0f6fc}
.stage{position:relative;width:960px;height:540px;border-radius:16px;overflow:hidden;background:#eceef8}
.stage.dark{background:#15162a}
.stage svg{position:absolute;inset:0;width:100%;height:100%}
.win{position:absolute;left:64px;right:64px;top:56px;border-radius:12px 12px 0 0;overflow:hidden;box-shadow:0 0 0 1px rgb(27 29 39/.08),0 18px 50px rgb(40 40 120/.18)}
.stage.dark .win{box-shadow:0 0 0 1px rgb(255 255 255/.14),0 18px 50px rgb(0 0 0/.5)}
.win img{display:block;width:100%}
.crop{position:relative;width:560px;height:350px;border-radius:12px;overflow:hidden;background:#f1f2f6}
.crop img{display:block;width:100%;height:100%}
.crop::after{content:"";position:absolute;inset:0;border-radius:inherit;box-shadow:inset 0 0 0 1px rgb(27 29 39/.12)}
</style></head><body>
${logo('light')}${logo('dark')}${hero('light')}${hero('dark')}${SCREENS.map(crop).join('')}
</body></html>`
}

async function compose(browser: Browser, shots: Map<string, Capture>, out: string) {
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 }, deviceScaleFactor: 2 })
  await page.setContent(compositions(shots), { waitUntil: 'networkidle' })
  await assertFonts(page, ['Manrope'])
  const ids = ['logo-light', 'logo-dark', 'hero-light', 'hero-dark', ...SCREENS.map((screen) => `crop-${screen.name}`)]
  for (const id of ids) {
    await page.locator(`#${id}`).screenshot({ path: join(out, `${id.replace(/^crop-/, '')}.png`), omitBackground: true })
  }
  await page.close()
  return ids.length
}

const out = resolve(process.argv[2] ?? 'dist/readme')
await mkdir(out, { recursive: true })
const server = await preview({ logLevel: 'warn', preview: { port: 4317, strictPort: false, open: false } })
// The ubuntu runners and a desktop both have Google Chrome, so no browser is downloaded.
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const url = server.resolvedUrls?.local[0]
  if (!url) throw new Error('the preview server has no local URL')
  const count = await compose(browser, await captureScreens(browser, url), out)
  console.log(`wrote ${count} pictures to ${out}`)
} finally {
  await browser.close()
  await server.close()
}
