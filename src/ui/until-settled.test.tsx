// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useUntilSettled } from './until-settled'

describe('useUntilSettled', () => {
  it('holds a value until the revision changes, and drops one set by a callback from an older revision', () => {
    const { result, rerender } = renderHook(({ revision }) => useUntilSettled<string>(revision), { initialProps: { revision: 1 } })
    expect(result.current[0]).toBeNull()
    act(() => result.current[1]('draft'))
    expect(result.current[0]).toBe('draft')

    const before = result.current[1]
    rerender({ revision: 2 })
    expect(result.current[0]).toBeNull()
    act(() => before('late'))
    expect(result.current[0]).toBeNull()
    act(() => result.current[1]('next'))
    expect(result.current[0]).toBe('next')
    act(() => result.current[1](null))
    expect(result.current[0]).toBeNull()
  })
})
