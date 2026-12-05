import { writeFileSync } from 'node:fs'
import { defaultBranch, defaultBranchHolds, readLocalRecord, readRecord, RECORD, recordCommit, resolveCommit, upstreamFile, vendoredDefinitions } from './proto-upstream.ts'

// Copies the vendored definitions of every directory taken from one upstream repository, at one
// commit, and writes that commit into proto/README.md, so the copy and the record always change
// together. Only the files already vendored are copied: a new one is added by hand first.
const [repository, ref] = process.argv.slice(2)
if (!repository) throw new Error('usage: pnpm sync:proto <owner/repository> [commit or branch, default: the default branch]')

const text = readLocalRecord()
const rows = readRecord(text).filter((row) => row.repository === repository)
if (rows.length === 0) throw new Error(`${RECORD} has no row for ${repository}`)

const commit = await resolveCommit(repository, ref ?? (await defaultBranch(repository)))
const { branch, status, holds } = await defaultBranchHolds(repository, commit)
if (!holds) throw new Error(`${repository}: ${commit} is not on ${branch} (${status}). Merge the change there first, then sync from the merge.`)

// Everything is read before anything is written, so a file missing upstream leaves the copy as it was.
const files = await Promise.all(
  rows.flatMap(({ directory, path }) =>
    vendoredDefinitions(directory).map(async (name) => {
      const content = await upstreamFile(repository, commit, `${path}/${name}`)
      if (!content) throw new Error(`${repository} has no ${path}/${name} at ${commit}; remove proto/${directory}/${name} or copy it from another commit`)
      return { file: `proto/${directory}/${name}`, content }
    }),
  ),
)
for (const { file, content } of files) writeFileSync(file, content)
writeFileSync(RECORD, recordCommit(text, repository, commit))
console.log(`Copied ${files.length} file(s) from ${repository} at ${commit} and recorded it in ${RECORD}. Run pnpm generate.`)
