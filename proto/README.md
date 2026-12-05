# Vendored protobuf definitions

The wire format is owned by the firmware. Each directory records the upstream
commit its files were copied from, a commit on that repository's default branch.

| Directory | Upstream | Commit |
|---|---|---|
| `zmk-studio/` | `cormoran/zmk-studio-messages` (`proto/zmk/`) | `89b81d2e587fce807b668dff2a6967a40beef421` |
| `modules/dax/combo/` | `wadackel/zmk-dax-modules` (`proto/dax/combo/`) | `e65825f5e6bc91053c765e561aa89ad18dafcd46` |
| `modules/dax/system/` | `wadackel/zmk-dax-modules` (`proto/dax/system/`) | `e65825f5e6bc91053c765e561aa89ad18dafcd46` |
| `modules/dax/settings/` | `wadackel/zmk-dax-modules` (`proto/dax/settings/`) | `e65825f5e6bc91053c765e561aa89ad18dafcd46` |
| `modules/dax/macro/` | `wadackel/zmk-dax-modules` (`proto/dax/macro/`) | `e65825f5e6bc91053c765e561aa89ad18dafcd46` |

`*.options` files are nanopb size limits. The app does not compile them, but
they are the firmware-side maximums a request must stay within.

To take new definitions, run `pnpm sync:proto <upstream> [commit]` (the default branch's head
when no commit is given). It copies the files here from that commit and records it above.
`pnpm check:proto`, which CI runs, fails when a file differs from its upstream at the recorded
commit or that commit is not on the default branch; the fix is `pnpm sync:proto` from a merged
commit.

Regenerate TypeScript with `pnpm generate`.
