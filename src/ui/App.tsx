import { useSyncExternalStore } from 'react'
import type { Connector } from '../app/connectors'
import type { KeyboardStore } from '../app/keyboard-store'
import { ConnectScreen } from './ConnectScreen'
import { Workspace } from './Workspace'

interface Props {
  store: KeyboardStore
  connectors: Connector[]
}

export function App({ store, connectors }: Props) {
  const state = useSyncExternalStore(store.subscribe, store.getState)

  if (state.phase === 'connected' && state.keyboard) {
    // Remounting per keyboard drops the selection that belonged to the previous one.
    return <Workspace key={state.keyboard.identity.serialNumber} keyboard={state.keyboard} store={store} busy={state.busy} error={state.error} pendingFeatures={state.pendingFeatures} pending={state.pending} reconciled={state.reconciled} revision={state.revision} />
  }
  return (
    <ConnectScreen
      connectors={connectors}
      connecting={state.phase === 'connecting'}
      error={state.error}
      onConnect={(connector) => void store.connect(connector.open)}
    />
  )
}
