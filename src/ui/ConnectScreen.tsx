import type { Connector } from '../app/connectors'
import { CableIcon, PlayIcon, UsbIcon } from './icons'
import { LogoMark } from './Logo'

interface Props {
  connectors: Connector[]
  connecting: boolean
  error: string | null
  onConnect: (connector: Connector) => void
}

const ACCENT = '#5b5bd6'
const INK = '#1b1d27'

/** The dot field behind the home, in the background's own coordinates, centered on the mark at (720, 300). */
const DOTS = (() => {
  const dots: { x: number; y: number; r: number; fill: string; opacity: number }[] = []
  for (let y = 18; y < 900; y += 30) {
    for (let x = 18; x < 1440; x += 30) {
      const d = Math.hypot(x - 720, y - 300)
      // The copy area: the content and a margin, down past the status line with an error shown and
      // the dev entry's connectors on two rows.
      if (d < 200 || (Math.abs(x - 720) < 420 && y > 150 && y < 880)) continue
      if (Math.abs(d - 430) < 15) dots.push({ x, y, r: 2.2, fill: ACCENT, opacity: 0.5 })
      else if (Math.abs(d - 580) < 15) dots.push({ x, y, r: 2.2, fill: INK, opacity: 0.3 })
      else {
        const opacity = 0.26 - d / 3000
        if (opacity >= 0.04) dots.push({ x, y, r: 1.5, fill: INK, opacity })
      }
    }
  }
  return dots
})()

const connectorIcon = (id: string) => (id === 'usb' ? <UsbIcon /> : id === 'demo' ? <PlayIcon /> : <CableIcon />)

export function ConnectScreen({ connectors, connecting, error, onConnect }: Props) {
  return (
    <div className="connect-scroll">
      <div className="connect-stage">
        {/* oxlint-disable-next-line daxial/main-from-kit -- a page of its own, with no list or inspector to bring back */}
        <main className="connect-content">
          <svg aria-hidden="true" width="1440" height="900" viewBox="0 0 1440 900" className="connect-bg">
            <circle cx="720" cy="300" r="190" fill={ACCENT} opacity={0.09} />
            <circle cx="720" cy="300" r="300" fill="none" stroke={ACCENT} strokeWidth={1.5} opacity={0.2} />
            {DOTS.map((dot) => (
              <circle key={`${dot.x},${dot.y}`} cx={dot.x} cy={dot.y} r={dot.r} fill={dot.fill} opacity={dot.opacity} />
            ))}
          </svg>
          <LogoMark size={76} />
          <span className="connect-wordmark mt-2.5">daxial</span>
          <h1 className="connect-headline mt-7">Change what your keyboard does while you use it.</h1>
          <p className="mt-3 text-[17px] text-fg-strong">Nothing to build, nothing to flash.</p>

          <ul className="connect-options mt-7">
            {connectors.map((connector, index) => (
              <li key={connector.id} className="flex flex-col items-center gap-1.5">
                <button
                  type="button"
                  disabled={connecting || connector.unavailable !== undefined}
                  onClick={() => onConnect(connector)}
                  aria-describedby={`connector-${connector.id}`}
                  className={`btn pill ${index === 0 ? 'primary' : ''}`}
                >
                  {connectorIcon(connector.id)}
                  {connector.label}
                </button>
                <span id={`connector-${connector.id}`} className={connector.unavailable ? 'err' : 'help'}>
                  {connector.unavailable ?? connector.description}
                </span>
              </li>
            ))}
          </ul>

          {error && (
            <p role="alert" className="banner mt-4">
              {error}
            </p>
          )}

          <p className="help mt-5">
            Plug in the half that answers the app: the central, on a dax keyboard the one with the trackball. If two entries look alike, try the other one.
          </p>
          <p role="status" className="help mt-3 min-h-[18px]">
            {connecting ? 'Reading the keyboard…' : 'Works in Chrome and Edge. The keyboard talks to this page only.'}
          </p>
        </main>
      </div>
    </div>
  )
}
