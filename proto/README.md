# Vendored protobuf definitions

The wire format is owned by the firmware. Each directory pins the commit the
pilot firmware (dax6) is built against; update the copy and this table together.

| Directory | Upstream | Commit |
|---|---|---|
| `zmk-studio/` | `cormoran/zmk-studio-messages` (`proto/zmk/`) | `89b81d2e587fce807b668dff2a6967a40beef421` |
| `modules/dax/combo/` | `wadackel/zmk-dax-modules` (`proto/dax/combo/`) | `4751585588c33bc5e95b9e4ba854920d4ae7997d` |
| `modules/dax/system/` | `wadackel/zmk-dax-modules` (`proto/dax/system/`) | `4751585588c33bc5e95b9e4ba854920d4ae7997d` |
| `modules/dax/settings/` | `wadackel/zmk-dax-modules` (`proto/dax/settings/`) | `4751585588c33bc5e95b9e4ba854920d4ae7997d` |
| `modules/dax/macro/` | `wadackel/zmk-dax-modules` (`proto/dax/macro/`) | `4751585588c33bc5e95b9e4ba854920d4ae7997d` |

`*.options` files are nanopb size limits. The app does not compile them, but
they are the firmware-side maximums a request must stay within.

After the firmware's module revisions change, run `pnpm check:proto <firmware workspace>` (the
zmk-config checkout, after `west update`). It compares every file here with the one the firmware is
built from, and the commits above with what is checked out there.

Regenerate TypeScript with `pnpm generate`.
