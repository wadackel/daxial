# Vendored protobuf definitions

The wire format is owned by the firmware. Each directory pins the commit the
pilot firmware (dax6) is built against; update the copy and this table together.

| Directory | Upstream | Commit |
|---|---|---|
| `zmk-studio/` | `cormoran/zmk-studio-messages` (`proto/zmk/`) | `89b81d2e587fce807b668dff2a6967a40beef421` |
| `modules/cormoran/rsr/` | `cormoran/zmk-behavior-runtime-sensor-rotate` (`proto/cormoran/rsr/`) | `8b1125ed676c1f5e14145d217984f33d0ebdcef4` |
| `modules/dax/combo/` | `wadackel/zmk-dax-modules` (`proto/dax/combo/`) | `6e0455a1bcfead0ad041348850c3ab84c92dc1a1` |
| `modules/dax/system/` | `wadackel/zmk-dax-modules` (`proto/dax/system/`) | `6e0455a1bcfead0ad041348850c3ab84c92dc1a1` |
| `modules/dax/settings/` | `wadackel/zmk-dax-modules` (`proto/dax/settings/`) | `6e0455a1bcfead0ad041348850c3ab84c92dc1a1` |
| `modules/dax/macro/` | `wadackel/zmk-dax-modules` (`proto/dax/macro/`) | `6e0455a1bcfead0ad041348850c3ab84c92dc1a1` |

`*.options` files are nanopb size limits. The app does not compile them, but
they are the firmware-side maximums a request must stay within.

After the firmware's module revisions change, run `pnpm check:proto <firmware workspace>` (the
zmk-config checkout, after `west update`). It compares every file here with the one the firmware is
built from, and the commits above with what is checked out there.

Regenerate TypeScript with `pnpm generate`.
