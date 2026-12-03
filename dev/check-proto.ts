import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { defaultBranchHolds, GitHubError, directoriesWithDefinitions, readLocalRecord, readRecord, RECORD, upstreamFile, vendoredDefinitions } from './proto-upstream.ts'

// Compares every vendored definition under proto/ with its upstream at the commit proto/README.md
// records, and requires that commit to be on the upstream's default branch, so a copy taken from a
// module change that is not merged yet fails until it is. The files are compared themselves, not
// only the commits: a record that was not updated, or was updated without the copy, would pass a
// comparison of commits.
const record = readRecord(readLocalRecord())
const problems: string[] = []
/** The repositories a problem names, to say which to sync from. */
const toSync = new Set<string>()
const problem = (repository: string | undefined, text: string) => {
  problems.push(text)
  if (repository) toSync.add(repository)
}

for (const directory of directoriesWithDefinitions()) {
  if (!record.some((row) => row.directory === directory)) problem(undefined, `proto/${directory} has no row in ${RECORD}; add one naming its upstream`)
}

const repositories = [...new Set(record.map((row) => row.repository))]
for (const repository of repositories) {
  for (const commit of new Set(record.filter((row) => row.repository === repository).map((row) => row.commit))) {
    if (!/^[0-9a-f]{40}$/.test(commit)) {
      problem(repository, `${repository}: ${RECORD} records "${commit}", not a full commit`)
      continue
    }
    const answer = await defaultBranchHolds(repository, commit).catch((error: unknown) => {
      // A commit GitHub cannot find (mistyped, or on a branch deleted or rewritten since) is a problem to report, not a crash.
      if (error instanceof GitHubError && (error.status === 404 || error.status === 422)) return undefined
      throw error
    })
    if (!answer) {
      problem(repository, `${repository}: ${commit} GitHub has no such repository, or no such commit in it`)
      continue
    }
    const { branch, status, holds } = answer
    if (!holds) problem(repository, `${repository}: ${commit} is not on ${branch} (${status}); merge the change there first`)
  }
}

for (const { directory, repository, path, commit } of record) {
  if (!/^[0-9a-f]{40}$/.test(commit)) continue
  const names = vendoredDefinitions(directory)
  if (names.length === 0) problem(undefined, `proto/${directory} holds no definitions; remove its row from ${RECORD} or copy them there`)
  for (const name of names) {
    const theirs = await upstreamFile(repository, commit, `${path}/${name}`)
    const ours = `proto/${directory}/${name}`
    if (!theirs) problem(repository, `${ours}: ${repository} has no ${path}/${name} at ${commit}`)
    else if (!readFileSync(join('proto', directory, name)).equals(theirs)) problem(repository, `${ours}: differs from ${repository} ${path}/${name} at ${commit}`)
  }
  console.log(`proto/${directory}: compared with ${repository} at ${commit}`)
}

for (const line of problems) console.log(`PROBLEM ${line}`)
if (problems.length === 0) console.log('The vendored definitions match the upstream commits proto/README.md records.')
else {
  console.log(`${problems.length} problem(s).`)
  if (toSync.size > 0) console.log("Take the copy and its record from one commit on the upstream's default branch:")
  for (const repository of toSync) console.log(`  pnpm sync:proto ${repository} [commit, default: the branch's head]`)
}
process.exitCode = problems.length === 0 ? 0 : 1
