import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { generateGroupPreviews } from "../src/previews.js";
import type { AssetGroup } from "../src/manifests.js";

function fixture() {
  const directory = mkdtempSync(path.join(os.tmpdir(), "aps-preview-test-"));
  mkdirSync(path.join(directory, "export/stl/v001"), { recursive: true });
  writeFileSync(
    path.join(directory, "product.yaml"),
    "schema_version: '1.0'\nslug: sample\nname: Sample\n",
  );
  const vertices = [
    [0, 0, 0],
    [30, 0, 0],
    [0, 30, 0],
    [0, 0, 30],
  ];
  const faces = [
    [0, 2, 1],
    [0, 1, 3],
    [0, 3, 2],
    [1, 2, 3],
  ];
  const stl = Buffer.alloc(84 + faces.length * 50);
  stl.writeUInt32LE(faces.length, 80);
  for (const [index, face] of faces.entries())
    for (const [corner, vertex] of face.entries())
      for (let axis = 0; axis < 3; axis++)
        stl.writeFloatLE(
          vertices[vertex][axis],
          84 + index * 50 + 12 + corner * 12 + axis * 4,
        );
  const asset = "export/stl/v001/body-v001.stl";
  writeFileSync(path.join(directory, asset), stl);
  const hash = createHash("sha256").update(stl).digest("hex");
  const group: AssetGroup = {
    id: "sample-v001",
    name: "Sample",
    revision: "v001",
    description: "",
    package: "package/sample-v001.3mf",
    materials: [{ id: "red", name: "Red", color: "#d04040", material: "pla" }],
    parts: [
      {
        id: "body",
        name: "Body",
        quantity: 3,
        meshes: [{ asset, sha256: hash, material: "red" }],
      },
    ],
    layout: { spacing_mm: 6, margin_mm: 5, orientation: "preserve-source" },
  };
  return { directory, group, stl };
}

test("component previews render visible colored geometry with quantities and reproducible provenance", async () => {
  const { directory, group, stl } = fixture();
  try {
    const outputs = await generateGroupPreviews(directory, [group]);
    const image = readFileSync(path.join(directory, outputs[0]));
    assert.equal(image.readUInt32BE(16), 960);
    assert.equal(image.readUInt32BE(20), 420);
    const compressed = [];
    for (let offset = 8; offset < image.length;) {
      const length = image.readUInt32BE(offset);
      if (image.toString("ascii", offset + 4, offset + 8) === "IDAT")
        compressed.push(image.subarray(offset + 8, offset + 8 + length));
      offset += 12 + length;
    }
    const pixels = inflateSync(Buffer.concat(compressed));
    let red = 0;
    for (let y = 0; y < 420; y++)
      for (let x = 0; x < 960; x++) {
        const offset = y * (960 * 3 + 1) + 1 + x * 3;
        if (pixels[offset] > pixels[offset + 1] * 2) red++;
      }
    assert.ok(
      red > 10_000,
      "preview must show actual material-colored geometry, not just a placeholder",
    );
    const fingerprint = outputs[0].split("/")[1].slice("groups-".length);
    const reportFile = path.join(
      directory,
      `review/group-previews-${fingerprint}.json`,
    );
    const report = JSON.parse(readFileSync(reportFile, "utf8"));
    assert.equal(report.groups[0].kind, "component-layout");
    assert.equal(report.groups[0].parts[0].quantity, 3);
    assert.deepEqual(report.groups[0].mesh_hashes, {
      [group.parts[0].meshes[0].asset]: group.parts[0].meshes[0].sha256,
    });
    const before = readFileSync(reportFile);
    assert.deepEqual(await generateGroupPreviews(directory, [group]), outputs);
    assert.deepEqual(readFileSync(reportFile), before);
    assert.deepEqual(
      readFileSync(path.join(directory, group.parts[0].meshes[0].asset)),
      stl,
    );
    writeFileSync(path.join(directory, outputs[0]), Buffer.from("corrupt"));
    await assert.rejects(
      generateGroupPreviews(directory, [group]),
      /Cached preview is corrupt/,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("component preview caches reject corrupted provenance", async () => {
  const { directory, group } = fixture();
  try {
    const [image] = await generateGroupPreviews(directory, [group]);
    const fingerprint = image.split("/")[1].slice("groups-".length);
    const reportFile = path.join(
      directory,
      `review/group-previews-${fingerprint}.json`,
    );
    const original = JSON.parse(readFileSync(reportFile, "utf8"));
    const corruptions = [
      (report: any) => delete report.schema_version,
      (report: any) => (report.product = "other"),
      (report: any) => (report.groups[0].kind = "assembled"),
      (report: any) => (report.groups[0].width = 1),
      (report: any) => (report.groups[0].height = 1),
      (report: any) => delete report.groups[0].mesh_hashes,
      (report: any) => (report.groups[0].mesh_hashes.extra = "wrong"),
      (report: any) =>
        (report.groups[0].mesh_hashes[group.parts[0].meshes[0].asset] =
          "wrong"),
    ];
    for (const corrupt of corruptions) {
      const report = structuredClone(original);
      corrupt(report);
      writeFileSync(reportFile, JSON.stringify(report));
      await assert.rejects(
        generateGroupPreviews(directory, [group]),
        /Cached preview is corrupt/,
      );
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("explicit authored config also generates remaining component layouts", async () => {
  const { directory, group } = fixture();
  try {
    const coupon = structuredClone(group);
    coupon.id = "coupon-v001";
    coupon.package = "package/coupon-v001.3mf";
    mkdirSync(path.join(directory, "review"), { recursive: true });
    mkdirSync(path.join(directory, "source"), { recursive: true });
    const source = Buffer.from("source");
    writeFileSync(path.join(directory, "source/model.blend"), source);
    const hash = (data: Buffer | string) =>
      createHash("sha256").update(data).digest("hex");
    const exportReport = JSON.stringify({
      source: "source/model.blend",
      source_sha256: hash(source),
    });
    writeFileSync(path.join(directory, "review/export.json"), exportReport);
    const shoot = "20261208T000000Z";
    const config = {
      product: directory,
      groups: [group],
      export_report: "review/export.json",
      shoot,
    };
    writeFileSync(
      path.join(directory, "review/custom-config.json"),
      JSON.stringify(config),
    );
    const authoredImage = `preview/groups-${shoot}/${group.id}.png`;
    mkdirSync(path.dirname(path.join(directory, authoredImage)), {
      recursive: true,
    });
    const imageBytes = Buffer.from("cached authored image");
    writeFileSync(path.join(directory, authoredImage), imageBytes);
    writeFileSync(
      path.join(directory, `review/group-previews-${shoot}.json`),
      JSON.stringify({
        product: "sample",
        source_sha256: hash(source),
        export_report_sha256: hash(exportReport),
        groups: [
          { group, image: authoredImage, image_sha256: hash(imageBytes) },
        ],
      }),
    );
    const outputs = await generateGroupPreviews(directory, [group, coupon], {
      config: "review/custom-config.json",
    });
    assert.equal(outputs[0], authoredImage);
    assert.match(
      outputs[1],
      /^preview\/groups-[a-f0-9]{64}\/coupon-v001\.png$/,
    );
    assert.deepEqual(
      await generateGroupPreviews(directory, [group, coupon], {
        config: "review/custom-config.json",
      }),
      outputs,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("preview generation rejects changed and non-manifold meshes without success-shaped reports", async () => {
  const { directory, group, stl } = fixture();
  try {
    const mesh = group.parts[0].meshes[0];
    writeFileSync(path.join(directory, mesh.asset), Buffer.from("changed"));
    await assert.rejects(
      generateGroupPreviews(directory, [group]),
      /checksum mismatch/,
    );
    const open = stl.subarray(0, 84 + 3 * 50);
    open.writeUInt32LE(3, 80);
    writeFileSync(path.join(directory, mesh.asset), open);
    mesh.sha256 = createHash("sha256").update(open).digest("hex");
    await assert.rejects(
      generateGroupPreviews(directory, [group]),
      /closed with outward consistent winding/,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test(
  "authored Blender previews preserve the source and support byte-identical version copies",
  {
    skip: !process.env.BLENDER_PATH,
  },
  async () => {
    const { directory, group } = fixture();
    try {
      const product = path.join(directory, ".aps-version-stage-example");
      mkdirSync(product);
      for (const folder of ["source", "review", "export/stl/v001"])
        mkdirSync(path.join(product, folder), { recursive: true });
      writeFileSync(
        path.join(product, "product.yaml"),
        readFileSync(path.join(directory, "product.yaml")),
      );
      const mesh = group.parts[0].meshes[0];
      writeFileSync(
        path.join(product, mesh.asset),
        readFileSync(path.join(directory, mesh.asset)),
      );
      group.parts[0].quantity = 1;
      const source = path.join(product, "source/model.blend");
      const expression = [
        "import bpy",
        "bpy.ops.wm.read_factory_settings(use_empty=True)",
        "bpy.context.scene.unit_settings.system='METRIC'",
        "bpy.context.scene.unit_settings.scale_length=0.001",
        "mesh=bpy.data.meshes.new('Body')",
        "mesh.from_pydata([(0,0,0),(30,0,0),(0,30,0),(0,0,30)],[],[(0,2,1),(0,1,3),(0,3,2),(1,2,3)])",
        "obj=bpy.data.objects.new('Body',mesh)",
        "bpy.context.collection.objects.link(obj)",
        "material=bpy.data.materials.new('Red')",
        "material.diffuse_color=(0.64,0.05,0.05,1)",
        "obj.data.materials.append(material)",
        `bpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(source)})`,
      ].join(";");
      const created = spawnSync(
        process.env.BLENDER_PATH!,
        ["--background", "--python-expr", expression],
        { encoding: "utf8" },
      );
      assert.equal(created.status, 0, created.stderr);
      const sourceBytes = readFileSync(source);
      const exportReport = {
        source: "source/model.blend",
        source_sha256: createHash("sha256").update(sourceBytes).digest("hex"),
        scene: "Scene",
        palette: [{ group: "red", color: "#d04040" }],
        parts: [
          {
            physical_part: "body",
            components: [
              {
                name: "Body",
                stl: mesh.asset,
                stl_sha256: mesh.sha256,
                material_group: "red",
              },
            ],
          },
        ],
      };
      writeFileSync(
        path.join(product, "review/export.json"),
        JSON.stringify(exportReport),
      );
      const config = {
        product,
        groups: [group],
        export_report: "review/export.json",
        shoot: "20261208T000000Z",
      };
      writeFileSync(
        path.join(product, "review/group-preview-config.json"),
        JSON.stringify(config),
      );
      const outputs = await generateGroupPreviews(product, [group], {
        blender: process.env.BLENDER_PATH,
      });
      const image = readFileSync(path.join(product, outputs[0]));
      assert.equal(image.readUInt32BE(16), 2000);
      assert.equal(image.readUInt32BE(20), 1500);
      assert.equal(
        JSON.parse(
          readFileSync(
            path.join(product, "review/group-previews-20261208T000000Z.json"),
            "utf8",
          ),
        ).product,
        "sample",
      );
      assert.deepEqual(readFileSync(source), sourceBytes);
      assert.deepEqual(
        await generateGroupPreviews(product, [group], {
          blender: process.env.BLENDER_PATH,
        }),
        outputs,
      );
      // The authored object mapping stays attached to the original export path.
      const copiedAsset = "export/stl/v002/body-v002.stl";
      mkdirSync(path.join(product, "export/stl/v002"), { recursive: true });
      writeFileSync(
        path.join(product, copiedAsset),
        readFileSync(path.join(product, mesh.asset)),
      );
      const next = structuredClone(group);
      next.id = "sample-v002";
      next.revision = "v002";
      next.package = "package/sample-v002.3mf";
      next.parts[0].meshes[0] = {
        ...mesh,
        asset: copiedAsset,
        source: { asset: mesh.asset, sha256: mesh.sha256 },
      };
      config.groups = [next];
      config.shoot = "20261208T000001Z";
      writeFileSync(
        path.join(product, "review/group-preview-config.json"),
        JSON.stringify(config),
      );
      const copiedOutputs = await generateGroupPreviews(product, [next], {
        blender: process.env.BLENDER_PATH,
      });
      assert.equal(
        readFileSync(path.join(product, copiedOutputs[0])).readUInt32BE(16),
        2000,
      );
      assert.deepEqual(readFileSync(source), sourceBytes);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
