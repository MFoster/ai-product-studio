import {
  existsSync,
  mkdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
  linkSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { stringify } from "./yaml.js";
import {
  loadAssets,
  loadProduct,
  loadVersions,
  loadWorkflow,
  type Workflow,
  type WorkflowStage,
} from "./manifests.js";
import {
  activeWorkflowState,
  evaluateWorkflowReadiness,
  verifiedFile,
  versionEvidence,
  workflowOrder,
  workflowStateToken,
  WorkflowError,
} from "./workflow-readiness.js";
export * from "./workflow-readiness.js";
export { loadProduct as loadWorkflowProduct } from "./manifests.js";

export interface WorkflowMutationOptions {
  version?: string;
  expectedState?: string;
}
export interface WorkflowSelectionOptions {
  bindLegacy?: boolean;
  approval?: string;
  expectedState?: string;
}

function locked<T>(
  productDir: string,
  options: WorkflowMutationOptions,
  operation: (workflow: Workflow) => T,
): T {
  const lock = path.join(productDir, ".workflow.lock");
  try {
    writeFileSync(lock, `${process.pid}\n`, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new WorkflowError(
        "Another workflow operation holds the product lock",
        409,
      );
    throw error;
  }
  try {
    if (!verifiedFile(productDir, "workflow.yaml"))
      throw new WorkflowError("Unsafe or missing workflow.yaml", 403);
    const workflow = loadWorkflow(productDir);
    if (
      options.version !== undefined &&
      workflow.active_version !== options.version
    )
      throw new WorkflowError(
        "Active version changed; select the active version and refresh",
        409,
      );
    if (
      options.expectedState !== undefined &&
      workflowStateToken(workflow) !== options.expectedState
    )
      throw new WorkflowError(
        "Workflow state changed; refresh before retrying",
        409,
      );
    return operation(workflow);
  } finally {
    rmSync(lock, { force: true });
  }
}
function save(productDir: string, workflow: Workflow): void {
  const staging = path.join(productDir, `.workflow-${randomUUID()}.yaml`);
  try {
    writeFileSync(staging, stringify(workflow), { flag: "wx" });
    renameSync(staging, path.join(productDir, "workflow.yaml"));
  } finally {
    rmSync(staging, { force: true });
  }
}
export function activateVersion(productDir: string, id: string): Workflow {
  return selectVersion(productDir, id);
}
export function selectVersion(
  productDir: string,
  id: string,
  options: WorkflowSelectionOptions = {},
): Workflow {
  if (options.bindLegacy && !options.approval?.trim())
    throw new WorkflowError(
      "An explicit mapping approval reference is required to bind legacy workflow",
      400,
    );
  if (!options.bindLegacy && options.approval !== undefined)
    throw new WorkflowError("Mapping approval requires --bind-legacy", 400);
  return locked(
    productDir,
    { expectedState: options.expectedState },
    (workflow) => {
      if (
        !loadVersions(productDir)?.versions.some((version) => version.id === id)
      )
        throw new WorkflowError(`Unknown version: ${id}`);
      workflow.version_states ??= {};
      workflow.version_states[id] ??= {
        current_stage: "brief",
        approvals: {},
        blockers: [],
        physical_print_status: "pending",
        history: [],
      };
      if (options.bindLegacy) {
        const existing = workflow.version_states[id];
        if (
          existing.current_stage !== "brief" ||
          existing.physical_print_status !== "pending" ||
          Object.keys(existing.approvals).length ||
          existing.history.length ||
          existing.blockers.length
        )
          throw new WorkflowError(
            "Cannot bind legacy evidence over an existing qualified version state",
            409,
          );
        const mapped = {
          current_stage: workflow.current_stage,
          approvals: structuredClone(workflow.approvals),
          blockers: [...workflow.blockers],
          physical_print_status: workflow.physical_print_status,
          history: structuredClone(workflow.history),
        };
        const candidate = structuredClone(workflow);
        candidate.active_version = id;
        candidate.version_states![id] = mapped;
        const failures = new Set<string>();
        for (const target of workflowOrder.slice(
          0,
          workflowOrder.indexOf(mapped.current_stage) + 1,
        )) {
          const readiness = evaluateWorkflowReadiness(productDir, {
            workflow: candidate,
            target,
            approval: mapped.approvals[target],
          });
          for (const requirement of readiness.requirements)
            if (requirement.status === "unmet")
              failures.add(requirement.reason);
        }
        if (mapped.physical_print_status !== "pending") {
          if (!mapped.approvals["physical-print"]?.trim())
            failures.add(
              "The legacy physical result requires its original evidence reference",
            );
          if (!["print-validation", "release"].includes(mapped.current_stage))
            failures.add(
              "Legacy physical evidence requires a print-validation or release state",
            );
        }
        if (mapped.current_stage === "release") {
          const eligible = new Set(
            versionEvidence(productDir, candidate).assets,
          );
          const records = loadAssets(productDir).assets.filter(
            (asset) => asset.release_eligible && eligible.has(asset.path),
          );
          if (!records.length)
            failures.add(
              "Legacy release binding requires current-version release-eligible assets",
            );
          for (const asset of records)
            if (!verifiedFile(productDir, asset.path, asset.sha256))
              failures.add(
                `Release asset checksum mismatch or missing: ${asset.path}`,
              );
        }
        if (failures.size)
          throw new WorkflowError(
            `Cannot bind legacy workflow to ${id}: ${[...failures].join("; ")}`,
          );
        mapped.approvals["legacy-mapping"] = options.approval!.trim();
        mapped.history.push({
          stage: mapped.current_stage,
          at: new Date().toISOString(),
          note: `Explicitly bound version-unbound legacy workflow to ${id}; mapping approval: ${options.approval!.trim()}`,
        });
        workflow.version_states[id] = mapped;
      }
      workflow.active_version = id;
      save(productDir, workflow);
      return workflow;
    },
  );
}
function applyAdvance(
  productDir: string,
  workflow: Workflow,
  target: WorkflowStage,
  note: string,
  approval?: string,
): void {
  const state = activeWorkflowState(workflow);
  if (
    workflowOrder.indexOf(target) !==
    workflowOrder.indexOf(state.current_stage) + 1
  )
    throw new WorkflowError(
      `Workflow can only advance one stage at a time: ${state.current_stage} -> ${target}`,
      409,
    );
  const readiness = evaluateWorkflowReadiness(productDir, {
    target,
    approval,
    workflow,
  });
  if (!readiness.ready)
    throw new WorkflowError(
      `Cannot advance workflow: ${readiness.requirements
        .filter((item) => item.status === "unmet")
        .map((item) => item.reason)
        .join("; ")}`,
    );
  if (["review", "print-validation", "release"].includes(target))
    state.approvals[target] = approval!.trim();
  state.current_stage = target;
  state.history.push({ stage: target, at: new Date().toISOString(), note });
}
export function advance(
  productDir: string,
  target: WorkflowStage,
  note: string,
  approval?: string,
  options: WorkflowMutationOptions = {},
): Workflow {
  return locked(productDir, options, (workflow) => {
    applyAdvance(productDir, workflow, target, note, approval);
    save(productDir, workflow);
    return workflow;
  });
}
export function printResult(
  productDir: string,
  status: string,
  evidence: string,
  options: WorkflowMutationOptions = {},
): Workflow {
  if (status !== "passed" && status !== "failed")
    throw new WorkflowError("Print status must be 'passed' or 'failed'", 400);
  if (!evidence.trim())
    throw new WorkflowError("Physical print evidence is required", 400);
  return locked(productDir, options, (workflow) => {
    const state = activeWorkflowState(workflow);
    if (state.current_stage !== "print-validation")
      throw new WorkflowError(
        "Physical print results can only be recorded during print-validation",
        409,
      );
    // Failed physical results must remain recordable even when readiness is broken.
    if (status === "passed" && workflow.active_version) {
      const readiness = evaluateWorkflowReadiness(productDir, {
        workflow,
        target: "print-validation",
        approval: state.approvals["print-validation"],
      });
      if (!readiness.ready)
        throw new WorkflowError(
          `Cannot qualify physical print: ${readiness.requirements
            .filter((item) => item.status === "unmet")
            .map((item) => item.reason)
            .join("; ")}`,
        );
    }
    state.physical_print_status = status;
    state.approvals["physical-print"] = evidence.trim();
    state.history.push({
      stage: "print-validation",
      at: new Date().toISOString(),
      note: `Physical print ${status}: ${evidence}`,
    });
    save(productDir, workflow);
    return workflow;
  });
}
export function createRelease(
  productDir: string,
  version: string,
  approval: string,
  notes: string,
  options: WorkflowMutationOptions = {},
): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(version))
    throw new WorkflowError("Invalid release identifier", 400);
  return locked(productDir, options, (workflow) => {
    const directory = path.join(productDir, "release", version);
    const destination = path.join(directory, "release.yaml");
    if (existsSync(directory))
      throw new WorkflowError(
        `Release already exists and is immutable: ${destination}`,
        409,
      );
    const state = activeWorkflowState(workflow);
    if (state.current_stage !== "print-validation")
      throw new WorkflowError(
        "Product must be in print-validation before release",
        409,
      );
    if (state.physical_print_status !== "passed")
      throw new WorkflowError(
        "A passed physical print is required before release",
      );
    const product = loadProduct(productDir);
    const assets = loadAssets(productDir);
    const owned = workflow.active_version
      ? new Set(versionEvidence(productDir, workflow).assets)
      : null;
    const hashes: Record<string, string> = {};
    for (const asset of assets.assets) {
      if (!asset.release_eligible || (owned && !owned.has(asset.path)))
        continue;
      if (owned && !verifiedFile(productDir, asset.path, asset.sha256))
        throw new WorkflowError(
          `Release asset checksum mismatch or missing: ${asset.path}`,
        );
      hashes[asset.path] = asset.sha256;
    }
    if (!Object.keys(hashes).length)
      throw new WorkflowError("a release must include at least one asset hash");
    applyAdvance(
      productDir,
      workflow,
      "release",
      `Released ${version}`,
      approval,
    );
    const release = {
      schema_version: "1.0",
      product: product.slug,
      version,
      ...(workflow.active_version
        ? { design_version: workflow.active_version }
        : {}),
      created_at: new Date().toISOString(),
      printer_profile: product.printer_profile,
      asset_hashes: hashes,
      validations: [
        "asset checksums recorded",
        "workflow gates satisfied",
        "physical print passed",
      ],
      physical_print_status: "passed",
      notes,
    };
    const staging = path.join(productDir, `.release-${randomUUID()}.yaml`);
    let created = false;
    try {
      writeFileSync(staging, stringify(release), { flag: "wx" });
      const parent = path.dirname(directory);
      mkdirSync(parent, { recursive: true });
      if (
        !realpathSync(parent).startsWith(
          `${realpathSync(productDir)}${path.sep}`,
        )
      )
        throw new WorkflowError("Release directory escapes product", 403);
      mkdirSync(directory);
      created = true;
      linkSync(staging, destination);
      save(productDir, workflow);
      return destination;
    } catch (error) {
      if (created) rmSync(directory, { recursive: true, force: true });
      if ((error as NodeJS.ErrnoException).code === "EEXIST")
        throw new WorkflowError(
          "Release collision; immutable assets were preserved",
          409,
        );
      throw error;
    } finally {
      rmSync(staging, { force: true });
    }
  });
}
