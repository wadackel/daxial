import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// What proto/README.md records about each vendored directory, and how to read its upstream on
// GitHub. The table is the only list of sources: the check and the sync both read it.

export const RECORD = 'proto/README.md'

/** One row of the table: a directory under proto/, the repository and path it is copied from, and the commit. */
export interface VendoredDirectory {
  directory: string
  repository: string
  path: string
  commit: string
}

const ROW = /^\| `([^`]+)\/` \| `([^`]+)` \(`([^`]+)\/`\) \| `([^`]*)` \|$/

export const readRecord = (text: string): VendoredDirectory[] =>
  text.split('\n').flatMap((line) => {
    const match = ROW.exec(line)
    return match ? [{ directory: match[1], repository: match[2], path: match[3], commit: match[4] }] : []
  })

/** The record with every row of `repository` set to `commit`; the rest of the text is left as it is. */
export const recordCommit = (text: string, repository: string, commit: string): string =>
  text
    .split('\n')
    .map((line) => {
      const match = ROW.exec(line)
      return match?.[2] === repository ? `| \`${match[1]}/\` | \`${match[2]}\` (\`${match[3]}/\`) | \`${commit}\` |` : line
    })
    .join('\n')

// The wire definitions and the nanopb limits. A LICENSE sits at the top of the upstream repository, not next to them.
export const isDefinition = (name: string) => /\.(proto|options|options\.in)$/.test(name)

/** The definitions vendored in a directory. Only these are compared and synced: upstream may hold ones this app does not use. */
export const vendoredDefinitions = (directory: string) => readdirSync(join('proto', directory)).filter(isDefinition)

/** Every directory under proto/ that holds a definition, so one without a row in the table is found. */
export const directoriesWithDefinitions = (root = 'proto', prefix = ''): string[] =>
  readdirSync(join(root, prefix), { withFileTypes: true }).flatMap((entry) => {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name
    if (!entry.isDirectory()) return []
    const below = directoriesWithDefinitions(root, relative)
    return readdirSync(join(root, relative)).some(isDefinition) ? [relative, ...below] : below
  })

export const readLocalRecord = () => readFileSync(RECORD, 'utf8')

// Every upstream is public, so no token is needed; CI passes its own to stay clear of the limit on
// requests without one, which runners share.
const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN

const api = async <T>(path: string): Promise<T> => {
  const response = await fetch(`https://api.github.com/${path}`, {
    headers: { accept: 'application/vnd.github+json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  })
  if (!response.ok) throw new Error(`GitHub answered ${response.status} to ${path}: ${await response.text()}`)
  return (await response.json()) as T
}

/** A file at a commit, or undefined when the commit does not have it. */
export const upstreamFile = async (repository: string, commit: string, path: string): Promise<Buffer | undefined> => {
  const url = `https://raw.githubusercontent.com/${repository}/${commit}/${path}`
  const response = await fetch(url)
  if (response.status === 404) return undefined
  if (!response.ok) throw new Error(`${url} answered ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

export const defaultBranch = async (repository: string) =>
  (await api<{ default_branch: string }>(`repos/${repository}`)).default_branch

/** The full commit a branch name, a tag or an abbreviated commit names. */
export const resolveCommit = async (repository: string, ref: string) =>
  (await api<{ sha: string }>(`repos/${repository}/commits/${encodeURIComponent(ref)}`)).sha

/**
 * Whether the commit is on the repository's default branch. The compare API answers `identical` for
 * the branch's head and `behind` for a commit before it; `ahead` and `diverged` are commits the
 * branch does not contain, such as the head of a pull request not merged yet.
 */
export const defaultBranchHolds = async (repository: string, commit: string) => {
  const branch = await defaultBranch(repository)
  const { status } = await api<{ status: string }>(`repos/${repository}/compare/${encodeURIComponent(branch)}...${commit}`)
  return { branch, status, holds: status === 'identical' || status === 'behind' }
}
