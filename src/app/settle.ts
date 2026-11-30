/** What a request came to: its value, or the failure kept apart, never a value standing in for one. */
export type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown }

/** For a read whose failure must not stop the rest: the caller decides what the failure shows. */
export const settle = <T>(request: Promise<T>): Promise<Settled<T>> =>
  request.then(
    (value) => ({ ok: true, value }),
    (error: unknown) => ({ ok: false, error }),
  )
