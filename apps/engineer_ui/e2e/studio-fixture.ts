import { createHash } from "node:crypto";
import { mkdir, writeFile, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stringify } from "yaml";
import type { ModelGroup, ProductVersion } from "../lib/types";
import { buildPackages } from "../../aps_cli/src/packages";

export const fixtureRoot = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../test/fixtures/.e2e-studio",
);
export const widgetUrl = "/lines/demo/default/widget";
export const releaseUrl = "/lines/demo/default/release-demo";
export const advanceUrl = "/lines/demo/default/advance-demo";
export const hash = (content: string | Buffer) =>
  createHash("sha256").update(content).digest("hex");
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const stl = Buffer.alloc(84 + 4 * 50);
stl.write("Synthetic 20 mm tetrahedron");
stl.writeUInt32LE(4, 80);
const faces = [
  [0, 0, 0, 0, 20, 0, 20, 0, 0],
  [0, 0, 0, 20, 0, 0, 0, 0, 20],
  [0, 0, 0, 0, 0, 20, 0, 20, 0],
  [20, 0, 0, 0, 20, 0, 0, 0, 20],
];
for (const [index, vertices] of faces.entries())
  for (const [coordinate, value] of vertices.entries())
    stl.writeFloatLE(value, 84 + index * 50 + 12 + coordinate * 4);

export async function createStudioFixture() {
  await rm(fixtureRoot, { recursive: true, force: true });
  async function put(relative: string, content: string | Buffer) {
    const file = path.join(fixtureRoot, relative);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content);
  }
  async function yaml(relative: string, value: unknown) {
    await put(relative, stringify(value));
  }
  const slugs = [
    "widget",
    "no-image",
    "release-demo",
    "advance-demo",
    "legacy",
  ];
  await yaml("config/studio.yaml", {
    schema_version: "1.0",
    name: "Synthetic review studio",
    product_lines: ["demo"],
  });
  await yaml("product-line/demo/product-line.yaml", {
    schema_version: "1.0",
    slug: "demo",
    name: "Demo",
    variants: ["default"],
  });
  await yaml("product-line/demo/variant/default/variant.yaml", {
    schema_version: "1.0",
    slug: "default",
    name: "Default",
    products: slugs,
  });
  await yaml("config/printer/generic-fdm.yaml", {
    schema_version: "1.0",
    slug: "generic-fdm",
    name: "Synthetic printer",
    build_volume_mm: { x: 256, y: 256, z: 256 },
    nozzle_diameter_mm: 0.4,
    minimum_wall_mm: 0.8,
    minimum_detail_mm: 0.8,
    max_material_slots: 4,
    package_format: "3mf",
    supports_multi_material: true,
  });
  for (const slug of slugs) {
    const base = `product-line/demo/variant/default/${slug}`;
    const records = new Map<string, string | Buffer>();
    const record = (name: string, content: string | Buffer) =>
      records.set(name, content);
    const noImage = slug === "no-image";
    const legacy = slug === "legacy";
    const currentStage =
      slug === "release-demo"
        ? "print-validation"
        : noImage
          ? "brief"
          : "design";
    const names: Record<string, string> = {
      widget: "Foundry Widget",
      "no-image": "Unphotographed latest design",
      "release-demo": "Release Workflow Fixture",
      "advance-demo": "Advancement Workflow Fixture",
      legacy: "Legacy unbound fixture",
    };
    await yaml(`${base}/product.yaml`, {
      schema_version: "1.0",
      slug,
      name: names[slug],
      summary: "Synthetic isolated test catalog, not physical evidence.",
      printer_profile: "generic-fdm",
      dimensions_mm: { width: 20, height: 20 },
      ...(noImage
        ? { brief: "missing.md" }
        : legacy
          ? {}
          : { brief: "brief.md" }),
    });
    record(
      "brief.md",
      "# Printable widget brief\n\n**Original** industrial architecture.\n\n- Keep floors usable\n- Durable FDM parts\n\n<script>window.unsafeBrief=true</script>\n\n[Unsafe](javascript:alert)\n",
    );
    if (legacy) record("doc/brief.md", "# Another ambiguous brief");
    const history = ["brief", "design", "review", "print-validation"]
      .slice(
        0,
        currentStage === "print-validation"
          ? 4
          : currentStage === "design"
            ? 2
            : 0,
      )
      .map((stage) => ({
        stage,
        at: "2026-12-01T00:00:00Z",
        note: "Synthetic recorded transition.",
      }));
    await yaml(`${base}/workflow.yaml`, {
      schema_version: "1.0",
      product: slug,
      current_stage: "release",
      physical_print_status: "passed",
      approvals: { "physical-print": "Legacy unbound synthetic evidence." },
      blockers: [],
      history: [
        {
          stage: "release",
          at: "2026-11-01T00:00:00Z",
          note: "Unbound historical fixture.",
        },
      ],
      ...(!legacy
        ? {
            active_version: "v003",
            version_states: {
              v003: {
                current_stage: currentStage,
                physical_print_status: "pending",
                approvals:
                  currentStage === "print-validation"
                    ? {
                        review: "Synthetic approval",
                        "print-validation": "Synthetic approval",
                      }
                    : {},
                blockers: [],
                history,
              },
            },
          }
        : {}),
    });
    const groups: ModelGroup[] = [];
    function addGroup(
      version: string,
      kind: "product" | "subassembly" | "coupon",
      withImage = true,
    ) {
      const id = `${kind}-${version}`;
      const group: ModelGroup = {
        id,
        revision: version,
        kind,
        name:
          kind === "product"
            ? `Foundry assembly ${version}`
            : kind === "coupon"
              ? `Hinge clearance coupon ${version}`
              : `Removable floor ${version}`,
        description:
          kind === "coupon"
            ? "Fit coupon, not the full product."
            : "Wall and locating pins.",
        package: `package/${version}/${slug}-${id}.3mf`,
        materials: [
          { id: "stone", name: "Ash stone", color: "#BCB8AD", material: "pla" },
          { id: "metal", name: "Bronze", color: "#86A493", material: "pla" },
        ],
        parts: [
          {
            id: "wall",
            name: "Wall",
            quantity: 2,
            meshes: [
              {
                asset: `export/stl/${version}/${slug}-${id}-stone.stl`,
                material: "stone",
                sha256: hash(stl),
              },
              {
                asset: `export/stl/${version}/${slug}-${id}-metal.stl`,
                material: "metal",
                sha256: hash(stl),
              },
            ],
          },
          {
            id: "pin",
            name: "Locating pin",
            quantity: 4,
            meshes: [
              {
                asset: `export/stl/${version}/${slug}-${id}-pin.stl`,
                material: "stone",
                sha256: hash(stl),
              },
            ],
          },
        ],
        layout: { spacing_mm: 6, margin_mm: 5, orientation: "preserve-source" },
      };
      groups.push(group);
      for (const mesh of group.parts.flatMap((part) => part.meshes))
        record(mesh.asset, stl);
      if (withImage) {
        const image = `preview/${id}.png`;
        record(image, png);
        const layout = kind === "coupon";
        record(
          `review/group-previews-${hash(id)}.json`,
          JSON.stringify({
            schema_version: "1.0",
            product: slug,
            ...(!layout
              ? {
                  source: "source/synthetic.blend",
                  source_sha256: hash(
                    "Synthetic authored source fixture, not an actual Blender file.",
                  ),
                }
              : {}),
            groups: [
              {
                group,
                image,
                image_sha256: hash(png),
                width: 1,
                height: 1,
                kind: layout ? "component-layout" : "authored-assembly",
                ...(layout
                  ? {
                      mesh_hashes: Object.fromEntries(
                        group.parts
                          .flatMap((part) => part.meshes)
                          .map((mesh) => [mesh.asset, mesh.sha256]),
                      ),
                    }
                  : {}),
              },
            ],
          }),
        );
      }
      return group;
    }
    const versions: ProductVersion[] = [];
    if (!legacy) {
      const primary = addGroup("v003", "product", !noImage);
      const latestGroups = [primary.id];
      if (!noImage) {
        latestGroups.push(
          addGroup("v003", "subassembly").id,
          addGroup("v003", "coupon").id,
        );
        record(
          "source/synthetic.blend",
          "Synthetic authored source fixture, not an actual Blender file.",
        );
      }
      versions.push({
        id: "v003",
        order: 30,
        name: "Latest Foundry design",
        groups: latestGroups,
        primary_group: primary.id,
        ...(!noImage
          ? {
              primary_image:
                slug === "widget"
                  ? "preview/missing-primary-v003.png"
                  : "preview/product-v003.png",
            }
          : {}),
      });
      const older = addGroup("v001", "product");
      record(
        "source/synthetic.blend",
        "Synthetic authored source fixture, not an actual Blender file.",
      );
      versions.push({
        id: "v001",
        order: 1,
        name: "Original Foundry design",
        groups: [older.id],
        primary_group: older.id,
        primary_image: "preview/product-v001.png",
      });
      record("export/stl/v000/widget-v000.stl", stl);
      record("export/stl/v002/unresolved-v002.stl", stl);
      if (slug === "widget") record("review/v003-attempt/diagnostic.stl", stl);
      await yaml(`${base}/groups.yaml`, {
        schema_version: "1.0",
        product: slug,
        groups,
      });
      await yaml(`${base}/versions.yaml`, {
        schema_version: "1.0",
        product: slug,
        versions,
        archived_assets: ["export/stl/v000/widget-v000.stl"],
      });
      for (const version of versions)
        record(
          `review/source-export-${version.id}.json`,
          JSON.stringify({
            schema_version: "1.0",
            product: slug,
            version: version.id,
            source: "source/synthetic.blend",
            source_sha256: hash(
              "Synthetic authored source fixture, not an actual Blender file.",
            ),
            parts: groups
              .filter((group) => version.groups.includes(group.id))
              .flatMap((group) =>
                group.parts.map((part) => ({
                  id: `${group.id}-${part.id}`,
                  components: part.meshes.map((mesh) => ({
                    stl: mesh.asset,
                    stl_sha256: mesh.sha256,
                  })),
                })),
              ),
          }),
        );
    }
    if (slug === "widget")
      for (const view of ["hero", "rear", "detail"])
        record(`preview/catalog-20261201T000000Z-${view}.png`, png);
    for (const [name, content] of records)
      await put(`${base}/${name}`, content);
    if (groups.length) {
      const directory = path.join(fixtureRoot, base);
      for (const packaged of await buildPackages(fixtureRoot, directory))
        record(
          path.relative(directory, packaged).split(path.sep).join("/"),
          await readFile(packaged),
        );
    }
    await yaml(`${base}/assets.yaml`, {
      schema_version: "1.0",
      product: slug,
      generated_at: "2026-12-01T00:00:00Z",
      groups,
      assets: [...records].map(([name, content]) => ({
        path: name,
        kind: /^(?:source|export|package|preview)\//.test(name)
          ? name.split("/")[0]
          : "document",
        format: name.split(".").pop(),
        role: "Synthetic test evidence",
        size_bytes: Buffer.byteLength(content),
        sha256: hash(content),
        release_eligible: /^(?:export|package|source|preview)\//.test(name),
      })),
    });
  }
}

export default createStudioFixture;
