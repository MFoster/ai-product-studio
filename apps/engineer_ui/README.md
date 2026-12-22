# Studio inventory

A local Next.js / TypeScript review application backed directly by the studio
filesystem. No database, copied product assets, or generated inventory is needed.

## Run locally

Requires Node.js 22.18+ and npm. From the repository root:

```bash
npm ci
npm run dev
```

Open http://127.0.0.1:3000. The development and production servers bind to
loopback by default. To run a production build:

```bash
npm run build
npm start
```

By default the studio root is two levels above the `apps/engineer_ui` working
directory. npm workspace commands run scripts from that directory. To
review another studio, set the server-side `APS_STUDIO_ROOT` environment variable
to its absolute path. It must contain `config/studio.yaml` and `product-line/`.
The CLI also uses this variable, unless `--root` is specified. Restart the
server after changing the environment.

This is a **trusted local review tool, not an authenticated public service**.
Do not expose it directly to the internet or an untrusted network. Asset downloads
and document previews can contain private product information.

## Review features

- Overview with live product/asset counts, recent products, and inventory findings.
- Navigable product lines with variant and collection manifests.
- Search and product-line, variant, and workflow-stage filters.
- Product specifications, workflow history, approvals, and blockers.
- Canonical product brief rendered as safe Markdown, latest-version imagery,
  recorded five-stage progress, and actionable shared APS gate requirements.
- Version-bound advancement, passed/failed physical evidence, and confirmed
  immutable release creation. Writes are enabled on localhost by default;
  set `APS_UI_READ_ONLY=1` to disable them and restart the server.
  Print results require an explicit passed/failed choice and evidence reference.
  Release identifiers may include dots, underscores, and hyphens, such as `1.0.0`.
  Select the active design with `aps workflow select-version PRODUCT VERSION`;
  fresh selection does not inherit legacy success. Explicit legacy mapping requires
  `--bind-legacy --approval REF`.
- JSON/YAML reports as expandable readable fields or original source text.
- Image galleries with full-size previews and downloads.
- Timestamped catalog photography is prioritized on product cards and at the
  front of galleries; hero/rear/detail order is consistent across the catalog.
  The dashboard and attention page show products still missing catalog photos,
  without treating reference artwork as new photography.
- Interactive ASCII/binary STL previews using React Three Fiber, Drei, and
  Three.js, with orbit/pan/zoom, axis views, auto-framing, wireframe, and a grid.
- Models default to the latest explicitly ordered `versions.yaml` design, with
  primary product cards, expandable older designs, and separate coupon groups.
  Each version owns its independently named complete STL set; preserved migration
  originals listed in `archived_assets` are not duplicate browse entries.
  Unmapped export STLs remain visible and produce warnings, even when their paths
  suggest diagnostics or their inventory marks them ineligible for release:
  classify each by explicit group ownership or archival instead. Review STLs and
  archived exports remain inspectable evidence, not offered models.
  Named groups and physical parts show quantities, revision,
  material/color metadata, package layout, and complete-group 3MF downloads.
  URL-backed version, group, material, and search filters preserve shareable views.
- Opening a group prefers its authored assembly render, then a clearly labeled
  component layout; absent imagery retains interactive component inspection.
  Individual
  part STLs remain one click away, with a link back to the complete model.
- Searchable assets with kind, size, inventory status, recorded hash, and download.
- Explicit on-demand streaming SHA-256 verification against `assets.yaml`.
- Missing files, size mismatches, untracked assets, malformed manifests, duplicate
  records, unsafe paths, and parent registry discrepancies remain visible.

Catalog metadata is read on each navigation or browser refresh; it is not watched
or polled. Dashboard recent ordering uses filesystem modification times; design
version ordering uses only explicit manifest order, not dates or filenames.
Hidden files and symlink directories are excluded. Individual asset symlinks
cannot escape the studio root. File downloads stream rather than buffer large
Blender or 3MF assets. Active content such as HTML and SVG is download-only.
Readable documents have a 4 MB limit; larger documents remain downloadable.
STL files can be opened from the Models tab or an asset's preview link. Geometry
is loaded only when selected, and dimensions assume millimeters because STL
does not encode units. Centering in the browser does not change source assets
or rescale geometry. Previews require WebGL 2 and are limited to 64 MB to bound
browser memory use. Invalid files, loading failures, and lost WebGL contexts
show explicit errors with a retry action; downloads remain available.
3MF and Blender files are downloaded for inspection in native applications.

Model groups come from authoritative `groups.yaml`, compared with the
`assets.yaml.groups` snapshot. Stale or invalid definitions, missing references,
and disagreements between recorded mesh hashes remain visible. If only a snapshot
exists, it is shown with a warning; invalid authoritative definitions never
silently fall back to it. Ungrouped STLs remain browsable, with version labels
inferred from `vNNN` filename/path segments (or shown as unversioned). Membership
is never inferred from filenames. Each preview still shows **one mesh**, tinted
with its declared material color when available, not an assembled or sliced group.

Group images are explicitly associated in `review/group-previews-<fingerprint>.json`
(legacy timestamp reports remain readable). Each record includes the full group
snapshot, an image path/SHA-256 and dimensions. `kind: authored-assembly` requires
report-level source path/hash. `kind: component-layout` requires exact current
mesh hashes and matching inventory records, without inventing source placement.
The loader prefers valid authored imagery, compares snapshots and inventory,
and tries prior candidates when a newer report is invalid. It never substitutes
an older version's hero for the latest version. An invalid explicit `primary_image`
remains an actionable finding even when a valid current group image is displayed.
A failed image can be retried;
groups without a current image retain part inspection and package downloads.
Component layouts show separate parts, not an assembled product. Neither kind
proves a physical print, slicing, or print-in-place manufacturing.

Set `product.yaml` `brief` to a product-local Markdown path. Without that reference,
only one unambiguous conventional `brief.md`, `product-brief.md`, or `design-brief.md`
is accepted. Missing/ambiguous references are visible. Briefs are limited to 256 KB,
cannot escape their product through traversal or symlinks, and cannot execute HTML.

`template/blender/group_photography.py` creates these reports and renders from
validated group snapshots and a checksummed source-export mapping; it never
infers assembly placement from print-bed STL positions. Its JSON config contains
the absolute `product` directory, `groups` (each `load_groups(...)` entry
serialized with `model_dump(mode="json")`),
the product-relative `export_report`, and a unique UTC `shoot` identifier.
Run it in background Blender with `--python-exit-code 1 --python <script> --
--config <config.json>`; add `--test` to inspect the first low-resolution frame
before the full shoot. It preserves authored geometry/materials, saves a separate
shoot scene and provenance report, and refuses to overwrite existing outputs.
Inventory the affected product with `aps assets inventory` after rendering.

Presence/size checks do **not** imply a matching checksum. Hashes remain unchecked
until a user requests verification; a subsequent file change requires
a new verification. Geometry, package, slice, and physical-print evidence are
shown as recorded and are never inferred from render or file availability.
This viewer does not replace full CLI schema or release validation.

Catalog photography is discovered from inventoried images named
`preview/catalog-<UTC shoot ID>-hero.png` (and `-rear.png`, `-detail.png`).
Shoot IDs use `YYYYMMDDTHHMMZ` or `YYYYMMDDTHHMMSSZ`; the newest hero is the
cover even when legacy images have lexically later filenames. Previous shoots
and other images remain available. These are Blender studio renders, not
evidence of a physical printed product.

Use the existing CLI to regenerate previews/inventories or run full validation.
Page reads never generate images or modify assets. Workflow forms call narrow
shared APS services, require same-origin localhost requests, and check the expected
active version/state. They do not bypass CLI approval, artifact, or physical gates:

```bash
aps assets preview PRODUCT --group GROUP
aps assets inventory PRODUCT
aps validate
```

## Development checks

```bash
npm run test --workspace=engineer_ui
npm run lint --workspace=engineer_ui
npm run format:check --workspace=engineer_ui
npm run typecheck --workspace=engineer_ui
npm run build --workspace=engineer_ui
```

Browser tests use installed Google Chrome and launch a bounded production server
on port 3107 after a build. The runner creates and cleans up an isolated synthetic
studio under `test/fixtures/`; it does not inspect or mutate private/live catalogs.
Synthetic workflow evidence in this fixture does not claim a real physical print:

```bash
npm run build --workspace=engineer_ui
npm run test:e2e --workspace=engineer_ui
```
