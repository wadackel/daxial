export const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])'

/** Where the focus goes in a panel that opens: what is selected in it, or else the first control (the inspector's close button). */
export const focusIn = (panel: HTMLElement) =>
  panel.querySelector<HTMLElement>('[aria-current="true"]:not(:disabled)') ?? panel.querySelector<HTMLElement>(FOCUSABLE)

/**
 * Where the focus can go to reach `element`: the element itself, or the drawer that covers it (the
 * screen's root says which in `data-drawer`). A dialog that sends the focus back to a key the
 * inspector now covers uses this.
 */
export function reachable(element: HTMLElement | null): HTMLElement | null {
  const body = element?.closest<HTMLElement>('[data-drawer]')
  if (!element || !body || !element.closest('[inert]')) return element
  const panel = body.querySelector<HTMLElement>(body.dataset.drawer === 'rail' ? ':scope > .rail' : ':scope > .insp')
  return panel && focusIn(panel)
}

/** A text box keeps Escape for itself: it puts the real value back. */
export const takesText = (target: EventTarget | null) =>
  target instanceof HTMLTextAreaElement ||
  target instanceof HTMLSelectElement ||
  (target instanceof HTMLInputElement && !['checkbox', 'radio', 'range', 'button'].includes(target.type))

export const REVEAL = 'daxial-reveal'

/**
 * Gives the focus to an element the user must see, such as a field that refused its value, even where
 * a closed drawer hides it or an open one covers it. The screen's drawers (`useDrawer`) answer the
 * request: they open or close so the element shows, then focus it. Outside a screen it is focused here.
 */
export function reveal(element: HTMLElement) {
  if (element.dispatchEvent(new Event(REVEAL, { bubbles: true, cancelable: true }))) element.focus()
}
