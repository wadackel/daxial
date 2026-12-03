# Development

Node, pnpm and jactionlint as pinned in `mise.toml`. The rules the code keeps, and why, are in
[`AGENTS.md`](../AGENTS.md).

## Commands

| Command | What it does |
|---|---|
| `pnpm dev` | Start the app (`/`), plus `/dev.html` with the hardware bridge connector |
| `pnpm bridge` | Relay the keyboard's serial port to `ws://127.0.0.1:8787` so a headless browser can drive real hardware. Only a page served over `http` from this machine may connect |
| `pnpm lint` | Type check and lint in one run: oxlint with tsrs, the TypeScript 7 compiler ported to Rust. A warning fails it too. A few TypeScript errors come with their code only, such as TS1294 (syntax `erasableSyntaxOnly` forbids) and TS7029 (a switch case falling through) |
| `jactionlint` | Lint the workflows, `dependabot.yaml` and `actions.lock` (installed by `mise install`); CI runs it when they change |
| `pnpm test` | Unit tests, including the app's keyboard contract against the fake keyboard |
| `pnpm test:device` | The same contract against the keyboard on USB: the keymap and every feature subsystem, by reading, changing RAM, reading back and discarding |
| `DAXIAL_FLASH_WRITES=1 pnpm test:device` | Also the steps that write to flash; each restores what it changed |
| `DAXIAL_REQUIRE_SUBSYSTEMS=<identifiers> pnpm test:device` | Fail, instead of skipping, the steps for a subsystem the keyboard should carry but does not (comma separated, as `pnpm identify` prints them) |
| `pnpm check:proto` | Compare the vendored protobuf definitions with their upstream at the commits `proto/README.md` records, and check each commit is on the upstream's default branch (CI runs it) |
| `pnpm sync:proto <upstream> [commit]` | Copy the vendored definitions from an upstream commit (the default branch's head by default) and record it |
| `pnpm identify` | Print the connected keyboard's name and the custom subsystems its firmware carries |
| `pnpm snapshot fixtures/<name>.snapshot.json` | Record a connected keyboard's state as the fake keyboard's seed |
| `pnpm flash <file.uf2>` | Put a new firmware on the keyboard without its bootloader key; `pnpm flash --restart --keyboard <name>` restarts it |
| `pnpm exec tsx dev/watch-gestures.ts [seconds] [captures]` | Print the gestures the keyboard recognizes for a while, then record drawn patterns, for checking with a hand on the trackball |
| `pnpm check:layout [dist dir]` | Check every screen of the built app at 375 and 599 px for anything that runs past its place (run `pnpm build` first; needs Google Chrome) |
| `pnpm readme-images [out dir]` | Render the README's pictures from the built app on the demo keyboard (run `pnpm build` first; needs Google Chrome) |
| `pnpm generate` | Regenerate `src/gen` from `proto/` |

`pnpm test:device` needs the serial port free: close any browser tab that is
connected to the keyboard. With more than one `usbmodem` port the device tools
take the one that answers ZMK Studio; set `DAXIAL_PORT` when two keyboards
answer.

## Layout

| Path | Contents |
|---|---|
| `proto/` | Vendored wire definitions and their upstream commits |
| `src/rpc/` | Framing, the request/response client, typed Studio calls |
| `src/subsystems/` | Clients for custom Studio subsystems, one per identifier |
| `src/device/` | A connected keyboard: session, loaded model, JSON snapshot |
| `src/transport/` | Byte pipes the app can ship with: Web Serial and the in-browser fake keyboard |
| `src/keys/`, `src/keymap/` | Keycode table, behavior parameter rules, key legends |
| `src/app/` | `KeyboardStore`: the connection and everything the screens show |
| `src/ui/` | React screens |
| `dev/` | Node-only tooling; nothing under `src/` imports it |
| `test/keyboard-scenarios.ts` | The contract run against both the fake keyboard and hardware |

## Merging

`main` takes changes through pull requests, and the one check it requires is
`automerge-gate/all-passed` (`.github/workflows/automerge-gate.yaml`). It waits for every other
check on the pull request, from any workflow, and passes when none of them failed (a skipped job
counts as passed). A workflow run that failed before creating a job, as one with a broken workflow
file does, fails it too. A new workflow is covered without changing the ruleset. With auto-merge
on, a pull request merges as soon as the gate passes.

The gate judges once each time it starts (a push, or auto-merge being turned on) and does not
follow a check that is re-run later. After re-running a failed check until it passes, re-run the
`automerge-gate/all-passed` job too, or turn auto-merge off and on again; otherwise the pull
request stays blocked. The same applies when the gate itself times out.

## Deployment

A push to `main` runs the checks and publishes the build to GitHub Pages
(`.github/workflows/ci.yaml`), together with the README's pictures, which CI renders from that build
on every change.
