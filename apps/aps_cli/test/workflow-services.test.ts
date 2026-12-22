import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  symlinkSync,
} from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { ZipFile } from "yazl";
import { stringify } from "../src/yaml.js";
import { loadAssets, loadVersions, loadWorkflow } from "../src/manifests.js";
import { loadGroups } from "../src/groups.js";
import {
  activateVersion,
  activeWorkflowState,
  advance,
  createRelease,
  evaluateWorkflowReadiness,
  printResult,
  selectVersion,
} from "../src/workflow.js";

function fixture(t: TestContext) {
  const root = path.resolve(`.workflow-tests-${randomUUID()}`);
  mkdirSync(root);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (relative: string, data: unknown) => {
    const file = path.join(root, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(
      file,
      typeof data === "string" || Buffer.isBuffer(data)
        ? data
        : stringify(data),
    );
  };
  write("config/studio.yaml", {});
  write("config/printer/bambu.yaml", {
    slug: "bambu",
    name: "Printer",
    build_volume_mm: { x: 256, y: 256, z: 256 },
    nozzle_diameter_mm: 0.4,
    minimum_wall_mm: 0.8,
    minimum_detail_mm: 0.8,
    max_material_slots: 1,
  });
  write("product.yaml", {
    slug: "model",
    name: "Model",
    printer_profile: "bambu",
  });
  write("workflow.yaml", {
    product: "model",
    current_stage: "brief",
    approvals: {},
    blockers: [],
    physical_print_status: "pending",
    history: [],
  });
  const hash = (file: string) =>
    createHash("sha256")
      .update(readFileSync(path.join(root, file)))
      .digest("hex");
  async function bound() {
    write("source/model.blend", "source");
    write("export/stl/v1/model-v1.stl", "mesh");
    write("package/v1/model-v1.3mf", "package");
    write("preview/v1-front.png", "front");
    write("preview/v1-back.png", "back");
    write("groups.yaml", {
      product: "model",
      groups: [
        {
          id: "model-v1",
          name: "Model",
          revision: "v1",
          package: "package/v1/model-v1.3mf",
          materials: [
            { id: "body", name: "Body", color: "#ffffff", material: "pla" },
          ],
          parts: [
            {
              id: "body",
              name: "Body",
              quantity: 1,
              meshes: [
                {
                  asset: "export/stl/v1/model-v1.stl",
                  material: "body",
                  sha256: hash("export/stl/v1/model-v1.stl"),
                },
              ],
            },
          ],
        },
      ],
    });
    write("versions.yaml", {
      schema_version: "1.0",
      product: "model",
      versions: [
        {
          id: "v1",
          name: "First",
          order: 1,
          groups: ["model-v1"],
          primary_group: "model-v1",
        },
        {
          id: "v2",
          name: "Second",
          order: 2,
          groups: ["model-v2"],
          primary_group: "model-v2",
        },
      ],
    });
    // The second version is only selected in reset tests, not evaluated for evidence.
    const group = loadGroupsWithoutSecond();
    const zip = new ZipFile();
    zip.addBuffer(
      Buffer.from(JSON.stringify({ group })),
      "Metadata/aps_group.json",
    );
    zip.end();
    const chunks: Buffer[] = [];
    for await (const chunk of zip.outputStream)
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    write("package/v1/model-v1.3mf", Buffer.concat(chunks));
    write("assets.yaml", {
      product: "model",
      generated_at: new Date().toISOString(),
      groups: [group],
      assets: [
        "source/model.blend",
        "export/stl/v1/model-v1.stl",
        "package/v1/model-v1.3mf",
        "preview/v1-front.png",
        "preview/v1-back.png",
      ].map((file) => ({
        path: file,
        kind: file.startsWith("source")
          ? "source"
          : file.startsWith("export")
            ? "export"
            : file.startsWith("package")
              ? "package"
              : "preview",
        format: path.extname(file).slice(1),
        role: "primary",
        sha256: hash(file),
        size_bytes: readFileSync(path.join(root, file)).length,
        release_eligible: true,
      })),
    });
    write(
      "review/images.json",
      JSON.stringify({
        schema_version: "1.0",
        product: "model",
        version: "v1",
        source: "source/model.blend",
        source_sha256: hash("source/model.blend"),
        groups: ["preview/v1-front.png", "preview/v1-back.png"].map(
          (image) => ({
            group,
            image,
            image_sha256: hash(image),
            width: 100,
            height: 100,
          }),
        ),
      }),
    );
    activateVersion(root, "v1");
    return group;
  }
  function loadGroupsWithoutSecond() {
    const versions = readFileSync(path.join(root, "versions.yaml"));
    rmSync(path.join(root, "versions.yaml"));
    const group = loadGroups(root)[0];
    writeFileSync(path.join(root, "versions.yaml"), versions);
    // Retain a second valid group so ownership validation remains strict.
    write("export/stl/v2/model-v2.stl", "mesh");
    write("groups.yaml", {
      product: "model",
      groups: [
        group,
        {
          ...group,
          id: "model-v2",
          revision: "v2",
          package: "package/v2/model-v2.3mf",
          parts: [
            {
              ...group.parts[0],
              meshes: [
                {
                  ...group.parts[0].meshes[0],
                  asset: "export/stl/v2/model-v2.stl",
                },
              ],
            },
          ],
        },
      ],
    });
    return group;
  }
  return { root, write, bound };
}

test("legacy state stays unbound and new versions never inherit approvals or physical success", async (t) => {
  const { root, write, bound } = fixture(t);
  write("workflow.yaml", {
    product: "model",
    current_stage: "release",
    approvals: { release: "legacy approval" },
    physical_print_status: "passed",
    history: [],
  });
  assert.equal(evaluateWorkflowReadiness(root).binding, "unbound");
  await bound();
  const state = activeWorkflowState(loadWorkflow(root));
  assert.equal(state.current_stage, "brief");
  assert.equal(state.physical_print_status, "pending");
  assert.deepEqual(state.approvals, {});
  assert.equal(loadWorkflow(root).physical_print_status, "passed");
  activateVersion(root, "v2");
  assert.equal(activeWorkflowState(loadWorkflow(root)).current_stage, "brief");
});

test("all stages share current-version evidence, approvals, blockers and stale-state checks", async (t) => {
  const { root, write, bound } = fixture(t);
  await bound();
  const token = evaluateWorkflowReadiness(root).stateToken;
  advance(root, "design", "design", undefined, {
    version: "v1",
    expectedState: token,
  });
  assert.throws(
    () =>
      advance(root, "review", "review", "approval", {
        version: "v1",
        expectedState: token,
      }),
    /state changed/,
  );
  assert.throws(() => advance(root, "review", "review"), /approval reference/);
  advance(root, "review", "review", "review approval");
  write("preview/v1-front.png", "changed");
  assert.throws(
    () => advance(root, "print-validation", "test", "approval"),
    /two PNG/,
  );
  write("preview/v1-front.png", "front");
  advance(root, "print-validation", "test", "approval");
  printResult(root, "failed", "physical failure");
  assert.throws(
    () => createRelease(root, "r1", "approval", "notes"),
    /passed physical print/,
  );
  const workflow = loadWorkflow(root);
  activeWorkflowState(workflow).blockers.push("repair needed");
  write("workflow.yaml", workflow);
  assert.throws(() => printResult(root, "passed", "test"), /repair needed/);
  printResult(root, "failed", "still failed");
});

test("release preflight and failed writes preserve state and immutable assets", async (t) => {
  const { root, write, bound } = fixture(t);
  await bound();
  advance(root, "design", "design");
  advance(root, "review", "review", "approval");
  advance(root, "print-validation", "print", "approval");
  printResult(root, "passed", "physical evidence");
  const before = readFileSync(path.join(root, "workflow.yaml"), "utf8");
  const packageBytes = readFileSync(path.join(root, "package/v1/model-v1.3mf"));
  write("package/v1/model-v1.3mf", "bad");
  assert.throws(
    () => createRelease(root, "r1", "approval", "notes"),
    /checksum/,
  );
  assert.equal(readFileSync(path.join(root, "workflow.yaml"), "utf8"), before);
  write("package/v1/model-v1.3mf", packageBytes);
  write(".workflow.lock", "other writer");
  assert.throws(
    () => createRelease(root, "r1", "approval", "notes"),
    /product lock/,
  );
  rmSync(path.join(root, ".workflow.lock"));
  write("release", "cannot create directory");
  assert.throws(() => createRelease(root, "r1", "approval", "notes"));
  assert.equal(readFileSync(path.join(root, "workflow.yaml"), "utf8"), before);
  rmSync(path.join(root, "release"));
  const rename = t.mock.method(fs, "renameSync", () => {
    throw new Error("simulated workflow commit failure");
  });
  syncBuiltinESMExports();
  try {
    assert.throws(
      () => createRelease(root, "r1", "approval", "notes"),
      /commit failure/,
    );
    assert.equal(existsSync(path.join(root, "release/r1")), false);
    assert.equal(
      readFileSync(path.join(root, "workflow.yaml"), "utf8"),
      before,
    );
  } finally {
    rename.mock.restore();
    syncBuiltinESMExports();
  }
  const released = createRelease(root, "r1", "approval", "notes");
  assert.ok(existsSync(released));
  const immutable = readFileSync(released, "utf8");
  assert.equal(
    activeWorkflowState(loadWorkflow(root)).current_stage,
    "release",
  );
  assert.throws(
    () => createRelease(root, "r1", "approval", "notes"),
    /immutable/,
  );
  assert.equal(readFileSync(released, "utf8"), immutable);
});

test("release path traversal and external symlink evidence never qualify", async (t) => {
  const { root, bound } = fixture(t);
  await bound();
  assert.throws(
    () => createRelease(root, "../escape", "approval", ""),
    /identifier/,
  );
  rmSync(path.join(root, "source/model.blend"));
  symlinkSync(
    path.resolve("package.json"),
    path.join(root, "source/model.blend"),
  );
  assert.equal(
    evaluateWorkflowReadiness(root, { target: "review", approval: "approval" })
      .ready,
    false,
  );
});

test("review source provenance resolves current owned exports, not unrelated older reports", async (t) => {
  const { root, write, bound } = fixture(t);
  await bound();
  rmSync(path.join(root, "review/images.json"));
  const sourceHash = createHash("sha256").update("source").digest("hex");
  const meshHash = createHash("sha256").update("mesh").digest("hex");
  const report = {
    source: "source/model.blend",
    source_sha256: sourceHash,
    parts: [
      {
        components: [
          { stl: "export/stl/v2/model-v2.stl", stl_sha256: meshHash },
        ],
      },
    ],
  };
  write("review/export.json", JSON.stringify(report));
  assert.equal(
    evaluateWorkflowReadiness(root, {
      target: "review",
      approval: "approval",
    }).requirements.find((item) => item.id === "source")?.status,
    "unmet",
  );
  report.parts[0].components[0].stl = "export/stl/v1/model-v1.stl";
  write("review/export.json", JSON.stringify(report));
  assert.equal(
    evaluateWorkflowReadiness(root, { target: "review", approval: "approval" })
      .ready,
    true,
  );
  assert.equal(
    evaluateWorkflowReadiness(root, {
      target: "print-validation",
      approval: "approval",
    }).requirements.find((item) => item.id === "previews")?.status,
    "unmet",
  );
  write(
    "review/v1-export.json",
    JSON.stringify({
      version: "older-version",
      source: "source/model.blend",
      source_sha256: sourceHash,
      parts: [
        {
          components: [
            {
              stl: "export/stl/v2/model-v2.stl",
              stl_sha256: meshHash,
            },
          ],
        },
      ],
    }),
  );
  assert.ok(
    evaluateWorkflowReadiness(root, {
      target: "review",
      approval: "approval",
    }).diagnostics?.some(
      (item) =>
        item.evidence === "review/v1-export.json" &&
        /stale version/.test(item.reason),
    ),
  );
});

test("a checksummed old package copied into a current path cannot satisfy release readiness", async (t) => {
  const { root, write, bound } = fixture(t);
  const group = await bound();
  const zip = new ZipFile();
  zip.addBuffer(
    Buffer.from(
      JSON.stringify({ group: { ...group, revision: "old-version" } }),
    ),
    "Metadata/aps_group.json",
  );
  zip.end();
  const chunks: Buffer[] = [];
  for await (const chunk of zip.outputStream)
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  const bytes = Buffer.concat(chunks);
  write(group.package, bytes);
  const inventory = loadAssets(root);
  const record = inventory.assets.find(
    (asset) => asset.path === group.package,
  )!;
  record.sha256 = createHash("sha256").update(bytes).digest("hex");
  record.size_bytes = bytes.length;
  write("assets.yaml", inventory);
  assert.equal(
    evaluateWorkflowReadiness(root, {
      target: "release",
      approval: "approval",
    }).requirements.find((item) => item.id === "package")?.status,
    "unmet",
  );
});

test("explicit legacy binding validates gates, preserves original state, and never overwrites qualification", async (t) => {
  const { root, write, bound } = fixture(t);
  await bound();
  const workflow = loadWorkflow(root);
  workflow.current_stage = "print-validation";
  workflow.physical_print_status = "passed";
  workflow.approvals = {
    review: "legacy-review",
    "print-validation": "legacy-test",
    "physical-print": "legacy-physical-evidence",
  };
  workflow.history = [
    {
      stage: "print-validation",
      at: new Date().toISOString(),
      note: "original physical test",
    },
  ];
  write("workflow.yaml", workflow);
  const original = readFileSync(path.join(root, "workflow.yaml"), "utf8");
  assert.throws(
    () => selectVersion(root, "v1", { bindLegacy: true }),
    /mapping approval/,
  );
  assert.equal(
    readFileSync(path.join(root, "workflow.yaml"), "utf8"),
    original,
  );
  const mapped = selectVersion(root, "v1", {
    bindLegacy: true,
    approval: "human-mapping-approval",
  });
  assert.equal(mapped.current_stage, "print-validation");
  assert.deepEqual(mapped.history, workflow.history);
  const state = activeWorkflowState(mapped);
  assert.equal(state.physical_print_status, "passed");
  assert.equal(state.approvals["physical-print"], "legacy-physical-evidence");
  assert.equal(state.approvals["legacy-mapping"], "human-mapping-approval");
  assert.match(
    state.history.at(-1)!.note,
    /Explicitly bound.*v1.*human-mapping-approval/,
  );
  assert.throws(
    () =>
      selectVersion(root, "v1", {
        bindLegacy: true,
        approval: "another-approval",
      }),
    /existing qualified/,
  );
  const token = evaluateWorkflowReadiness(root).stateToken;
  selectVersion(root, "v2");
  assert.equal(
    activeWorkflowState(loadWorkflow(root)).physical_print_status,
    "pending",
  );
  assert.throws(
    () => selectVersion(root, "v1", { expectedState: token }),
    /state changed/,
  );
  selectVersion(root, "v1");
  assert.equal(
    activeWorkflowState(loadWorkflow(root)).physical_print_status,
    "passed",
  );
});

test("legacy mapping cannot copy success with stale selected evidence or missing historical approvals", async (t) => {
  const { root, write, bound } = fixture(t);
  await bound();
  const workflow = loadWorkflow(root);
  workflow.current_stage = "print-validation";
  workflow.approvals = { "print-validation": "legacy-test" };
  write("workflow.yaml", workflow);
  let before = readFileSync(path.join(root, "workflow.yaml"), "utf8");
  assert.throws(
    () => selectVersion(root, "v1", { bindLegacy: true, approval: "mapping" }),
    /approval reference.*review/,
  );
  assert.equal(readFileSync(path.join(root, "workflow.yaml"), "utf8"), before);
  workflow.approvals.review = "legacy-review";
  workflow.physical_print_status = "passed";
  write("workflow.yaml", workflow);
  before = readFileSync(path.join(root, "workflow.yaml"), "utf8");
  assert.throws(
    () => selectVersion(root, "v1", { bindLegacy: true, approval: "mapping" }),
    /original evidence reference/,
  );
  workflow.approvals["physical-print"] = "legacy-test-evidence";
  write("workflow.yaml", workflow);
  write("preview/v1-front.png", "changed");
  before = readFileSync(path.join(root, "workflow.yaml"), "utf8");
  assert.throws(
    () => selectVersion(root, "v1", { bindLegacy: true, approval: "mapping" }),
    /two PNG/,
  );
  assert.equal(readFileSync(path.join(root, "workflow.yaml"), "utf8"), before);
});

test("selected malformed reports are actionable while unrelated reports and valid alternatives remain usable", async (t) => {
  const { root, write, bound } = fixture(t);
  const group = await bound();
  const previewFingerprint = "a".repeat(64);
  const malformedPreview = `review/group-previews-${previewFingerprint}.json`;
  write(
    `preview/groups-${previewFingerprint}/${group.id}.png`,
    "selected preview image",
  );
  write(malformedPreview, "{ invalid");
  const rawSelection = `"version": "v1", "${group.parts[0].meshes[0].asset}"`;
  write("review/source-export.json", rawSelection);
  write("review/cad-source-export.json", rawSelection);
  write("review/group-preview.json", `"group": "${group.id}"`);
  write("review/model-v1-cad-audit.json", rawSelection);
  write(
    "review/source-export-missing-parts.json",
    JSON.stringify({ version: "v1" }),
  );
  write("review/model-v1-source-malformed.json", "{ invalid");
  write(
    "review/model-v1-source.json",
    JSON.stringify({
      version: "v1",
      source: "source/model.blend",
      parts: "invalid",
    }),
  );
  write(
    "review/model-v1-export-audit.json",
    JSON.stringify({
      schema_version: "1.0",
      product: "model",
      version: "v1",
      source: "source/model.blend",
      parts: [
        {
          components: [
            {
              stl: group.parts[0].meshes[0].asset,
              stl_sha256: group.parts[0].meshes[0].sha256,
            },
          ],
        },
      ],
    }),
  );
  write(
    "review/model-v1-photo-qc.json",
    JSON.stringify({
      schema_version: "1.0",
      product: "model",
      version: "v1",
      groups: [
        {
          group,
          image: "preview/v1-front.png",
          image_sha256: "not a canonical preview report",
        },
      ],
    }),
  );
  write(
    "review/model-v1-staging.json",
    JSON.stringify({ version: "v1", groups: [group], parts: "staging data" }),
  );
  write(
    "review/model-v1-preview-image-qc.json",
    JSON.stringify({
      schema_version: "1.0",
      product: "model",
      version: "v1",
      groups: [
        {
          group,
          image: "preview/v1-front.png",
          image_sha256: "not a canonical preview report",
        },
      ],
    }),
  );
  write(
    "review/unrelated.json",
    JSON.stringify({ groups: { arbitrary: true }, parts: "unrelated data" }),
  );
  const readiness = evaluateWorkflowReadiness(root, {
    target: "print-validation",
    approval: "approval",
  });
  assert.equal(readiness.ready, true);
  assert.ok(
    readiness.diagnostics?.some(
      (item) =>
        item.evidence === "review/model-v1-source-malformed.json" &&
        /repair or regenerate/.test(item.reason),
    ),
  );
  assert.ok(
    readiness.diagnostics?.some(
      (item) =>
        item.evidence === malformedPreview &&
        /repair or regenerate/.test(item.reason),
    ),
  );
  for (const evidence of [
    "review/source-export.json",
    "review/cad-source-export.json",
    "review/group-preview.json",
  ])
    assert.ok(
      readiness.diagnostics?.some(
        (item) =>
          item.evidence === evidence &&
          /repair or regenerate/.test(item.reason),
      ),
      `${evidence} must use recognizable filename/raw markers to select malformed current evidence`,
    );
  assert.ok(
    readiness.diagnostics?.some(
      (item) =>
        item.evidence === "review/source-export-missing-parts.json" &&
        /parts must be an array/.test(item.reason),
    ),
  );
  assert.ok(
    readiness.diagnostics?.some(
      (item) =>
        item.evidence === "review/model-v1-source.json" &&
        /parts must be an array/.test(item.reason),
    ),
  );
  assert.equal(
    readiness.diagnostics?.some(
      (item) => item.evidence === "review/unrelated.json",
    ),
    false,
  );
  for (const evidence of [
    "review/model-v1-export-audit.json",
    "review/model-v1-photo-qc.json",
    "review/model-v1-staging.json",
    "review/model-v1-preview-image-qc.json",
    "review/model-v1-cad-audit.json",
  ])
    assert.equal(
      readiness.diagnostics?.some((item) => item.evidence === evidence),
      false,
      `${evidence} must not be interpreted as canonical source or preview provenance`,
    );
});

test("unexpected evidence scan failures surface rather than silently becoming missing evidence", async (t) => {
  const { root, bound } = fixture(t);
  await bound();
  const readdir = t.mock.method(fs, "readdirSync", () => {
    throw Object.assign(new Error("permission denied"), { code: "EACCES" });
  });
  syncBuiltinESMExports();
  try {
    const readiness = evaluateWorkflowReadiness(root, {
      target: "review",
      approval: "approval",
    });
    assert.equal(readiness.ready, false);
    assert.ok(
      readiness.requirements.some((item) =>
        /Could not scan evidence directory review.*permission denied/.test(
          item.reason,
        ),
      ),
    );
  } finally {
    readdir.mock.restore();
    syncBuiltinESMExports();
  }
});

test("product and coupon sources jointly cover version meshes without accepting missing or old provenance", async (t) => {
  const { root, write, bound } = fixture(t);
  const product = await bound();
  const groups = loadGroups(root);
  const versions = loadVersions(root)!;
  const coupon = structuredClone(product);
  coupon.id = "coupon-v1";
  coupon.kind = "coupon";
  coupon.name = "Fit coupon";
  coupon.package = "package/v1/coupon-v1.3mf";
  coupon.parts[0].meshes[0].asset = "export/stl/v1/coupon-v1.stl";
  coupon.parts[0].meshes[0].sha256 = createHash("sha256")
    .update("coupon mesh")
    .digest("hex");
  groups.push(coupon);
  versions.versions
    .find((version) => version.id === "v1")!
    .groups.push(coupon.id);
  write("groups.yaml", { product: "model", groups });
  write("versions.yaml", versions);
  write("source/coupon.blend", "coupon source");
  write("export/stl/v1/coupon-v1.stl", "coupon mesh");
  rmSync(path.join(root, "review/images.json"));
  write(
    "review/product-v1-export.json",
    JSON.stringify({
      source: "source/model.blend",
      source_sha256: createHash("sha256").update("source").digest("hex"),
      parts: [
        {
          components: [
            {
              stl: product.parts[0].meshes[0].asset,
              stl_sha256: product.parts[0].meshes[0].sha256,
            },
          ],
        },
      ],
    }),
  );
  const couponReport = {
    source: "source/coupon.blend",
    source_sha256: createHash("sha256").update("coupon source").digest("hex"),
    parts: [
      {
        components: [
          {
            stl: "export/stl/v2/old-coupon-v2.stl",
            stl_sha256: coupon.parts[0].meshes[0].sha256,
          },
        ],
      },
    ],
  };
  write("review/coupon-v1-export.json", JSON.stringify(couponReport));
  const incomplete = evaluateWorkflowReadiness(root, {
    target: "review",
    approval: "approval",
  });
  assert.equal(incomplete.ready, false);
  assert.match(
    incomplete.requirements.find((item) => item.id === "source")!.reason,
    /coupon-v1.stl/,
  );
  couponReport.parts[0].components[0].stl = coupon.parts[0].meshes[0].asset;
  write("review/coupon-v1-export.json", JSON.stringify(couponReport));
  assert.equal(
    evaluateWorkflowReadiness(root, { target: "review", approval: "approval" })
      .ready,
    true,
  );
  write("source/coupon.blend", "changed source");
  assert.equal(
    evaluateWorkflowReadiness(root, { target: "review", approval: "approval" })
      .ready,
    false,
  );
});
