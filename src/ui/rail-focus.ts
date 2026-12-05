import { useCallback, useEffect, useState } from 'react'
import { reachable } from './drawer-focus'

/** The row to select once the row at `index` is deleted: the next one, or the previous when it was the last. */
export const rowAfterDelete = <T>(rows: readonly T[], index: number): T | undefined => (index < 0 ? undefined : (rows[index + 1] ?? rows[index - 1]))

/**
 * Returns a function that moves the focus to the row the rail has selected once the screen has drawn
 * the selection set with it: after a Delete, the row that took the deleted one's place; after making
 * something, its row. An effect rather than a frame, so a row the same write brought is drawn by then
 * and a screen already left focuses nothing. A rail a narrow window hides gives way to its button,
 * and that button, while the inspector lies over it, to the inspector.
 */
export function useFocusRailRow(): () => void {
  const [asked, setAsked] = useState(0)
  useEffect(() => {
    if (asked === 0) return
    const row = document.querySelector<HTMLElement>('.rail .row.on') ?? document.querySelector<HTMLElement>('.rail .row')
    const shown = row?.checkVisibility?.() ?? true
    reachable(shown ? row : document.querySelector<HTMLElement>('.rail-toggle'))?.focus()
  }, [asked])
  return useCallback(() => setAsked((count) => count + 1), [])
}
