import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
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
import { loadAssets, loadVersions, loadWorkflow } from "../src/manifests.js";
import { loadGroups, verifyGroups } from "../src/groups.js";
import { hash } from "../src/legacy-assets.js";
import { verifyAssetManifest } from "../src/assets.js";
import {
  createVersion,
  migrateVersions,
  planVersionMigration,
  planVersionCreation,
} from "../src/versions.js";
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
  const group = {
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
