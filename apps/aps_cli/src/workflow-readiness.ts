import { createHash } from "node:crypto";
import {
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
} from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { inflateRawSync } from "node:zlib";
import type { WorkflowState } from "@mfoster/aps-contracts";
import {
  loadAssets,
  loadPrinter,
  loadProduct,
  loadVersions,
  loadWorkflow,
  type Workflow,
  type WorkflowStage,
  type AssetGroup,
} from "./manifests.js";
import { loadGroups } from "./groups.js";
import { matchesPathSuffix } from "./paths.js";

export const workflowOrder: WorkflowStage[] = [
  "brief",
  "design",
  "review",
  "print-validation",
  "release",
];
export class WorkflowError extends Error {
  constructor(
    message: string,
    public status: number = 422,
  ) {
    super(message);
  }
}
export interface WorkflowRequirement {
  id: string;
  stage: WorkflowStage;
  status: "met" | "unmet";
  reason: string;
  evidence?: string;
  actionTarget: string;
}
export interface WorkflowReadiness {
  version: string | null;
  binding: "version" | "unbound";
  state: WorkflowState;
  stateToken: string;
  nextStage: WorkflowStage | null;
  requirements: WorkflowRequirement[];
  ready: boolean;
  completedStages: WorkflowStage[];
  writable?: boolean;
  diagnostics?: {
    reason: string;
    evidence: string;
    actionTarget: string;
    severity: "warning";
  }[];
}
export function activeWorkflowState(workflow: Workflow): WorkflowState {
  if (!workflow.active_version) return workflow;
  const state = workflow.version_states?.[workflow.active_version];
  if (!state)
    throw new WorkflowError("Active version has no workflow state", 409);
  return state;
}
export function workflowStateToken(workflow: Workflow): string {
  return createHash("sha256").update(JSON.stringify(workflow)).digest("hex");
}
export function verifiedFile(
  productDir: string,
  relative: string,
  sha256?: string,
): boolean {
  if (typeof relative !== "string") return false;
  try {
    if (
      path.isAbsolute(relative) ||
      relative.includes("\\") ||
      relative.split("/").includes("..")
    )
      return false;
    const root = realpathSync(productDir);
    const file = realpathSync(path.join(root, relative));
    if (!file.startsWith(`${root}${path.sep}`) || !statSync(file).isFile())
      return false;
    return (
      !sha256 ||
      createHash("sha256").update(readFileSync(file)).digest("hex") === sha256
    );
  } catch (error) {
    if (
      ["ENOENT", "ENOTDIR"].includes(
        String((error as NodeJS.ErrnoException).code),
      )
    )
      return false;
    throw new WorkflowError(
      `Could not inspect evidence ${relative}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
function files(
  productDir: string,
  directory: string,
  extension: string,
): string[] {
  try {
    return readdirSync(path.join(productDir, directory))
      .filter((f) => matchesPathSuffix(f, extension))
      .map((f) => `${directory}/${f}`)
      .filter((f) => verifiedFile(productDir, f));
  } catch (error) {
    if (
      ["ENOENT", "ENOTDIR"].includes(
        String((error as NodeJS.ErrnoException).code),
      )
    )
      return [];
    throw new WorkflowError(
      `Could not scan evidence directory ${directory}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
export function studioRootFrom(productDir: string): string {
  let current = path.resolve(productDir);
  while (!existsSync(path.join(current, "config/studio.yaml"))) {
    const parent = path.dirname(current);
    if (parent === current)
      throw new WorkflowError(
        "Could not find AI Product Studio root; expected config/studio.yaml in this directory or a parent.",
      );
    current = parent;
  }
  return current;
}
function currentPackage(productDir: string, group: AssetGroup): boolean {
  try {
    const zip = readFileSync(path.join(productDir, group.package));
    // Read only the bounded embedded manifest, synchronously preserving the CLI API.
    let end = zip.length - 22;
    for (; end >= Math.max(0, zip.length - 65557); end--) {
      if (
        zip.readUInt32LE(end) === 0x06054b50 &&
        end + 22 + zip.readUInt16LE(end + 20) === zip.length
      )
        break;
    }
    if (
      end < 0 ||
      zip.readUInt32LE(end) !== 0x06054b50 ||
      zip.readUInt16LE(end + 4) !== 0 ||
      zip.readUInt16LE(end + 6) !== 0
    )
      return false;
    let offset = zip.readUInt32LE(end + 16);
    const entries = zip.readUInt16LE(end + 10);
    let embedded: unknown;
    let matches = 0;
    for (let index = 0; index < entries; index++) {
      if (offset >= end || zip.readUInt32LE(offset) !== 0x02014b50)
        return false;
      const nameLength = zip.readUInt16LE(offset + 28);
      const extraLength = zip.readUInt16LE(offset + 30);
      const commentLength = zip.readUInt16LE(offset + 32);
      const name = zip
        .subarray(offset + 46, offset + 46 + nameLength)
        .toString("utf8");
      if (name === "Metadata/aps_group.json") {
        if (++matches > 1 || zip.readUInt16LE(offset + 8) & 1) return false;
        const method = zip.readUInt16LE(offset + 10);
        const compressedSize = zip.readUInt32LE(offset + 20);
        const size = zip.readUInt32LE(offset + 24);
        const local = zip.readUInt32LE(offset + 42);
        if (
          compressedSize > 2_000_000 ||
          size > 2_000_000 ||
          local >= offset ||
          zip.readUInt32LE(local) !== 0x04034b50
        )
          return false;
        const start =
          local +
          30 +
          zip.readUInt16LE(local + 26) +
          zip.readUInt16LE(local + 28);
        if (start + compressedSize > offset) return false;
        const data = zip.subarray(start, start + compressedSize);
        const content =
          method === 0
            ? data
            : method === 8
              ? inflateRawSync(data, { maxOutputLength: 2_000_000 })
              : null;
        if (!content || content.length !== size) return false;
        embedded = JSON.parse(content.toString("utf8"));
      }
      offset += 46 + nameLength + extraLength + commentLength;
    }
    return (
      matches === 1 &&
      embedded !== null &&
      typeof embedded === "object" &&
      "group" in embedded &&
      isDeepStrictEqual(embedded.group, group)
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (
      code &&
      ![
        "ENOENT",
        "ENOTDIR",
        "Z_DATA_ERROR",
        "ERR_BUFFER_OUT_OF_BOUNDS",
        "ERR_OUT_OF_RANGE",
      ].includes(code)
    )
      throw new WorkflowError(
        `Could not inspect package ${group.package}: ${error instanceof Error ? error.message : String(error)}`,
      );
    return false;
  }
}
type EvidenceReportKind = {
  sourceExport: boolean;
  preview: boolean;
};
function evidenceReportKind(
  report: string,
  data: unknown,
  content = "",
): EvidenceReportKind {
  const name = path.posix.basename(report, ".json").toLowerCase();
  const diagnosticName =
    /(?:^|[-_.])(?:audit|qc|photo(?:s)?|staging|stage|cad|mesh)(?:$|[-_.])/.test(
      name,
    );
  const hardDiagnosticName =
    /(?:^|[-_.])(?:audit|qc|photo(?:s)?|staging|stage)(?:$|[-_.])/.test(name);
  const sourceExportName = /(?:^|[-_.])source[-_.]export(?:$|[-_.])/.test(name);
  const groupPreviewName = /(?:^|[-_.])group[-_.]previews?(?:$|[-_.])/.test(
    name,
  );
  const sourceExportMarker =
    /["'](?:report_type|kind|type)["']\s*:\s*["'](?:source[-_]export|canonical[-_]source[-_]export)["']/i.test(
      content,
    );
  const previewMarker =
    /["'](?:report_type|kind|type)["']\s*:\s*["'](?:preview|group[-_]preview)["']/i.test(
      content,
    );
  const value =
    data !== null && typeof data === "object" && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : undefined;
  const mappedParts =
    Array.isArray(value?.parts) &&
    value.parts.some(
      (part) =>
        part !== null &&
        typeof part === "object" &&
        !Array.isArray(part) &&
        Array.isArray((part as Record<string, unknown>).components) &&
        ((part as Record<string, unknown>).components as unknown[]).some(
          (component) =>
            component !== null &&
            typeof component === "object" &&
            !Array.isArray(component) &&
            typeof (component as Record<string, unknown>).stl === "string",
        ),
    );
  const declaredSourceExport =
    value?.report_type === "source-export" ||
    value?.kind === "source-export" ||
    value?.type === "source-export" ||
    (!diagnosticName &&
      value?.schema_version === "1.0" &&
      typeof value.product === "string" &&
      mappedParts &&
      ("source" in value || "source_sha256" in value));
  const renderedGroups =
    !diagnosticName &&
    value?.schema_version === "1.0" &&
    typeof value.product === "string" &&
    Array.isArray(value?.groups) &&
    value.groups.some(
      (item) =>
        item !== null &&
        typeof item === "object" &&
        !Array.isArray(item) &&
        (item as Record<string, unknown>).group !== null &&
        typeof (item as Record<string, unknown>).group === "object" &&
        (typeof (item as Record<string, unknown>).image === "string" ||
          "image_sha256" in (item as Record<string, unknown>) ||
          "kind" in (item as Record<string, unknown>) ||
          "render_kind" in (item as Record<string, unknown>)),
    );
  return {
    sourceExport:
      declaredSourceExport ||
      sourceExportMarker ||
      (sourceExportName && !hardDiagnosticName) ||
      (!diagnosticName && /(?:^|[-_.])(?:source|export)(?:$|[-_.])/.test(name)),
    preview:
      value?.report_type === "preview" ||
      value?.kind === "preview" ||
      value?.type === "preview" ||
      previewMarker ||
      (groupPreviewName && !hardDiagnosticName) ||
      (!diagnosticName &&
        /(?:^|[-_.])(?:group-)?previews?(?:$|[-_.])/.test(name)) ||
      renderedGroups,
  };
}
function rawTextSelectsVersion(
  content: string,
  version: { id: string; groups: string[]; primary_image?: string },
  meshes: { asset: string; source?: { asset: string } }[],
): boolean {
  return (
    [version.id, ...version.groups].some((identity) =>
      content.includes(identity),
    ) ||
    meshes.some(
      (mesh) =>
        content.includes(mesh.asset) ||
        (mesh.source && content.includes(mesh.source.asset)),
    ) ||
    !!(version.primary_image && content.includes(version.primary_image))
  );
}
function selectedPreviewReportByPath(
  productDir: string,
  report: string,
  groups: AssetGroup[],
  inventory: ReturnType<typeof loadAssets> | null,
): boolean {
  const fingerprint = /^group-previews-([a-f0-9]{64})\.json$/i.exec(
    path.posix.basename(report),
  )?.[1];
  if (!fingerprint) return false;
  return groups.some((group) => {
    const image = `preview/groups-${fingerprint}/${group.id}.png`;
    return (
      existsSync(path.join(productDir, image)) ||
      inventory?.assets.some((asset) => asset.path === image)
    );
  });
}
export function versionEvidence(
  productDir: string,
  workflow: Workflow,
): {
  groups: AssetGroup[];
  sources: string[];
  previews: string[];
  packages: string[];
  assets: string[];
  errors: string[];
  diagnostics: NonNullable<WorkflowReadiness["diagnostics"]>;
  uncoveredSources: string[];
} {
  const result = {
    groups: [] as AssetGroup[],
    sources: [] as string[],
    previews: [] as string[],
    packages: [] as string[],
    assets: [] as string[],
    errors: [] as string[],
    diagnostics: [] as NonNullable<WorkflowReadiness["diagnostics"]>,
    uncoveredSources: [] as string[],
  };
  if (!workflow.active_version) return result;
  const versions = loadVersions(productDir);
  const version = versions?.versions.find(
    (item) => item.id === workflow.active_version,
  );
  if (!version) {
    result.errors.push("Active version is not present in versions.yaml");
    return result;
  }
  const groups = loadGroups(productDir);
  result.groups = groups.filter((group) => version.groups.includes(group.id));
  if (result.groups.length !== version.groups.length || !result.groups.length)
    result.errors.push("Version groups are missing");
  const inventory = existsSync(path.join(productDir, "assets.yaml"))
    ? loadAssets(productDir)
    : null;
  const tracked = (relative: string, hash?: string) => {
    const record = inventory?.assets.find((asset) => asset.path === relative);
    return (
      !!record &&
      (!hash || record.sha256 === hash) &&
      verifiedFile(productDir, relative, record.sha256)
    );
  };
  for (const group of result.groups) {
    result.assets.push(group.package);
    const snapshot = inventory?.groups.find((item) => item.id === group.id);
    for (const part of group.parts)
      for (const mesh of part.meshes) {
        if (
          !mesh.asset.startsWith(`export/stl/${version.id}/`) ||
          !verifiedFile(productDir, mesh.asset, mesh.sha256)
        )
          result.errors.push(
            `Missing or invalid version-owned mesh: ${mesh.asset}`,
          );
        else result.assets.push(mesh.asset);
      }
    if (
      tracked(group.package) &&
      isDeepStrictEqual(snapshot, group) &&
      currentPackage(productDir, group)
    )
      result.packages.push(group.package);
    else if (tracked(group.package))
      result.diagnostics.push({
        reason: `Package ${group.package} is stale or malformed; rebuild it from the current group snapshot`,
        evidence: group.package,
        actionTarget: "models",
        severity: "warning",
      });
  }
  const record = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === "object" && !Array.isArray(value);
  const meshes = result.groups.flatMap((group) =>
    group.parts.flatMap((part) => part.meshes),
  );
  const sourceCoverage = new Set<string>();
  for (const report of files(productDir, "review", ".json")) {
    const content = readFileSync(path.join(productDir, report), "utf8");
    const selectedByName =
      [version.id, ...version.groups].some((id) =>
        new RegExp(`(?:^|[/_.-])${id}(?:$|[/_.-])`).test(report),
      ) ||
      selectedPreviewReportByPath(productDir, report, result.groups, inventory);
    const problem = (reason: string) =>
      result.diagnostics.push({
        reason: `${report}: ${reason}`,
        evidence: report,
        actionTarget: "models",
        severity: "warning",
      });
    let data: unknown;
    try {
      data = JSON.parse(content);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      const kind = evidenceReportKind(report, undefined, content);
      if (
        (selectedByName ||
          ((kind.sourceExport || kind.preview) &&
            rawTextSelectsVersion(content, version, meshes))) &&
        (kind.sourceExport || kind.preview)
      )
        problem(
          `malformed selected-version JSON; repair or regenerate the report (${error.message})`,
        );
      continue;
    }
    const kind = evidenceReportKind(report, data);
    if (!kind.sourceExport && !kind.preview) continue;
    const selected =
      selectedByName ||
      (record(data) &&
        ((data.version === version.id && (kind.sourceExport || kind.preview)) ||
          (Array.isArray(data.groups) &&
            data.groups.some(
              (item) =>
                record(item) &&
                record(item.group) &&
                version.groups.includes(String(item.group.id)),
            )) ||
          (kind.sourceExport &&
            meshes.some(
              (mesh) =>
                content.includes(mesh.asset) ||
                (mesh.source && content.includes(mesh.source.asset)),
            )) ||
          (version.primary_image && content.includes(version.primary_image))));
    if (!record(data)) {
      if (selected)
        problem("selected-version report must be a JSON object; regenerate it");
      continue;
    }
    if (data.version && data.version !== version.id) {
      if (selected)
        problem(
          `report identifies stale version ${String(data.version)}; regenerate it for ${version.id}`,
        );
      continue;
    }
    if (kind.sourceExport && Array.isArray(data.parts)) {
      const mappings = data.parts.flatMap((part) =>
        record(part) && Array.isArray(part.components)
          ? part.components.filter(record)
          : [],
      );
      const related =
        selected ||
        mappings.some((component) =>
          meshes.some(
            (mesh) => component.stl === (mesh.source?.asset ?? mesh.asset),
          ),
        );
      if (related) {
        if (
          typeof data.source !== "string" ||
          !data.source.endsWith(".blend") ||
          typeof data.source_sha256 !== "string" ||
          !/^[a-f0-9]{64}$/.test(data.source_sha256) ||
          !verifiedFile(productDir, data.source, data.source_sha256)
        )
          problem(
            "canonical source provenance is missing, malformed, or has changed; regenerate its export report",
          );
        else {
          const covered = meshes.filter((mesh) =>
            mappings.some(
              (component) =>
                component.stl === (mesh.source?.asset ?? mesh.asset) &&
                component.stl_sha256 === mesh.sha256 &&
                (!mesh.source || mesh.source.sha256 === mesh.sha256),
            ),
          );
          if (!covered.length)
            problem(
              "source-export mapping covers no current-version meshes; regenerate the relevant source report",
            );
          else {
            for (const mesh of covered) sourceCoverage.add(mesh.asset);
            result.sources.push(data.source);
          }
        }
      }
    } else if (kind.sourceExport && selected)
      problem(
        "selected source-export parts must be an array; regenerate the report",
      );
    if (!kind.preview) continue;
    if (!Array.isArray(data.groups)) {
      if (selected)
        problem(
          "selected preview groups must be an array; regenerate the report",
        );
      continue;
    }
    if (data.product !== workflow.product || data.schema_version !== "1.0") {
      if (selected)
        problem(
          "preview product or schema identity is invalid; regenerate the selected-version report",
        );
      continue;
    }
    for (const item of data.groups) {
      if (!record(item) || !record(item.group)) {
        if (selected)
          problem("preview group snapshot is malformed; regenerate the report");
        continue;
      }
      const snapshot = item.group;
      const group = result.groups.find((g) => g.id === snapshot.id);
      if (!group) continue;
      if (item.version && item.version !== version.id) {
        problem(
          `preview for ${group.id} identifies stale version ${String(item.version)}; regenerate it`,
        );
        continue;
      }
      if (!isDeepStrictEqual(group, item.group)) {
        problem(`snapshot for ${group.id} is stale; regenerate this preview`);
        continue;
      }
      const kind =
        item.kind ??
        item.render_kind ??
        data.render_kind ??
        "authored-assembly";
      if (!["authored-assembly", "component-layout"].includes(String(kind))) {
        problem(`preview kind for ${group.id} is unsupported; regenerate it`);
        continue;
      }
      if (
        kind === "component-layout" &&
        (!record(item.mesh_hashes) ||
          group.parts.some((part) =>
            part.meshes.some(
              (mesh) =>
                (item.mesh_hashes as Record<string, unknown>)[mesh.asset] !==
                mesh.sha256,
            ),
          ))
      ) {
        problem(
          `mesh provenance for ${group.id} is stale or malformed; regenerate its layout`,
        );
        continue;
      }
      if (
        kind !== "component-layout" &&
        (typeof data.source !== "string" ||
          !data.source.endsWith(".blend") ||
          typeof data.source_sha256 !== "string" ||
          !/^[a-f0-9]{64}$/.test(data.source_sha256) ||
          !verifiedFile(productDir, data.source, data.source_sha256))
      ) {
        problem(
          `authored source for ${group.id} is missing, malformed, or changed; regenerate its preview`,
        );
        continue;
      }
      if (kind !== "component-layout") {
        for (const mesh of group.parts.flatMap((part) => part.meshes))
          sourceCoverage.add(mesh.asset);
        result.sources.push(data.source as string);
      }
      if (
        typeof item.image !== "string" ||
        typeof item.image_sha256 !== "string" ||
        !/^[a-f0-9]{64}$/.test(item.image_sha256) ||
        typeof item.width !== "number" ||
        !Number.isSafeInteger(item.width) ||
        item.width < 1 ||
        item.width > 20000 ||
        typeof item.height !== "number" ||
        !Number.isSafeInteger(item.height) ||
        item.height < 1 ||
        item.height > 20000 ||
        !item.image.startsWith("preview/") ||
        !item.image.endsWith(".png") ||
        !tracked(item.image, item.image_sha256)
      ) {
        problem(
          `image or dimensions for ${group.id} are missing, changed, or malformed; regenerate and inventory the preview`,
        );
        continue;
      }
      result.previews.push(item.image);
    }
  }
  result.uncoveredSources = meshes
    .filter((mesh) => !sourceCoverage.has(mesh.asset))
    .map((mesh) => mesh.asset);
  result.sources = result.uncoveredSources.length
    ? []
    : [...new Set(result.sources)];
  if (result.uncoveredSources.length)
    result.diagnostics.push({
      reason: `Generate verified source provenance for uncovered current-version meshes: ${result.uncoveredSources.join(", ")}`,
      evidence: "review/",
      actionTarget: "models",
      severity: "warning",
    });
  result.previews = [...new Set(result.previews)];
  result.assets.push(...result.sources, ...result.previews, ...result.packages);
  return result;
}
export function evaluateWorkflowReadiness(
  productDir: string,
  options: {
    target?: WorkflowStage;
    approval?: string;
    workflow?: Workflow;
  } = {},
): WorkflowReadiness {
  const workflow = options.workflow ?? loadWorkflow(productDir);
  const state = activeWorkflowState(workflow);
  const nextStage =
    workflowOrder[workflowOrder.indexOf(state.current_stage) + 1] ?? null;
  const target = options.target ?? nextStage ?? "release";
  const requirements: WorkflowRequirement[] = [];
  const add = (
    id: string,
    met: boolean,
    reason: string,
    actionTarget: string,
    evidence?: string,
  ) =>
    requirements.push({
      id,
      stage: target,
      status: met ? "met" : "unmet",
      reason,
      actionTarget,
      ...(evidence ? { evidence } : {}),
    });
  for (const [i, blocker] of state.blockers.entries())
    add(`blocker-${i}`, false, blocker, "workflow");
  add(
    "product",
    verifiedFile(productDir, "product.yaml"),
    "product.yaml is required",
    "overview",
    "product.yaml",
  );
  const bound = !!workflow.active_version;
  let owned: ReturnType<typeof versionEvidence> | undefined;
  if (bound) {
    try {
      owned = versionEvidence(productDir, workflow);
    } catch (error) {
      add(
        "version-evidence",
        false,
        error instanceof Error ? error.message : "Invalid version evidence",
        "models",
      );
    }
    for (const [i, error] of (owned?.errors ?? []).entries())
      add(`version-${i}`, false, error, "models");
  }
  if (["review", "print-validation", "release"].includes(target)) {
    const sources = bound
      ? (owned?.sources ?? [])
      : files(productDir, "source", ".blend");
    add(
      "source",
      sources.length > 0,
      bound && owned?.uncoveredSources.length
        ? `Canonical .blend source provenance is missing for current-version meshes: ${owned.uncoveredSources.join(", ")}`
        : "at least one canonical .blend source is required (current-version provenance when bound)",
      "assets",
      sources[0],
    );
  }
  if (["print-validation", "release"].includes(target)) {
    const previews = bound
      ? (owned?.previews ?? [])
      : files(productDir, "preview", ".png");
    add(
      "previews",
      previews.length >= 2,
      "at least two PNG preview renders are required (verified current-version reports when bound)",
      "models",
      previews[0],
    );
    add(
      "inventory",
      verifiedFile(productDir, "assets.yaml"),
      "assets.yaml is required",
      "assets",
      "assets.yaml",
    );
  }
  if (["review", "print-validation", "release"].includes(target))
    add(
      "approval",
      !!options.approval?.trim(),
      `An approval reference is required to enter ${target}`,
      "approval",
    );
  if (target === "release") {
    add(
      "physical-print",
      state.physical_print_status === "passed",
      "Physical print status must be passed before release",
      "print-result",
      state.approvals["physical-print"],
    );
    try {
      const product = loadProduct(productDir);
      const printer = loadPrinter(
        path.join(
          studioRootFrom(productDir),
          "config/printer",
          `${product.printer_profile}.yaml`,
        ),
      );
      const packages = bound
        ? (owned?.packages ?? []).filter((file) =>
            file.toLowerCase().endsWith(`.${printer.package_format}`),
          )
        : files(productDir, "package", `.${printer.package_format}`);
      add(
        "package",
        packages.length > 0 &&
          (!bound || packages.length === owned?.groups.length),
        `at least one ${printer.package_format.toUpperCase()} package is required; bound versions require every group package`,
        "models",
        packages[0],
      );
    } catch (error) {
      add(
        "package",
        false,
        error instanceof Error ? error.message : "Invalid package profile",
        "models",
      );
    }
  }
  const completedStages = workflowOrder.filter(
    (stage) =>
      state.history.some(
        (event) =>
          workflowOrder.indexOf(event.stage) > workflowOrder.indexOf(stage) &&
          workflowOrder.indexOf(event.stage) <=
            workflowOrder.indexOf(state.current_stage),
      ) &&
      workflowOrder.indexOf(stage) < workflowOrder.indexOf(state.current_stage),
  );
  return {
    version: workflow.active_version ?? null,
    binding: bound ? "version" : "unbound",
    state,
    stateToken: workflowStateToken(workflow),
    nextStage,
    requirements,
    ready: requirements.every((item) => item.status === "met"),
    completedStages,
    diagnostics: owned?.diagnostics ?? [],
  };
}
