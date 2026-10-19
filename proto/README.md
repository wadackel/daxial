# Vendored protobuf definitions

The wire format is owned by the firmware. Each directory pins the commit the
pilot firmware (dax6) is built against; update the copy and this table together.

| Directory | Upstream | Commit |
|---|---|---|
| `zmk-studio/` | `cormoran/zmk-studio-messages` (`proto/zmk/`) | `89b81d2e587fce807b668dff2a6967a40beef421` |
| `modules/cormoran/rsr/` | `cormoran/zmk-behavior-runtime-sensor-rotate` (`proto/cormoran/rsr/`) | `8b1125ed676c1f5e14145d217984f33d0ebdcef4` |
| `modules/cormoran/rip/` | `cormoran/zmk-module-runtime-input-processor` (`proto/cormoran/rip/`) | `decf628d7ce5ed95b520c650824c28ea9de649c1` |
| `modules/dax/combo/` | `wadackel/zmk-dax-modules` (`proto/dax/combo/`) | `430efd3532da08377235d8aed7cdba3f5907ca99` |
| `modules/dax/system/` | `wadackel/zmk-dax-modules` (`proto/dax/system/`) | `430efd3532da08377235d8aed7cdba3f5907ca99` |
| `modules/cormoran/runtime_macro/` | `cormoran/zmk-feature-runtime-macro` (`proto/cormoran/runtime_macro/`) | `38530962eb7061b60efcb98e84585cfb1f0cb6de` |
| `modules/cormoran/zmk/custom_settings/` | `cormoran/zmk-feature-custom-settings` (`proto/cormoran/zmk/custom_settings/`, without the split relay messages) | `c6a7fef3a3be3d3ace5de9a4b0628c6418cd1f3f` |

`*.options` files are nanopb size limits. The app does not compile them, but
they are the firmware-side maximums a request must stay within.

After the firmware's module revisions change, run `pnpm check:proto <firmware workspace>` (the
zmk-config checkout, after `west update`). It compares every file here with the one the firmware is
built from, and the commits above with what is checked out there.

Regenerate TypeScript with `pnpm generate`.
