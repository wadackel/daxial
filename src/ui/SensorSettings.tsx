import type { KeyboardStore } from '../app/keyboard-store'
import type { DeviceSession } from '../device/session'
import { CUSTOM_SETTINGS_IDENTIFIER, CustomSettingsApi } from '../subsystems/custom-settings'
import { DAX_TRACKBALL_CPI_KEY, DAX_TRACKBALL_IDENTIFIER } from '../subsystems/dax-trackball'
import { NumberField, ResetButton } from './kit'
import { useDeviceData } from './use-device-data'

interface Props {
  store: KeyboardStore
  busy: boolean
  revision: number
}

const connect = (session: DeviceSession) => {
  const channel = session.subsystem(CUSTOM_SETTINGS_IDENTIFIER)
  const owner = session.subsystemIndex(DAX_TRACKBALL_IDENTIFIER)
  if (!channel || owner === null) throw new Error('This keyboard has no runtime sensor settings.')
  return { api: new CustomSettingsApi(channel), owner }
}

const loadCpi = (session: DeviceSession) => {
  const { api, owner } = connect(session)
  return api.getNumber(owner, DAX_TRACKBALL_CPI_KEY)
}

/** The trackball sensor's own resolution, as opposed to the scaling applied to its reports. */
export function SensorSettings({ store, busy, revision }: Props) {
  const { data: cpi, refresh } = useDeviceData(store, revision, loadCpi)
  if (!cpi) return null

  const change = (value: number) =>
    store.use(async (session) => {
      const { api, owner } = connect(session)
      try {
        await api.writeNumber(owner, DAX_TRACKBALL_CPI_KEY, value)
        store.markPending(DAX_TRACKBALL_IDENTIFIER, {
          save: (current) => connect(current).api.save(owner),
          discard: (current) => connect(current).api.discard(owner),
        })
      } finally {
        await refresh(session)
      }
    })
  const reset = () =>
    store.use(async (session) => {
      const { api, owner } = connect(session)
      try {
        await api.reset(owner, DAX_TRACKBALL_CPI_KEY)
        store.clearPending(DAX_TRACKBALL_IDENTIFIER)
        store.bumpRevision()
      } finally {
        await refresh(session)
      }
    })

  const range = cpi.min !== null && cpi.max !== null ? `Between ${cpi.min} and ${cpi.max}` : undefined
  return (
    <section aria-label="Sensor" className="card max-w-[520px] min-w-0 flex-[0.8_1_260px]">
      <div className="hstack">
        <h2>Sensor</h2>
        <span className="ml-auto">
          <ResetButton disabled={busy} onConfirm={() => void reset()} />
        </span>
      </div>
      <NumberField
        label="Resolution"
        unit="CPI"
        value={cpi.value}
        min={cpi.min ?? undefined}
        max={cpi.max ?? undefined}
        defaultValue={cpi.defaultValue}
        hint={range}
        disabled={busy}
        onCommit={(value) => void change(value)}
      />
      <p className="help">
        How finely the sensor reports movement. A higher value moves the pointer further for the same roll, before any speed is applied.
      </p>
    </section>
  )
}
