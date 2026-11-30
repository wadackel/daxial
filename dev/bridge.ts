import { WebSocketServer } from 'ws'
import { findStudioPort, openSerialTransport } from './serial-transport.ts'

// Relays raw bytes between one browser tab and the keyboard's serial port, so
// a headless browser can drive real hardware without the Web Serial chooser.
// Framing stays in the browser; the bridge never interprets the stream.
const PORT = Number(process.env.DAXIAL_BRIDGE_PORT ?? 8787)

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

// Listening on 127.0.0.1 does not stop a page from another site: the browser opens the socket for
// it. Only a page served from this machine, such as `pnpm dev`, may drive the keyboard.
function servedLocally(origin: string | undefined): boolean {
  if (!origin || !URL.canParse(origin)) return false
  const { protocol, hostname } = new URL(origin)
  return protocol === 'http:' && LOOPBACK_HOSTS.has(hostname)
}

const server = new WebSocketServer({
  host: '127.0.0.1',
  port: PORT,
  verifyClient: ({ origin }: { origin: string | undefined }) => {
    if (servedLocally(origin)) return true
    console.warn(`refused a client from ${origin ?? 'no origin'}`)
    return false
  },
})
let occupied = false

server.on('connection', (socket) => {
  // The keyboard answers one request stream; a second client would interleave with the first.
  if (occupied) return socket.close(1013, 'The bridge already has a client')
  occupied = true
  // The browser sends its first request the moment the socket opens, before the serial port is ready.
  const opening = findStudioPort().then(openSerialTransport)
  const writer = opening.then((transport) => transport.writable.getWriter())
  writer.catch(() => undefined)
  socket.on('message', (data) => {
    writer.then((ready) => ready.write(new Uint8Array(data as Buffer))).catch(() => socket.close())
  })
  socket.on('close', () => {
    console.log('client disconnected')
    // Free the slot only once the port is closed, or a quick reconnect would open a port still closing.
    opening
      .then((transport) => transport.close())
      .catch(() => undefined)
      .finally(() => void (occupied = false))
  })
  opening
    .then(async (transport) => {
      console.log(`client connected, relaying ${transport.label}`)
      const reader = transport.readable.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        socket.send(value)
      }
      socket.close(1000, 'The serial port closed')
    })
    .catch((error: unknown) => {
      console.error(error)
      socket.close(1011, 'The bridge could not open the serial port')
    })
})

console.log(`daxial bridge listening on ws://127.0.0.1:${PORT}`)
