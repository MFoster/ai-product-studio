import assert from "node:assert/strict";
import { test } from "node:test";
import Ajv from "ajv";
import addFormats from "ajv-formats";
import { parseVersions, readSchema, resolveVersions } from "../index.js";

const fixture = () => ({
  schema_version: "1.0",
  product: "model",
  versions: [
    {
      id: "v002",
      name: "Second",
      order: 8,
      groups: ["assembly-v002"],
      primary_group: "assembly-v002",
    },
    {
      id: "v001",
      name: "First",
      order: 2,
      groups: ["assembly-v001"],
      primary_group: "assembly-v001",
    },
  ],
});
const groups = () =>
  fixture().versions.map((version) => ({
    id: version.groups[0],
    revision: version.id,
    kind: "product",
    package: `package/${version.id}/assembly-${version.id}.3mf`,
    parts: [
      {
        meshes: [
          {
            asset: `export/stl/${version.id}/body-${version.id}.stl`,
            sha256: "a".repeat(64),
          },
        ],
      },
    ],
  }));

test("versions sort by explicit order and identical hashes do not imply shared mesh ownership", () => {
  assert.deepEqual(
    resolveVersions(fixture(), groups()).map((version) => version.id),
    ["v002", "v001"],
  );
  const versions = fixture();
  parseVersions(versions);
  assert.deepEqual(versions, fixture());
  assert.ok(
    new Ajv({ strict: false }).compile(readSchema("versions"))(versions),
  );
});

test("invalid identities, orders, memberships, primary groups and owned paths are rejected", () => {
  for (const change of [
    (value) => {
      value.versions[0].order = 2;
    },
    (value) => {
      value.versions[0].id = "bad/id";
    },
    (value) => {
      value.versions[0].primary_group = "unknown";
    },
    (value) => {
      value.versions[0].groups.push("assembly-v001");
    },
    (value) => {
      value.versions[0].primary_image = "../outside.png";
    },
    (value) => {
      value.archived_assets = ["export/../outside.stl"];
    },
  ]) {
    const versions = fixture();
    change(versions);
    assert.throws(() => parseVersions(versions), /versions.yaml/);
  }
  for (const change of [
    (value) => {
      value[0].revision = "v001";
    },
    (value) => {
      value[0].parts[0].meshes[0].asset = "export/stl/v001/shared.stl";
    },
    (value) => {
      value[0].package = "package/legacy.3mf";
    },
    (value) => {
      value[0].kind = "coupon";
    },
    (value) => {
      value.pop();
    },
  ]) {
    const value = groups();
    change(value);
    assert.throws(() => parseVersions(fixture(), value), /versions.yaml/);
  }
});

test("brief and copy provenance fields are schema-approved without weakening additionalProperties", () => {
  const ajv = new Ajv({ strict: false });
  addFormats(ajv);
  const product = {
    schema_version: "1.0",
    slug: "model",
    name: "Model",
    brief: "brief/brief.md",
  };
  assert.ok(ajv.compile(readSchema("product"))(product));
  const manifest = {
    product: "model",
    groups: [
      {
        id: "assembly",
        name: "Assembly",
        revision: "v001",
        kind: "coupon",
        package: "package/coupon.3mf",
        materials: [{ id: "body", name: "Body", color: "#445566" }],
        parts: [
          {
            id: "body",
            name: "Body",
            meshes: [
              {
                asset: "export/stl/v001/body-v001.stl",
                material: "body",
                sha256: "a".repeat(64),
                source: {
                  asset: "export/stl/body.stl",
                  sha256: "a".repeat(64),
                },
              },
            ],
          },
        ],
      },
    ],
  };
  assert.ok(ajv.compile(readSchema("group"))(manifest));
  assert.ok(
    ajv.compile(readSchema("asset"))({
      ...manifest,
      generated_at: "2026-12-08T00:00:00Z",
      assets: [],
    }),
  );
  manifest.groups[0].parts[0].meshes[0].source.unknown = true;
  assert.equal(ajv.compile(readSchema("group"))(manifest), false);
});
