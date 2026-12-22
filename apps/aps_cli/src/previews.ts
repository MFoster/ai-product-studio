import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  linkSync,
  mkdirSync,
  openSync,
  mkdtempSync,
  readFileSync,
  readSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { readParts } from "./geometry.js";
import { loadGroups, resolveGroupAsset, verifyGroups } from "./groups.js";
import { loadProduct, type AssetGroup } from "./manifests.js";
import { componentImage } from "./preview-image.js";
import { verifiedFile } from "./workflow-readiness.js";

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

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function triangleCount(
  productDir: string,
  group: AssetGroup,
): number | undefined {
  let total = 0;
  for (const mesh of group.parts.flatMap((part) => part.meshes)) {
    const file = resolveGroupAsset(productDir, mesh.asset);
    const descriptor = openSync(file, "r");
    try {
      const header = Buffer.alloc(84);
      if (readSync(descriptor, header, 0, header.length, 0) !== header.length)
        return undefined;
      const count = header.readUInt32LE(80);
      if (!count || statSync(file).size !== 84 + 50 * count) return undefined;
      total += count;
    } finally {
      closeSync(descriptor);
    }
  }
  return total;
}

function photoSnapshot(
  productDir: string,
  candidate: AssetGroup,
  source: AssetGroup,
): boolean {
  if (
    !Array.isArray(source.parts) ||
    source.parts.some(
      (part) =>
        !record(part) ||
        !Array.isArray(part.meshes) ||
        part.meshes.some(
          (mesh) =>
            !record(mesh) ||
            typeof mesh.asset !== "string" ||
            typeof mesh.sha256 !== "string",
        ),
    )
  )
    return false;
  if (
    candidate.id !== source.id &&
    candidate.id !== `${source.id}-${candidate.revision}`
  )
    return false;
  const normalized = structuredClone(candidate);
  const comparableSource = structuredClone(source);
  normalized.id = source.id;
  normalized.revision = source.revision;
  normalized.package = source.package;
  for (const [partIndex, part] of normalized.parts.entries()) {
    const sourcePart = comparableSource.parts[partIndex];
    if (!sourcePart || part.meshes.length !== sourcePart.meshes.length)
      return false;
    for (const [meshIndex, mesh] of part.meshes.entries()) {
      const sourceMesh = sourcePart.meshes[meshIndex];
      const photographedMesh = sourceMesh;
      if (
        mesh.sha256 !== photographedMesh.sha256 ||
        (mesh.source && mesh.source.sha256 !== mesh.sha256) ||
        (photographedMesh.source &&
          photographedMesh.source.sha256 !== photographedMesh.sha256) ||
        !verifiedFile(productDir, mesh.asset, mesh.sha256) ||
        !verifiedFile(
          productDir,
          photographedMesh.asset,
          photographedMesh.sha256,
        )
      )
        return false;
      if (
        mesh.source &&
        !verifiedFile(productDir, mesh.source.asset, mesh.sha256)
      )
        return false;
      if (
        photographedMesh.source &&
        !verifiedFile(
          productDir,
          photographedMesh.source.asset,
          photographedMesh.sha256,
        )
      )
        return false;
      mesh.asset = `mesh-${partIndex}-${meshIndex}`;
      delete mesh.source;
      photographedMesh.asset = `mesh-${partIndex}-${meshIndex}`;
      delete photographedMesh.source;
    }
  }
  return (
    candidate.parts.length === comparableSource.parts.length &&
    isDeepStrictEqual(normalized, comparableSource)
  );
}

function photoObjectsMatch(
  source: AssetGroup,
  objects: unknown,
  instances: unknown,
): boolean {
  if (!Array.isArray(objects)) return false;
  const expected = new Map<string, number>();
  for (const part of source.parts)
    for (const mesh of part.meshes) {
      const key = `${part.id}\0${mesh.asset}\0${mesh.sha256}`;
      expected.set(key, (expected.get(key) ?? 0) + part.quantity);
    }
  const actual = new Map<string, number>();
  for (const item of objects) {
    if (
      !record(item) ||
      typeof item.part !== "string" ||
      typeof item.asset !== "string" ||
      typeof item.sha256 !== "string"
    )
      return false;
    const key = `${item.part}\0${item.asset}\0${item.sha256}`;
    actual.set(key, (actual.get(key) ?? 0) + 1);
  }
  const expectedInstances = [...expected.values()].reduce(
    (sum, count) => sum + count,
    0,
  );
  return (
    instances === expectedInstances &&
    objects.length === expectedInstances &&
    isDeepStrictEqual(actual, expected)
  );
}

function meshHashes(group: AssetGroup): Record<string, string> {
  return Object.fromEntries(
    group.parts.flatMap((part) =>
      part.meshes.map((mesh) => [mesh.asset, mesh.sha256]),
    ),
  );
}

function validPng(
  productDir: string,
  imagePath: unknown,
  imageHash: unknown,
  width: unknown,
  height: unknown,
): Buffer | undefined {
  if (
    typeof imagePath !== "string" ||
    !imagePath.startsWith("preview/") ||
    !imagePath.endsWith(".png") ||
    typeof imageHash !== "string" ||
    !/^[a-f0-9]{64}$/.test(imageHash) ||
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    Number(width) < 1 ||
    Number(height) < 1 ||
    !verifiedFile(productDir, imagePath, imageHash)
  )
    return undefined;
  const image = readFileSync(resolveGroupAsset(productDir, imagePath));
  if (
    image.length < 24 ||
    !image
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
    image.readUInt32BE(16) !== width ||
    image.readUInt32BE(20) !== height
  )
    return undefined;
  return image;
}

function previewPartsMatch(group: AssetGroup, parts: unknown): boolean {
  if (!Array.isArray(parts) || parts.length !== group.parts.length)
    return false;
  return group.parts.every((part, index) => {
    const item = parts[index];
    return (
      record(item) &&
      item.id === part.id &&
      item.name === part.name &&
      item.quantity === part.quantity
    );
  });
}

const fallbackReportPath = (report: unknown): report is string =>
  typeof report === "string" &&
  /^review\/(?:group-previews|group-photos)-[^/]+\.json$/.test(report);

function readFallbackReport(
  productDir: string,
  reportPath: string,
  expectedHash: unknown,
): { report: Record<string, unknown>; bytes: Buffer } | undefined {
  if (
    !fallbackReportPath(reportPath) ||
    (expectedHash !== undefined &&
      (typeof expectedHash !== "string" ||
        !/^[a-f0-9]{64}$/.test(expectedHash))) ||
    !verifiedFile(productDir, reportPath, expectedHash as string | undefined)
  )
    return undefined;
  const bytes = readFileSync(resolveGroupAsset(productDir, reportPath));
  try {
    const report: unknown = JSON.parse(bytes.toString("utf8"));
    return record(report) ? { report, bytes } : undefined;
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

function legacyPhotoGeometryMatches(
  productDir: string,
  current: AssetGroup,
  photographed: AssetGroup,
): boolean {
  const validGroup = (group: AssetGroup) =>
    Array.isArray(group.materials) &&
    group.materials.every(
      (material) =>
        record(material) &&
        typeof material.id === "string" &&
        typeof material.color === "string" &&
        typeof material.material === "string",
    ) &&
    Array.isArray(group.parts) &&
    group.parts.every(
      (part) =>
        record(part) &&
        typeof part.id === "string" &&
        typeof part.name === "string" &&
        Number.isSafeInteger(part.quantity) &&
        Array.isArray(part.meshes) &&
        part.meshes.every(
          (mesh) =>
            record(mesh) &&
            typeof mesh.asset === "string" &&
            typeof mesh.sha256 === "string" &&
            (mesh.source === undefined ||
              (record(mesh.source) &&
                typeof mesh.source.asset === "string" &&
                typeof mesh.source.sha256 === "string")),
        ),
    );
  if (!validGroup(current) || !validGroup(photographed)) return false;
  const materials = (group: AssetGroup) =>
    new Map(
      group.materials.map((material) => [
        material.id,
        `${material.color}\0${material.material}`,
      ]),
    );
  const currentMaterials = materials(current);
  const photographedMaterials = materials(photographed);
  if (
    current.id !== photographed.id ||
    currentMaterials.size !== photographedMaterials.size ||
    [...currentMaterials].some(
      ([id, value]) => photographedMaterials.get(id) !== value,
    )
  )
    return false;
  const parts = (group: AssetGroup) =>
    new Map(group.parts.map((part) => [part.id, part]));
  const currentParts = parts(current);
  const photographedParts = parts(photographed);
  if (
    currentParts.size !== photographedParts.size ||
    [...currentParts].some(([id, part]) => {
      const source = photographedParts.get(id);
      if (
        !source ||
        source.name !== part.name ||
        source.quantity !== part.quantity ||
        source.meshes.length !== part.meshes.length
      )
        return true;
      const meshes = (items: AssetGroup["parts"][number]["meshes"]) =>
        items
          .map((mesh) => {
            const asset = mesh.source?.asset ?? mesh.asset;
            const sha256 = mesh.source?.sha256 ?? mesh.sha256;
            return verifiedFile(productDir, asset, sha256)
              ? `${asset}\0${sha256}\0${mesh.material ?? ""}`
              : "";
          })
          .sort();
      return (
        meshes(part.meshes).some((mesh) => !mesh) ||
        meshes(source.meshes).some((mesh) => !mesh) ||
        !isDeepStrictEqual(meshes(part.meshes), meshes(source.meshes))
      );
    })
  )
    return false;
  return true;
}

function legacyPhotoProvenanceMatches(
  productDir: string,
  entry: Record<string, unknown>,
): boolean {
  const provenance = entry.legacy_photo_provenance;
  if (
    !record(provenance) ||
    typeof provenance.report !== "string" ||
    !fallbackReportPath(provenance.report) ||
    !provenance.report.startsWith("review/group-photos-") ||
    typeof provenance.report_sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(provenance.report_sha256) ||
    typeof provenance.scene !== "string" ||
    typeof provenance.shoot_scene !== "string" ||
    !provenance.shoot_scene.endsWith(".blend") ||
    typeof provenance.shoot_sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(provenance.shoot_sha256) ||
    !record(provenance.images) ||
    !record(provenance.qc)
  )
    return false;
  const source = readFallbackReport(
    productDir,
    provenance.report,
    provenance.report_sha256,
  );
  const report = source?.report;
  if (
    !report ||
    report.product !== loadProduct(productDir).slug ||
    report.shoot_scene !== provenance.shoot_scene ||
    report.shoot_sha256 !== provenance.shoot_sha256 ||
    typeof report.shoot_scene !== "string" ||
    typeof report.shoot_sha256 !== "string" ||
    !verifiedFile(productDir, report.shoot_scene, report.shoot_sha256) ||
    !Array.isArray(report.resolution) ||
    report.resolution.length !== 2 ||
    !report.resolution.every(
      (dimension) => Number.isSafeInteger(dimension) && dimension > 0,
    ) ||
    !Array.isArray(report.groups)
  )
    return false;
  const photo = report.groups.find(
    (item: unknown) =>
      record(item) &&
      item.scene === provenance.scene &&
      record(item.group) &&
      record(entry.group) &&
      legacyPhotoGeometryMatches(
        productDir,
        entry.group as unknown as AssetGroup,
        item.group as unknown as AssetGroup,
      ),
  );
  if (
    !record(photo) ||
    !record(photo.group) ||
    !photoObjectsMatch(
      photo.group as unknown as AssetGroup,
      photo.objects,
      photo.instances,
    ) ||
    !Array.isArray(photo.views) ||
    !photo.views.length
  )
    return false;

  const imageHashes = provenance.images as Record<string, unknown>;
  const resolution = report.resolution as number[];
  const views = new Map<string, string>();
  for (const view of photo.views) {
    if (
      !record(view) ||
      typeof view.image !== "string" ||
      typeof view.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(view.sha256)
    )
      return false;
    views.set(view.image, view.sha256);
  }
  const provenanceImages = Object.entries(imageHashes);
  if (
    provenanceImages.length !== views.size ||
    provenanceImages.some(
      ([imagePath, imageHash]) =>
        typeof imageHash !== "string" ||
        views.get(imagePath) !== imageHash ||
        !validPng(
          productDir,
          imagePath,
          imageHash,
          resolution[0],
          resolution[1],
        ),
    )
  )
    return false;

  const qcEntries = Object.entries(provenance.qc);
  if (qcEntries.length < 2) return false;
  let sceneQcVerified = false;
  let imageQcVerified = false;
  for (const [qcPath, qcHash] of qcEntries) {
    if (
      typeof qcHash !== "string" ||
      !/^[a-f0-9]{64}$/.test(qcHash) ||
      !qcPath.startsWith("review/") ||
      !qcPath.endsWith(".json") ||
      !verifiedFile(productDir, qcPath, qcHash)
    )
      return false;
    let qc: unknown;
    try {
      qc = JSON.parse(
        readFileSync(resolveGroupAsset(productDir, qcPath), "utf8"),
      );
    } catch (error) {
      if (error instanceof SyntaxError) return false;
      throw error;
    }
    if (
      record(qc) &&
      qc.status === "PASS" &&
      qc.shoot_scene_opened === true &&
      qc.source_geometry_colors_scale === "UNCHANGED"
    )
      sceneQcVerified = true;
    if (record(qc) && Array.isArray(qc.images)) {
      const qcImages = new Map<string, unknown>();
      for (const image of qc.images)
        if (record(image) && typeof image.image === "string")
          qcImages.set(image.image, image.sha256);
      imageQcVerified =
        imageQcVerified ||
        provenanceImages.every(
          ([imagePath, imageHash]) => qcImages.get(imagePath) === imageHash,
        );
    }
  }
  return sceneQcVerified && imageQcVerified;
}

function verifiedFallbackReport(
  productDir: string,
  reportPath: string,
  expectedHash: unknown,
  group: AssetGroup,
  visited = new Set<string>(),
  depth = 0,
):
  | {
      image: Buffer;
      imagePath: string;
      sourceKind: "group-photo" | "legacy-montage";
    }
  | undefined {
  if (depth >= 16 || visited.has(reportPath)) return undefined;
  const source = readFallbackReport(productDir, reportPath, expectedHash);
  const report = source?.report;
  if (
    !source ||
    !report ||
    report.product !== loadProduct(productDir).slug ||
    !Array.isArray(report.groups)
  )
    return undefined;
  visited.add(reportPath);
  try {
    if (
      report.schema_version === "1.0" &&
      report.renderer === "verified-legacy-flat-lay-montage-v1"
    ) {
      for (const entry of report.groups) {
        if (
          !record(entry) ||
          !record(entry.group) ||
          !photoSnapshot(
            productDir,
            group,
            entry.group as unknown as AssetGroup,
          ) ||
          entry.kind !== "component-layout" ||
          !previewPartsMatch(
            entry.group as unknown as AssetGroup,
            entry.parts,
          ) ||
          !isDeepStrictEqual(
            entry.mesh_hashes,
            meshHashes(entry.group as unknown as AssetGroup),
          ) ||
          !legacyPhotoProvenanceMatches(productDir, entry)
        )
          continue;
        const image = validPng(
          productDir,
          entry.image,
          entry.image_sha256,
          entry.width,
          entry.height,
        );
        if (image && typeof entry.image === "string")
          return {
            image,
            imagePath: entry.image,
            sourceKind: "legacy-montage",
          };
      }
      return undefined;
    }

    if (
      reportPath.startsWith("review/group-photos-") &&
      typeof report.shoot_scene === "string" &&
      report.shoot_scene.endsWith(".blend") &&
      typeof report.shoot_sha256 === "string" &&
      /^[a-f0-9]{64}$/.test(report.shoot_sha256) &&
      Array.isArray(report.resolution) &&
      report.resolution.length === 2 &&
      report.resolution.every(
        (dimension) => Number.isSafeInteger(dimension) && dimension > 0,
      ) &&
      verifiedFile(productDir, report.shoot_scene, report.shoot_sha256)
    ) {
      const photo = report.groups.find(
        (item: unknown) =>
          record(item) &&
          record(item.group) &&
          photoSnapshot(productDir, group, item.group as unknown as AssetGroup),
      );
      if (
        record(photo) &&
        record(photo.group) &&
        photoObjectsMatch(
          photo.group as unknown as AssetGroup,
          photo.objects,
          photo.instances,
        ) &&
        Array.isArray(photo.views)
      ) {
        for (const view of photo.views) {
          if (!record(view)) continue;
          const image = validPng(
            productDir,
            view.image,
            view.sha256,
            report.resolution[0],
            report.resolution[1],
          );
          if (image && typeof view.image === "string")
            return {
              image,
              imagePath: view.image,
              sourceKind: "group-photo",
            };
        }
      }
    }

    if (
      report.schema_version !== "1.0" ||
      report.renderer !== "aps-authored-layout-hash-reuse-v1"
    )
      return undefined;
    for (const entry of report.groups) {
      if (
        !record(entry) ||
        !record(entry.group) ||
        !photoSnapshot(
          productDir,
          group,
          entry.group as unknown as AssetGroup,
        ) ||
        entry.kind !== "component-layout" ||
        entry.revision !== (entry.group as unknown as AssetGroup).revision ||
        !previewPartsMatch(group, entry.parts) ||
        !isDeepStrictEqual(
          entry.mesh_hashes,
          meshHashes(entry.group as unknown as AssetGroup),
        )
      )
        continue;
      const image = validPng(
        productDir,
        entry.image,
        entry.image_sha256,
        entry.width,
        entry.height,
      );
      if (!image || typeof entry.image !== "string") continue;
      if (
        typeof entry.source_report !== "string" ||
        typeof entry.source_report_sha256 !== "string"
      )
        continue;
      const sourceFallback = verifiedFallbackReport(
        productDir,
        entry.source_report,
        entry.source_report_sha256,
        entry.group as unknown as AssetGroup,
        visited,
        depth + 1,
      );
      if (
        !sourceFallback ||
        !image.equals(sourceFallback.image) ||
        entry.source_image !== sourceFallback.imagePath ||
        (entry.source_kind !== undefined &&
          entry.source_kind !== sourceFallback.sourceKind)
      )
        continue;
      return {
        image,
        imagePath: entry.image,
        sourceKind: sourceFallback.sourceKind,
      };
    }
    return undefined;
  } finally {
    visited.delete(reportPath);
  }
}

export function findVerifiedPreviewFallback(
  productDir: string,
  group: AssetGroup,
):
  | {
      image: Buffer;
      imagePath: string;
      sourceReport: string;
      sourceReportHash: string;
      sourceKind: "group-photo" | "legacy-montage";
    }
  | undefined {
  const review = path.join(productDir, "review");
  let reports: string[];
  try {
    reports = readdirSync(review)
      .filter((file) => /^(?:group-previews|group-photos)-.+\.json$/.test(file))
      .sort();
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      ["ENOENT", "ENOTDIR"].includes(String(error.code))
    )
      return undefined;
    throw error;
  }
  for (const file of reports) {
    const reportPath = `review/${file}`;
    const source = readFallbackReport(productDir, reportPath, undefined);
    if (!source) continue;
    const fallback = verifiedFallbackReport(
      productDir,
      reportPath,
      digest(source.bytes),
      group,
    );
    if (fallback)
      return {
        ...fallback,
        sourceReport: reportPath,
        sourceReportHash: digest(source.bytes),
      };
  }
  return undefined;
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
  options: {
    config?: string;
    blender?: string;
    reuseVerifiedPhotos?: boolean;
  } = {},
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
      const savedBytes = readFileSync(
        resolveGroupAsset(productDir, reportPath),
      );
      const saved: unknown = JSON.parse(savedBytes.toString("utf8"));
      if (!record(saved))
        throw new Error(`Cached preview is corrupt: ${reportPath}`);
      const entry = Array.isArray(saved.groups) ? saved.groups[0] : undefined;
      const image = resolveGroupAsset(productDir, imagePath);
      const expectedHashes = meshHashes(group);
      const imageBytes = existsSync(image) ? readFileSync(image) : undefined;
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
        !isDeepStrictEqual(entry.mesh_hashes, expectedHashes) ||
        !isDeepStrictEqual(entry.group, group) ||
        entry.image !== imagePath ||
        !imageBytes ||
        digest(imageBytes) !== entry.image_sha256 ||
        ![renderer, "aps-authored-layout-hash-reuse-v1"].includes(
          String(saved.renderer),
        )
      )
        throw new Error(`Cached preview is corrupt: ${reportPath}`);
      if (saved.renderer === "aps-authored-layout-hash-reuse-v1") {
        const verified = verifiedFallbackReport(
          productDir,
          reportPath,
          digest(savedBytes),
          group,
        );
        if (!verified || !verified.image.equals(imageBytes))
          throw new Error(`Cached preview is corrupt: ${reportPath}`);
      }
      outputs.push(imagePath);
      continue;
    }
    const triangles = triangleCount(productDir, group);
    if (options.reuseVerifiedPhotos || (triangles ?? 0) > 2_000_000) {
      const fallback = findVerifiedPreviewFallback(productDir, group);
      if (fallback) {
        const image = fallback.image;
        const imageSha = digest(image);
        const parts = group.parts.map((part) => ({
          id: part.id,
          name: part.name,
          quantity: part.quantity,
        }));
        const previewReport = {
          schema_version: "1.0",
          product: product.slug,
          renderer: "aps-authored-layout-hash-reuse-v1",
          units: "millimeter",
          status:
            "Reused a hash-verified group image for byte-identical version-owned geometry; this is not a freshly validated Blender render and does not prove assembly, slicing, or physical-print approval",
          groups: [
            {
              group,
              kind: "component-layout",
              source_kind: fallback.sourceKind,
              revision: group.revision,
              image: imagePath,
              image_sha256: imageSha,
              width: image.readUInt32BE(16),
              height: image.readUInt32BE(20),
              mesh_hashes: meshHashes(group),
              source_report: fallback.sourceReport,
              source_report_sha256: fallback.sourceReportHash,
              source_image: fallback.imagePath,
              framing:
                "Existing group image reused after validating recorded group, mesh, scene and image hashes; it does not establish assembly appearance",
              parts,
            },
          ],
        };
        publish(productDir, imagePath, image);
        publish(
          productDir,
          reportPath,
          JSON.stringify(previewReport, null, 2) + "\n",
        );
        outputs.push(imagePath);
        continue;
      }
      if ((triangles ?? 0) > 2_000_000)
        throw new Error(
          `Group ${group.id} exceeds the 2,000,000-triangle preview limit and has no current hash-verified fallback.`,
        );
    }
    const parts = readParts(productDir, group);
    const result = componentImage(group, parts);
    const previewReport = {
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
          mesh_hashes: meshHashes(group),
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
    publish(
      productDir,
      reportPath,
      JSON.stringify(previewReport, null, 2) + "\n",
    );
    outputs.push(imagePath);
  }
  return outputs;
}
