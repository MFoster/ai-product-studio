import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
export { parseVersions, resolveVersions } from "./versions.js";

export const schemaNames = Object.freeze([
  "studio",
  "product-line",
  "variant",
  "product",
  "asset",
  "group",
  "versions",
  "material",
  "workflow",
  "printer",
  "slice",
  "release",
]);

export const schemaDirectory = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "schema",
);

export function readSchema(name) {
  if (!schemaNames.includes(name))
    throw new Error(`Unknown manifest schema: ${name}`);
  return JSON.parse(
    readFileSync(path.join(schemaDirectory, `${name}.schema.json`), "utf8"),
  );
}
