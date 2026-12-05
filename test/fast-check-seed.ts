import { configureGlobal, readConfigureGlobal } from 'fast-check'

/**
 * The seed every property starts from. A failure prints its seed, and `DAXIAL_FC_SEED=<seed>` runs
 * the same inputs again. CI takes it from the commit, so each push tries new inputs and a re-run of
 * one commit cannot pass by drawing other inputs; elsewhere it is random on each run.
 */
const seedOf = (replay: string | undefined, commit: string | undefined): number | undefined => {
  if (replay) return Number(replay)
  if (commit) return Number.parseInt(commit.slice(0, 8), 16) | 0
  return undefined
}

const seed = seedOf(process.env.DAXIAL_FC_SEED, process.env.GITHUB_SHA)
if (seed !== undefined) configureGlobal({ ...readConfigureGlobal(), seed })
