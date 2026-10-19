/**
 * The firmware half of a custom subsystem, for the fake keyboard: one encoded
 * request in, one encoded response out, plus unsolicited notifications.
 */
export interface FakeSubsystem {
  identifier: string
  handle(payload: Uint8Array, notify: (payload: Uint8Array) => void): Uint8Array
  /**
   * The keyboard restarted: what was not saved is gone. Only the fakes a restart scenario reads have
   * it so far; the others keep their RAM across a restart.
   */
  restart?(): void
  /** Hands the subsystem the keyboard's own restart, for one that can ask for it. */
  bindRestart?(restart: () => void): void
}
