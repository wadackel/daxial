/**
 * A byte pipe to one keyboard. The end of `readable` (done or error) is the
 * disconnect signal; there is no separate event.
 */
export interface Transport {
  readonly label: string
  readonly readable: ReadableStream<Uint8Array>
  readonly writable: WritableStream<Uint8Array>
  close(): Promise<void>
}

/** The user closed the browser's chooser without picking a keyboard: nothing failed. */
export class ConnectCancelled extends Error {
  constructor() {
    super('No keyboard was chosen.')
    this.name = 'ConnectCancelled'
  }
}
