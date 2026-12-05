import { fc, it } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import type { SubsystemChannel } from './channel'
import {
  DaxSettingKind,
  DaxSettingsApi,
  DaxSettingsError,
  DaxSettingsErrorCode,
  decodeBool,
  decodeInt32,
  encodeBool,
  encodeInt32,
} from './dax-settings'
import { createFakeDaxSettings, type FakeSettingsOwner } from './dax-settings-fake'

const OWNER = 'dax_test'

const owner: FakeSettingsOwner = {
  owner: OWNER,
  settings: [
    { key: 'level', slots: 1, kind: DaxSettingKind.INT32, min: -5, max: 5, defaultValue: () => encodeInt32(-2) },
    { key: 'flags', slots: 20, kind: DaxSettingKind.BOOL, defaultValue: (slot) => encodeBool(slot % 2 === 0) },
    { key: 'label', slots: 1, kind: DaxSettingKind.BYTES, size: 4, readOnly: true, defaultValue: () => new TextEncoder().encode('abc') },
    { key: 'blob', slots: 1, kind: DaxSettingKind.BYTES, size: 4, defaultValue: () => null, accepts: (_, value) => value[0] !== 0 },
  ],
}

function connect() {
  const fake = createFakeDaxSettings([owner])
  let calls = 0
  const channel: SubsystemChannel = {
    call: async (payload) => {
      calls++
      return fake.handle(payload, () => undefined)
    },
    onNotification: () => () => undefined,
  }
  return { api: new DaxSettingsApi(channel), fake, calls: () => calls }
}

const codeOf = (request: Promise<unknown>) =>
  request.then(
    () => null,
    (error: unknown) => (error instanceof DaxSettingsError ? error.code : error),
  )

describe('dax settings values', () => {
  it('encodes INT32 little-endian and BOOL as one byte', () => {
    expect([...encodeInt32(-2)]).toEqual([0xfe, 0xff, 0xff, 0xff])
    expect([...encodeBool(true)]).toEqual([1])
    expect(decodeBool(Uint8Array.of(0))).toBe(false)
    expect(decodeInt32(Uint8Array.of(1))).toBeNull()
    expect(decodeBool(new Uint8Array())).toBeNull()
  })
})

describe('dax settings values, any of them', () => {
  it.prop([fc.integer({ min: -0x80000000, max: 0x7fffffff })])('reads back every INT32 written', (value) => {
    expect(decodeInt32(encodeInt32(value))).toBe(value)
  })

  it.prop([fc.boolean()])('reads back both BOOL values', (value) => {
    expect(decodeBool(encodeBool(value))).toBe(value)
  })
})

describe('DaxSettingsApi against the fake', () => {
  it('reads every page of an owner, defaults first', async () => {
    const { api, calls } = connect()
    const listed = await api.list(OWNER)
    // 23 slots take two pages of sixteen.
    expect(listed).toHaveLength(23)
    expect(calls()).toBe(2)
    expect(listed[0]).toMatchObject({ key: 'level', slot: 0, min: -5, max: 5, written: false, unsaved: false })
    expect(decodeInt32(listed[0].value)).toBe(-2)
    expect(listed.filter((setting) => setting.key === 'flags').map(({ slot }) => slot)).toEqual([...Array(20).keys()])
    expect(listed.find((setting) => setting.key === 'blob')).toMatchObject({ value: new Uint8Array(), defaultValue: null })
  })

  it('keeps a write in RAM until saved, and a reset until the next save', async () => {
    const { api } = connect()
    await api.write(OWNER, 'level', 0, encodeInt32(3))
    expect((await api.list(OWNER))[0]).toMatchObject({ written: true, unsaved: true })
    expect(await api.save(OWNER)).toBe(1)
    await api.reset(OWNER, 'level', 0)
    const reset = (await api.list(OWNER))[0]
    expect(reset).toMatchObject({ written: false, unsaved: true })
    expect(decodeInt32(reset.value)).toBe(-2)
    expect(await api.discard(OWNER)).toBe(1)
    expect(decodeInt32((await api.list(OWNER))[0].value)).toBe(3)
  })

  it('answers each refusal with its code', async () => {
    const { api } = connect()
    const { INVALID, NOT_FOUND, READ_ONLY } = DaxSettingsErrorCode
    expect(await codeOf(api.write(OWNER, 'level', 0, encodeInt32(6)))).toBe(INVALID)
    expect(await codeOf(api.write(OWNER, 'flags', 0, Uint8Array.of(2)))).toBe(INVALID)
    expect(await codeOf(api.write(OWNER, 'blob', 0, Uint8Array.of(0)))).toBe(INVALID)
    expect(await codeOf(api.write(OWNER, 'blob', 0, new Uint8Array(5).fill(1)))).toBe(INVALID)
    expect(await codeOf(api.write(OWNER, 'label', 0, Uint8Array.of(1)))).toBe(READ_ONLY)
    expect(await codeOf(api.write(OWNER, 'flags', 20, encodeBool(true)))).toBe(NOT_FOUND)
    expect(await codeOf(api.list('dax_none'))).toBe(NOT_FOUND)
  })

  it('says whether a write or reset went through, a refused one not counted', async () => {
    const { api } = connect()
    await api.list(OWNER)
    expect(await codeOf(api.write(OWNER, 'level', 0, encodeInt32(6)))).toBe(DaxSettingsErrorCode.INVALID)
    expect(api.changed).toBe(false)
    await api.write(OWNER, 'level', 0, encodeInt32(3))
    expect(api.changed).toBe(true)
    const { api: resetting } = connect()
    await resetting.reset(OWNER, 'level', 0)
    expect(resetting.changed).toBe(true)
  })

  it('shows the default in place of a stored value its kind does not accept', async () => {
    const { api, fake } = connect()
    fake.storeRaw(OWNER, 'level', 0, Uint8Array.of(1, 2))
    const level = (await api.list(OWNER))[0]
    expect(level).toMatchObject({ written: true, unreadable: true })
    expect(decodeInt32(level.value)).toBe(-2)
  })
})
