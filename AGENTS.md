# daxial development guide

One web app that edits dax-series ZMK keyboards live over ZMK Studio RPC. The demo keyboard and
`fixtures/` are a dax6; the keyboard on USB is whichever dax the owner plugged in, and `pnpm identify`
names it. Firmware, sensor, devicetree and hardware work is about that keyboard and its
`wadackel/zmk-config-<name>`, not dax6 by default.

## Rules that are easy to break

- **The keyboard is the source of truth.** `KeyboardStore` shows only what the
  keyboard confirmed. Whether the keymap is unsaved is the firmware's answer
  (`check_unsaved_changes` and its notification), never the app's guess.
- **The store remembers only what the firmware cannot tell it**, and each thing
  it remembers is a copy of what the keyboard confirmed:
  - `pendingParts` (`pending` in the store's state): the features edited in
    this visit. The firmware has no way to say, across features, whether
    anything is unsaved, so every feature screen marks its own edits. Within
    a feature the firmware can answer: "not saved yet" on a macro is the
    keyboard's own `unsaved` for its slot.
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
  such as the combos, the gestures and the macro list (`sharedRead` in `src/app/features.ts`), is
  read once and kept until the next write; the store forgets that cache when a write starts. A write that
  bypassed the store would leave the screens showing what was read before it, and a read sent
  through `use` makes every screen read again.
- **What several screens show has one copy, the store's** (`shared` in its state). Every answer of
  a `sharedRead` goes there, whichever screen asked, and the store reads every `sharedRead` the
  keyboard carries at connect and after every save and discard. So a new one is kept current by
  defining it, and nothing hands a list from one screen to another. The copy outlives a write until
  the next answer replaces it. Only `useDeviceData` calls `store.read` (lint:
  `no-restricted-properties`); a copy a component reads for itself goes stale after a write, Save or
  Discard made elsewhere. A read that keeps no copy, such as listening for gesture events, says so
  in the comment that turns the rule off for its line. So does a request a screen sends every time
  it opens, without being asked, and the one that undoes it as the screen closes: the Trackball
  screen turning the speed reports on and off. A `use` there would clear what the error banner says
  each time the screen opens. A request the person asked for, and the one that undoes it as the
  screen closes (the Gestures screen's live view, a capture left waiting), stays a `use`.
- **Every write to the keyboard is RAM until saved**: the keymap, and every feature screen. No
  screen holds an edit back to write it later.
- **The pointer modes, the speed curves, the mouse layer, the encoder bindings and the gesture
  settings are RAM until saved, a reset included.** They are typed dax settings, listed and written
  through `dax_settings` by owner and key; a pointer mode is a slot of the `dax_pointer` owner, and
  the mouse layer and the base speed curves are settings of that owner (`mouse_layer_*`,
  `base_*_curve`, slot 0, part of no mode). The keys and their forms are at the top of
  `proto/modules/dax/settings/settings.proto`. The fake keyboard takes each owner's keys, forms
  and defaults from the snapshot it is seeded from (`settingsOwnersOf`; the encoder bindings from
  `encoderSettings`, with the counts the keyboard gives: daxs has one encoder, dax6 two); only what
  the firmware does with a value is code. A refusal carries a code (`DaxSettingsError.code`),
  never read from its sentence.
- **A speed is a curve in absolute units, not a ratio** (`src/subsystems/speed-curve.ts`): from the
  ball's speed in tenths of a cm/s to CPI, or to tenths of a scroll step per inch. A mode's
  `pointer_curve` and `scroll_curve` are empty while it leaves the speed to the other modes and
  the base curves. The graph draws the firmware's own interpolation (PCHIP, flat outside the
  points, the formula in settings.proto), checked against the firmware's cases in
  `speed-curve.test.ts`. The sensor's resolution is no setting: the firmware picks it from the
  highest point of every pointer curve. While the Trackball screen is open the keyboard reports the
  ball's speed (`DaxPointerApi`); the screen turns the reports off when it is left, and the store on
  every disconnect (`FEATURE_RELEASE`).
- **An encoder binding is a slot per layer id, sensor and direction**, not per layer position:
  the firmware plays a sensor by layer id. The slot is `(layer id × sensors + sensor) × 2 +
  direction` (`encoderSlot`), so added layers move no slot. The encoders list a turn for every layer
  id the firmware has, reserved ones included. The encoders are part of the keyboard the store keeps
  (`keyboard.encoders`), so the store reads them again after every write, reset, save and discard.
- **Combos are RAM until saved, a reset and a delete included.** Each slot is
  one record (keys, binding and name), and a save writes only the records that
  changed. The keyboard resolves a stored binding when the combo is read, so a
  binding saved before a restart is still there after it.
- **Macros are RAM until saved, creating, renaming and deleting one included.**
  A macro lives in a fixed slot, the number a key plays, so a rename keeps
  whatever plays it. A slot nothing was written to shows its devicetree
  default. A macro that comes with the devicetree cannot be deleted; once
  edited it can be reset, which also waits for Save.
  A refusal carries a code (`DaxMacroError.code`), never read from its sentence.
- **Pointer modes are RAM until saved, making, renaming and deleting one included.** A mode is a
  fixed slot, the number `&dax_mode_hold` and `&dax_mode_toggle` call, so a rename keeps every call.
  A slot without a name is free: naming it makes a mode, and resetting every key of a slot made at
  runtime deletes it. A mode the devicetree names cannot be deleted, only reset. The keyboard refuses
  a name another mode shows or the devicetree gives another mode; `nameProblem` says the same first.
  A mode is named, never numbered: the store keeps the names (`keyboard.modes`) from the shared read
  `pointerModeList`, as it keeps the macros', and a binding that calls one shows and chooses it by
  name (`isModeSlot`). With each name it keeps whether the mode is always on, so a binding switched
  to call a mode starts on the first that is not. A keyboard that would not list its modes at connect (the read failed, or
  answered a problem) is the macros' exception: `keyboard.modes` is null, the connect says why in
  the error banner, and a mode shows its number until the names arrive. An encoder turn or a gesture
  is offered only the toggle (`tapOnly` on `BindingEditor`).
- **Every layer setting names layers by id**: a combo's layer mask, a pointer mode's layers, a
  gesture set's layers, the mouse layer. A setting then stays with its layer when layers move, are
  deleted or are added.
- **Layers are added, deleted, moved and duplicated in RAM until saved** (`KeyboardStore.addLayer`,
  `duplicateLayer`, `moveLayer`, `removeLayer`). The layer with id 0 is ZMK's default layer and stays
  first: a key press looks no lower than it. The firmware adds the reserved layer with the lowest
  free id and leaves what that id held, so a layer is named, its keys set to fall through and its
  encoder turns reset as it is added. A layer is deleted only while nothing uses it (`layerUses`):
  the next layer added takes its id, and whatever still named the id would name that one.
- **No per-keyboard branches in `src/`.** Name, serial, layout, behaviors and
  custom subsystems all come from the connected keyboard. A custom subsystem
  is addressed by identifier; its index differs per build and is resolved in
  `DeviceSession`.
- **Nothing under `src/` imports `dev/`.** `dev.html` is the only entry that
  adds the hardware bridge, and it is not a build entry.
- **Do not copy code from `cormoran/dya-studio`** (AGPL-3.0). Its protocol
  libraries and the `.proto` files are MIT; the app is not.
- `key_position` and a layer id are narrowed to `uint8` by the firmware before its bounds
  check, so a position of 256 + n edits key n and a layer id of 256 + n names layer n.
  `StudioApi.setLayerBinding` and `setLayerName` reject such values; keep that guard.
- ZMK publishes no metadata for parameterless behaviors (`&trans`, `&none`,
  ...) nor for pointer behaviors (`&mmv`, `&msc`). `src/keymap/params.ts` and
  `two-axis.ts` recognize them by the names ZMK gives them.

## How the screens are built

The look was settled in issue #12: borderless white panels on a tinted ground ("Soft"), the Indigo
mist palette, Manrope for the interface and JetBrains Mono for key names and numbers.

- **Every screen is the same three parts**: a rail on the left (what you choose among), the main
  area (the thing itself) and an inspector on the right (the editor of what is selected). A
  screen's root is `<Body>` from `src/ui/kit.tsx`. Settings that apply to everything on a screen are
  an item in the rail, never a form under the list.
- **A narrow window lays the side panels over the main area** instead of squeezing it: below
  1100 px the inspector comes in from the right, and below 720 px the rail from the left. Once both are laid over, only one shows: the open rail hides the
  inspector until it closes. Closing one only hides it; what is selected stays selected. The buttons
  that bring them back are in `ScreenHead`; a main area without one places `PanelToggle` itself, or
  a narrow window leaves no way to its rail. A field that takes the heading's place, such as a
  rename, is `ScreenHead`'s `editor`, so the buttons stay. An inspector opens again when its
  `selection` changes, so pass a string or a number there, never an array or an object built in
  the render.
- **A panel laid over the main area is a drawer** (`useDrawer` in `kit.tsx`): the main area under
  it is inert, so it is out of the Tab order and a click there only closes the panel; Escape closes
  it too. Opening moves the focus into it, closing gives the focus back to what had it, and the
  buttons say Show or Hide. The rail's button stays live above the open rail. A screen's own Escape
  waits while a drawer is open: the screen's root carries `data-drawer` then, as the keymap's
  selection checks. `ScreenHead`'s `editor` closes a drawer so its field can take the focus, and a
  dialog that gives the focus back to something a drawer covers gives it to the drawer (`reachable`).
  An element the user must see, such as the field that kept a Save back, asks the drawers with
  `reveal`, which `useDrawer` answers: the drawer that hides it opens, or the one over it closes,
  and it takes the focus.
- **375 px is the narrowest window the app supports**: at that width nothing overflows, is cut off
  or overlaps, though it need not look polished. A legend or a label too long for its place ends in
  an ellipsis, as on the small keys of the keymap and the combo key picker. Below 375 px (320 px
  included) is not a target. `pnpm build && pnpm check:layout`, which CI runs, opens every screen
  at 375 × 800 and 599 × 800 with its list and its inspector laid over, and fails on a page or panel
  that scrolls sideways, content or text cut off at a panel or the window, or a placeholder too long
  for its box. It also makes a mode with the longest name the keyboard takes, with nowhere to break
  it, and looks at its screen and at a key that calls it. A screen whose inspector waits for a
  selection needs one in `SELECT` in `dev/layout-check.ts`. It sees no overlap and no missing button:
  look at those yourself.
- **A screen changes what it shows through the `write` that `useDeviceData` returns.** It reads the
  data again after the write, refused or not, so a screen cannot forget to. For a `sharedRead` it
  shows the store's copy, which every other screen shows too. Only a request that
  changes nothing a screen reads, such as turning gesture events on, goes to `store.use` directly;
  one the screen sends every time it opens goes to `store.read`, as above.
- **A write carries the change, not the record the screen showed.** The binding editor hands out
  an edit (`BindingEdit`), and a gesture, a combo, a key or an encoder turn is changed from what the
  keyboard holds when the write runs: the data `write` hands its operation, `store.editKeyBindings`,
  `store.editEncoderBinding`. What the screen showed may be older (a write still queued, a draw on
  the trackball) or another key's. A macro step is still written whole, as shown: its editor
  hands out the whole step rather than an edit.
- **Use the parts in `src/ui/kit.tsx`** (`Body`, `Rail`, `Inspector`, `ScreenHead`, `Section`,
  `NumberField`, `TextField`, `Switch`, `LayerPicker`, `SelectField`, `Segmented`, `Kbd`,
  `EmptyNote`, `ResetButton`) and the classes in the components block of `src/index.css`. One-off
  spacing is a Tailwind utility; a new look is a new class there.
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
- **Layers are picked with `LayerPicker`**, by name, in keymap order. Bit n of its mask is the layer
  with id n, as in every bitmask in the firmware. A layer is shown by its label (`layerLabels` on a screen,
  `layerLabelsOf` elsewhere), never its raw name: two layers can share a name (a rename here or in ZMK Studio allows it), and the label
  then adds the position, "Dup (1)".
- **Keyboard use**: screen shortcuts are window listeners that stand down while a text box has
  focus or a dialog is open, so they work when nothing has focus. A single letter or digit is a
  shortcut only under those conditions. Add a new shortcut to the list in `src/ui/shortcuts.ts` as
  well, with a check in `src/ui/shortcuts-list.test.tsx`, which presses every line of that list
  with the keys it shows, a line under Everywhere on every screen.
- **A focused control in a screen (inside its `Body`) that goes away or is switched off keeps the
  focus** through `useFocusKeeper` (`src/ui/focus-keeper.ts`). After a key, the focus goes to
  what was mounted in the control's place, as a field whose `key` changed, or else to the
  nearest control left in the control's panel. If the panel has none, it goes to what the
  main area or the rail has selected, or to the button that shows a hidden rail. A target a
  drawer covers is reached through the drawer (`reachable`). After a press with a pointer, the
  focus stays where the press left it. Dialogs, the top bar and the error banner get no stand-in,
  and neither does a whole screen being replaced. A dialog gives the focus back through the
  function `useFocusKeeper` returns, once the key that closed it is up: a control that went while
  the dialog was open gives way to its stand-in. A control anywhere outside a dialog that was
  switched off only while the keyboard was busy, the top bar's included, gets the focus back. A
  screen that knows a better place, as after a delete, moves the focus before the keeper's frame:
  at once, in an effect, or in an animation frame asked for in its event handler. A frame asked
  for later must focus without checking where the focus is.
- **After a Delete, the rail selects the next row**, or the previous one when the deleted row was
  the last, and the focus goes to that row; after making something (a mode, a macro, a combo), the
  focus goes to its row. Every screen with Delete does this, with `rowAfterDelete` and
  `useFocusRailRow` from `src/ui/rail-focus.ts`. A rail a narrow window hides gives the focus to
  its button, or to the inspector while that is laid over the button (`reachable`).
- **A key is marked unsaved when it differs from `savedKeymap`**, the keymap as last known saved.
  While that is null no key is marked: the keyboard only says whether anything is unsaved.
- **Two sentences say when a change lasts**, word for word, wherever a screen says it: "Applies at
  once. Save keeps it after a restart." for edits that wait for Save, and "Stored for good as soon
  as it is written. Discard does not undo it." for the ones the keyboard stores itself. No screen
  has an edit of the second kind now.
- **An action the keyboard would store at once asks first**: Discard could not undo it. No screen
  has such an action now. After one, the screen calls `store.clearPending` if nothing of its own is
  left in RAM only, so the save state does not claim changes that are already stored. A layer
  rename is the named exception: the firmware cannot clear a name once set, so Discard leaves the
  name given to an unnamed layer, but a restart drops it, so the rename does not ask. Its field
  says a name cannot be cleared once set, and Discard says which names stayed.
- **A text or number field never applies what it shows as wrong**: a refused text or number stays
  with its reason, Escape puts the real value back, and a value that changes from outside (a
  discard, a reset) replaces what was left in the field. Every Reset is `ResetButton`, which tells
  the fields once the reset is over, even when it left their values as they were. The save
  shortcut first applies a field that is being typed, and does not save if the field or the
  keyboard refused it. No Save (the button, the command, the leaving dialog) goes through while a
  field shows a value it refused: a field says so with `aria-invalid`, which `Workspace` looks for,
  and the focus goes to that field. Every Discard (the button, the shortcut, the command) goes
  through `discard()` in `Workspace`, which first drops what is being typed in a field, as Escape
  would, so leaving the field afterwards writes nothing. Opening the commands leaves the field,
  which applies it as any other way of leaving does, so the command has nothing typed to drop.
  These paths only see what a field reports, so a field reads exactly what it shows: no `<input>`
  type the browser rewrites (`type="number"` reports "1e" as empty). `pnpm lint` refuses that, a
  Reset of a screen's own, and a Save or Discard around `save()` and `discard()`
  (`dev/lint-plugin.ts`).
- **A macro is named, never numbered**: a binding that plays one shows and chooses it by name
  (`macros` on `BindingEditor`, `isMacroSlot` in `params.ts`). The store keeps the names
  (`keyboard.macros`), taken from each answer of the shared macro list (`macroList`), so the macros
  screen's own reads and the store's after every save and discard both reach every screen. The one
  exception is a keyboard that would not list its macros at connect: `keyboard.macros` is null, the
  connect says why in the error banner, and a macro shows its number until the names arrive.
- **No hidden element may stretch the page.** A visually hidden element is absolutely placed, so
  every panel that scrolls is `position: relative` (see `index.css`). After a change, check
  `document.documentElement.scrollHeight === innerHeight` with a long inspector open.
- **Arrows work where there is a list or a grid**: Up and Down in a `Rail` select the neighbor,
  passing over a row that opens a field rather than selects (`aria-expanded`, as "+ New mode"),
  and the encoder table moves by cell, Up and Down passing over a turn the keymap sets. On the
  keymap they move across keys except while the focus is in the rail. A `Segmented` is a radio
  group: one Tab stop, and the arrows move the choice.

## Verifying a change

Run all three; each sees something the others cannot.

1. `pnpm lint && pnpm test` — types, lint and logic, and the keyboard
   contract (`test/keyboard-scenarios.ts`) against the fake keyboard. `pnpm lint`
   is the type check as well: oxlint checks the types with tsrs, and fails on a
   warning too.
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

A change under `.github/` also runs `jactionlint` (pinned in `mise.toml` with the shellcheck it
uses; CI runs it when a workflow, `dependabot.yaml`, `mise.toml` or `mise.lock` changes) and, when it
adds or changes a `uses:`, `gh actions-lock` to update `actions.lock`, which jactionlint checks as
well.

When a change alters what the fake keyboard must do, change
`test/keyboard-scenarios.ts` first and make both the fake and the hardware run
pass; a fake that drifts from the firmware hides bugs. The contract covers what
can be changed in RAM and discarded, and, with `DAXIAL_FLASH_WRITES=1`, what a
save keeps across a restart (the hardware run reboots the keyboard over
`dax_system`). What a keyboard has (its keymap, its settings' forms and defaults, its macros and
combos) is never typed into the fake: the fake and the demo play `fixtures/<keyboard>.snapshot.json`,
and the contract fails on a keyboard that no longer declares what its snapshot records.

To put a new firmware on the keyboard without its bootloader key, run `pnpm flash <file.uf2>` (the
keyboard name the UF2 is for comes from its file name; `--keyboard` overrides it), and to restart it,
`pnpm flash --restart --keyboard <name>`. Both need `dax_system` in the firmware already on the
keyboard, and only the half with the Studio port is written. The serial port must be free, as for
`pnpm test:device`.

After editing the dax6 keymap or firmware, refresh the seed with the dax6 on USB:
`pnpm snapshot fixtures/dax6.snapshot.json`. It refuses to overwrite a snapshot of another keyboard.
It records the keymap and what the keyboard's subsystems list: the settings' forms and defaults
(not what was written to them), every macro and combo with its source, and their limits. A macro or
combo edited or created on the keyboard is recorded as it is, and the published demo shows it (a
text macro holds what it types); the command lists each one it wrote. Read that list before
committing the fixture.

To check something that needs a hand on the keyboard (gesture recognition, drawing a pattern), run
`pnpm exec tsx dev/watch-gestures.ts` and read what the keyboard reports while the person draws.

## Conventions

- Everything in this repository is written in English: code, comments, commit messages, documents
  and issue text.
- Decisions that need the owner go to GitHub issues in this repository, not into the code.
- A finished change is shipped without asking: push a branch, open a pull request, and once its
  checks pass, squash-merge it.

## Vendored and generated files

| Path | Source | Update with |
|---|---|---|
| `proto/` | See `proto/README.md` for upstream commits | Copy from the firmware workspace, update the table. `pnpm check:proto <firmware workspace>` says what differs |
| `src/gen/` | `proto/` | `pnpm generate` (not committed) |
| `src/keys/keycodes.gen.json` | ZMK `keys.h`, evaluated by the C compiler | `pnpm exec tsx dev/generate-keycodes.ts <zmk checkout> src/keys/keycodes.gen.json` |
| `fixtures/*.snapshot.json` | A connected keyboard | `pnpm snapshot <file>` |
| `dist/readme/*.png` (the README's pictures, not committed) | The built app on the demo keyboard | `pnpm build && pnpm readme-images` |
| `mise.lock` | The tools in `mise.toml`, with their checksums for linux-x64 (CI) and macos-arm64 | `mise install` after changing `mise.toml`; CI installs with `--locked` and fails on a missing entry. Never `mise lock --upgrade`: CI's mise is at least 7 days old and may not read a newer lockfile format |

CI renders the README's pictures on every change and publishes them to GitHub Pages with the app,
where the README links them. When a screen no longer reaches the state a picture shows (the key, the
encoder turn, the gesture or the macro step `dev/readme-images.ts` selects), CI fails: change the
script in the same change.

## Firmware behavior the code works around

Found on hardware; each has a guard or a test, so check here before "simplifying" one away.

- A renamed layer is not counted as unsaved and is not undone by discard; an over-long name gets
  no answer at all (`StudioApi.setLayerName`, `KeyboardStore`).
- Studio notifications raised while no program holds the serial port open pile up in the firmware's
  256-byte transmit buffer, and the firmware waits forever once it is full, which stops the whole
  keyboard. So the app must turn gesture events and speed reports off before it lets go of the port,
  and a firmware module must not notify at boot. The store does that on every disconnect
  (`FEATURE_RELEASE`), and the Gestures and Trackball screens when they are left; closing the browser tab with the live view on does not. On macOS
  over USB a closed tab does not stop the keyboard: a notification raised while the port is closed is
  taken by the host and thrown away (one raised with the port closed never arrived when the port
  was opened again). The buffer fills when the USB link carries nothing at all, as at boot before a
  host configured it; a sleeping host was not tried. The dax modules raise nothing at boot; the
  runtime macro module they replaced left 108 bytes there on `dax6` at every boot (its default macro).
- A settings reset reassigns behavior local ids. Never store a behavior id outside the keyboard;
  read it from the connected keyboard each time.
- The combo subsystem refuses a request for one empty slot with a sentence and no code, which cannot
  be told from any other refusal. The app reads combos only from the list of every slot
  (`RuntimeComboApi.listSlots`), which leaves an empty slot out, and refuses a keyboard with more
  slots than one list holds (16) rather than show the rest as free.
- A keyboard on USB can list two `usbmodem` ports, and only one answers Studio RPC. The device
  tools ask each port and take the one that answers (`findStudioPort`); set `DAXIAL_PORT` only when
  two keyboards answer.
