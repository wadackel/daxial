// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect, useRef, useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { useFocusKeeper } from './focus-keeper'

afterEach(cleanup)

const frames = (count: number) =>
  new Promise<void>((resolve) => {
    const next = (left: number) => (left === 0 ? resolve() : requestAnimationFrame(() => next(left - 1)))
    next(count)
  })

/**
 * A screen with the mistake behind #119: a Name field keyed by the name it edits, so a rename mounts
 * a new field, next to a control that follows it. ⌘K opens a dialog, which gives the focus back as
 * the workspace does: once the key that closed it is up. B makes the keyboard busy, U frees it.
 */
function Screen() {
  const area = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState(false)
  const giveBack = useFocusKeeper(area, busy)
  const [name, setName] = useState('first')
  const [dialog, setDialog] = useState(false)
  const from = useRef<HTMLElement | null>(null)
  const opened = useRef(false)
  const down = useRef(false)
  useEffect(() => {
    const keyDown = (event: KeyboardEvent) => {
      down.current = true
      if (event.key === 'u') setBusy(false)
    }
    const keyUp = () => (down.current = false)
    window.addEventListener('keydown', keyDown)
    window.addEventListener('keyup', keyUp)
    return () => {
      window.removeEventListener('keydown', keyDown)
      window.removeEventListener('keyup', keyUp)
    }
  }, [])
  useEffect(() => {
    if (dialog) opened.current = true
    if (dialog || !opened.current) return
    const restore = () => giveBack(from.current)
    if (!down.current) return restore()
    window.addEventListener('keyup', restore, { once: true })
    return () => window.removeEventListener('keyup', restore)
  }, [dialog, giveBack])
  return (
    <div
      onKeyDown={(event) => {
        if (event.key !== 'k' || !event.metaKey) return
        event.preventDefault()
        from.current = document.activeElement as HTMLElement
        setDialog(true)
      }}
    >
      <div ref={area}>
        <div className="body">
          <div className="panel">
            <div>
              <input
                key={name}
                aria-label="Name"
                defaultValue={name}
                disabled={busy}
                onKeyDown={(event) => event.key === 'Enter' && setName(event.currentTarget.value)}
                onBlur={(event) => setName(event.currentTarget.value)}
              />
              <button type="button" disabled={busy}>
                Enabled
              </button>
            </div>
          </div>
        </div>
      </div>
      {dialog && (
        <div role="dialog" aria-modal="true">
          <input
            aria-label="Search"
            autoFocus
            onKeyDown={(event) => {
              if (event.key === 'Escape') setDialog(false)
              if (event.key === 'b') setBusy(true)
              if (event.key !== 'Enter') return
              // A command that writes: the keyboard is busy for a moment, and the dialog closes.
              setBusy(true)
              setDialog(false)
              setTimeout(() => setBusy(false))
            }}
          />
          <button
            type="button"
            onClick={() => {
              setName('picked')
              setDialog(false)
            }}
          >
            Pick
          </button>
        </div>
      )}
    </div>
  )
}

const name = () => screen.getByRole('textbox', { name: 'Name' })

describe('useFocusKeeper', () => {
  it('gives the focus to the field mounted anew in place of the one that had it, not to its neighbor', async () => {
    const user = userEvent.setup()
    render(<Screen />)
    await user.click(name())
    await user.keyboard('x{Enter}')
    await waitFor(() => expect(document.activeElement).toBe(name()))
    expect(name()).toHaveProperty('value', 'firstx')
  })

  it('gives the focus back after a dialog to what took the place of a control that went meanwhile', async () => {
    const user = userEvent.setup()
    render(<Screen />)
    await user.click(name())
    await user.keyboard('x{Meta>}k{/Meta}')
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Search' }))
    expect(name()).toHaveProperty('value', 'firstx')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(name()))
  })

  it('gives the focus to the stand-in when a press closes the dialog and takes the control away at once', async () => {
    const user = userEvent.setup()
    render(<Screen />)
    await user.click(name())
    await user.keyboard('{Meta>}k{/Meta}')
    await user.click(screen.getByRole('button', { name: 'Pick' }))
    await waitFor(() => expect(document.activeElement).toBe(name()))
    expect(name()).toHaveProperty('value', 'picked')
  })

  it('waits for a busy keyboard before giving the focus back to what took the place', async () => {
    const user = userEvent.setup()
    render(<Screen />)
    await user.click(name())
    await user.keyboard('x{Meta>}k{/Meta}b{Escape}')
    await frames(2)
    expect(name()).toHaveProperty('disabled', true)
    expect(document.activeElement).toBe(document.body)
    await user.keyboard('u')
    await waitFor(() => expect(document.activeElement).toBe(name()))
  })

  it('gives nothing the focus while the key that closed the dialog is still down', async () => {
    const user = userEvent.setup()
    render(<Screen />)
    const enabled = screen.getByRole('button', { name: 'Enabled' })
    enabled.focus()
    await user.keyboard('{Meta>}k{/Meta}{Enter>}')
    await frames(3)
    expect(enabled).toHaveProperty('disabled', false)
    expect(document.activeElement).toBe(document.body)
    await user.keyboard('{/Enter}')
    expect(document.activeElement).toBe(enabled)
  })

  it('gives the focus back after a dialog to the control itself when it stayed', async () => {
    const user = userEvent.setup()
    render(<Screen />)
    const enabled = screen.getByRole('button', { name: 'Enabled' })
    enabled.focus()
    await user.keyboard('{Meta>}k{/Meta}{Escape}')
    expect(document.activeElement).toBe(enabled)
  })
})
