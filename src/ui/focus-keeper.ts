import { type RefObject, useEffect, useLayoutEffect, useRef } from 'react'

const CONTROLS = 'button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])'

/** Where a control was taken out of the page: in `parent`, between `previous` and `next`. */
interface Spot {
  parent: Node
  previous: Node | null
  next: Node | null
}

const takes = (element: Element): element is HTMLElement =>
  element instanceof HTMLElement &&
  element.isConnected &&
  !element.matches(':disabled') &&
  element.closest('[inert]') === null &&
  (element.checkVisibility?.() ?? true)

/**
 * The controls that can stand in for one that went away, nearest first: in the smallest group
 * around it, the ones after it, then the ones before it, and so on outwards to its panel.
 */
function standIns(lost: HTMLElement, spot: Spot | null): Element[] {
  const { DOCUMENT_POSITION_FOLLOWING: FOLLOWING, DOCUMENT_POSITION_CONTAINED_BY: CONTAINED_BY } = Node
  const after = (from: Node, candidate: Element) => (from.compareDocumentPosition(candidate) & FOLLOWING) !== 0 && !from.contains(candidate)
  let follows: (candidate: Element) => boolean
  let group: Element | null
  if (lost.isConnected) {
    follows = (candidate) => after(lost, candidate)
    group = lost.parentElement
  } else {
    if (!spot?.parent.isConnected || !(spot.parent instanceof Element)) return []
    const { next, previous } = spot
    if (next?.isConnected) follows = (candidate) => candidate === next || (next.compareDocumentPosition(candidate) & (FOLLOWING | CONTAINED_BY)) !== 0
    else if (previous?.isConnected) follows = (candidate) => after(previous, candidate)
    else follows = () => true
    group = spot.parent
  }
  const panel = group?.closest('.panel')
  const found: Element[] = []
  for (; group && panel?.contains(group); group = group.parentElement) {
    const controls = [...group.querySelectorAll(CONTROLS)].filter((control) => control !== lost && !found.includes(control))
    found.push(...controls.filter(follows), ...controls.filter((control) => !follows(control)).reverse())
  }
  return found
}

/**
 * Keeps the focus somewhere when the control that has it goes away or is switched off, as a button
 * that removes or disables itself does, rather than leaving it on the page body, from where the next
 * Tab starts at the top again. A control switched off only while the keyboard is busy gets the focus
 * back once it is free. Any other goes to the nearest control left around it, and when its panel has
 * none, to what the main area or the rail now has selected, or to the button that shows a hidden
 * rail. A screen that moves the focus itself in the same frame, such as to the row of what it just
 * deleted, still decides.
 */
export function useFocusKeeper(area: RefObject<HTMLElement | null>, busy: boolean) {
  const busyNow = useRef(busy)
  const wake = useRef<() => void>(null)
  // Before the page's own mutations are seen, so a frame that checks never runs on an old `busy`.
  useLayoutEffect(() => {
    busyNow.current = busy
    if (!busy) wake.current?.()
  }, [busy])

  useEffect(() => {
    const root = area.current
    if (!root) return
    let held: { control: HTMLElement; spot: Spot | null } | null = null
    let frame = 0

    const settle = () => {
      frame = 0
      if (busyNow.current || !held) return
      const { control, spot } = held
      const active = document.activeElement
      const lost = active === null || active === document.body || (active === control && control.matches(':disabled'))
      if (!lost) return
      if (takes(control)) return control.focus()
      // A narrow window hides the rail; the button that shows it takes the rail's place.
      const selected = [root.querySelector('.main .item.on'), root.querySelector('.rail .row.on'), root.querySelector('.rail-toggle')]
      const next = [...standIns(control, spot), ...selected].find((candidate): candidate is HTMLElement => candidate !== null && takes(candidate))
      next?.focus()
    }
    // A frame later, so what the same change still has to render is on the page first.
    const later = () => {
      if (frame === 0) frame = requestAnimationFrame(settle)
    }
    wake.current = later

    const focusIn = (event: FocusEvent) => {
      held = event.target instanceof HTMLElement && root.contains(event.target) ? { control: event.target, spot: null } : null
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
        if (moving || (left.control.isConnected && !left.control.matches(':disabled'))) held = null
        else later()
      })
    }
    const pointerDown = () => (pressing = true)
    // A key press, or the window losing focus, ends it too: the page may never hear of the release.
    const pointerUp = () => (pressing = false)
    // Only a change to the control itself starts a frame: a screen that moves the focus in the frame
    // after its own change asked for that frame first, and so still decides.
    const observer = new MutationObserver((records) => {
      if (!held) return
      for (const record of records) {
        if (record.target === held.control) later()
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
    document.addEventListener('keydown', pointerUp, true)
    window.addEventListener('blur', pointerUp)
    return () => {
      observer.disconnect()
      document.removeEventListener('focusin', focusIn)
      document.removeEventListener('focusout', focusOut)
      document.removeEventListener('pointerdown', pointerDown, true)
      document.removeEventListener('pointerup', pointerUp, true)
      document.removeEventListener('pointercancel', pointerUp, true)
      document.removeEventListener('keydown', pointerUp, true)
      window.removeEventListener('blur', pointerUp)
      cancelAnimationFrame(frame)
      wake.current = null
    }
  }, [area])
}
