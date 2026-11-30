# Vendored protobuf definitions

The wire format is owned by the firmware. Each directory pins the commit the
dax keyboards' firmware (`wadackel/zmk-config-<name>`) is built against; update
the copy and this table together.

| Directory | Upstream | Commit |
|---|---|---|
| `zmk-studio/` | `cormoran/zmk-studio-messages` (`proto/zmk/`) | `89b81d2e587fce807b668dff2a6967a40beef421` |
| `modules/dax/combo/` | `wadackel/zmk-dax-modules` (`proto/dax/combo/`) | `1e812e09f2d43ec758d25b354679a6641e2b9cf9` |
| `modules/dax/system/` | `wadackel/zmk-dax-modules` (`proto/dax/system/`) | `1e812e09f2d43ec758d25b354679a6641e2b9cf9` |
| `modules/dax/settings/` | `wadackel/zmk-dax-modules` (`proto/dax/settings/`) | `1e812e09f2d43ec758d25b354679a6641e2b9cf9` |
| `modules/dax/macro/` | `wadackel/zmk-dax-modules` (`proto/dax/macro/`) | `1e812e09f2d43ec758d25b354679a6641e2b9cf9` |

`*.options` files are nanopb size limits. The app does not compile them, but
they are the firmware-side maximums a request must stay within.

After the firmware's module revisions change, run `pnpm check:proto <firmware workspace>` (the
zmk-config checkout, after `west update`). It compares every file here with the one the firmware is
built from, and the commits above with what is checked out there.

Regenerate TypeScript with `pnpm generate`.
