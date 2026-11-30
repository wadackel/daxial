/**
 * Opens every screen of the built app on the demo keyboard in the narrow windows the app supports,
 * with its list and its inspector laid over, and fails when something runs past its place: the page
 * or a panel that scrolls sideways, content cut off at a panel or the window, or a placeholder too
 * long for its box. CI runs it on every change.
 *
 * usage: pnpm build && pnpm check:layout [dist dir, default dist]
 */
import { resolve } from 'node:path'
import { type Page, chromium } from 'playwright-core'
import { preview } from 'vite'

/** The narrowest supported window, and the widest at which the keymap's layer list is laid over. */
const WIDTHS = [375, 599]
const HEIGHT = 800

/** Finds what runs past its place on the page as it is now; one line per problem. */
function findOverflow() {
  const problems: string[] = []
  const name = (el: Element) => {
    const label = el.getAttribute('aria-label') ?? el.getAttribute('placeholder') ?? el.textContent?.trim().slice(0, 40)
    const cls = typeof el.className === 'string' && el.className ? `.${el.className.trim().split(/\s+/).join('.')}` : ''
    return `<${el.tagName.toLowerCase()}${cls}>${label ? ` "${label}"` : ''}`
  }
  const shown = (el: Element) => {
    // A closed drawer is inert, and a decoration is hidden from screen readers; neither is content.
    if (el.closest('[inert], [aria-hidden="true"]')) return false
    const rect = el.getBoundingClientRect()
    // A visually hidden element is 1 px wide and clipped; it is there for screen readers.
    return rect.width > 1 && rect.height > 1 && getComputedStyle(el).visibility !== 'hidden'
  }
  const root = document.documentElement
  if (root.scrollWidth > root.clientWidth) problems.push(`the page scrolls sideways (${root.scrollWidth} > ${root.clientWidth})`)
  const canvas = document.createElement('canvas').getContext('2d')!
  for (const el of document.body.querySelectorAll('*')) {
    if (!shown(el)) continue
    const style = getComputedStyle(el)
    if ((style.overflowX === 'auto' || style.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 1) {
      problems.push(`${name(el)} scrolls sideways (${el.scrollWidth} > ${el.clientWidth})`)
    }
    // The shapes of a drawing are the drawing's own business; the svg itself is checked.
    if (el.parentElement?.closest('svg')) continue
    // Content may run past its box only into something that scrolls; past a box that clips it, or
    // past the window, it is cut off.
    let clipper = el.parentElement
    while (clipper && clipper !== document.body && getComputedStyle(clipper).overflowX === 'visible') clipper = clipper.parentElement
    const clipStyle = clipper && clipper !== document.body ? getComputedStyle(clipper).overflowX : 'window'
    if (clipStyle === 'auto' || clipStyle === 'scroll') continue
    const rect = el.getBoundingClientRect()
    const edge = clipStyle === 'window' ? { left: 0, right: innerWidth } : clipper!.getBoundingClientRect()
    const left = Math.max(edge.left, 0)
    const right = Math.min(edge.right, innerWidth)
    if (rect.right > right + 1 || rect.left < left - 1) {
      const into = clipStyle === 'window' ? 'the window' : name(clipper!)
      problems.push(`${name(el)} is cut off by ${into} (${Math.round(rect.left)}..${Math.round(rect.right)} in ${Math.round(left)}..${Math.round(right)})`)
    }
    if ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && el.placeholder && !el.value) {
      canvas.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
      const room = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      const needed = canvas.measureText(el.placeholder).width
      if (needed > room + 1) problems.push(`${name(el)} cuts its placeholder off (${Math.round(needed)} > ${Math.round(room)})`)
    }
  }
  return problems
}

let checked = 0

async function check(page: Page, where: string, problems: string[]) {
  checked++
  await page.evaluate(() => document.fonts.ready)
  for (const problem of await page.evaluate(findOverflow)) problems.push(`${where}: ${problem}`)
}

const drawer = (page: Page) => page.evaluate(() => document.querySelector<HTMLElement>('.body')?.dataset.drawer)

/** Closes whichever side panel is laid over the main area; Escape is how a person closes one. */
async function closeDrawer(page: Page) {
  if (await drawer(page)) await page.keyboard.press('Escape')
}

/** Clicks the button when it is shown and not under a laid-over panel; returns whether it did. */
async function press(page: Page, label: string) {
  const button = page.getByRole('button', { name: label, exact: true })
  if (!(await button.isVisible()) || (await button.evaluate((el) => el.closest('[inert]') !== null))) return false
  await button.click()
  return true
}

/**
 * What to select on a screen whose inspector waits for a selection, as `dev/readme-images.ts` does.
 * A screen missing here fails the check below with its name, rather than going unchecked.
 */
const SELECT: Record<string, (page: Page) => Promise<void>> = {
  Keymap: (page) => page.getByRole('button', { name: /^Key 40:/ }).click(),
  Encoders: (page) => page.getByRole('button', { name: /^Left encoder, Layer 3, Clockwise:/ }).click(),
  Gestures: async (page) => {
    await press(page, 'Show the list')
    await page.getByRole('button', { name: /^Mac\b/ }).click()
    await closeDrawer(page)
    await page.getByRole('button', { name: /^Gesture →:/ }).click()
  },
  Macros: (page) => page.getByRole('button', { name: /^Step 1:/ }).click(),
}

async function checkWidth(url: string, width: number, problems: string[]) {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ viewport: { width, height: HEIGHT }, reducedMotion: 'reduce' })
    // tsx wraps the named functions inside findOverflow in a `__name` helper the page does not have.
    await page.addInitScript('globalThis.__name = (fn) => fn')
    // A step that cannot finish, such as a click on a key a panel covers, is reported, not waited out.
    page.setDefaultTimeout(5_000)
    const errors: Error[] = []
    page.on('pageerror', (error) => errors.push(error))
    await page.goto(url)
    await check(page, `${width} px, connect screen`, problems)
    await page.getByRole('button', { name: 'Open the demo keyboard' }).click()
    await page.getByRole('tab', { name: 'Keymap', selected: true }).waitFor()
    // The screens come from the app, so a new screen is checked without a change here.
    const tabs = await page.getByRole('tab').evaluateAll((all) => all.map((tab) => tab.getAttribute('aria-label') ?? tab.textContent!.trim()))
    for (const tab of tabs) {
      const where = `${width} px, ${tab}`
      await page.getByRole('tab', { name: tab }).click()
      await page.getByRole('tab', { name: tab, selected: true }).waitFor()
      await page.waitForLoadState('networkidle')
      await closeDrawer(page)
      await check(page, where, problems)
      if (await press(page, 'Show the list')) {
        await check(page, `${where}, list open`, problems)
        await closeDrawer(page)
      }
      try {
        if (!(await press(page, 'Show the inspector'))) await SELECT[tab]?.(page)
      } catch (error) {
        const lines = (error as Error).message.split('\n')
        // Playwright names what stood in the way in its log; that line says more than the timeout.
        const cause = lines.find((line) => line.includes('intercepts pointer events'))?.trim() ?? lines[0]
        problems.push(`${where}: could not open the inspector: ${cause}`)
        continue
      }
      if ((await drawer(page)) === 'inspector') await check(page, `${where}, inspector open`, problems)
      else problems.push(`${where}: the inspector did not open; give the screen a selection in SELECT`)
      await closeDrawer(page)
    }
    await page.keyboard.press('ControlOrMeta+k')
    await page.getByRole('dialog').waitFor()
    await check(page, `${width} px, commands`, problems)
    await page.keyboard.press('Escape')
    await page.keyboard.press('?')
    await page.getByRole('dialog').waitFor()
    await check(page, `${width} px, keyboard shortcuts`, problems)
    if (errors.length > 0) problems.push(`${width} px: the app threw: ${errors.map((error) => error.message).join('; ')}`)
  } finally {
    await browser.close()
  }
}

const outDir = resolve(process.argv[2] ?? 'dist')
const server = await preview({ logLevel: 'warn', build: { outDir }, preview: { port: 4318, strictPort: false, open: false } })
try {
  const url = server.resolvedUrls?.local[0]
  if (!url) throw new Error('the preview server has no local URL')
  const problems: string[] = []
  for (const width of WIDTHS) await checkWidth(url, width, problems)
  if (problems.length > 0) {
    console.error(`${problems.length} layout problems in narrow windows:\n${problems.map((problem) => `- ${problem}`).join('\n')}`)
    process.exitCode = 1
  } else {
    console.log(`no layout problems in ${checked} views at ${WIDTHS.join(' and ')} px`)
  }
} finally {
  await server.close()
}
