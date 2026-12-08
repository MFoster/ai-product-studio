import { readFile, stat } from "node:fs/promises";
import { safePath, within } from "./files";
import { imageAsset, type Asset, type Product } from "./types";

export interface ProductBrief {
  path?: string;
  content?: string;
  finding?: string;
}

export async function loadProductBrief(
  root: string,
  product: Product,
): Promise<ProductBrief> {
  const explicit = product.manifest.brief;
  let reference: string;
  if (explicit !== undefined) {
    if (typeof explicit !== "string" || !validReference(explicit))
      return {
        finding:
          "Invalid canonical brief reference. Set product.yaml brief to a product-local Markdown document.",
      };
    reference = explicit;
  } else {
    const candidates = product.assets.filter(
      (asset) =>
        !asset.missing &&
        asset.format === "md" &&
        /(?:^|\/)(?:brief|product-brief|design-brief)\.md$/i.test(asset.name),
    );
    if (candidates.length !== 1)
      return {
        finding: candidates.length
          ? "Ambiguous brief documents. Set an explicit brief reference in product.yaml."
          : "Canonical brief is missing. Add brief.md or set product.yaml brief.",
      };
    reference = candidates[0].name;
  }
  try {
    const productDir = await safePath(root, product.path);
    const location = await safePath(root, `${product.path}/${reference}`);
    if (!within(productDir, location))
      throw new Error("Brief must stay within this product.");
    const info = await stat(location);
    if (!info.isFile() || info.size > 256 * 1024)
      throw new Error("Brief must be a Markdown file no larger than 256 KB.");
    return { path: reference, content: await readFile(location, "utf8") };
  } catch (error) {
    return {
      finding: `Cannot read canonical brief: ${error instanceof Error ? error.message : String(error)} Set a valid product.yaml brief reference.`,
    };
  }
}

function validReference(value: string) {
  return (
    value.toLowerCase().endsWith(".md") &&
    !value.includes("\\") &&
    !value.startsWith("/") &&
    value.split("/").every((part) => !!part && !part.startsWith("."))
  );
}

export function latestProductImage(product: Product): {
  asset?: Asset;
  kind?: "authored-assembly" | "component-layout";
  finding?: string;
} {
  const latest = [...(product.versions ?? [])].sort(
    (a, b) => b.order - a.order,
  )[0];
  if (!latest)
    return {
      finding:
        "No explicit design version is available. Define versions.yaml to select a current product image.",
    };
  let primaryFinding: string | undefined;
  if (latest.primary_image) {
    const image = product.assets.find(
      (asset) => asset.name === latest.primary_image,
    );
    const olderOwns = product.versions?.some(
      (version) =>
        version.id !== latest.id &&
        (version.primary_image === latest.primary_image ||
          product.groupPreviews.some(
            (preview) =>
              version.groups.includes(preview.groupId) &&
              preview.image.name === latest.primary_image,
          )),
    );
    const associated = product.groupPreviews.find(
      (preview) => preview.image.name === latest.primary_image,
    );
    if (
      image &&
      imageAsset(image) &&
      image.inventoryValid &&
      !image.sizeMismatch &&
      !olderOwns &&
      (!associated || latest.groups.includes(associated.groupId))
    )
      return { asset: image, kind: associated?.kind ?? "authored-assembly" };
    primaryFinding = `${latest.name}: explicit primary_image ${latest.primary_image} is missing, invalid, uninventoried, or associated with an older version. Repair the reference in versions.yaml.`;
  }
  const preview = product.groupPreviews.find(
    (preview) =>
      preview.groupId === latest.primary_group &&
      preview.revision === latest.id &&
      imageAsset(preview.image) &&
      preview.image.inventoryValid &&
      !preview.image.sizeMismatch,
  );
  if (preview)
    return {
      asset: preview.image,
      kind: preview.kind ?? "authored-assembly",
      ...(primaryFinding ? { finding: primaryFinding } : {}),
    };
  return {
    finding: `${primaryFinding ? `${primaryFinding} ` : ""}${latest.name} has no valid current primary image. Generate its group preview with aps assets preview; older-version images are not substituted.`,
  };
}

export function workflowActionUrl(baseUrl: string, target: string) {
  if (
    target === "models" ||
    target === "assets" ||
    target === "workflow" ||
    target === "documents"
  )
    return `${baseUrl}?tab=${target}`;
  if (
    target === "approval" ||
    target.includes("print-result") ||
    target === "release"
  )
    return "#workflow-actions";
  if (
    /^[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)*$/i.test(target) &&
    !target.split("/").includes("..")
  )
    return `${baseUrl}?tab=documents&file=${encodeURIComponent(target)}`;
  return `${baseUrl}?tab=workflow`;
}
