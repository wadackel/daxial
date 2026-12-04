# daxial development guide

One web app that edits dax-series ZMK keyboards live over ZMK Studio RPC. The demo keyboard is a
daxs, the keyboard the owner uses and the first to get new firmware; `fixtures/` hold a daxs and a
dax6 (two encoders), and most tests still play the dax6. The keyboard on USB is whichever dax the
owner plugged in, and `pnpm identify` names it. Firmware, sensor, devicetree and hardware work is
about that keyboard and its `wadackel/zmk-config-<name>`, not dax6 by default.

The rules for screens are in `src/ui/AGENTS.md`.

## Rules that are easy to break

- **The keyboard is the source of truth.** The store remembers only what the firmware cannot tell
  it (`pending`, `savedLayerNames`, `savedKeymap`, `reconciled`, each documented in
  `src/app/keyboard-store.ts`). Before adding another, check that the firmware really cannot answer.
- **What several screens show has one copy, the store's** (`sharedRead` in `src/app/features.ts`).
  Nothing hands a list from one screen to another.
- **Every write to the keyboard is RAM until saved.** No screen holds an edit back to write it later.
- **Every layer setting names layers by id** (a combo's layer mask, a pointer mode's layers, a
  gesture set's layers, the mouse layer), so it stays with its layer when layers move, are deleted
  or are added.
- **A subsystem refusal is told apart by its `code`**, never by its sentence.
- **No per-keyboard branches in `src/`.** Name, serial, layout, behaviors and custom subsystems all
  come from the connected keyboard.
- **Do not copy code from `cormoran/dya-studio`** (AGPL-3.0). Its protocol libraries and the
  `.proto` files are MIT; the app is not.

## Verifying a change

Run all three; each sees something the others cannot.

1. `pnpm lint && pnpm test`: types, lint and logic, and the keyboard contract
   (`test/keyboard-scenarios.ts`) against the fake keyboard.
2. `pnpm test:device`: the same contract against the keyboard on USB. Add
   `DAXIAL_FLASH_WRITES=1` for the steps that write flash. The serial port must be free (no
   browser tab connected, bridge not in use). The steps for a feature the keyboard does not carry
   are skipped; name the subsystems it should carry in `DAXIAL_REQUIRE_SUBSYSTEMS` (comma
   separated) to have them fail instead. Keep hands off the trackball: one step captures a gesture.
3. The UI in a browser. Headless browsers cannot pass the Web Serial chooser, so use one of:
   - `pnpm dev`, open `/`, "Open the demo keyboard" (fake keyboard).
   - `pnpm bridge` + `pnpm dev`, open `/dev.html`, "Connect through the dev bridge" (real
     hardware). The bridge takes one client and holds the serial port while that client is
     connected.
   - The real Web Serial path, on macOS: drive a real Chrome (for example
     `agent-browser --auto-connect`), click "Connect over USB", then run
     `osascript dev/pick-serial-port.applescript <port name part>` to choose the port in the
     browser's own dialog. This is the only check that covers `src/transport/web-serial.ts`,
     including disconnect and reconnect.

A change under `.github/` also needs `jactionlint` (pinned in `mise.toml`), and a new or changed
`uses:` needs `gh actions-lock` to update `actions.lock`.

When a change alters what the fake keyboard must do, change `test/keyboard-scenarios.ts` first and
make both the fake and the hardware run pass; a fake that drifts from the firmware hides bugs. What
a keyboard has (its keymap, its settings' forms and defaults, its macros and combos) is never typed
into the fake: the fake and the demo play `fixtures/<keyboard>.snapshot.json`. A test that needs
what a newer firmware declares plays the snapshot that records it; nothing in `test/` adds a
setting or a layer to a snapshot by hand.

To put a new firmware on the keyboard without its bootloader key, run `pnpm flash <file.uf2>` (the
keyboard name comes from the file name; `--keyboard` overrides it), and to restart it,
`pnpm flash --restart --keyboard <name>`. Both need `dax_system` in the firmware already on the
keyboard, and only the half with the Studio port is written. The serial port must be free.

After editing a keyboard's keymap or firmware, refresh its seed with it on USB:
`pnpm snapshot fixtures/<name>.snapshot.json`. A macro or combo edited or created on the keyboard
is recorded as it is, and the published demo shows it (a text macro holds what it types); the
command lists each one it wrote. Read that list before committing the fixture.

To check something that needs a hand on the keyboard (gesture recognition, drawing a pattern), run
`pnpm exec tsx dev/watch-gestures.ts` and read what the keyboard reports while the person draws.

## Conventions

- Everything in this repository is written in English, commit messages and issue text included.
- Decisions that need the owner go to GitHub issues in this repository, not into the code.
- A finished change is shipped without asking: push a branch, open a pull request, and once its
  checks pass, squash-merge it.

## Vendored and generated files

| Path | Source | Update with |
|---|---|---|
| `proto/` | The upstream commits in `proto/README.md` | `pnpm sync:proto <upstream> [commit]`, from a commit on the upstream's default branch. `pnpm check:proto`, which CI runs, says what differs |
| `src/gen/` | `proto/` | `pnpm generate` (not committed) |
| `src/keys/keycodes.gen.json` | ZMK `keys.h`, evaluated by the C compiler | `pnpm exec tsx dev/generate-keycodes.ts <zmk checkout> src/keys/keycodes.gen.json` |
| `fixtures/*.snapshot.json` | A connected keyboard | `pnpm snapshot <file>` |
| `dist/readme/*.png` (the README's pictures, not committed) | The built app on the demo keyboard | `pnpm build && pnpm readme-images` |
| `mise.lock` | The tools in `mise.toml`, with their checksums for linux-x64 (CI) and macos-arm64 | `mise install` after changing `mise.toml`; CI installs with `--locked` and fails on a missing entry. Never `mise lock --upgrade`: CI's mise is at least 7 days old and may not read a newer lockfile format |

When a screen no longer reaches the state a README picture shows (the key, the encoder turn, the
gesture or the macro step `dev/readme-images.ts` selects), CI fails: change the script in the same
change.

## Firmware behavior the code works around

Found on hardware. The code carries a guard and a comment for each; these are what only this page
records.

- Studio notifications raised while no program holds the serial port open pile up in the firmware's
  256-byte transmit buffer, and the firmware waits forever once it is full, which stops the whole
  keyboard. So the app turns gesture events off before it lets go of the port, and a firmware
  module must not notify at boot. Closing the browser tab with the live view on does not turn them
  off. On macOS over USB a closed tab does not stop the keyboard: a notification raised while the
  port is closed is taken by the host and thrown away. The buffer fills when the USB link carries
  nothing at all, as at boot before a host configured it; a sleeping host was not tried.
- A settings reset reassigns behavior local ids. Never store a behavior id outside the keyboard;
  read it from the connected keyboard each time.
- The keyboard resolves a combo's stored binding when the combo is read, so a binding saved before
  a restart is still there after it.
