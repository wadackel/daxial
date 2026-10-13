import { create, type MessageInitShape, toBinary } from '@bufbuild/protobuf'
import { describe, expect, it } from 'vitest'
import type { SubsystemChannel } from './channel'
import * as settings from '../gen/cormoran/zmk/custom_settings/custom_settings_pb.js'
import { CustomSettingsApi } from './custom-settings'
import { createFakeCustomSettings } from './custom-settings-fake'

const OWNER = 3

function connect() {
  const fake = createFakeCustomSettings([{ owner: 'sensor', key: 'cpi', defaultValue: 1400, min: 608, max: 4826 }], () => OWNER)
  const channel: SubsystemChannel = {
    call: async (payload) => fake.handle(payload, () => undefined),
    onNotification: () => () => undefined,
  }
  return new CustomSettingsApi(channel)
}

describe('CustomSettingsApi against the fake', () => {
  it('reads a number with its range, and with its default once the value is away from it', async () => {
    const api = connect()
    expect(await api.getNumber(OWNER, 'cpi')).toEqual({
      key: 'cpi',
      value: 1400,
      defaultValue: null,
      min: 608,
      max: 4826,
      unsaved: false,
    })
    await api.writeNumber(OWNER, 'cpi', 800)
    expect(await api.getNumber(OWNER, 'cpi')).toMatchObject({ value: 800, defaultValue: 1400 })
  })

  it('writes to RAM, reports it unsaved, and reverts on discard', async () => {
    const api = connect()
    await api.writeNumber(OWNER, 'cpi', 800)
    expect(await api.getNumber(OWNER, 'cpi')).toMatchObject({ value: 800, unsaved: true })
    await api.discard(OWNER)
    expect(await api.getNumber(OWNER, 'cpi')).toMatchObject({ value: 1400, unsaved: false })
  })

  it('keeps a saved value across a discard and drops it on reset', async () => {
    const api = connect()
    await api.writeNumber(OWNER, 'cpi', 800)
    await api.save(OWNER)
    await api.writeNumber(OWNER, 'cpi', 2000)
    await api.discard(OWNER)
    expect(await api.getNumber(OWNER, 'cpi')).toMatchObject({ value: 800, unsaved: false })
    await api.reset(OWNER, 'cpi')
    expect(await api.getNumber(OWNER, 'cpi')).toMatchObject({ value: 1400 })
  })

  it('reports an out-of-range value and an unknown setting', async () => {
    const api = connect()
    await expect(api.writeNumber(OWNER, 'cpi', 100)).rejects.toThrow('Invalid setting value')
    await expect(api.getNumber(OWNER, 'nope')).rejects.toThrow('Setting not found')
    await expect(api.getNumber(OWNER + 1, 'cpi')).rejects.toThrow('Setting not found')
  })

  it('reads a setting the owner does not have as none', async () => {
    expect(await connect().read(OWNER, 'nope')).toBeNull()
  })
})

/** A keyboard that gives the same answer to every request. */
function answering(responseType: MessageInitShape<typeof settings.ResponseSchema>['responseType']) {
  const payload = toBinary(settings.ResponseSchema, create(settings.ResponseSchema, { responseType }))
  return new CustomSettingsApi({ call: async () => payload, onNotification: () => () => undefined })
}

describe('CustomSettingsApi reading', () => {
  it('does not take a refusal for a missing setting', async () => {
    const api = answering({ case: 'error', value: { message: 'Failed to process request' } })
    await expect(api.read(OWNER, 'cpi')).rejects.toMatchObject({
      name: 'SubsystemError',
      reason: 'Failed to process request',
      message: 'Settings request failed: Failed to process request',
    })
  })

  it('does not take a setting whose value it cannot read for a missing setting', async () => {
    const api = answering({ case: 'getSetting', value: { setting: { key: 'cpi' } } })
    await expect(api.read(OWNER, 'cpi')).rejects.toThrow('cpi has a value of a kind this app does not know')
  })

  it.each([
    ['an answer to something else', { case: 'status', value: { affectedCount: 1 } }, 'unexpected response status'],
    ['an answer with no setting in it', { case: 'getSetting', value: {} }, 'the keyboard sent no setting'],
  ] as const)('does not take %s for a missing setting', async (_, responseType, reason) => {
    const api = answering(responseType)
    await expect(api.read(OWNER, 'cpi')).rejects.toThrow(reason)
    await expect(api.getNumber(OWNER, 'cpi')).rejects.toThrow(reason)
  })
})
