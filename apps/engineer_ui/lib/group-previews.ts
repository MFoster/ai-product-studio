import { parseModelGroups } from "./model-groups";
import {
  imageAsset,
  isRecord,
  text,
  type Asset,
  type Finding,
  type GroupPreview,
  type ModelGroup,
  type RecordData,
} from "./types";

export function resolveGroupPreviews(
  reports: { path: string; data: RecordData }[],
  groups: ModelGroup[],
  assets: Asset[],
  product: string,
): { previews: GroupPreview[]; findings: Finding[] } {
  const previews: GroupPreview[] = [];
  const findings: Finding[] = [];
  const seen = new Set<string>();
  const byName = new Map(assets.map((asset) => [asset.name, asset]));
  const candidates = reports.flatMap((report) =>
    Array.isArray(report.data.groups)
      ? report.data.groups.map((group) => ({
          ...report,
          data: { ...report.data, groups: [group] },
          priority:
            isRecord(group) && group.kind === "component-layout" ? 1 : 0,
        }))
      : [{ ...report, priority: 0 }],
  );
  for (const report of candidates.sort(
    (a, b) => a.priority - b.priority || b.path.localeCompare(a.path),
  )) {
    function problem(message: string) {
      findings.push({
        severity: "warning",
        message: `Group preview: ${message}`,
        path: report.path,
      });
    }
    if (
      report.data.schema_version !== "1.0" ||
      report.data.product !== product ||
      !Array.isArray(report.data.groups)
    ) {
      problem("invalid preview report schema or product identity.");
      continue;
    }
    for (const item of report.data.groups) {
      if (!isRecord(item)) {
        problem("invalid image record.");
        continue;
      }
      const parsed = parseModelGroups([item.group ?? null]);
      const snapshot = parsed.groups[0];
      if (!snapshot) {
        problem(`invalid group snapshot: ${parsed.errors.join(" ")}`);
        continue;
      }
      const current = groups.find(
        (group) =>
          group.id === snapshot.id && group.revision === snapshot.revision,
      );
      if (!current || seen.has(current.id)) continue;
      if (JSON.stringify(snapshot) !== JSON.stringify(current)) {
        problem(
          `${current.name} has changed since its assembly image was rendered.`,
        );
        continue;
      }
      const image = byName.get(text(item.image));
      const source = byName.get(text(report.data.source));
      const kind = item.kind ?? "authored-assembly";
      if (kind !== "authored-assembly" && kind !== "component-layout") {
        problem(`${current.name} has an unknown preview kind.`);
        continue;
      }
      if (kind === "component-layout") {
        const hashes = item.mesh_hashes;
        const meshes = current.parts.flatMap((part) => part.meshes);
        if (
          !isRecord(hashes) ||
          meshes.some((mesh) => {
            const asset = byName.get(mesh.asset);
            return (
              hashes[mesh.asset] !== mesh.sha256 ||
              !asset ||
              asset.missing ||
              asset.sizeMismatch ||
              !asset.inventoryValid ||
              asset.expectedHash !== mesh.sha256
            );
          }) ||
          Object.keys(hashes).length !==
            new Set(meshes.map((mesh) => mesh.asset)).size
        ) {
          problem(
            `${current.name} component-layout mesh provenance is missing or stale; regenerate with aps assets preview.`,
          );
          continue;
        }
      }
      if (
        !image ||
        !image.name.startsWith("preview/") ||
        !imageAsset(image) ||
        image.sizeMismatch ||
        !image.inventoryValid ||
        image.expectedHash !== item.image_sha256
      ) {
        problem(
          `${current.name} image is missing, untracked, or disagrees with its inventory record.`,
        );
        continue;
      }
      if (
        kind === "authored-assembly" &&
        (!source ||
          !source.name.startsWith("source/") ||
          source.missing ||
          source.sizeMismatch ||
          !source.inventoryValid ||
          source.expectedHash !== report.data.source_sha256)
      ) {
        problem(
          `${current.name} source is missing or disagrees with the recorded render provenance.`,
        );
        continue;
      }
      const width = item.width;
      const height = item.height;
      if (
        typeof width !== "number" ||
        typeof height !== "number" ||
        !Number.isSafeInteger(width) ||
        !Number.isSafeInteger(height) ||
        width < 1 ||
        height < 1 ||
        width > 20000 ||
        height > 20000
      ) {
        problem(`${current.name} has invalid image dimensions.`);
        continue;
      }
      previews.push({
        groupId: current.id,
        revision: current.revision,
        image,
        width,
        height,
        kind,
      });
      seen.add(current.id);
    }
  }
  return { previews, findings };
}
