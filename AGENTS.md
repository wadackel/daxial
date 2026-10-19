# daxial development guide

One web app that edits dax-series ZMK keyboards live over ZMK Studio RPC. The
pilot keyboard is dax6 (`wadackel/zmk-config-dax6`).

## Rules that are easy to break

- **The keyboard is the source of truth.** `KeyboardStore` shows only what the
  keyboard confirmed. Whether the keymap is unsaved is the firmware's answer
  (`check_unsaved_changes` and its notification), never the app's guess.
- **The store remembers only what the firmware cannot tell it**, and each thing
  it remembers is a copy of what the keyboard confirmed:
  - `pendingParts` (`pending` in the store's state): the features edited in
    this visit. The firmware has no way to say, across features, whether
    anything is unsaved, so every feature screen marks its own edits. A macro's
    steps are marked per macro (`steps:<slot>`), and "not saved yet" in the
    list comes from that mark. The firmware's own report for a macro
    (`hasUnsavedChanges`) is not shown: a macro from the devicetree reports
    unsaved from boot, edited or not. It only decides which marks come down
    after a create, rename or delete, which store a macro at once.
  - `savedLayerNames`: the firmware does not count a renamed layer as unsaved
    and a discard does not undo it.
  - `savedKeymap`: the firmware says whether the keymap is unsaved, not which
    keys. It is null while that is unknown, which is when a keyboard was found
    with unsaved edits.
  - `reconciled`: until a save or a discard went through, nothing says the
    keyboard holds no unsaved edits, so the app does not claim "All changes
    saved".
  Before adding another, check that the firmware really cannot answer.
- **Every write to the keyboard goes through `KeyboardStore`** (`use`, or one of its own
  operations), and a request that changes nothing goes through `read`. What several screens read,
  such as the combos and the gestures (`sharedRead` in `src/app/features.ts`), is read once and
  kept until the next write; the store forgets it when a write starts. A write that bypassed the
  store would leave the screens showing what was read before it, and a read sent through `use`
  makes every screen read again.
- **Keymap edits are RAM until saved; encoder bindings hit flash on write.**
  The two must stay visibly different in the UI (immediate apply + Save/Discard
  versus a draft with an explicit "Write to keyboard").
- **Combos are RAM until saved, a reset and a delete included.** Each slot is
  one record (keys, binding and name), and a save writes only the records that
  changed. The keyboard resolves a stored binding when the combo is read, so a
  binding saved before a restart is still there after it.
- **Macros are RAM until saved, with exceptions the firmware forces.**
  Creating, renaming and deleting a macro reach flash at once: the firmware
  erases a deleted or renamed macro's record immediately, and its discard
  leaves a macro created at runtime and never stored in place. Read the
  comments on `RuntimeMacroApi` before changing a `persist` flag.
- **A combo's layer mask counts layers by position in the keymap, not by
  layer id.** The two differ once layers have been reordered in ZMK Studio.
- **No per-keyboard branches in `src/`.** Name, serial, layout, behaviors and
  custom subsystems all come from the connected keyboard. A custom subsystem
  is addressed by identifier; its index differs per build and is resolved in
  `DeviceSession`.
- **Nothing under `src/` imports `dev/`.** `dev.html` is the only entry that
  adds the hardware bridge, and it is not a build entry.
- **Do not copy code from `cormoran/dya-studio`** (AGPL-3.0). Its protocol
  libraries and the `.proto` files are MIT; the app is not.
- `key_position` is narrowed to `uint8` by the firmware before its bounds
  check, so a position of 256 + n edits key n. `StudioApi.setLayerBinding`
  rejects such values; keep that guard.
- ZMK publishes no metadata for parameterless behaviors (`&trans`, `&none`,
  ...) nor for pointer behaviors (`&mmv`, `&msc`). `src/keymap/params.ts` and
  `two-axis.ts` recognize them by the names ZMK gives them.

## How the screens are built

The look was settled in issue #12: borderless white panels on a tinted ground ("Soft"), the Indigo
mist palette, Manrope for the interface and JetBrains Mono for key names and numbers.

- **Every screen is the same three parts**: a rail on the left (what you choose among), the main
  area (the thing itself) and an inspector on the right (the editor of what is selected). A
  screen's root is `<div className="body">`. Settings that apply to everything on a screen are an
  item in the rail, never a form under the list.
- **A screen changes what it shows through the `write` that `useDeviceData` returns.** It reads the
  data again after the write, refused or not, so a screen cannot forget to. Only a request that
  changes nothing a screen reads, such as turning gesture events on, goes to `store.use` directly.
- **Use the parts in `src/ui/kit.tsx`** (`Rail`, `Inspector`, `Section`, `NumberField`, `TextField`,
  `Switch`, `LayerPicker`, `SelectField`, `Segmented`, `Kbd`, `EmptyNote`) and the classes in the
  components block of `src/index.css`. One-off spacing is a Tailwind utility; a new look is a new
  class there.
- **Icons come from `src/ui/icons.tsx`** and are decorative: `aria-hidden`, no text inside. An
  icon-only button carries an `aria-label`, and a `title` that says the same.
- **Motion only shows a state change**, in at most about 150 ms. Nothing animates in a loop.
  `prefers-reduced-motion: reduce` turns it off.
- **The accent color means three things only**: selected, focused, not saved (plus the one filled
  button, and a control's set value: a switch that is on, the filled part of a slider). Membership,
  such as a key that belongs to a combo, is ink. The logo mark and the home graphic are brand, not
  interface, and use the accent outside that rule.
- **Nothing the firmware spelled for itself is shown raw.** `humanize` turns `encoder_left` into
  words; key positions are shown as their legends; a number's unit sits inside its control.
- **Layers are picked with `LayerPicker`**, by name. It works in layer positions, which is what
  every bitmask in the firmware uses.
- **Keyboard use**: screen shortcuts are window listeners that stand down while a text box has
  focus or a dialog is open, so they work when nothing has focus. A single letter or digit is a
  shortcut only under those conditions. Add a new shortcut to `ShortcutsDialog.tsx` as well.
- **A key is marked unsaved when it differs from `savedKeymap`**, the keymap as last known saved.
  While that is null no key is marked: the keyboard only says whether anything is unsaved.
- **Two sentences say when a change lasts**, word for word, wherever a screen says it: "Applies at
  once. Save keeps it after a restart." for edits that wait for Save, and "Stored for good as soon
  as it is written. Discard does not undo it." for the ones the keyboard stores itself.
- **Anything Discard cannot undo asks first**, with `ConfirmButton` (`ResetButton` for a return to
  the firmware's values). After such an action the screen calls `store.clearPending` if nothing of
  its own is left in RAM only, so the save state does not claim changes that are already stored.
- **A text or number field never applies what it shows as wrong**: a refused text or number stays
  with its reason, Escape puts the real value back, and a value that changes from outside (a
  discard, a reset) replaces what was left in the field. The save shortcut first applies a field
  that is being typed, and does not save if the keyboard refused it.
- **A macro is named, never numbered**: a binding that plays one shows and chooses it by name
  (`macros` on `BindingEditor`, `isMacroSlot` in `describe.ts`). The store keeps the names
  (`keyboard.macros`); the macros screen hands it the list it reads.
- **No hidden element may stretch the page.** A visually hidden element is absolutely placed, so
  every panel that scrolls is `position: relative` (see `index.css`). After a change, check
  `document.documentElement.scrollHeight === innerHeight` with a long inspector open.
- **Arrows work where there is a list or a grid**: Up and Down in a `Rail` select the neighbor,
  and the encoder table moves by cell. On the keymap they move across keys except while the focus
  is in the rail.

## Verifying a change

Run all three; each sees something the others cannot.

1. `pnpm typecheck && pnpm lint && pnpm test` — logic, and the keyboard
   contract (`test/keyboard-scenarios.ts`) against the fake keyboard.
2. `pnpm test:device` — the same contract against the keyboard on USB. Add
   `DAXIAL_FLASH_WRITES=1` for the steps that write flash. The serial port
   must be free (no browser tab connected, bridge not in use). The steps for a
   feature the keyboard does not carry are skipped; name the subsystems it
   should carry in `DAXIAL_REQUIRE_SUBSYSTEMS` (comma separated) to have them
   fail instead. Keep hands off the trackball: one step captures a gesture.
3. The UI in a browser. Headless browsers cannot pass the Web Serial chooser,
   so use one of:
   - `pnpm dev`, open `/`, "Open the demo keyboard" (fake keyboard).
   - `pnpm bridge` + `pnpm dev`, open `/dev.html`, "Connect through the dev
     bridge" (real hardware). The bridge takes one client and holds the serial
     port while that client is connected.
   - The real Web Serial path, on macOS: drive a real Chrome (for example
     `agent-browser --auto-connect`), click "Connect over USB", then run
     `osascript dev/pick-serial-port.applescript <port name part>` to choose
     the port in the browser's own dialog. This is the only check that covers
     `src/transport/web-serial.ts`, including disconnect and reconnect.

When a change alters what the fake keyboard must do, change
`test/keyboard-scenarios.ts` first and make both the fake and the hardware run
pass; a fake that drifts from the firmware hides bugs. The contract covers what
can be changed in RAM and discarded, and, with `DAXIAL_FLASH_WRITES=1`, what a
save keeps across a restart (the hardware run reboots the keyboard over
`dax_system`). What a feature writes to flash at once (creating, renaming or
deleting a macro) is checked against the fake only.

To put a new firmware on the keyboard without its bootloader key, run `pnpm flash <file.uf2>` (the
keyboard name the UF2 is for comes from its file name; `--keyboard` overrides it), and to restart it,
`pnpm flash --restart --keyboard <name>`. Both need `dax_system` in the firmware already on the
keyboard, and only the half with the Studio port is written. The serial port must be free, as for
`pnpm test:device`.

After editing the dax6 keymap or firmware, refresh the seed:
`pnpm snapshot fixtures/dax6.snapshot.json`.

To check something that needs a hand on the keyboard (gesture recognition, drawing a pattern), run
`pnpm exec tsx dev/watch-gestures.ts` and read what the keyboard reports while the person draws.

## Conventions

- Everything in this repository is written in English: code, comments, commit messages, documents
  and issue text.
- Decisions that need the owner go to GitHub issues in this repository, not into the code.

## Vendored and generated files

| Path | Source | Update with |
|---|---|---|
| `proto/` | See `proto/README.md` for upstream commits | Copy from the firmware workspace, update the table. `pnpm check:proto <firmware workspace>` says what differs |
| `src/gen/` | `proto/` | `pnpm generate` (not committed) |
| `src/keys/keycodes.gen.json` | ZMK `keys.h`, evaluated by the C compiler | `pnpm exec tsx dev/generate-keycodes.ts <zmk checkout> src/keys/keycodes.gen.json` |
| `fixtures/*.snapshot.json` | A connected keyboard | `pnpm snapshot <file>` |

## Firmware behavior the code works around

Found on hardware; each has a guard or a test, so check here before "simplifying" one away.

- The runtime input processor's get request leaves out `xy_swap_enabled` and
  `xy_to_scroll_enabled`. `RipApi.listProcessors` reads processors from the list
  notifications instead, and the fake reproduces the omission.
- A renamed layer is not counted as unsaved and is not undone by discard; an over-long name gets
  no answer at all (`StudioApi.setLayerName`, `KeyboardStore`).
- The dax gesture module keeps its devicetree defaults out of flash: it writes them into unset
  slots in memory after boot and again after a discard, from a work item. A read straight after a
  discard can see the slots empty for a moment (`loadGestures` in `test/keyboard-scenarios.ts` waits).
- Layer bitmasks in the runtime input processor, the combos and the gesture profiles count layer
  positions in keymap order, not layer ids.
- Studio notifications raised while no program holds the serial port open pile up in the firmware's
  256-byte transmit buffer, and the firmware waits forever once it is full, which stops the whole
  keyboard. So the app must turn gesture events off before it lets go of the port, and a firmware
  module must not notify at boot. The store does that on every disconnect (`FEATURE_RELEASE`), and the
  Gestures screen when it is left; closing the browser tab with the live view on does not. On macOS
  over USB a closed tab does not stop the keyboard: a notification raised while the port is closed is
  taken by the host and thrown away (one raised with the port closed never arrived when the port
  was opened again). The buffer fills when the USB link carries nothing at all, as at boot before a
  host configured it; a sleeping host was not tried. `dax6` leaves 108 bytes there at every boot
  (the default macro, raised by `zmk-feature-runtime-macro`).
- A macro from the devicetree has no record in flash until it is saved once, and reports unsaved
  from boot. A discard puts it back to its devicetree body only with `zmk-dax-modules` at `0379076`
  or later (`CONFIG_ZMK_DAX_MACRO_DEFAULTS`); older firmware leaves the edit in place and still
  clears the unsaved flag, and fails the macro-step scenario of the keyboard contract. A macro
  created at runtime and never stored is left as it is by either.
- The custom settings registry answers a failure with a sentence and no code. "Setting not found"
  is the only one `CustomSettingsApi.read` takes for a missing setting; the gesture screen walks
  keys until one is missing, so any other refusal read as missing would show fewer sets or gestures
  instead of an error.
- A settings reset reassigns behavior local ids. Never store a behavior id outside the keyboard;
  read it from the connected keyboard each time.
- With both halves on USB there are two `usbmodem` ports; only the central answers Studio RPC.
  Set `DAXIAL_PORT` for the device tools.
