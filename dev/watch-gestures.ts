import { DeviceSession } from '../src/device/session.ts'
import { DAX_GESTURE_IDENTIFIER, DaxGestureApi } from '../src/subsystems/dax-gesture.ts'
import { DAX_SETTINGS_IDENTIFIER, DaxSettingsApi } from '../src/subsystems/dax-settings.ts'
import { findStudioPort, openSerialTransport } from './serial-transport.ts'

// Prints what the keyboard recognizes for a while, then asks it to capture drawings, so a person at
// the trackball can check both without the app.
//   tsx dev/watch-gestures.ts [seconds of recognition] [captures]
const recognitionSeconds = Number(process.argv[2] ?? 60)
const captures = Number(process.argv[3] ?? 2)
const ARROWS = { up: '↑', down: '↓', left: '←', right: '→' } as const

const session = await DeviceSession.open(await openSerialTransport(await findStudioPort()))
const api = new DaxGestureApi(new DaxSettingsApi(session.subsystem(DAX_SETTINGS_IDENTIFIER)!), session.subsystem(DAX_GESTURE_IDENTIFIER)!)
const config = await api.load()
let captureDone: (() => void) | null = null
const started = Date.now()
// Elapsed seconds tell a capture that gave up (15 s) from one that settled after a drawing.
const log = (line: string) => console.log(`${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s ${line}`)
api.onEvent((event) => {
  const arrows = 'pattern' in event ? event.pattern.map((direction) => ARROWS[direction]).join(' ') || '(nothing)' : ''
  if (event.kind === 'stroke') log(`stroke   set=${config.profiles[event.profile]?.name} drawn=${arrows}`)
  if (event.kind === 'fired') log(`FIRED    set=${config.profiles[event.profile]?.name} slot=${event.slot}`)
  if (event.kind === 'captureStroke') log(`captured so far: ${arrows}`)
  if (event.kind === 'captureDone') {
    log(`CAPTURE DONE: ${arrows}`)
    captureDone?.()
  }
})

await api.setEvents(true)
log(`PHASE 1: recognition for ${recognitionSeconds}s - hold a gesture key and draw`)
await new Promise((resolve) => setTimeout(resolve, recognitionSeconds * 1000))
for (let index = 1; index <= captures; index++) {
  log(`PHASE 2: capture ${index} of ${captures} - draw any shape without a key, then pause`)
  const done = new Promise<void>((resolve) => void (captureDone = resolve))
  await api.beginCapture()
  await done
}
await api.setEvents(false)
await session.close()
console.log('END')
