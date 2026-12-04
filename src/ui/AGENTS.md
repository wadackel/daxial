# Screens

The look was settled in issue #12: borderless white panels on a tinted ground ("Soft"), the Indigo
mist palette, Manrope for the interface and JetBrains Mono for key names and numbers.

- **A screen is a rail, a main area and an inspector**: the rail holds what you choose among, the
  main area the thing itself, the inspector the editor of what is selected. Its root is `<Body>`
  and its main area `<Main>`, from `kit.tsx`. Settings that apply to everything on a screen are an
  item in the rail, never a form under the list. A field that takes the heading's place, such as a
  rename, is `Main`'s `editor`.
- **Use the parts in `kit.tsx`** and the classes in the components block of `src/index.css`.
  One-off spacing is a Tailwind utility; a new look is a new class there.
- **375 px is the narrowest window the app supports**: nothing overflows, is cut off or overlaps,
  though it need not look polished. Below 375 px is not a target. `pnpm build && pnpm check:layout`
  sees overflow and cut-off text, not overlap or a missing button: look at those yourself.
- **What a screen holds of its own ends at a Save or a Discard** (a draft, a half-made choice, an
  undo of a removal): hold it with `useUntilSettled`.
- **A write carries the change, not the record the screen showed**: change what the keyboard holds
  when the write runs (the data `write` hands its operation, `store.editKeyBindings`,
  `store.editEncoderBinding`). What the screen showed may be older or another key's. Only a request
  that changes nothing a screen reads goes to `store.use` directly.
- **An icon-only button carries an `aria-label`, and a `title` that says the same.**
- **The accent color means three things only**: selected, focused, not saved (plus the one filled
  button, and a control's set value: a switch that is on, the filled part of a slider). Membership,
  such as a key that belongs to a combo, is ink. The logo mark and the home graphic are brand, not
  interface, and use the accent outside that rule.
- **Nothing the firmware spelled for itself is shown raw.** `humanize` turns `encoder_left` into
  words; key positions are shown as their legends; a number's unit sits inside its control.
- **Layers are picked with `LayerPicker`** and shown by their label (`layerLabels` on a screen,
  `layerLabelsOf` elsewhere), never their raw name: two layers can share a name.
- **Keyboard use**: a single letter or digit is a shortcut only while no text box has focus and no
  dialog is open. Add a new shortcut to the list in `shortcuts.ts`.
- **Focus**: a screen that knows a better place than `useFocusKeeper` would pick, as after a
  delete, moves the focus before the keeper's frame: at once, in an effect, or in an animation frame
  asked for in its event handler. A frame asked for later must focus without checking where the
  focus is. After a Delete the rail selects and focuses the next row (`rowAfterDelete` and
  `useFocusRailRow` in `rail-focus.ts`); after making something, the focus goes to its row.
- **A screen says when a change lasts with one of the two sentences in `lasting.test.ts`.**
- **An action the keyboard would store at once asks first**, since Discard could not undo it; none
  exists now. A layer rename is the exception: the firmware cannot clear a name once set, but a
  restart drops it, so the rename does not ask.
