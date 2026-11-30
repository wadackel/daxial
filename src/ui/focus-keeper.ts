import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { FOCUSABLE, reachable } from './drawer-focus'

/** Where a control was taken out of the page: in `parent`, between `previous` and `next`. */
interface Spot {
  parent: Node
  previous: Node | null
  next: Node | null
}

/** Inert ones included: one a drawer covers is reached through the drawer (`reachable`). */
const takes = (element: Element | null): element is HTMLElement =>
  element instanceof HTMLElement && element.isConnected && !element.matches(':disabled') && (element.checkVisibility?.() ?? true)

/**
 * The controls that can stand in for one that went away, nearest first: what now sits where it was,
 * as a field mounted anew in its place does, then in the smallest group around it, the ones after
 * it, then the ones before it, and so on outwards to its panel.
 */
function standIns(lost: HTMLElement, spot: Spot | null): Element[] {
  const { DOCUMENT_POSITION_FOLLOWING: FOLLOWING, DOCUMENT_POSITION_CONTAINED_BY: CONTAINED_BY } = Node
  const after = (from: Node, candidate: Element) => (from.compareDocumentPosition(candidate) & FOLLOWING) !== 0 && !from.contains(candidate)
  let follows: (candidate: Element) => boolean
  let group: Element | null
  let replacements: Element[] = []
  if (lost.isConnected) {
    follows = (candidate) => after(lost, candidate)
    group = lost.parentElement
  } else {
    if (!spot?.parent.isConnected || !(spot.parent instanceof Element)) return []
    const { next, previous } = spot
    const fromNext = (candidate: Element) => candidate === next || (next !== null && (next.compareDocumentPosition(candidate) & (FOLLOWING | CONTAINED_BY)) !== 0)
    if (next?.isConnected) follows = fromNext
    else if (previous?.isConnected) follows = (candidate) => after(previous, candidate)
    else follows = () => true
    group = spot.parent
    // A neighbor that went too leaves no edge to tell what took the place.
    if ((!previous || previous.isConnected) && (!next || next.isConnected)) {
      const inPlace = (candidate: Element) => (!previous || after(previous, candidate)) && !fromNext(candidate)
      replacements = [...spot.parent.querySelectorAll(FOCUSABLE)].filter(inPlace)
    }
  }
  const panel = group?.closest('.panel')
  const found = panel ? replacements : []
  for (; group && panel?.contains(group); group = group.parentElement) {
    const controls = [...group.querySelectorAll(FOCUSABLE)].filter((control) => control !== lost && !found.includes(control))
    found.push(...controls.filter(follows), ...controls.filter((control) => !follows(control)).reverse())
  }
  return found
}

/**
 * Keeps the focus somewhere when the control that has it goes away or is switched off, as a button
 * that removes or disables itself does, rather than leaving it on the page body, from where the next
 * Tab starts at the top again. A control switched off only while the keyboard is busy gets the focus
 * back once it is free. After a key, any other goes to the nearest control left around it, and when
 * its panel has none, to what the main area or the rail now has selected, or to the button that
 * shows a hidden rail; after a press with the pointer the focus stays where the press left it. A
 * screen that moves the focus itself in the same frame, such as to the row of what it just deleted,
 * still decides.
 *
 * The control stays held while a dialog has the focus. The function returned gives the focus back
 * when the dialog closes: to the control, or, if it went away meanwhile, to its stand-in.
 */
export function useFocusKeeper(area: RefObject<HTMLElement | null>, busy: boolean): (control: HTMLElement | null) => void {
  const busyNow = useRef(busy)
  const wake = useRef<() => void>(null)
  const give = useRef<(control: HTMLElement | null) => void>(null)
  // Before the page's own mutations are seen, so a frame that checks never runs on an old `busy`.
  useLayoutEffect(() => {
    busyNow.current = busy
    if (!busy) wake.current?.()
  }, [busy])

  useEffect(() => {
    const root = area.current
    if (!root) return
    /**
     * `off`: the control was seen switched off, as everything is while the keyboard is busy.
     * `away`: a dialog has the focus, and gives it back. `asked`: it did, so a stand-in is wanted.
     */
    let held: { control: HTMLElement; spot: Spot | null; off: boolean; away: boolean; asked: boolean } | null = null
    let frame = 0
    // Whether the last thing the user did was a key: a press with the pointer moves the focus by itself.
    let keyed = false

    const standIn = (control: HTMLElement, spot: Spot | null) => {
      // When the whole screen went, as on going to another one, nothing on the new one was near it.
      const screen = (control.isConnected ? control : spot?.parent instanceof Element ? spot.parent : null)?.closest('.body')
      if (!screen?.isConnected) return null
      // A narrow window hides the rail; the button that shows it takes the rail's place.
      const selected = [screen.querySelector('.main .item.on'), screen.querySelector('.rail .row.on'), screen.querySelector('.rail-toggle')]
      return reachable([...standIns(control, spot), ...selected].find(takes) ?? null)
    }
    const settle = () => {
      frame = 0
      // Until the dialog gives the focus back: the key that closed it may still be down.
      if (busyNow.current || !held || held.away) return
      const { control, spot, off, asked } = held
      const active = document.activeElement
      const lost = active === null || active === document.body || (active === control && control.matches(':disabled'))
      if (!lost) return
      // One hidden or covered without being switched off, as by a drawer opening, is not taken back.
      if (control.isConnected && !control.matches(':disabled')) {
        if (off && takes(control)) reachable(control)?.focus()
        return
      }
      // A closing dialog asked, whether by a key or a press: the stand-in is no guess at what the user meant.
      if (keyed || asked) standIn(control, spot)?.focus()
    }
    give.current = (control) => {
      if (held) held.away = false
      const usable: boolean = takes(control)
      if (!control || held?.control !== control || usable) {
        reachable(control)?.focus({ preventScroll: true })
        return
      }
      held.asked = true
      held.off ||= control.matches(':disabled')
      // Settled now, or once the keyboard is free, or when the observer hears of a control the
      // command that closed the dialog took away in the same render.
      cancelAnimationFrame(frame)
      settle()
    }
    // A frame later, so what the same change still has to render is on the page first.
    const later = () => {
      if (frame === 0) frame = requestAnimationFrame(settle)
    }
    wake.current = later

    const focusIn = (event: FocusEvent) => {
      // Outside the area is a dialog over it, which gives the focus back to the control held here.
      if (!(event.target instanceof Node) || !root.contains(event.target)) {
        if (held) held.away = true
        return
      }
      held = event.target instanceof HTMLElement ? { control: event.target, spot: null, off: false, away: false, asked: false } : null
    }
    // Only while the pointer is down: a press that leaves the focus where it was, such as on a
    // scrollbar, must not stop the control getting it back later.
    let pressing = false
    const focusOut = (event: FocusEvent) => {
      const left = held
      if (event.relatedTarget !== null || !left || event.target !== left.control) return
      // A control being removed is blurred while it is still on the page; only after that does it
      // show whether it was taken away or let go of. Focused again meanwhile, as the save shortcut
      // does with a field, it is held anew and this blur says nothing.
      // A blur during a press is the user moving on, even when the control goes away with it.
      const moving = pressing
      queueMicrotask(() => {
        if (held !== left) return
        if (moving || (left.control.isConnected && !left.control.matches(':disabled'))) return void (held = null)
        left.off ||= left.control.matches(':disabled')
        later()
      })
    }
    const pointerDown = () => {
      pressing = true
      keyed = false
    }
    // The window losing focus ends a press too: the page may never hear of the release.
    const pointerUp = () => (pressing = false)
    const keyDown = () => {
      pressing = false
      keyed = true
    }
    // Only a change to the control itself starts a frame: a screen that moves the focus in the frame
    // after its own change asked for that frame first, and so still decides.
    const observer = new MutationObserver((records) => {
      if (!held) return
      for (const record of records) {
        if (record.target === held.control) {
          held.off ||= held.control.matches(':disabled')
          later()
        }
        for (const node of record.removedNodes) {
          if (!node.contains(held.control)) continue
          held.spot = { parent: record.target, previous: record.previousSibling, next: record.nextSibling }
          later()
        }
      }
    })
    observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled'] })
    document.addEventListener('focusin', focusIn)
    document.addEventListener('focusout', focusOut)
    document.addEventListener('pointerdown', pointerDown, true)
    document.addEventListener('pointerup', pointerUp, true)
    document.addEventListener('pointercancel', pointerUp, true)
    document.addEventListener('keydown', keyDown, true)
    window.addEventListener('blur', pointerUp)
    return () => {
      observer.disconnect()
      document.removeEventListener('focusin', focusIn)
      document.removeEventListener('focusout', focusOut)
      document.removeEventListener('pointerdown', pointerDown, true)
      document.removeEventListener('pointerup', pointerUp, true)
      document.removeEventListener('pointercancel', pointerUp, true)
      document.removeEventListener('keydown', keyDown, true)
      window.removeEventListener('blur', pointerUp)
      cancelAnimationFrame(frame)
      wake.current = null
      give.current = null
    }
  }, [area])
  return useCallback((control: HTMLElement | null) => give.current?.(control), [])
}
