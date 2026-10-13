# daxial

One settings app for dax-series ZMK keyboards. It talks ZMK Studio RPC to a
connected keyboard and applies changes live, without a firmware rebuild.

## Use

Open <https://wadackel.github.io/daxial/> in a Chromium-based browser, plug in
the keyboard's central half over USB, and choose "Connect over USB". With both
halves on USB the browser lists two ports; only the central answers. "Open the
demo keyboard" runs the same screens against a simulated dax6.

Changes apply to the keyboard at once and stay in its memory until Save;
Discard puts back what was last saved. Encoder bindings are the exception: they
are drafted in the app and stored the moment they are written.

## Requirements

- A Chromium-based browser (Web Serial).
- Firmware built with ZMK Studio enabled, from the `cormoran/zmk` fork
  (`main+custom-studio-protocol`). A screen appears only when the connected
  firmware carries the module behind it:

  | Screen | Firmware module | Custom subsystem |
  |---|---|---|
  | Keymap | ZMK Studio itself | - |
  | Encoders | `zmk-behavior-runtime-sensor-rotate` | `cormoran_rsr` |
  | Trackball | `zmk-module-runtime-input-processor`; the sensor CPI needs `zmk-dax-modules` and `zmk-feature-custom-settings` | `cormoran_rip`, `dax_trackball` |
  | Gestures | `zmk-dax-modules` and `zmk-feature-custom-settings` | `dax_gesture` |
  | Combos | `zmk-feature-runtime-combo` | `cormoran__runtime_combo` |
  | Macros | `zmk-feature-runtime-macro` | `cormoran__runtime_macro` |

- To develop: Node and pnpm as pinned in `.mise.toml`.

## Commands

| Command | What it does |
|---|---|
| `pnpm dev` | Start the app (`/`), plus `/dev.html` with the hardware bridge connector |
| `pnpm bridge` | Relay the keyboard's serial port to `ws://127.0.0.1:8787` so a headless browser can drive real hardware |
| `pnpm typecheck`, `pnpm lint` | Type check and lint |
| `pnpm test` | Unit tests, including the app's keyboard contract against the fake keyboard |
| `pnpm test:device` | The same contract against the keyboard on USB: the keymap and every feature subsystem, by reading, changing RAM, reading back and discarding |
| `DAXIAL_FLASH_WRITES=1 pnpm test:device` | Also the steps that write to flash; each restores what it changed |
| `DAXIAL_REQUIRE_SUBSYSTEMS=<identifiers> pnpm test:device` | Fail, instead of skipping, the steps for a subsystem the keyboard should carry but does not (comma separated, as `pnpm identify` prints them) |
| `pnpm check:proto <firmware workspace>` | Compare the vendored protobuf definitions with the ones a firmware workspace is built from |
| `pnpm identify` | Print the connected keyboard's name and the custom subsystems its firmware carries |
| `pnpm snapshot fixtures/<name>.snapshot.json` | Record a connected keyboard's state as the fake keyboard's seed |
| `pnpm exec tsx dev/watch-gestures.ts [seconds] [captures]` | Print the gestures the keyboard recognizes for a while, then record drawn patterns, for checking with a hand on the trackball |
| `pnpm generate` | Regenerate `src/gen` from `proto/` |

`pnpm test:device` needs the serial port free: close any browser tab that is
connected to the keyboard. Set `DAXIAL_PORT` when more than one `usbmodem`
port is present.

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

## Deployment

A push to `main` runs the checks and publishes the build to GitHub Pages
(`.github/workflows/ci.yml`).
