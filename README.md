<p align="center">
  <a href="https://wadackel.github.io/daxial/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://wadackel.github.io/daxial/readme/logo-dark.png">
      <img src="https://wadackel.github.io/daxial/readme/logo-light.png" alt="daxial" width="135">
    </picture>
  </a>
</p>

<h3 align="center">Change what your keyboard does while you use it.</h3>

<p align="center">
  A browser app that edits a ZMK keyboard live over ZMK Studio: its keymap, encoders, trackball,
  gestures, combos and macros. Nothing to build, nothing to flash.
</p>

<p align="center">
  <a href="https://wadackel.github.io/daxial/"><b>Open daxial</b></a>
  &nbsp;·&nbsp;
  <a href="#firmware"><b>Set up the firmware</b></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://wadackel.github.io/daxial/readme/hero-dark.png">
    <img src="https://wadackel.github.io/daxial/readme/hero-light.png" alt="The Keymap screen: the Space key is selected and its Mod-Tap binding is open in the editor">
  </picture>
</p>

## What you can change

<table>
  <tr>
    <td width="50%">
      <img src="https://wadackel.github.io/daxial/readme/keymap.png" alt="The Keymap screen">
      <p><b>Keymap</b><br>Pick a key and press the one you want. Tap-hold, layers and modifiers included.</p>
    </td>
    <td width="50%">
      <img src="https://wadackel.github.io/daxial/readme/encoders.png" alt="The Encoders screen">
      <p><b>Encoders</b><br>What each turn does, for every layer and both directions.</p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="https://wadackel.github.io/daxial/readme/trackball.png" alt="The Trackball screen">
      <p><b>Trackball</b><br>Speed, direction, scrolling and the sensor's resolution.</p>
    </td>
    <td width="50%">
      <img src="https://wadackel.github.io/daxial/readme/gestures.png" alt="The Gestures screen">
      <p><b>Gestures</b><br>Draw a shape on the trackball to press a key, or to run any other binding.</p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="https://wadackel.github.io/daxial/readme/combos.png" alt="The Combos screen">
      <p><b>Combos</b><br>Keys pressed together, with their own layers and timing.</p>
    </td>
    <td width="50%">
      <img src="https://wadackel.github.io/daxial/readme/macros.png" alt="The Macros screen">
      <p><b>Macros</b><br>Named steps of taps, waits and text, played by a key, a combo or a gesture.</p>
    </td>
  </tr>
</table>

## Live until you keep it

Every change reaches the keyboard at once and stays in its memory until you choose **Save**.
**Discard** puts back what was last saved, and so does a restart.

## Get started

1. Open [daxial](https://wadackel.github.io/daxial/) in Chrome or Edge. It talks to the keyboard
   over Web Serial, which other browsers do not have.
2. Plug the keyboard's central half in over USB. On a dax keyboard that is the half with the
   trackball. With both halves plugged in the browser lists two ports; only the central answers.
3. Choose **Connect over USB**.

No keyboard at hand? Choose **Open the demo keyboard** on the same page: a simulated dax6 whose
changes are lost on reload.

## Firmware

daxial is made for the dax keyboards and checked against their firmware, for example
[zmk-config-dax6](https://github.com/wadackel/zmk-config-dax6). It needs ZMK Studio from the
[cormoran/zmk](https://github.com/cormoran/zmk) fork (`main+custom-studio-protocol`). A screen appears
when the firmware carries the module behind it:

| Screen | Firmware module | Custom subsystem |
|---|---|---|
| Keymap | ZMK Studio itself | - |
| Encoders | [zmk-dax-modules](https://github.com/wadackel/zmk-dax-modules) | `dax_encoder` and `dax_settings` |
| Trackball | zmk-dax-modules | `dax_pointer`, `dax_trackball` (the sensor CPI) and `dax_settings` |
| Gestures | zmk-dax-modules | `dax_gesture` and `dax_settings` |
| Combos | zmk-dax-modules | `dax_combo` |
| Macros | zmk-dax-modules | `dax_macro` |

Other keyboards running ZMK Studio have not been tried.

## Development

daxial is a personal project, published for reference. No support is promised, and issues and pull
requests may go unanswered.

The commands, the layout of the code and how a change is checked against a real keyboard are in
[docs/development.md](docs/development.md).

## Acknowledgements

- [ZMK](https://zmk.dev/) and ZMK Studio, whose RPC protocol daxial speaks.
- [cormoran](https://github.com/cormoran)'s ZMK fork and
  [zmk-studio-messages](https://github.com/cormoran/zmk-studio-messages), whose custom Studio
  subsystems the dax modules are built on.

## License

MIT, see [`LICENSE`](LICENSE). The vendored protobuf definitions under `proto/` keep the licenses
that come with them.
