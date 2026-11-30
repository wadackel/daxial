import { readFile, writeFile } from 'node:fs/promises'
import { loadKeyboard } from '../src/device/model.ts'
import { DeviceSession } from '../src/device/session.ts'
import { readFeatures, toSnapshot, writtenOnTheKeyboard } from '../src/device/snapshot.ts'
import { findStudioPort, openSerialTransport } from './serial-transport.ts'

const PLACEHOLDER_SERIAL = '0000000000000000'

const out = process.argv[2]
if (!out) throw new Error('usage: tsx dev/snapshot.ts <out.json>')

/** The keyboard an existing snapshot was taken from, so another keyboard's never replaces it. */
const keyboardIn = async (path: string): Promise<string | undefined> => {
  const text = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  if (text === undefined) return undefined
  const name: unknown = (() => {
    try {
      return (JSON.parse(text) as { identity?: { name?: unknown } }).identity?.name
    } catch {
      return undefined
    }
  })()
  if (typeof name !== 'string') throw new Error(`${path} is there and is not a snapshot of a keyboard. Nothing was written.`)
  return name
}

const previous = await keyboardIn(out)
const port = await findStudioPort()
const session = await DeviceSession.open(await openSerialTransport(port))
try {
  const { name, serialNumber } = session.identity
  if (previous !== undefined && previous !== name) {
    throw new Error(`${out} is a snapshot of ${previous}, and the keyboard on ${port} is ${name}. Nothing was written.`)
  }
  // Fixtures seed the demo keyboard in the published build, so the unit's hardware id is not recorded.
  const features = await readFeatures(session)
  const snapshot = { ...toSnapshot({ ...(await loadKeyboard(session)), ...features }), identity: { name, serialNumber: PLACEHOLDER_SERIAL } }
  await writeFile(out, `${JSON.stringify(snapshot, null, 1)}\n`)
  console.log(`wrote ${out} from ${name} (${serialNumber})`)
  // What the owner wrote goes into the fixture, and from there into the published demo.
  const written = writtenOnTheKeyboard(features)
  if (written.length > 0) console.log(`it records what was written on the keyboard, which the demo will show:\n${written.map((each) => `  ${each}`).join('\n')}`)
} finally {
  await session.close()
}
