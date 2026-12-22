import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { stringify } from "../src/yaml.js";
import {
  createLine,
  createProduct,
  createVariant,
  initialize,
} from "../src/scaffolding.js";
import {
  loadAssets,
  loadVersions,
  loadWorkflow,
  type AssetGroup,
} from "../src/manifests.js";
import { loadGroups, verifyGroups } from "../src/groups.js";
import { hash } from "../src/legacy-assets.js";
import { verifyAssetManifest } from "../src/assets.js";
import { buildPackages } from "../src/packages.js";
import {
  findVerifiedPreviewFallback,
  generateGroupPreviews,
} from "../src/previews.js";
import {
  createVersion,
  migrateVersions,
  planVersionMigration,
  planVersionCreation,
} from "../src/versions.js";
import { activateVersion } from "../src/workflow.js";
import {
  commandOptions,
  completionCandidates,
  helpText,
} from "../src/interactive.js";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
function fixture(t: TestContext) {
  const root = path.join(repo, ".aps-version-tests", randomUUID());
  mkdirSync(root, { recursive: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const options = { force: false, dryRun: false };
  initialize(root, "Versions", options);
  createLine(root, "line", "Line", "", options);
  createVariant(root, "line", "default", "Default", "", options);
  const product = createProduct(
    root,
    "line",
    "default",
    "model",
    "Model",
    "",
    options,
  );
  const vertices = [
    [0, 0, 0],
    [10, 0, 0],
    [0, 10, 0],
    [0, 0, 10],
  ];
  const triangles = [
    [0, 2, 1],
    [0, 1, 3],
    [0, 3, 2],
    [1, 2, 3],
  ];
  const stl = Buffer.alloc(84 + triangles.length * 50);
  stl.writeUInt32LE(triangles.length, 80);
  triangles.forEach((triangle, i) =>
    triangle.forEach((vertex, j) =>
      vertices[vertex].forEach((value, axis) =>
        stl.writeFloatLE(value, 84 + i * 50 + 12 + j * 12 + axis * 4),
      ),
    ),
  );
  const asset = "export/stl/body.stl";
  mkdirSync(path.join(product, "export/stl"), { recursive: true });
  writeFileSync(path.join(product, asset), stl);
  const group: AssetGroup = {
    id: "assembly",
    name: "Assembly",
    revision: "v001",
    description: "",
    package: "package/assembly.3mf",
    materials: [
      { id: "body", name: "Body", color: "#445566", material: "pla" },
    ],
    parts: [
      {
        id: "body",
        name: "Body",
        quantity: 2,
        meshes: [
          { asset, material: "body", sha256: hash(path.join(product, asset)) },
        ],
      },
    ],
    layout: { spacing_mm: 6, margin_mm: 5, orientation: "preserve-source" },
  };
  writeFileSync(
    path.join(product, "groups.yaml"),
    stringify({ schema_version: "1.0", product: "model", groups: [group] }),
  );
  return { root, product, group, asset, stl };
}

function highTriangleCubeStl(subdivisions: number): Buffer {
  const triangleCount = 12 * subdivisions ** 2;
  const data = Buffer.alloc(84 + triangleCount * 50);
  data.writeUInt32LE(triangleCount, 80);
  const side = subdivisions * 0.05;
  const writePoint = (face: number, u: number, v: number, offset: number) => {
    let x = 0;
    let y = 0;
    let z = 0;
    switch (face) {
      case 0:
        x = side;
        y = u * 0.05;
        z = v * 0.05;
        break;
      case 1:
        y = v * 0.05;
        z = u * 0.05;
        break;
      case 2:
        x = v * 0.05;
        y = side;
        z = u * 0.05;
        break;
      case 3:
        x = u * 0.05;
        z = v * 0.05;
        break;
      case 4:
        x = u * 0.05;
        y = v * 0.05;
        z = side;
        break;
      default:
        x = v * 0.05;
        y = u * 0.05;
    }
    data.writeFloatLE(x, offset);
    data.writeFloatLE(y, offset + 4);
    data.writeFloatLE(z, offset + 8);
  };
  const writeTriangle = (
    face: number,
    u0: number,
    v0: number,
    u1: number,
    v1: number,
    u2: number,
    v2: number,
  ) => {
    writePoint(face, u0, v0, offset + 12);
    writePoint(face, u1, v1, offset + 24);
    writePoint(face, u2, v2, offset + 36);
    offset += 50;
  };
  let offset = 84;
  for (let face = 0; face < 6; face++)
    for (let u = 0; u < subdivisions; u++)
      for (let v = 0; v < subdivisions; v++) {
        writeTriangle(face, u, v, u + 1, v, u + 1, v + 1);
        writeTriangle(face, u, v, u + 1, v + 1, u, v + 1);
      }
  assert.equal(offset, data.length);
  return data;
}

test("migration and version creation preserve complete mesh sets, provenance, originals and releases", async (t) => {
  const { root, product, asset } = fixture(t);
  mkdirSync(path.join(product, "release/v000"), { recursive: true });
  writeFileSync(
    path.join(product, "release/v000/original.stl"),
    readFileSync(path.join(product, asset)),
  );
  const originalHash = hash(path.join(product, asset));
  const releasedHash = hash(path.join(product, "release/v000/original.stl"));
  const before = readFileSync(path.join(product, "groups.yaml"));
  const dry = await migrateVersions(product);
  assert.equal(dry.applied, false);
  assert.equal(dry.copies.length, 1);
  assert.deepEqual(readFileSync(path.join(product, "groups.yaml")), before);
  assert.equal(existsSync(path.join(product, "versions.yaml")), false);
  const applied = await migrateVersions(product, { root, apply: true });
  assert.equal(applied.applied, true);
  assert.deepEqual(dry.previews, applied.previews);
  assert.equal(applied.previews.length, 1);
  assert.match(applied.previews[0], /^preview\//);
  assert.deepEqual(await verifyGroups(product, loadGroups(product)), []);
  assert.deepEqual(verifyAssetManifest(product, loadAssets(product)), []);
  const archived = loadAssets(product).assets.find(
    (record) => record.path === asset,
  )!;
  assert.equal(archived.role, "archived-version-original");
  assert.equal(archived.release_eligible, false);
  const currentGroup = loadGroups(product).find(
    (group) => group.revision === "v001",
  )!;
  const currentPreview = (
    await generateGroupPreviews(product, [currentGroup])
  )[0];
  const authoredImage = "preview/authored/v001.png";
  mkdirSync(path.dirname(path.join(product, authoredImage)), {
    recursive: true,
  });
  copyFileSync(
    path.join(product, currentPreview),
    path.join(product, authoredImage),
  );
  const renderScene = "source/render.blend";
  mkdirSync(path.dirname(path.join(product, renderScene)), {
    recursive: true,
  });
  writeFileSync(path.join(product, renderScene), "render source");
  const sceneHash = hash(path.join(product, renderScene));
  const imageHash = hash(path.join(product, authoredImage));
  writeFileSync(
    path.join(product, "review/group-photos-v001.json"),
    JSON.stringify({
      product: "model",
      shoot_scene: renderScene,
      shoot_sha256: sceneHash,
      resolution: [
        readFileSync(path.join(product, authoredImage)).readUInt32BE(16),
        readFileSync(path.join(product, authoredImage)).readUInt32BE(20),
      ],
      groups: [
        {
          group: currentGroup,
          instances: currentGroup.parts[0].quantity,
          objects: Array.from(
            { length: currentGroup.parts[0].quantity },
            () => ({
              part: currentGroup.parts[0].id,
              asset: currentGroup.parts[0].meshes[0].asset,
              sha256: currentGroup.parts[0].meshes[0].sha256,
            }),
          ),
          views: [
            {
              view: "hero",
              image: authoredImage,
              sha256: imageHash,
            },
          ],
        },
      ],
    }),
  );
  const creationDry = await createVersion(product, "v002", { from: "v001" });
  assert.equal(creationDry.applied, false);
  assert.equal(
    existsSync(path.join(product, creationDry.copies[0].destination)),
    false,
  );
  const qualified = loadWorkflow(product);
  qualified.version_states!.v001.physical_print_status = "passed";
  qualified.version_states!.v001.approvals.review = "review/evidence.md";
  writeFileSync(path.join(product, "workflow.yaml"), stringify(qualified));
  const creation = await createVersion(product, "v002", {
    from: "v001",
    apply: true,
    root,
  });
  assert.equal(creation.applied, true);
  assert.deepEqual(creationDry.previews, creation.previews);
  const clonedPreview = creation.previews.find((preview) =>
    preview.includes("assembly-v002"),
  )!;
  const clonedPreviewFingerprint = clonedPreview
    .split("/")[1]
    .slice("groups-".length);
  const clonedPreviewReport = JSON.parse(
    readFileSync(
      path.join(
        product,
        `review/group-previews-${clonedPreviewFingerprint}.json`,
      ),
      "utf8",
    ),
  );
  assert.equal(
    clonedPreviewReport.renderer,
    "aps-authored-layout-hash-reuse-v1",
  );
  assert.equal(hash(path.join(product, clonedPreview)), imageHash);
  const groups = loadGroups(product);
  assert.equal(groups.length, 2);
  const first = groups[0].parts[0].meshes[0];
  const second = groups[1].parts[0].meshes[0];
  assert.notEqual(first.asset, second.asset);
  assert.equal(second.asset, "export/stl/v002/body-v002.stl");
  assert.equal(hash(path.join(product, second.asset)), originalHash);
  assert.equal(second.source?.asset, asset);
  assert.equal(hash(path.join(product, asset)), originalHash);
  assert.equal(
    hash(path.join(product, "release/v000/original.stl")),
    releasedHash,
  );
  assert.equal(loadWorkflow(product).physical_print_status, "pending");
  assert.equal(
    loadWorkflow(product).version_states!.v001.physical_print_status,
    "passed",
  );
  assert.equal(
    loadWorkflow(product).version_states!.v002.physical_print_status,
    "pending",
  );
  assert.deepEqual(loadWorkflow(product).version_states!.v002.approvals, {});
  assert.equal(loadVersions(product)?.versions[1].order, 1);
  assert.deepEqual(await verifyGroups(product, groups), []);
  assert.deepEqual(verifyAssetManifest(product, loadAssets(product)), []);
  const rerun = await createVersion(product, "v002", {
    from: "v001",
    apply: true,
    root,
  });
  assert.equal(rerun.unchanged, true);
  assert.equal(
    (await migrateVersions(product, { root, apply: true })).unchanged,
    true,
  );
  await assert.rejects(
    createVersion(product, "v002", {
      from: "v001",
      name: "Different",
      apply: true,
      root,
    }),
    /different metadata/,
  );
  await createVersion(product, "v003", { from: "v002", apply: true, root });
  const third = loadGroups(product).find((group) => group.revision === "v003")!
    .parts[0].meshes[0];
  assert.deepEqual(third.source, { asset, sha256: originalHash });
  assert.equal(third.asset, "export/stl/v003/body-v003.stl");
  assert.equal(hash(path.join(product, third.asset)), originalHash);
});

test("successive version applies preserve high-triangle geometry through verified preview lineage", async (t) => {
  const { root, product, group: templateGroup } = fixture(t);
  const [templatePreview] = await generateGroupPreviews(product, [
    templateGroup,
  ]);
  const sourceImage = readFileSync(path.join(product, templatePreview));
  const group = structuredClone(templateGroup);
  group.id = "harmonic-drive-v005";
  group.name = "Harmonic drive";
  group.revision = "v005";
  group.package = "package/v005/harmonic-drive-v005.3mf";
  group.parts[0].quantity = 1;
  const meshAsset = "export/stl/v005/harmonic-drive-v005.stl";
  mkdirSync(path.dirname(path.join(product, meshAsset)), { recursive: true });
  writeFileSync(path.join(product, meshAsset), highTriangleCubeStl(409));
  const meshHash = hash(path.join(product, meshAsset));
  group.parts[0].meshes[0] = {
    asset: meshAsset,
    material: "body",
    sha256: meshHash,
  };
  writeFileSync(
    path.join(product, "groups.yaml"),
    stringify({ schema_version: "1.0", product: "model", groups: [group] }),
  );
  writeFileSync(
    path.join(product, "versions.yaml"),
    stringify({
      schema_version: "1.0",
      product: "model",
      versions: [
        {
          id: "v005",
          name: "High-triangle fixture",
          order: 5,
          groups: [group.id],
          primary_group: group.id,
        },
      ],
    }),
  );
  await buildPackages(root, product, group.id);
  activateVersion(product, "v005");
  const workflow = loadWorkflow(product);
  workflow.version_states!.v005.physical_print_status = "passed";
  workflow.version_states!.v005.approvals.review = "review/evidence.md";
  writeFileSync(path.join(product, "workflow.yaml"), stringify(workflow));

  const imagePath = "preview/authored/harmonic-drive.png";
  mkdirSync(path.dirname(path.join(product, imagePath)), { recursive: true });
  copyFileSync(
    path.join(product, templatePreview),
    path.join(product, imagePath),
  );
  const imageHash = hash(path.join(product, imagePath));
  const scenePath = "source/harmonic-drive-photo.blend";
  mkdirSync(path.dirname(path.join(product, scenePath)), { recursive: true });
  writeFileSync(path.join(product, scenePath), "verified fixture scene");
  const sceneHash = hash(path.join(product, scenePath));
  const photoReportPath = "review/group-photos-harmonic-drive.json";
  writeFileSync(
    path.join(product, photoReportPath),
    JSON.stringify({
      product: "model",
      shoot_scene: scenePath,
      shoot_sha256: sceneHash,
      resolution: [sourceImage.readUInt32BE(16), sourceImage.readUInt32BE(20)],
      groups: [
        {
          scene: group.id,
          group,
          instances: 1,
          objects: [
            {
              part: group.parts[0].id,
              asset: meshAsset,
              sha256: meshHash,
            },
          ],
          views: [{ image: imagePath, sha256: imageHash }],
        },
      ],
    }),
  );
  const sceneQcPath = "review/harmonic-drive-scene-qc.json";
  writeFileSync(
    path.join(product, sceneQcPath),
    JSON.stringify({
      status: "PASS",
      shoot_scene_opened: true,
      source_geometry_colors_scale: "UNCHANGED",
    }),
  );
  const imageQcPath = "review/harmonic-drive-image-qc.json";
  writeFileSync(
    path.join(product, imageQcPath),
    JSON.stringify({
      images: [
        {
          image: imagePath,
          dimensions: [
            sourceImage.readUInt32BE(16),
            sourceImage.readUInt32BE(20),
          ],
          sha256: imageHash,
        },
      ],
    }),
  );
  const legacyReportPath = "review/group-previews-harmonic-drive.json";
  writeFileSync(
    path.join(product, legacyReportPath),
    JSON.stringify({
      schema_version: "1.0",
      product: "model",
      renderer: "verified-legacy-flat-lay-montage-v1",
      groups: [
        {
          group,
          kind: "component-layout",
          parts: group.parts.map(({ id, name, quantity }) => ({
            id,
            name,
            quantity,
          })),
          mesh_hashes: { [meshAsset]: meshHash },
          image: imagePath,
          image_sha256: imageHash,
          width: sourceImage.readUInt32BE(16),
          height: sourceImage.readUInt32BE(20),
          legacy_photo_provenance: {
            report: photoReportPath,
            report_sha256: hash(path.join(product, photoReportPath)),
            scene: group.id,
            shoot_scene: scenePath,
            shoot_sha256: sceneHash,
            qc: {
              [sceneQcPath]: hash(path.join(product, sceneQcPath)),
              [imageQcPath]: hash(path.join(product, imageQcPath)),
            },
            images: { [imagePath]: imageHash },
          },
        },
      ],
    }),
  );

  const qualify = (version: string) => {
    const current = loadWorkflow(product);
    current.version_states![version].physical_print_status = "passed";
    current.version_states![version].approvals.review = "review/evidence.md";
    writeFileSync(path.join(product, "workflow.yaml"), stringify(current));
  };
  const first = await createVersion(product, "v006", {
    from: "v005",
    apply: true,
    root,
  });
  assert.equal(first.applied, true);
  const successorPreview = first.previews.find((preview) =>
    preview.endsWith("/harmonic-drive-v005-v006.png"),
  )!;
  const successorFingerprint = successorPreview
    .split("/")[1]
    .slice("groups-".length);
  const successorReportPath = `review/group-previews-${successorFingerprint}.json`;
  const successorReport = JSON.parse(
    readFileSync(path.join(product, successorReportPath), "utf8"),
  );
  assert.equal(successorReport.renderer, "aps-authored-layout-hash-reuse-v1");
  assert.equal(successorReport.schema_version, "1.0");
  assert.equal(successorReport.groups[0].kind, "component-layout");
  assert.equal(successorReport.groups[0].source_kind, "group-photo");
  assert.match(successorReport.status, /does not prove assembly/);
  assert.equal(successorReport.groups[0].source_report, photoReportPath);

  qualify("v006");
  const second = await createVersion(product, "v007", {
    from: "v006",
    apply: true,
    root,
  });
  assert.equal(second.applied, true);
  const thirdSuccessorPreview = second.previews.find((preview) =>
    preview.endsWith("/harmonic-drive-v005-v006-v007.png"),
  )!;
  const thirdFingerprint = thirdSuccessorPreview
    .split("/")[1]
    .slice("groups-".length);
  const thirdReport = JSON.parse(
    readFileSync(
      path.join(product, `review/group-previews-${thirdFingerprint}.json`),
      "utf8",
    ),
  );
  assert.equal(thirdReport.groups[0].source_report, successorReportPath);
  assert.equal(thirdReport.groups[0].source_kind, "group-photo");
  assert.equal(
    hash(path.join(product, "export/stl/v005/harmonic-drive-v005.stl")),
    meshHash,
  );
  assert.equal(
    hash(path.join(product, "export/stl/v006/harmonic-drive-v006.stl")),
    meshHash,
  );
  assert.equal(
    hash(path.join(product, "export/stl/v007/harmonic-drive-v007.stl")),
    meshHash,
  );
  const staleSuccessor = structuredClone(
    loadGroups(product).find((candidate) => candidate.revision === "v007")!,
  );
  staleSuccessor.id = `${staleSuccessor.id}-v008`;
  staleSuccessor.revision = "v008";
  staleSuccessor.package = "package/v008/harmonic-drive-v008.3mf";
  writeFileSync(path.join(product, scenePath), "stale photo scene");
  assert.equal(findVerifiedPreviewFallback(product, staleSuccessor), undefined);
});

test("unknown STLs require explicit purpose, material and version mappings before any mutation", async (t) => {
  const { root, product, stl } = fixture(t);
  writeFileSync(path.join(product, "export/stl/unknown.stl"), stl);
  const blocked = await migrateVersions(product, { root, apply: true });
  assert.match(blocked.findings[0], /Unmapped STL/);
  assert.equal(existsSync(path.join(product, "versions.yaml")), false);
  const applied = await migrateVersions(product, {
    root,
    apply: true,
    mappings: {
      meshes: {
        "export/stl/unknown.stl": {
          version: "v001",
          group: "fit-coupon",
          part: "coupon",
          material: "body",
          kind: "coupon",
          color: "#445566",
        },
      },
    },
  });

  assert.equal(applied.applied, true);
  assert.equal(
    loadGroups(product).find((group) => group.id === "fit-coupon")?.kind,
    "coupon",
  );
  assert.equal(loadVersions(product)?.versions[0].primary_group, "assembly");
});

test("copied names normalize known accumulated version suffixes without stripping semantic provenance names", async (t) => {
  const { root, product, asset, stl } = fixture(t);
  await migrateVersions(product, { root, apply: true });
  await createVersion(product, "v002", { from: "v001", root, apply: true });
  const groups = loadGroups(product);
  const current = groups.find((group) => group.revision === "v002")!;
  const originalMesh = current.parts[0].meshes[0];
  const preservedHash = hash(path.join(product, originalMesh.asset));
  const accumulated = "export/stl/v002/body-v001-v002.stl";
  writeFileSync(path.join(product, accumulated), stl);
  originalMesh.asset = accumulated;
  const semanticOriginal = "export/stl/semantic-v001.stl";
  writeFileSync(path.join(product, semanticOriginal), stl);
  const semanticCopy = "export/stl/v002/semantic-v001-v001-v002.stl";
  writeFileSync(path.join(product, semanticCopy), stl);
  current.parts.push({
    id: "semantic",
    name: "Semantic",
    quantity: 1,
    meshes: [
      {
        asset: semanticCopy,
        material: "body",
        sha256: preservedHash,
        source: { asset: semanticOriginal, sha256: preservedHash },
      },
    ],
  });
  writeFileSync(
    path.join(product, "groups.yaml"),
    stringify({ product: "model", groups }),
  );
  const plan = planVersionCreation(product, "v003", { from: "v002" });
  assert.deepEqual(
    plan.copies.map((copy) => copy.destination),
    ["export/stl/v003/body-v003.stl", "export/stl/v003/semantic-v001-v003.stl"],
  );
  assert.deepEqual(
    plan.groups.find((group) => group.revision === "v003")!.parts[0].meshes[0]
      .source,
    { asset, sha256: preservedHash },
  );
  assert.equal(hash(path.join(product, accumulated)), preservedHash);
  assert.equal(
    hash(path.join(product, "export/stl/v002/body-v002.stl")),
    preservedHash,
  );
  current.parts.push({
    id: "collision",
    name: "Collision",
    quantity: 1,
    meshes: [{ ...originalMesh, asset: "export/stl/v002/body-v002.stl" }],
  });
  writeFileSync(
    path.join(product, "groups.yaml"),
    stringify({ product: "model", groups }),
  );
  assert.throws(
    () => planVersionCreation(product, "v003", { from: "v002" }),
    /Canonical STL name collision/,
  );
});

test("ambiguous primary and version ordering require mappings", (t) => {
  const { product, group } = fixture(t);
  const other = structuredClone(group);
  other.id = "other";
  other.package = "package/other.3mf";
  writeFileSync(
    path.join(product, "groups.yaml"),
    stringify({ product: "model", groups: [group, other] }),
  );
  assert.throws(() => planVersionMigration(product), /Ambiguous primary/);
  assert.equal(
    planVersionMigration(product, {
      versions: { v001: { order: 4, primary_group: "assembly" } },
    }).versions.versions[0].order,
    4,
  );
  other.revision = "v002";
  writeFileSync(
    path.join(product, "groups.yaml"),
    stringify({ product: "model", groups: [group, other] }),
  );
  assert.throws(() => planVersionMigration(product), /ordering is ambiguous/);
});

test("collisions and staged package failures leave manifests and binaries untouched", async (t) => {
  const { root, product, group } = fixture(t);
  const manifest = readFileSync(path.join(product, "groups.yaml"));
  mkdirSync(path.join(product, "export/stl/v001"), { recursive: true });
  writeFileSync(
    path.join(product, "export/stl/v001/body-v001.stl"),
    "collision",
  );
  await assert.rejects(
    migrateVersions(product, {
      root,
      apply: true,
      mappings: {
        meshes: {
          "export/stl/v001/body-v001.stl": {
            version: "v001",
            group: "assembly",
            part: "collision",
            material: "body",
          },
        },
      },
    }),
    /collision/i,
  );
  assert.deepEqual(readFileSync(path.join(product, "groups.yaml")), manifest);
  rmSync(path.join(product, "export/stl/v001"), { recursive: true });
  writeFileSync(path.join(product, "export/stl/body.stl"), "invalid STL");
  group.parts[0].meshes[0].sha256 = hash(
    path.join(product, "export/stl/body.stl"),
  );
  writeFileSync(
    path.join(product, "groups.yaml"),
    stringify({ product: "model", groups: [group] }),
  );
  const invalidManifest = readFileSync(path.join(product, "groups.yaml"));
  await assert.rejects(migrateVersions(product, { root, apply: true }), /STL/);
  assert.deepEqual(
    readFileSync(path.join(product, "groups.yaml")),
    invalidManifest,
  );
  assert.equal(existsSync(path.join(product, "versions.yaml")), false);
  assert.equal(existsSync(path.join(product, ".aps-version-lock")), false);
  assert.equal(
    existsSync(path.join(product, "export/stl/v001/body-v001.stl")),
    false,
  );
});

test("version and preview commands expose help, completion and dry-run/apply CLI behavior", (t) => {
  const { root, product } = fixture(t);
  assert.match(helpText(["version", "create", "--help"])!, /--from.*required/);
  assert.equal(commandOptions(["version", "migrate"]).get("apply"), true);
  assert.equal(commandOptions(["assets", "preview"]).get("config"), false);
  assert.ok(
    completionCandidates(["version"], "m").some(
      (item) => item.value === "migrate",
    ),
  );
  const result = spawnSync(
    process.execPath,
    [
      path.join(repo, "apps/aps_cli/bin/aps-node.js"),
      "version",
      "migrate",
      path.relative(root, product),
      "--root",
      root,
    ],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).applied, false);
  assert.equal(existsSync(path.join(product, "versions.yaml")), false);
  const run = (args: string[]) =>
    spawnSync(
      process.execPath,
      [
        path.join(repo, "apps/aps_cli/bin/aps-node.js"),
        ...args,
        "--root",
        root,
      ],
      { encoding: "utf8" },
    );
  const migrated = run([
    "version",
    "migrate",
    path.relative(root, product),
    "--apply",
  ]);
  assert.equal(migrated.status, 0, migrated.stderr);
  assert.equal(JSON.parse(migrated.stdout).applied, true);
  const created = run([
    "version",
    "create",
    path.relative(root, product),
    "v002",
    "--from",
    "v001",
    "--apply",
  ]);
  assert.equal(created.status, 0, created.stderr);
  assert.equal(JSON.parse(created.stdout).applied, true);
  const previewed = run([
    "assets",
    "preview",
    path.relative(root, product),
    "--group",
    "assembly-v002",
  ]);
  assert.equal(previewed.status, 0, previewed.stderr);
  assert.match(previewed.stdout, /Generated 1 previews; inventoried/);
  assert.match(
    helpText(["workflow", "select-version", "--help"])!,
    /--bind-legacy/,
  );
  assert.ok(
    completionCandidates(["workflow"], "select").some(
      (item) => item.value === "select-version",
    ),
  );
  const rejected = run([
    "workflow",
    "select-version",
    path.relative(root, product),
    "v001",
    "--bind-legacy",
  ]);
  assert.equal(rejected.status, 2);
  assert.match(rejected.stderr, /requires --approval/);
  assert.equal(loadWorkflow(product).active_version, "v002");
  const selected = run([
    "workflow",
    "select-version",
    path.relative(root, product),
    "v001",
  ]);
  assert.equal(selected.status, 0, selected.stderr);
  assert.match(selected.stdout, /version v001/);
  assert.equal(loadWorkflow(product).active_version, "v001");
  assert.equal(
    loadWorkflow(product).version_states!.v001.physical_print_status,
    "pending",
  );
  const stale = run([
    "workflow",
    "select-version",
    path.relative(root, product),
    "v002",
    "--expected-state",
    "stale-token",
  ]);
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /changed/i);
  assert.equal(loadWorkflow(product).active_version, "v001");
});

test("stale authored configuration remains an actionable failure with no partial outputs", async (t) => {
  const { root, product } = fixture(t);
  const config = JSON.stringify({
    product: path.join(product, "wrong"),
    groups: [],
  });
  writeFileSync(path.join(product, "review/group-preview-config.json"), config);
  const manifest = readFileSync(path.join(product, "groups.yaml"));
  await assert.rejects(
    migrateVersions(product, { root, apply: true }),
    /Authored preview configuration is stale or invalid/,
  );
  assert.equal(
    readFileSync(
      path.join(product, "review/group-preview-config.json"),
      "utf8",
    ),
    config,
  );
  assert.deepEqual(readFileSync(path.join(product, "groups.yaml")), manifest);
  assert.equal(existsSync(path.join(product, "versions.yaml")), false);
  assert.equal(existsSync(path.join(product, ".workflow.lock")), false);
  assert.equal(
    existsSync(path.join(product, "package/v001/assembly-v001.3mf")),
    false,
  );
});
