import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import Ajv from "ajv";
import addFormats from "ajv-formats";
import { readSchema, schemaDirectory, schemaNames } from "../index.js";

test("canonical schemas preserve the established manifest contracts", () => {
  const checksums = JSON.parse(
    readFileSync(new URL("./schema-checksums.json", import.meta.url), "utf8"),
  );
  assert.deepEqual(
    readdirSync(schemaDirectory).sort(),
    [...Object.keys(checksums), "versions.schema.json"].sort(),
  );
  const ajv = new Ajv({ strict: false });
  addFormats(ajv);
  for (const name of schemaNames) {
    const file = `${name}.schema.json`;
    const schema = readSchema(name);
    if (name === "versions") {
      ajv.compile(schema);
      continue;
    }
    const legacy = structuredClone(schema);
    if (name === "product") delete legacy.properties.brief;
    if (name === "group" || name === "asset") {
      delete legacy.$defs.AssetGroup.properties.kind;
      delete legacy.$defs.GroupMesh.properties.source;
    }
    if (name === "workflow") {
      delete legacy.$defs.WorkflowState;
      delete legacy.properties.active_version;
      delete legacy.properties.version_states;
    }
    if (name === "release") delete legacy.properties.design_version;
    assert.equal(
      createHash("sha256")
        .update(`${JSON.stringify(legacy, null, 2)}\n`)
        .digest("hex"),
      checksums[file],
      `${file}: only the approved additive fields may differ from the frozen legacy contract`,
    );
    ajv.compile(schema);
  }
});

test("schema consumers cannot mutate other consumers or traverse the package", () => {
  const original = readSchema("studio");
  const edited = readSchema("studio");
  edited.properties.name.type = "number";
  assert.deepEqual(readSchema("studio"), original);
  assert.throws(() => readSchema("../package"), /Unknown manifest schema/);
});
