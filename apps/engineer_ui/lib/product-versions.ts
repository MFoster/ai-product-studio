import {
  parseVersions,
  resolveVersions,
} from "@mfoster/aps-contracts/versions";
import type { ModelGroup, ProductVersion, Json } from "./types";

export function parseProductVersions(
  data: Json | undefined,
  groups: ModelGroup[],
  product: string,
): { versions: ProductVersion[]; archivedAssets: string[]; errors: string[] } {
  if (data === undefined)
    return { versions: [], archivedAssets: [], errors: [] };
  try {
    const manifest = parseVersions(data);
    if (manifest.product !== product)
      throw new Error(
        "versions.yaml: product identity does not match its directory.",
      );
    const errors: string[] = [];
    try {
      parseVersions(manifest, groups);
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
    return {
      versions: resolveVersions(manifest),
      archivedAssets: manifest.archived_assets ?? [],
      errors,
    };
  } catch (error) {
    return {
      versions: [],
      archivedAssets: [],
      errors: [error instanceof Error ? error.message : String(error)],
    };
  }
}

export function orderedVersionGroups(
  version: ProductVersion,
  groups: ModelGroup[],
) {
  const rank = (group: ModelGroup) =>
    group.id === version.primary_group ? 0 : group.kind === "coupon" ? 2 : 1;
  return groups
    .filter((group) => version.groups.includes(group.id))
    .sort(
      (a, b) =>
        rank(a) - rank(b) ||
        version.groups.indexOf(a.id) - version.groups.indexOf(b.id),
    );
}

export function selectedModelVersion(
  versions: ProductVersion[],
  entries: {
    version: string;
    asset: { name: string };
    group?: { id: string };
  }[],
  selection: {
    version?: string | null;
    file?: string | null;
    group?: string | null;
    overview?: string | null;
  },
) {
  if (selection.version) return selection.version;
  const linked = entries.find((entry) =>
    selection.file
      ? entry.asset.name === selection.file
      : entry.group?.id === (selection.overview || selection.group),
  );
  return linked?.version ?? versions[0]?.id ?? "";
}
