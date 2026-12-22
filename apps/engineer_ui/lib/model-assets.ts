import type { Asset } from "./types";

export function isExportStl(asset: Pick<Asset, "name" | "format">): boolean {
  return asset.name.startsWith("export/") && asset.format === "stl";
}
