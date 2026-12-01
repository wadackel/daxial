import { UnplugIcon } from './icons'
import { EmptyNote } from './kit'

/** Shown instead of the app when another page frames it. */
export function Framed() {
  return (
    <main className="grid min-h-screen place-items-center p-6 text-center">
      <EmptyNote icon={<UnplugIcon size={20} />} title="daxial does not run inside another page">
        <a className="btn" href={window.location.href} target="_blank" rel="noopener noreferrer">
          Open it in its own tab
        </a>
      </EmptyNote>
    </main>
  )
}
