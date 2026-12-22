# Product workflows

## Create a product line

```bash
aps product-line create <slug> --name "<display name>"
aps variant create <slug> <variant> --name "<variant name>"
aps product create <slug> <variant> <product> --name "<product name>"
```

Edit the generated manifests and `AGENTS.md` files. Add specialized agents and
skills below `product-line/<slug>/ai/`, then run `aps registry sync`.

## Product lifecycle

1. **Brief:** complete the product manifest and constraints.
2. **Design:** create canonical Blender sources and component structure.
3. **Review:** generate front/back previews and geometry evidence.
4. **Print validation:** prepare the 3MF and record slicing and test-print results.
5. **Release:** capture immutable artifact hashes and validation evidence.

Use `aps workflow advance` to move one gate at a time. Review, print-validation,
and release transitions require an approval reference. Release also requires a
passed physical print status.

## Asset handoff

After changing product assets:

```bash
aps assets inventory <product-directory>
aps validate
```

The inventory records repository-relative paths, roles, sizes, and SHA-256
checksums. `.blend1` files are backup assets and are never release-eligible.
macOS `.DS_Store` metadata is excluded at every directory depth. Re-run
`aps assets inventory <product-directory>` to remove any legacy metadata records;
validation rejects them rather than checking their volatile checksums.
Re-inventory preserves existing roles, source links, and release exclusions while
refreshing file hashes and sizes; backup files remain ineligible for release.

### Named groups and complete assembly packages

Use an optional product-local `groups.yaml` to describe a functional assembly
instead of relying on filename prefixes. `packages/contracts/schema/group.schema.json`
defines the toolchain's authoring contract; `aps schema write` copies it into
the studio's `schema/` directory.
Each group has a stable `id`, readable `name`, active `revision`, description,
versioned output `package`, ordered material palette, and a complete `parts` BOM.
Each part has its own stable ID/name, integer `quantity`, and aligned color
`meshes`, with product-relative STL asset paths, material IDs, and SHA-256 hashes.
Colors within a part are fused by the slicer; different physical parts remain
separate objects. Repeated parts use quantities rather than duplicate filenames.

Example structure (replace the digest with the actual STL hash):

```yaml
schema_version: "1.0"
product: sample-assembly
groups:
  - id: sample-group
    name: Sample Assembly
    revision: v001
    description: Two panels and their separate fastener.
    package: package/v001/sample-group.3mf
    materials:
      - id: stone
        name: Ash stone
        color: "#BCB8AD"
        material: pla
    parts:
      - id: panel
        name: Panel
        quantity: 2
        meshes:
          - asset: export/stl/v001/panel-stone.stl
            material: stone
            sha256: <64-character-lowercase-sha256>
      - id: fastener
        name: Fastener
        quantity: 1
        meshes:
          - asset: export/stl/v001/fastener-stone.stl
            material: stone
            sha256: <64-character-lowercase-sha256>
    layout:
      spacing_mm: 6
      margin_mm: 5
      orientation: preserve-source
```

The palette's list order defines 1-based project filament numbers, not actual
AMS trays. Meshes must be binary STLs in millimeters, aligned in the same frame
within their physical part. References cannot escape the product directory,
including through symlinks. Unsupported materials, excess filament slots,
changed/missing sources, invalid meshes, and oversized parts fail explicitly.

Build all declared groups, then inventory:

```bash
aps assets package <product-directory>
aps assets inventory <product-directory>
aps validate
```

Use `--group <id>` to build only one group. Existing package files are never
overwritten: change the target path/revision before rebuilding. All defined
packages must exist and match their definitions before inventory/validation
passes. Groups are optional; existing products without `groups.yaml` continue
to work unchanged.

The compositor uses the product's printer profile and a deterministic shelf
layout. It translates complete rigid objects, without independently moving their
color meshes or silently rotating/scaling them, and creates additional plates
as needed. This is a conservative bounding-box layout, not a nesting optimizer
or a support/strength-qualified orientation. Allow extra room for brims, supports,
purge towers, exclusions, and machine clearances during actual slicer review.

For consumers such as the future web UI, `assets.yaml` includes `groups` as a
first-class list alongside the existing flat `assets` list. Use group/part IDs
for identity, `name` for display, `parts[].quantity` for the BOM, and each
`meshes[].asset`/`package` path to resolve the checksummed asset records. Do not
derive group membership or names from filenames. Inventory copies the authored
definitions; validation detects stale inventory or package metadata. Use explicit
design versions to keep historical revisions grouped rather than leaving loose
files in the normal Models browser.

Each generated 3MF embeds the group definition, source hashes, quantities, printer
configuration assumptions, plate/object mapping, and placements in
`Metadata/aps_group.json`. Bambu receives readable plate/object/color-part names
and explicit filament assignments. Native Bambu save/export preserves those
names, objects, plates and colors, but can drop the APS-specific JSON. Keep
`groups.yaml`/`assets.yaml` authoritative, preserve generated handoffs, and save
configured slicer projects under new paths rather than overwriting them.

Package checks do not advance workflow gates or establish physical functionality.

### Product versions and previews

`versions.yaml` orders the product's design versions explicitly. Each version
owns its named groups, identifies a primary product assembly, and can reference
a primary image. Group `kind` distinguishes a `product`, `subassembly`, or
`coupon`; a coupon belongs to the design version it qualifies, not to a loose
collection of STL files.

Versions own complete sets of STLs under `export/stl/<version>/`, with
version-bearing filenames. An unchanged part is copied byte-for-byte into the
new version and retains its original path and digest as provenance. Equal hashes
do not mean equal version ownership. Packages must be regenerated with the new
group references; an older package's embedded metadata is not current.

Use the APS version operations instead of manually copying manifests. Migration
is a dry-run by default: review the proposed mappings, copies, package targets,
and preview work before applying it. Unknown version membership, coupon purpose,
or material assignments require explicit mapping; they are not inferred as
physical assemblies. Original source files, historical exports, and immutable
releases remain untouched. Archived migration inputs stay inventoried but no
longer clutter Models as duplicate ungrouped parts. Apply a migration to a
downstream studio only after reading its instructions and approving the dry-run.

```bash
aps version migrate <product-directory> --mapping review/version-mapping.yaml --dry-run
aps version migrate <product-directory> --mapping review/version-mapping.yaml --apply
aps version create <product-directory> v002 --from v001 --dry-run
aps version create <product-directory> v002 --from v001 --apply
```

On version apply, APS tries current hash-verified preview evidence before
rendering a component layout. When it reuses an existing image, the report keeps
`kind: component-layout` for compatibility and records `source_kind` as
`group-photo` or `legacy-montage`; neither value makes a hero/photo view proof
of an assembled product. Reuse verifies recorded file hashes and provenance
links, but does not reopen the `.blend`, inspect its current scene contents, or
rerender the image. This reuse-before-render behavior supports unchanged
high-triangle geometry; run an authored preview render separately when fresh
visual validation is required.

Mapping files explicitly set version order/primary group and resolve unknown
STLs. For example (use the catalog's real paths and material colors):

```yaml
versions:
  v001:
    order: 1
    primary_group: main-v001
groups:
  main-v001:
    version: v001
    kind: product
meshes:
  export/stl/fit-test.stl:
    version: v001
    group: fit-coupon-v001
    part: coupon
    name: Fit coupon
    material: stone
    color: "#BCB8AD"
    kind: coupon
```

Conflicting mappings, changed inputs, invalid geometry, or destination collisions
stop before commit. Rerunning an unchanged applied plan is safe; a failed staged
operation preserves the prior manifests and binaries.

```bash
aps assets preview <product-directory>
aps assets inventory <product-directory>
aps validate
```

Version materialization generates missing group previews automatically. The
default renderer produces a checksummed PNG contact sheet from verified
millimeter STLs. Color meshes retain alignment within each physical part; parts
are independently framed and quantities are labeled. This is a **component
layout**, not evidence of deployed assembly placement. Models and Overview
label the distinction.

For authored assembly renders, provide a product-local configuration containing
the current group snapshots and a checksummed source-export report:

```bash
aps assets preview <product-directory> --config review/group-preview-config.json
```

The conventional `review/group-preview-config.json`, when present, is also used
automatically. It must explicitly identify this product, the current groups,
the source-export report, and a new UTC shoot identity. Set `BLENDER_PATH` to an
installed Blender executable when it is not on `PATH`. The driver preserves the
canonical source and checks source/mesh provenance; copied unchanged meshes keep
their original source-export mapping. Repeated instances require explicit
authored placement evidence. Unmapped groups use labeled component previews
instead of invented assembly transforms.

Previews live under `preview/`, provenance under `review/`. Current immutable
fingerprint outputs are reused; stale or corrupt output is an error, not silently
overwritten. Change the render identity for a new authored shoot. Catalog reads
do not start Blender or write assets.

### Product Overview and version-bound evidence

Set `product.yaml`'s `brief` to the canonical product-relative Markdown brief.
Without an explicit reference, Overview accepts only one unambiguous conventional
brief document. Missing or ambiguous briefs are actionable findings.

Overview shows the latest explicitly ordered design, even when unreleased,
its primary image, the brief, the five-stage workflow position, and requirements
for the next stage. A photographed older version is not the latest design's
primary image. Specifications and raw workflow evidence remain available for
inspection.

New workflow approvals, print results, and release hashes are bound to the
selected design version. A new design starts without inherited physical success.
Legacy product-wide evidence is retained but labeled version-unbound until
explicitly mapped; do not assign it to a version based on its filename or date.

```bash
aps workflow select-version <product-directory> v002
```

Selection resumes that version's state or creates a fresh brief/pending state.
To explicitly map original legacy evidence to a physically identical version,
review the provenance and supply a mapping approval:

```bash
aps workflow select-version <product-directory> v001 --bind-legacy --approval "<mapping approval reference>"
```

Binding rechecks the current version's gates and historical approval/evidence
references. It preserves original legacy history and refuses to overwrite an
already qualified version state. Selecting a version alone never maps evidence.

The localhost UI supports confirmed stage advancement with approval references,
passed/failed physical print recording with evidence, and immutable release
creation. The server rechecks gates and expected state; rejected or conflicting
requests preserve prior workflow state. Set `APS_UI_READ_ONLY=1` to disable
writes. These controls are local studio tools, not a remote multi-user service.

A progress indicator describes recorded workflow position, not a production
counter or a claim of marketplace publication. A render, package, slicer capture,
or coupon does not prove physical qualification of the assembled product.

## Bambu Studio

AI Product Studio validates package presence and component metadata but does not
automate slicing. Open the 3MF in Bambu Studio, verify the configured printer profile, plate
orientation, AMS assignments, supports, and sliced preview, then record the
review and physical test-print evidence.

Save the Bambu Studio project and capture its settings before printing so the
result is reproducible:

```bash
aps slicer capture <product-directory> <project.3mf> --note "<what was on the plate>"
aps assets inventory <product-directory>
```

This stores a validated `slice/<preset>.yaml` summary plus the full normalized
`project_settings.config`, both checksummed. Cite the profile slug in the print
review and in `aps workflow print-result` evidence. A profile is only
`evidence: captured` when it came from a real project file; a hand-written
profile must be marked `evidence: stated` and remains an assumption.
