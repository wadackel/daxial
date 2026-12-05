// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NameField, NameForm } from './kit'
import { tooLongFor } from './text'

afterEach(cleanup)

describe('a name field', () => {
  it('hands its check and its commit the name as the keyboard will hold it', async () => {
    const user = userEvent.setup()
    const check = vi.fn((name: string) => (name === 'Taken' ? 'Taken.' : null))
    const onCommit = vi.fn()
    render(<NameField label="Name" value="Old" disabled={false} check={check} onCommit={onCommit} />)
    const field = screen.getByRole('textbox', { name: 'Name' })
    await user.clear(field)
    await user.type(field, ' Take​n ')
    expect(check).toHaveBeenLastCalledWith('Taken')
    expect(field.getAttribute('aria-invalid')).toBe('true')
    await user.clear(field)
    await user.type(field, 'Café​ {Enter}')
    expect(onCommit).toHaveBeenCalledExactlyOnceWith('Café')
  })

  it('writes nothing for a name that is the one it shows once cleaned', async () => {
    const user = userEvent.setup()
    const onCommit = vi.fn()
    const onCancel = vi.fn()
    render(<NameField label="Name" value="Base" disabled={false} onCancel={onCancel} onCommit={onCommit} />)
    await user.type(screen.getByRole('textbox', { name: 'Name' }), ' {Enter}')
    expect(onCommit).not.toHaveBeenCalled()
    expect(onCancel).toHaveBeenCalledOnce()
  })

  it('counts a name too long by its cleaned bytes', async () => {
    const user = userEvent.setup()
    render(<NameField label="Name" value="" disabled={false} check={tooLongFor(8)} onCommit={() => undefined} />)
    const field = screen.getByRole('textbox', { name: 'Name' })
    await user.type(field, `${'​'.repeat(20)}abc`)
    expect(field.getAttribute('aria-invalid')).toBe('false')
  })
})

describe('a name typed to make something', () => {
  it('hands its check and its submit the name as the keyboard will hold it', async () => {
    const user = userEvent.setup()
    const check = vi.fn((_name: string) => null)
    const onSubmit = vi.fn(async (_name: string) => true)
    render(<NameForm label="New macro" submit="Create" hint="" check={check} busy={false} onCancel={() => undefined} onSubmit={onSubmit} />)
    await user.type(screen.getByRole('textbox', { name: 'New macro' }), '​greeting {Enter}')
    expect(check).toHaveBeenLastCalledWith('greeting')
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith('greeting')
  })
})
