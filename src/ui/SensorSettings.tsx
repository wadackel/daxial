import { sensorSettings as connect } from '../app/features'
import type { KeyboardStore } from '../app/keyboard-store'
import type { DeviceSession } from '../device/session'
import { DAX_TRACKBALL_CPI_KEY, DAX_TRACKBALL_IDENTIFIER } from '../subsystems/dax-trackball'
import { Inspector, NumberField, ResetButton } from './kit'
import { useDeviceData } from './use-device-data'

interface Props {
  store: KeyboardStore
  busy: boolean
  revision: number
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
        store.markPending(DAX_TRACKBALL_IDENTIFIER)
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
    <Inspector
      label="Sensor"
      title="Sensor"
      subtitle="The trackball sensor itself, before pointer or scroll speed is applied"
      footer={
        <div className="hstack">
          <span className="ml-auto">
            <ResetButton disabled={busy} onConfirm={() => void reset()} />
          </span>
        </div>
      }
    >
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
      <p className="help">How finely the sensor reports movement. A higher value moves the pointer further for the same roll.</p>
    </Inspector>
  )
}
