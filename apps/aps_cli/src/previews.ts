import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { readParts } from "./geometry.js";
import { loadGroups, resolveGroupAsset, verifyGroups } from "./groups.js";
import { loadProduct, type AssetGroup } from "./manifests.js";
import { componentImage } from "./preview-image.js";

const digest = (data: Buffer | string) =>
  createHash("sha256").update(data).digest("hex");
const renderer = "aps-isometric-contact-sheet-v1";

function componentPaths(group: AssetGroup) {
  const fingerprint = digest(JSON.stringify({ renderer, group }));
  return {
    image: `preview/groups-${fingerprint}/${group.id}.png`,
    report: `review/group-previews-${fingerprint}.json`,
  };
}

export function planGroupPreviewPaths(
  productDir: string,
  groups: AssetGroup[],
): string[] {
  const file = resolveGroupAsset(
    productDir,
    "review/group-preview-config.json",
  );
  const config = existsSync(file)
    ? JSON.parse(readFileSync(file, "utf8"))
    : undefined;
  return groups.map((group) =>
    Array.isArray(config?.groups) &&
    /^\d{8}T\d{6}Z$/.test(config.shoot ?? "") &&
    config.groups.some((snapshot: AssetGroup) =>
      isDeepStrictEqual(snapshot, group),
    )
      ? `preview/groups-${config.shoot}/${group.id}.png`
      : componentPaths(group).image,
  );
}

function publish(productDir: string, relative: string, data: Buffer | string) {
  const output = resolveGroupAsset(productDir, relative);
  if (existsSync(output)) {
    if (!readFileSync(output).equals(Buffer.from(data)))
      throw new Error(`Preview collision; refusing overwrite: ${relative}`);
    return;
  }
  mkdirSync(path.dirname(output), { recursive: true });
  const staging = mkdtempSync(path.join(path.dirname(output), ".aps-preview-"));
  try {
    const staged = path.join(staging, "output");
    writeFileSync(staged, data, { flag: "wx" });
    linkSync(staged, output);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

async function authored(
  productDir: string,
  groups: AssetGroup[],
  configPath: string,
  blender: string,
): Promise<string[]> {
  const configFile = resolveGroupAsset(productDir, configPath);
  const config: {
    product?: string;
    groups?: AssetGroup[];
    export_report?: string;
    shoot?: string;
  } = JSON.parse(readFileSync(configFile, "utf8"));
  if (
    config.product !== path.resolve(productDir) ||
    !Array.isArray(config.groups) ||
    !config.groups.length ||
    !config.groups.every((group) =>
      groups.some((current) => isDeepStrictEqual(group, current)),
    ) ||
    !config.export_report ||
    !/^\d{8}T\d{6}Z$/.test(config.shoot ?? "")
  )
    throw new Error(
      "Authored preview config must name this product, current group snapshots, an export report and a UTC shoot identity.",
    );
  const exportFile = resolveGroupAsset(productDir, config.export_report);
  const report: { source?: string; source_sha256?: string } = JSON.parse(
    readFileSync(exportFile, "utf8"),
  );
  if (!report.source)
    throw new Error("Export provenance is missing its source.");
  const source = resolveGroupAsset(productDir, report.source);
  if (digest(readFileSync(source)) !== report.source_sha256)
    throw new Error(
      "The authored source no longer matches its export provenance.",
    );
  const savedReport = resolveGroupAsset(
    productDir,
    `review/group-previews-${config.shoot}.json`,
  );
  if (existsSync(savedReport)) {
    const saved = JSON.parse(readFileSync(savedReport, "utf8"));
    const outputs = config.groups.map(
      (group) => `preview/groups-${config.shoot}/${group.id}.png`,
    );
    if (
      saved.product !== loadProduct(productDir).slug ||
      saved.source_sha256 !== report.source_sha256 ||
      saved.export_report_sha256 !== digest(readFileSync(exportFile)) ||
      !config.groups.every((group, index) => {
        const entry = saved.groups?.find(
          (item: { group?: AssetGroup }) => item.group?.id === group.id,
        );
        const image = resolveGroupAsset(productDir, outputs[index]);
        return (
          isDeepStrictEqual(entry?.group, group) &&
          entry?.image === outputs[index] &&
          existsSync(image) &&
          digest(readFileSync(image)) === entry.image_sha256
        );
      })
    )
      throw new Error(
        `Authored preview cache is stale or corrupt: ${savedReport}`,
      );
    return outputs;
  }
  // Development uses the framework driver; published installs use reviewed capabilities.
  const candidates = [
    fileURLToPath(
      new URL(
        "../../../template/blender/group_photography.py",
        import.meta.url,
      ),
    ),
    fileURLToPath(
      new URL(
        "../capabilities/template/blender/group_photography.py",
        import.meta.url,
      ),
    ),
  ];
  const driver = candidates.find(existsSync);
  if (!driver)
    throw new Error("The authored Blender render driver is not installed.");
  const staging = mkdtempSync(path.join(productDir, ".aps-preview-driver-"));
  try {
    const effectiveConfig = path.join(staging, "config.json");
    writeFileSync(
      effectiveConfig,
      JSON.stringify({ ...config, product_slug: loadProduct(productDir).slug }),
      { flag: "wx" },
    );
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        blender,
        ["--background", "--python", driver, "--", "--config", effectiveConfig],
        {
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let diagnostic = "";
      for (const stream of [child.stdout, child.stderr])
        stream?.on("data", (data: Buffer) => {
          diagnostic = (diagnostic + data.toString()).slice(-8000);
        });
      child.on("error", reject);
      child.on("close", (code) =>
        code === 0
          ? resolve()
          : reject(
              new Error(`Authored preview failed (${code}): ${diagnostic}`),
            ),
      );
    });
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  const output = resolveGroupAsset(
    productDir,
    `review/group-previews-${config.shoot}.json`,
  );
  if (!existsSync(output))
    throw new Error("Blender did not produce a preview provenance report.");
  return config.groups.map(
    (group) => `preview/groups-${config.shoot}/${group.id}.png`,
  );
}

export async function generateGroupPreviews(
  productDir: string,
  groups = loadGroups(productDir),
  options: { config?: string; blender?: string } = {},
): Promise<string[]> {
  const product = loadProduct(productDir);
  const errors = await verifyGroups(productDir, groups, false);
  if (errors.length) throw new Error(errors.join("\n"));
  const outputs: string[] = [];
  let remaining = groups;
  const configured = options.config ?? "review/group-preview-config.json";
  if (options.config || existsSync(resolveGroupAsset(productDir, configured))) {
    outputs.push(
      ...(await authored(
        productDir,
        groups,
        configured,
        options.blender ?? process.env.BLENDER_PATH ?? "blender",
      )),
    );
    const config = JSON.parse(
      readFileSync(resolveGroupAsset(productDir, configured), "utf8"),
    );
    const rendered = new Set(
      config.groups.map((group: AssetGroup) => group.id),
    );
    remaining = groups.filter((group) => !rendered.has(group.id));
  }
  for (const group of remaining) {
    const { image: imagePath, report: reportPath } = componentPaths(group);
    if (existsSync(resolveGroupAsset(productDir, reportPath))) {
      const saved = JSON.parse(
        readFileSync(resolveGroupAsset(productDir, reportPath), "utf8"),
      );
      const entry = saved.groups?.[0];
      const image = resolveGroupAsset(productDir, imagePath);
      if (
        saved.schema_version !== "1.0" ||
        saved.product !== product.slug ||
        !Array.isArray(saved.groups) ||
        saved.groups.length !== 1 ||
        entry?.kind !== "component-layout" ||
        entry.width !== 960 ||
        entry.height !==
          100 +
            Math.ceil(group.parts.length / Math.min(3, group.parts.length)) *
              320 ||
        !isDeepStrictEqual(
          entry.mesh_hashes,
          Object.fromEntries(
            group.parts.flatMap((part) =>
              part.meshes.map((mesh) => [mesh.asset, mesh.sha256]),
            ),
          ),
        ) ||
        !isDeepStrictEqual(entry.group, group) ||
        entry.image !== imagePath ||
        !existsSync(image) ||
        digest(readFileSync(image)) !== entry.image_sha256
      )
        throw new Error(`Cached preview is corrupt: ${reportPath}`);
      outputs.push(imagePath);
      continue;
    }
    const parts = readParts(productDir, group);
    const result = componentImage(group, parts);
    const record = {
      schema_version: "1.0",
      product: product.slug,
      renderer,
      units: "millimeter",
      status:
        "Component layout only; not assembly, slicing or physical-print approval",
      groups: [
        {
          group,
          kind: "component-layout",
          revision: group.revision,
          image: imagePath,
          image_sha256: digest(result.image),
          width: result.width,
          height: result.height,
          mesh_hashes: Object.fromEntries(
            group.parts.flatMap((part) =>
              part.meshes.map((mesh) => [mesh.asset, mesh.sha256]),
            ),
          ),
          framing:
            "Each physical part independently framed; material meshes retain relative alignment",
          parts: parts.map((part) => ({
            id: part.spec.id,
            name: part.spec.name,
            quantity: part.spec.quantity,
            bounds_mm: [
              part.lower,
              part.lower.map((value, axis) => value + part.size[axis]),
            ],
          })),
          camera: {
            projection: "orthographic-isometric",
            direction: [1, 1, 1],
          },
          lighting: {
            ambient: 0.55,
            diffuse: 0.45,
            direction: [0.3, -0.4, 0.85],
          },
        },
      ],
    };
    publish(productDir, imagePath, result.image);
    publish(productDir, reportPath, JSON.stringify(record, null, 2) + "\n");
    outputs.push(imagePath);
  }
  return outputs;
}
