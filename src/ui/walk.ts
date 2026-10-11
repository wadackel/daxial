import type { KeyboardEvent } from 'react'

/** Up and Down walk a list of `.item` buttons in the main area, and the selection follows the focus. */
export const walkItems = (event: KeyboardEvent<HTMLElement>) => {
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
  if (!(event.target instanceof HTMLButtonElement) || !event.target.classList.contains('item')) return
  const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button.item:not(:disabled)')]
  const next = items[items.indexOf(event.target) + (event.key === 'ArrowDown' ? 1 : -1)]
  event.preventDefault()
  if (!next) return
  next.focus()
  if (next.getAttribute('aria-pressed') !== 'true' && next.getAttribute('aria-current') !== 'true') next.click()
}
