import type { Connector } from '../app/connectors'

interface Props {
  connectors: Connector[]
  connecting: boolean
  error: string | null
  onConnect(connector: Connector): void
}

const STEPS = [
  'Plug in the half that answers the app: the central, on a dax keyboard the one with the trackball.',
  'Choose Connect over USB and pick the keyboard in the list the browser shows.',
  'If two entries look alike, try the other one. Only one of them opens.',
]

export function ConnectScreen({ connectors, connecting, error, onConnect }: Props) {
  return (
    <div className="app overflow-y-auto">
      {/* Auto margins center the card and, unlike centering on the container, let a short window scroll to its top. */}
      <main className="panel m-auto flex w-full max-w-[520px] flex-none flex-col gap-7 p-10">
        <div className="stack gap-2">
          <div className="hstack gap-2.5">
            <span aria-hidden="true" className="grid grid-cols-3 gap-[3px]">
              {[0, 1, 2, 3, 4, 5].map((dot) => (
                <i key={dot} className={`size-2 rounded-[3px] ${dot === 2 ? 'bg-accent' : 'bg-ink'}`} />
              ))}
            </span>
            <h1 className="text-[26px] font-bold tracking-tight">daxial</h1>
          </div>
          <p className="text-[15px] text-fg-strong">Change what your keyboard does while you use it. Nothing to build, nothing to flash.</p>
        </div>

        {error && (
          <p role="alert" className="banner">
            {error}
          </p>
        )}

        <ul className="stack">
          {connectors.map((connector, index) => (
            <li key={connector.id} className="stack gap-1.5">
              <button
                type="button"
                disabled={connecting || connector.unavailable !== undefined}
                onClick={() => onConnect(connector)}
                aria-describedby={`connector-${connector.id}`}
                className={`btn lg w-full ${index === 0 ? 'primary' : ''}`}
              >
                {connector.label}
              </button>
              <span id={`connector-${connector.id}`} className={`px-1 ${connector.unavailable ? 'err' : 'help'}`}>
                {connector.unavailable ?? connector.description}
              </span>
            </li>
          ))}
        </ul>

        <ol className="card gap-3">
          {STEPS.map((text, index) => (
            <li key={text} className="hstack items-start gap-3">
              <span className="num">{index + 1}</span>
              <span>{text}</span>
            </li>
          ))}
        </ol>

        <p role="status" className="help min-h-[18px]">
          {connecting ? 'Reading the keyboard…' : 'Works in Chrome and Edge. The keyboard talks to this page only.'}
        </p>
      </main>
    </div>
  )
}
