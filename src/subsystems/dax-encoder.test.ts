import { fc, it } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import type { SubsystemChannel } from './channel'
import { DAX_ENCODER_IDENTIFIER, decodeEncoderBinding, type EncoderBinding, type EncoderModel, encodeEncoderBinding, encoderSlot, loadEncoders, resetEncoderBinding, writeEncoderBinding } from './dax-encoder'
import { DaxSettingsApi, type DaxSettingsError, DaxSettingsErrorCode } from './dax-settings'
import { createFakeDaxSettings } from './dax-settings-fake'
import { encoderSettings } from './fakes'

const turn = (behaviorId: number, param1: number): EncoderBinding => ({ behaviorId, param1, param2: 0, tapMs: 20 })

/** Two sensors over four layer ids, where layer 2 binds the sensors to something else. */
const seed: EncoderModel[] = [0, 1].map((index) => ({
  sensor: { index, name: index === 0 ? 'encoder_left' : 'encoder_right' },
  layers: [0, 1, 2, 3].map((layer) =>
    layer === 2 ? { layer } : { layer, cwBinding: turn(5, index * 100 + layer), ccwBinding: turn(5, index * 100 + layer + 50) },
  ),
}))

function connect() {
  const fake = createFakeDaxSettings([encoderSettings({ sensors: ['encoder_left', 'encoder_right'], layerCount: 4, seed, playable: (id) => id === 5 })])
  const channel: SubsystemChannel = {
    call: async (payload) => fake.handle(payload, () => undefined),
    onNotification: () => () => undefined,
  }
  return new DaxSettingsApi(channel)
}

describe('an encoder binding record', () => {
  it.prop([fc.record({ behaviorId: fc.nat(0xffff), param1: fc.nat(0xffffffff), param2: fc.nat(0xffffffff), tapMs: fc.nat(0xffff) })])('reads back every binding a record can hold', (binding) => {
    expect(decodeEncoderBinding(encodeEncoderBinding(binding))).toEqual(binding)
  })
})

describe('the encoder bindings', () => {
  it('number a slot by sensor, layer id and direction', () => {
    expect(encoderSlot({ sensorIndex: 0, layer: 0, direction: 'cw' }, 2)).toBe(0)
    expect(encoderSlot({ sensorIndex: 0, layer: 3, direction: 'ccw' }, 2)).toBe(13)
    expect(encoderSlot({ sensorIndex: 1, layer: 1, direction: 'cw' }, 2)).toBe(6)
  })

  it('are read for every layer id the firmware has, whatever the keymap lists', async () => {
    // A keymap with a layer removed in ZMK Studio lists three; the slots still count four.
    const encoders = await loadEncoders(connect())
    expect(encoders.map((encoder) => encoder.sensor)).toEqual([
      { index: 0, name: 'encoder_left' },
      { index: 1, name: 'encoder_right' },
    ])
    expect(encoders[1].layers[3]).toEqual({ layer: 3, cwBinding: turn(5, 103), ccwBinding: turn(5, 153) })
    expect(encoders[0].layers[2]).toEqual({ layer: 2, cwBinding: undefined, ccwBinding: undefined })
  })

  it('take a write in their own slot only, and a reset brings the keymap binding back until Discard', async () => {
    const api = connect()
    const target = { sensorIndex: 1, layer: 1, direction: 'ccw' } as const
    await writeEncoderBinding(api, target, 2, turn(5, 999))
    const written = await loadEncoders(api)
    expect(written[1].layers[1]).toEqual({ layer: 1, cwBinding: turn(5, 101), ccwBinding: turn(5, 999) })
    expect(written[1].states?.[1].ccw).toEqual({ written: true, unsaved: true })
    expect(written[0].layers[1].ccwBinding).toEqual(turn(5, 51))

    await api.save(DAX_ENCODER_IDENTIFIER)
    await resetEncoderBinding(api, target, 2)
    expect((await loadEncoders(api))[1].layers[1].ccwBinding).toEqual(turn(5, 151))
    await api.discard(DAX_ENCODER_IDENTIFIER)
    expect((await loadEncoders(api))[1].layers[1].ccwBinding).toEqual(turn(5, 999))
  })

  it('refuse a layer that binds the sensor to something else, and a behavior a step cannot press', async () => {
    const api = connect()
    const code = (request: Promise<unknown>) => request.then(() => 'accepted', (error: unknown) => (error as DaxSettingsError).code)
    expect(await code(writeEncoderBinding(api, { sensorIndex: 0, layer: 2, direction: 'cw' }, 2, turn(5, 1)))).toBe(DaxSettingsErrorCode.INVALID)
    expect(await code(writeEncoderBinding(api, { sensorIndex: 0, layer: 1, direction: 'cw' }, 2, turn(6, 1)))).toBe(DaxSettingsErrorCode.INVALID)
    expect(await code(writeEncoderBinding(api, { sensorIndex: 0, layer: 1, direction: 'cw' }, 2, { ...turn(5, 1), tapMs: 1001 }))).toBe(DaxSettingsErrorCode.INVALID)
  })
})
