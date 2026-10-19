import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// Compares every vendored file under proto/ with the same file in a firmware workspace (the
// zmk-config checkout after `west update`), and the commit proto/README.md records with the one
// checked out there. The files are compared themselves, not only the commits: a table that was not
// updated, or was updated without the copy, would pass a comparison of commits.
const [workspace] = process.argv.slice(2)
if (!workspace) throw new Error('usage: tsx dev/check-proto.ts <firmware workspace>')

/** Where each vendored directory comes from: the upstream checkout in the workspace, and the path in it. */
const SOURCES = [
  { vendored: 'zmk-studio', repository: 'modules/msgs/zmk-studio-messages', path: 'proto/zmk' },
  { vendored: 'modules/cormoran/rsr', repository: 'zmk-behavior-runtime-sensor-rotate', path: 'proto/cormoran/rsr' },
  { vendored: 'modules/cormoran/rip', repository: 'zmk-module-runtime-input-processor', path: 'proto/cormoran/rip' },
  { vendored: 'modules/dax/combo', repository: 'zmk-dax-modules', path: 'proto/dax/combo' },
  { vendored: 'modules/dax/system', repository: 'zmk-dax-modules', path: 'proto/dax/system' },
  { vendored: 'modules/cormoran/runtime_macro', repository: 'zmk-feature-runtime-macro', path: 'proto/cormoran/runtime_macro' },
  { vendored: 'modules/cormoran/zmk/custom_settings', repository: 'zmk-feature-custom-settings', path: 'proto/cormoran/zmk/custom_settings' },
] as const

// The wire definitions and the nanopb limits. A LICENSE sits at the top of the upstream repository, not next to them.
const isDefinition = (name: string) => /\.(proto|options|options\.in)$/.test(name)

const readme = readFileSync('proto/README.md', 'utf8')
const pinnedCommit = (vendored: string) => {
  const row = readme.split('\n').find((line) => line.startsWith(`| \`${vendored}/\``))
  return row?.split('|')[3]?.match(/`([0-9a-f]{40})`/)?.[1]
}

const problems: string[] = []
for (const { vendored, repository, path } of SOURCES) {
  const upstream = join(workspace, repository)
  if (!existsSync(join(upstream, path))) {
    problems.push(`${vendored}: ${join(upstream, path)} does not exist`)
    continue
  }
  // Only what was copied is compared: upstream may hold definitions this app does not use.
  for (const name of readdirSync(join('proto', vendored)).filter(isDefinition)) {
    const theirs = join(upstream, path, name)
    if (!existsSync(theirs)) problems.push(`${vendored}/${name}: not in the firmware workspace`)
    else if (!readFileSync(join('proto', vendored, name)).equals(readFileSync(theirs))) problems.push(`${vendored}/${name}: differs from ${theirs}`)
  }
  const checkedOut = execFileSync('git', ['-C', upstream, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  const pinned = pinnedCommit(vendored)
  console.log(`${vendored}: workspace at ${checkedOut}`)
  if (pinned !== checkedOut) problems.push(`${vendored}: proto/README.md records ${pinned ?? 'no commit'}, the workspace is at ${checkedOut}`)
}

for (const problem of problems) console.log(`DIFFERS ${problem}`)
console.log(problems.length === 0 ? 'The vendored definitions match the firmware workspace.' : `${problems.length} difference(s). Copy the files again and update proto/README.md.`)
process.exitCode = problems.length === 0 ? 0 : 1
