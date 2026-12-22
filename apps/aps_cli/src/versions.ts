import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  parseVersions,
  resolveVersions,
  type AssetGroup,
  type ProductVersion,
  type Versions,
} from "@mfoster/aps-contracts";
import { inventoryProduct } from "./assets.js";
import { loadGroups, resolveGroupAsset, verifyGroups } from "./groups.js";
import { hash } from "./legacy-assets.js";
import {
  loadProduct,
  loadVersions,
  validateGroupManifest,
} from "./manifests.js";
import { buildPackages } from "./packages.js";
import { generateGroupPreviews, planGroupPreviewPaths } from "./previews.js";
import { activateVersion } from "./workflow.js";
import { stringify } from "./yaml.js";

export interface VersionMappings {
  versions?: Record<
    string,
    { name?: string; order: number; primary_group?: string }
  >;
  groups?: Record<string, { version?: string; kind?: AssetGroup["kind"] }>;
  meshes?: Record<
    string,
    {
      version: string;
      group: string;
      part: string;
      name?: string;
      material: string;
      quantity?: number;
      kind?: AssetGroup["kind"];
      color?: string;
      material_type?: string;
    }
  >;
}

export interface VersionOptions {
  apply?: boolean;
  root?: string;
  mappings?: VersionMappings;
}

export interface VersionPlan {
  applied: boolean;
  unchanged: boolean;
  versions: Versions;
  groups: AssetGroup[];
  copies: { source: string; destination: string; sha256: string }[];
  packages: string[];
  previews: string[];
  findings: string[];
  diagnostics?: string[];
  expected_manifests?: Record<string, string | null>;
}

const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
function identity(id: string): void {
  if (!slug.test(id)) throw new Error(`Invalid version/group identity: ${id}`);
}

function tree(root: string): string[] {
  const files: string[] = [];
  function walk(dir: string): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (
        entry.name.startsWith(".aps-version") ||
        entry.name === ".workflow.lock" ||
        entry.name.startsWith(".workflow-") ||
        entry.name === "release"
      )
        continue;
      const file = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        // Resolve containment before following an asset link; directory links are not copied.
        resolveGroupAsset(root, path.relative(root, file));
        if (!statSync(file).isFile())
          throw new Error(
            `Version operations do not follow directory symlinks: ${file}`,
          );
      }
      if (entry.isDirectory()) walk(file);
      else files.push(path.relative(root, file).split(path.sep).join("/"));
    }
  }
  walk(root);
  return files.sort();
}

function studioRoot(productDir: string): string {
  let dir = path.resolve(productDir);
  while (!existsSync(path.join(dir, "config/studio.yaml"))) {
    const parent = path.dirname(dir);
    if (dir === parent)
      throw new Error("Version operation requires a studio root");
    dir = parent;
  }
  return dir;
}

function meshStem(
  asset: string,
  knownVersions: readonly string[],
  protectedStem?: string,
): string {
  let stem = path.posix.basename(asset, path.posix.extname(asset));
  const segments = asset.split("/");
  const owner =
    segments[0] === "export" && segments[1] === "stl" ? segments[2] : undefined;
  if (!owner || !knownVersions.includes(owner) || !stem.endsWith(`-${owner}`))
    return stem;
  const suffixes = [...knownVersions].sort((a, b) => b.length - a.length);
  while (stem !== protectedStem) {
    const version = suffixes.find((id) => stem.endsWith(`-${id}`));
    if (!version) break;
    const next = stem.slice(0, -(version.length + 1));
    if (
      !next ||
      (protectedStem &&
        next !== protectedStem &&
        !next.startsWith(`${protectedStem}-`))
    )
      break;
    stem = next;
  }
  return stem;
}

function canonicalize(
  groups: AssetGroup[],
  archived: Set<string>,
  copies: VersionPlan["copies"],
  knownVersions: readonly string[] = groups.map((group) => group.revision),
): void {
  const destinations = new Map<string, string>();
  for (const group of groups) {
    identity(group.revision);
    group.package = `package/${group.revision}/${group.id}-${group.revision}.3mf`;
    for (const part of group.parts) {
      for (const mesh of part.meshes) {
        const source = mesh.asset;
        const sourceBase = path.posix.basename(
          source,
          path.posix.extname(source),
        );
        if (
          source.startsWith(`export/stl/${group.revision}/`) &&
          sourceBase.includes(group.revision)
        )
          continue;
        const protectedStem = mesh.source
          ? meshStem(mesh.source.asset, knownVersions)
          : undefined;
        const base = meshStem(source, knownVersions, protectedStem);
        const destination = `export/stl/${group.revision}/${base}-${group.revision}.stl`;
        const prior = destinations.get(destination);
        if (prior && prior !== source)
          throw new Error(`Canonical STL name collision: ${destination}`);
        destinations.set(destination, source);
        if (!copies.some((copy) => copy.destination === destination))
          copies.push({ source, destination, sha256: mesh.sha256 });
        archived.add(source);
        mesh.source ??= { asset: source, sha256: mesh.sha256 };
        mesh.asset = destination;
      }
    }
  }
}

function primary(groups: AssetGroup[], requested?: string): string {
  if (requested) return requested;
  const products = groups.filter((group) => group.kind === "product");
  const candidates = products.length
    ? products
    : groups.filter((group) => group.kind !== "coupon");
  if (candidates.length !== 1)
    throw new Error(
      `Ambiguous primary assembly for ${groups[0]?.revision}; supply mappings.versions.<id>.primary_group`,
    );
  return candidates[0].id;
}

function manifestHashes(productDir: string): Record<string, string | null> {
  return Object.fromEntries(
    ["groups.yaml", "versions.yaml", "workflow.yaml", "assets.yaml"].map(
      (file) => [
        file,
        existsSync(path.join(productDir, file))
          ? hash(resolveGroupAsset(productDir, file))
          : null,
      ],
    ),
  );
}

async function stagedPreviews(
  stage: string,
  productDir: string,
  plan: VersionPlan,
): Promise<string[]> {
  const configFile = path.join(stage, "review/group-preview-config.json");
  if (!existsSync(configFile))
    return generateGroupPreviews(stage, plan.groups, {
      reuseVerifiedPhotos: true,
    });
  const original = readFileSync(configFile);
  const config = JSON.parse(original.toString("utf8"));
  const originalGroups = loadGroups(productDir);
  const recognized = (group: AssetGroup): boolean => {
    if (originalGroups.some((current) => isDeepStrictEqual(group, current)))
      return true;
    const current = originalGroups.find((item) => item.id === group.id);
    if (!current) return false;
    const upgraded = structuredClone(group);
    upgraded.kind ??= current.kind;
    canonicalize([upgraded], new Set(), []);
    return isDeepStrictEqual(upgraded, current);
  };
  if (
    config.product !== path.resolve(productDir) ||
    !Array.isArray(config.groups) ||
    !config.groups.length ||
    !config.groups.every(recognized)
  )
    throw new Error(
      "Authored preview configuration is stale or invalid; repair review/group-preview-config.json before applying the version plan",
    );
  const current = config.groups.every((group: AssetGroup) =>
    plan.groups.some((item) => isDeepStrictEqual(group, item)),
  );
  const preserved = path.join(stage, ".aps-version-authored-config.json");
  try {
    if (current)
      writeFileSync(
        configFile,
        JSON.stringify({ ...config, product: path.resolve(stage) }),
      );
    else {
      renameSync(configFile, preserved);
      plan.diagnostics ??= [];
      plan.diagnostics.push(
        "Legacy authored snapshots changed during migration; generated labeled component-layout previews. Update review/group-preview-config.json with current version-owned group snapshots to render an authored assembly.",
      );
    }
    return await generateGroupPreviews(stage, plan.groups, {
      reuseVerifiedPhotos: true,
    });
  } finally {
    writeFileSync(configFile, original);
    rmSync(preserved, { force: true });
  }
}

export function planVersionMigration(
  productDir: string,
  mappings: VersionMappings = {},
): VersionPlan {
  const expected = manifestHashes(productDir);
  const product = loadProduct(productDir);
  const existing = loadVersions(productDir);
  const groups = structuredClone(loadGroups(productDir));
  const archived = new Set(existing?.archived_assets ?? []);
  const owned = new Set(
    groups.flatMap((group) =>
      group.parts.flatMap((part) => part.meshes.map((mesh) => mesh.asset)),
    ),
  );
  const unresolved = tree(productDir).filter(
    (asset) =>
      asset.startsWith("export/") &&
      asset.toLowerCase().endsWith(".stl") &&
      !owned.has(asset) &&
      !archived.has(asset),
  );
  const findings = unresolved
    .filter((asset) => !mappings.meshes?.[asset])
    .map(
      (asset) =>
        `Unmapped STL: ${asset}; supply mappings.meshes with version, group, part, material and purpose`,
    );
  for (const group of groups) {
    const mapping = mappings.groups?.[group.id];
    group.revision = mapping?.version ?? group.revision;
    group.kind = mapping?.kind ?? group.kind;
  }
  for (const asset of unresolved) {
    const mapping = mappings.meshes?.[asset];
    if (!mapping) continue;
    identity(mapping.version);
    identity(mapping.group);
    identity(mapping.part);
    identity(mapping.material);
    let group = groups.find((item) => item.id === mapping.group);
    if (!group) {
      if (!mapping.kind || !mapping.color)
        throw new Error(
          `New group ${mapping.group} needs explicit kind and material color`,
        );
      group = {
        id: mapping.group,
        name: mapping.group,
        revision: mapping.version,
        kind: mapping.kind,
        description: "",
        package: `package/${mapping.group}.3mf`,
        materials: [
          {
            id: mapping.material,
            name: mapping.material,
            color: mapping.color,
            material: mapping.material_type ?? "pla",
          },
        ],
        parts: [],
        layout: { spacing_mm: 6, margin_mm: 5, orientation: "preserve-source" },
      };
      groups.push(group);
    }
    if (
      !group.materials.some((material) => material.id === mapping.material) &&
      mapping.color
    )
      group.materials.push({
        id: mapping.material,
        name: mapping.material,
        color: mapping.color,
        material: mapping.material_type ?? "pla",
      });
    if (
      group.revision !== mapping.version ||
      !group.materials.some((material) => material.id === mapping.material)
    )
      throw new Error(`Ambiguous version or material ownership for ${asset}`);
    let part = group.parts.find((item) => item.id === mapping.part);
    if (!part) {
      part = {
        id: mapping.part,
        name: mapping.name ?? mapping.part,
        quantity: mapping.quantity ?? 1,
        meshes: [],
      };
      group.parts.push(part);
    } else if (
      mapping.quantity !== undefined &&
      mapping.quantity !== part.quantity
    )
      throw new Error(
        `Conflicting physical quantity for ${mapping.group}/${mapping.part}`,
      );
    part.meshes.push({
      asset,
      material: mapping.material,
      sha256: hash(resolveGroupAsset(productDir, asset)),
    });
  }
  if (findings.length)
    return {
      applied: false,
      unchanged: false,
      groups,
      copies: [],
      packages: [],
      previews: [],
      versions: existing ?? {
        schema_version: "1.0",
        product: product.slug,
        versions: [],
      },
      findings,
      expected_manifests: expected,
    };
  if (!groups.length)
    throw new Error("No printable groups; provide explicit STL mappings");
  const revisions = [...new Set(groups.map((group) => group.revision))];
  const versions: ProductVersion[] = revisions.map((id) => {
    identity(id);
    const previous = existing?.versions.find((version) => version.id === id);
    const mapped = mappings.versions?.[id];
    if (!previous && !mapped && revisions.length > 1)
      throw new Error(
        `Version ordering is ambiguous; supply mappings.versions.${id}.order`,
      );
    const members = groups.filter((group) => group.revision === id);
    const primaryGroup = primary(
      members,
      mapped?.primary_group ?? previous?.primary_group,
    );
    for (const group of members)
      group.kind ??= group.id === primaryGroup ? "product" : "subassembly";
    return {
      ...previous,
      id,
      name: mapped?.name ?? previous?.name ?? id,
      order: mapped?.order ?? previous?.order ?? 0,
      groups: members.map((group) => group.id),
      primary_group: primaryGroup,
    };
  });
  const before = structuredClone(groups);
  const copies: VersionPlan["copies"] = [];
  canonicalize(groups, archived, copies);
  const manifest: Versions = {
    schema_version: "1.0",
    product: product.slug,
    versions,
    ...(archived.size ? { archived_assets: [...archived].sort() } : {}),
  };
  validateGroupManifest({ product: product.slug, groups });
  parseVersions(manifest, groups);
  const packages = groups
    .filter(
      (group, index) =>
        !isDeepStrictEqual(group, before[index]) ||
        !existsSync(resolveGroupAsset(productDir, group.package)),
    )
    .map((group) => group.package);
  return {
    applied: false,
    unchanged:
      isDeepStrictEqual(existing, manifest) &&
      isDeepStrictEqual(loadGroups(productDir), groups) &&
      !copies.length &&
      !packages.length,
    versions: manifest,
    groups,
    copies,
    packages,
    previews: planGroupPreviewPaths(productDir, groups),
    findings: [],
    expected_manifests: expected,
  };
}

export function planVersionCreation(
  productDir: string,
  id: string,
  options: { from: string; name?: string; order?: number },
): VersionPlan {
  const expected = manifestHashes(productDir);
  identity(id);
  const versions = loadVersions(productDir);
  if (!versions)
    throw new Error(
      "Migrate the product to versions.yaml before creating a version",
    );
  const groups = structuredClone(loadGroups(productDir));
  const source = versions.versions.find(
    (version) => version.id === options.from,
  );
  if (!source) throw new Error(`Unknown source version: ${options.from}`);
  const prior = versions.versions.find((version) => version.id === id);
  if (prior) {
    const sourceGroups = groups.filter((group) =>
      source.groups.includes(group.id),
    );
    const expectedIds = sourceGroups.map((group) => `${group.id}-${id}`);
    if (
      prior.groups.join() !== expectedIds.join() ||
      (options.name !== undefined && options.name !== prior.name) ||
      (options.order !== undefined && options.order !== prior.order)
    )
      throw new Error(`Version ${id} already exists with different metadata`);
    for (let index = 0; index < sourceGroups.length; index++) {
      const actual = groups.find((group) => group.id === expectedIds[index])!;
      const expectedGroup = structuredClone(sourceGroups[index]);
      expectedGroup.id = expectedIds[index];
      expectedGroup.revision = id;
      canonicalize(
        [expectedGroup],
        new Set(),
        [],
        versions.versions.map((version) => version.id),
      );
      if (!isDeepStrictEqual(actual, expectedGroup))
        throw new Error(
          `Version ${id} already exists with different components`,
        );
    }
    return {
      applied: false,
      unchanged: true,
      versions,
      groups,
      copies: [],
      packages: [],
      previews: planGroupPreviewPaths(productDir, groups),
      findings: [],
      expected_manifests: expected,
    };
  }
  const newGroups = groups
    .filter((group) => source.groups.includes(group.id))
    .map((group) => {
      const copy = structuredClone(group);
      copy.id = `${group.id}-${id}`;
      copy.revision = id;
      return copy;
    });
  const copies: VersionPlan["copies"] = [];
  const archived = new Set(versions.archived_assets ?? []);
  canonicalize(
    newGroups,
    archived,
    copies,
    versions.versions.map((version) => version.id),
  );
  // Existing version-owned source meshes remain active, not archived legacy originals.
  for (const group of groups)
    for (const part of group.parts)
      for (const mesh of part.meshes) archived.delete(mesh.asset);
  const version: ProductVersion = {
    id,
    name: options.name ?? id,
    order:
      options.order ??
      Math.max(...versions.versions.map((version) => version.order)) + 1,
    groups: newGroups.map((group) => group.id),
    primary_group: `${source.primary_group}-${id}`,
  };
  const manifest: Versions = {
    ...versions,
    versions: [...versions.versions, version],
    ...(archived.size ? { archived_assets: [...archived].sort() } : {}),
  };
  const allGroups = [...groups, ...newGroups];
  validateGroupManifest({ product: versions.product, groups: allGroups });
  parseVersions(manifest, allGroups);
  return {
    applied: false,
    unchanged: false,
    versions: manifest,
    groups: allGroups,
    copies,
    packages: newGroups.map((group) => group.package),
    previews: planGroupPreviewPaths(productDir, allGroups),
    findings: [],
    expected_manifests: expected,
  };
}

async function materialize(
  productDir: string,
  plan: VersionPlan,
  options: VersionOptions,
  activate: string,
): Promise<VersionPlan> {
  if (plan.findings.length || !options.apply) return plan;
  const errors = await verifyGroups(productDir, loadGroups(productDir), false);
  if (errors.length) throw new Error(errors.join("\n"));
  if (plan.unchanged) {
    const packageErrors = await verifyGroups(productDir, plan.groups);
    if (packageErrors.length) throw new Error(packageErrors.join("\n"));
  }
  const root = options.root ?? studioRoot(productDir);
  for (const copy of plan.copies) {
    const original = resolveGroupAsset(productDir, copy.source);
    if (hash(original) !== copy.sha256)
      throw new Error(`Source checksum mismatch: ${copy.source}`);
    const destination = resolveGroupAsset(productDir, copy.destination);
    if (existsSync(destination))
      throw new Error(`Refusing to overwrite collision: ${copy.destination}`);
  }
  for (const target of plan.packages)
    if (existsSync(resolveGroupAsset(productDir, target)))
      throw new Error(`Refusing to overwrite collision: ${target}`);
  const lock = path.join(productDir, ".aps-version-lock");
  try {
    mkdirSync(lock);
  } catch {
    throw new Error(
      "Another version operation is in progress; inspect .aps-version-lock before recovery",
    );
  }
  const stage = path.join(productDir, `.aps-version-stage-${randomUUID()}`);
  const originals = new Map<string, string>();
  const mutable = new Set([
    "groups.yaml",
    "versions.yaml",
    "assets.yaml",
    "workflow.yaml",
  ]);
  const backups = new Map<string, Buffer>();
  const created: string[] = [];
  const changed: string[] = [];
  const workflowLock = path.join(productDir, ".workflow.lock");
  let workflowLocked = false;
  try {
    writeFileSync(workflowLock, `${process.pid}\n`, { flag: "wx" });
    workflowLocked = true;
    if (
      plan.expected_manifests &&
      !isDeepStrictEqual(plan.expected_manifests, manifestHashes(productDir))
    )
      throw new Error(
        "Product manifests changed during planning; rerun the version operation",
      );
    for (const file of tree(productDir))
      originals.set(file, hash(resolveGroupAsset(productDir, file)));
    for (const file of mutable)
      if (existsSync(path.join(productDir, file)))
        backups.set(file, readFileSync(path.join(productDir, file)));
    mkdirSync(stage);
    for (const file of originals.keys()) {
      const destination = path.join(stage, file);
      mkdirSync(path.dirname(destination), { recursive: true });
      copyFileSync(resolveGroupAsset(productDir, file), destination);
    }
    for (const copy of plan.copies) {
      const destination = resolveGroupAsset(stage, copy.destination);
      mkdirSync(path.dirname(destination), { recursive: true });
      copyFileSync(resolveGroupAsset(productDir, copy.source), destination);
      if (hash(destination) !== copy.sha256)
        throw new Error(`Copied STL checksum mismatch: ${copy.destination}`);
    }
    writeFileSync(path.join(stage, "versions.yaml"), stringify(plan.versions));
    writeFileSync(
      path.join(stage, "groups.yaml"),
      stringify({
        schema_version: "1.0",
        product: plan.versions.product,
        groups: plan.groups,
      }),
    );
    for (const group of plan.groups.filter((group) =>
      plan.packages.includes(group.package),
    ))
      await buildPackages(root, stage, group.id);
    plan.previews = (await stagedPreviews(stage, productDir, plan)).map(
      (file) =>
        (path.isAbsolute(file) ? path.relative(stage, file) : file)
          .split(path.sep)
          .join("/"),
    );
    if (!plan.unchanged) activateVersion(stage, activate);
    await inventoryProduct(stage);
    const staged = tree(stage);
    const additions = staged.filter(
      (file) => !originals.has(file) && !mutable.has(file),
    );
    if (!isDeepStrictEqual(tree(productDir), [...originals.keys()]))
      throw new Error(
        "Product files changed during version operation; rerun the plan",
      );
    for (const file of originals.keys())
      if (
        !existsSync(resolveGroupAsset(productDir, file)) ||
        hash(resolveGroupAsset(productDir, file)) !== originals.get(file)
      )
        throw new Error(`Product changed during version operation: ${file}`);
    for (const file of mutable)
      if (!originals.has(file) && existsSync(path.join(productDir, file)))
        throw new Error(`Manifest appeared during version operation: ${file}`);
    for (const file of additions)
      if (existsSync(resolveGroupAsset(productDir, file)))
        throw new Error(`Output collision: ${file}`);
    for (const file of staged)
      if (
        originals.has(file) &&
        !mutable.has(file) &&
        hash(path.join(stage, file)) !== originals.get(file)
      )
        throw new Error(
          `Operation attempted to modify preserved original: ${file}`,
        );
    for (const file of additions) {
      const destination = resolveGroupAsset(productDir, file);
      mkdirSync(path.dirname(destination), { recursive: true });
      linkSync(path.join(stage, file), destination);
      created.push(destination);
    }
    for (const file of mutable) {
      if (!existsSync(path.join(stage, file))) continue;
      const next = path.join(stage, `.commit-${file}`);
      copyFileSync(path.join(stage, file), next);
      renameSync(next, path.join(productDir, file));
      changed.push(file);
    }
    plan.applied = true;
    return plan;
  } catch (error) {
    for (const file of changed.reverse()) {
      const backup = backups.get(file);
      if (backup) writeFileSync(path.join(productDir, file), backup);
      else rmSync(path.join(productDir, file), { force: true });
    }
    for (const file of created.reverse()) rmSync(file, { force: true });
    throw error;
  } finally {
    rmSync(stage, { recursive: true, force: true });
    if (workflowLocked) rmSync(workflowLock, { force: true });
    rmSync(lock, { recursive: true, force: true });
  }
}

export async function migrateVersions(
  productDir: string,
  options: VersionOptions = {},
): Promise<VersionPlan> {
  const plan = planVersionMigration(productDir, options.mappings);
  return materialize(
    productDir,
    plan,
    options,
    resolveVersions(plan.versions)[0]?.id ?? "",
  );
}

export async function createVersion(
  productDir: string,
  id: string,
  options: VersionOptions & { from: string; name?: string; order?: number },
): Promise<VersionPlan> {
  return materialize(
    productDir,
    planVersionCreation(productDir, id, options),
    options,
    id,
  );
}
