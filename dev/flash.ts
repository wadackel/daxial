import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { parseArgs } from 'node:util'
import { rebootAndReconnect } from './reboot.ts'

// Writes a UF2 to the keyboard on the Studio port without its bootloader key, or restarts it.
//   tsx dev/flash.ts <file.uf2> [--keyboard <name>]
//   tsx dev/flash.ts --restart --keyboard <name>
// The keyboard name is the one the firmware reports (daxs, dax6). It defaults to what the UF2's file
// name starts with, so build/daxs_R.uf2 is only ever written to a daxs.
const { values, positionals } = parseArgs({ allowPositionals: true, options: { keyboard: { type: 'string' }, restart: { type: 'boolean' } } })
const [file] = positionals

if (values.restart ? file !== undefined || !values.keyboard : file === undefined) {
  throw new Error('usage: tsx dev/flash.ts <file.uf2> [--keyboard <name>] | --restart --keyboard <name>')
}

const keyboard = values.keyboard ?? basename(file!).split(/[_.]/)[0]!
const uf2 = file === undefined ? undefined : new Uint8Array(readFileSync(file))
const back = await rebootAndReconnect({ keyboard, uf2 })
console.log(`${keyboard} is back on ${back.path} with ${back.subsystems.join(', ')}`)
