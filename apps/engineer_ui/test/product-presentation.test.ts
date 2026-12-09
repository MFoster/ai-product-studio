import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { mkdtemp, mkdir, writeFile, rm, symlink } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SafeMarkdown } from "../components/safe-markdown";
import { WorkflowProgress } from "../components/workflow-progress";
import { OverviewFindings } from "../components/overview-findings";
import { actionableOverviewFindings } from "../lib/overview-findings";
import {
  loadProductBrief,
  latestProductImage,
  workflowActionUrl,
} from "../lib/product-overview";
import {
  parseProductVersions,
  orderedVersionGroups,
  selectedModelVersion,
} from "../lib/product-versions";
import { modelEntries } from "../lib/model-browser";
import { parseModelGroups } from "../lib/model-groups";
import type {
  Asset,
  Json,
  ModelGroup,
  Product,
  ProductVersion,
} from "../lib/types";
import { modelGroup } from "./fixtures/model-group";

const asset = (name: string): Asset => ({
  name,
  path: `product/${name}`,
  format: name.split(".").pop()!,
  size: 12,
  modified: "",
  kind: "preview",
  tracked: true,
  inventoryValid: true,
  missing: false,
  sizeMismatch: false,
});
const version = (id: string, order: number): ProductVersion => ({
  id,
  order,
  name: `Design ${id}`,
  groups: [`product-${id}`, `coupon-${id}`],
  primary_group: `product-${id}`,
});
function group(id: string, kind: ModelGroup["kind"] = "product"): ModelGroup {
  const value = modelGroup();
  return {
    ...value,
    id: `${kind}-${id}`,
    revision: id,
    kind,
    package: `package/${id}/${kind}-${id}.3mf`,
    parts: value.parts.map((part) => ({
      ...part,
      meshes: part.meshes.map((mesh) => ({
        ...mesh,
        asset: `export/stl/${id}/${kind}-${id}-${mesh.material}.stl`,
      })),
    })),
  };
}
function product(): Product {
  return {
    id: "demo/default/widget",
    slug: "widget",
    line: "demo",
    variant: "default",
    name: "Widget",
    summary: "",
    path: "product-line/demo/variant/default/widget",
    stage: "design",
    physical: "pending",
    updated: "",
    manifest: {},
    workflow: {},
    assets: [],
    groups: [],
    versions: [],
    groupPreviews: [],
    findings: [],
    blockers: [],
  };
}
async function briefFixture(t: TestContext) {
  const root = await mkdtemp(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures/.brief-"),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const item = product();
  const directory = path.join(root, item.path);
  await mkdir(directory, { recursive: true });
  await writeFile(
    path.join(directory, "brief.md"),
    "# Canonical brief\n**Printable** product.",
  );
  item.assets = [asset("brief.md")];
  return { root, item, directory };
}

test("explicit version order and primary product control presentation; old file/group links remain selected", () => {
  const groups = [
    group("v010", "coupon"),
    group("v010"),
    group("v002"),
    group("v002", "coupon"),
  ];
  const data = {
    schema_version: "1.0",
    product: "widget",
    versions: [version("v002", 20), version("v010", 10)],
  };
  const parsed = parseProductVersions(
    data as unknown as Json,
    groups,
    "widget",
  );
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(
    parsed.versions.map((version) => version.id),
    ["v002", "v010"],
  );
  assert.deepEqual(
    orderedVersionGroups(parsed.versions[0], groups).map((group) => group.kind),
    ["product", "coupon"],
  );
  const assets = groups.flatMap((group) =>
    group.parts.flatMap((part) => part.meshes.map((mesh) => asset(mesh.asset))),
  );
  const entries = modelEntries(assets, groups, parsed.versions);
  assert.equal(selectedModelVersion(parsed.versions, entries, {}), "v002");
  assert.equal(
    selectedModelVersion(parsed.versions, entries, {
      file: groups[0].parts[0].meshes[0].asset,
    }),
    "v010",
  );
  assert.equal(
    selectedModelVersion(parsed.versions, entries, {
      overview: "product-v010",
    }),
    "v010",
  );
  assert.equal(
    selectedModelVersion(parsed.versions, entries, { version: "missing" }),
    "missing",
  );
  const archived = asset("export/widget-v001.stl");
  assert.ok(
    !modelEntries([...assets, archived], groups, parsed.versions, [
      archived.name,
    ]).some((entry) => entry.asset === archived),
  );
});

test("inconsistent ownership and coupon primary references remain actionable metadata findings", () => {
  const groups = [group("v001"), group("v001", "coupon")];
  const first = version("v001", 1);
  const parsed = parseProductVersions(
    {
      schema_version: "1.0",
      product: "widget",
      versions: [
        { ...first, primary_group: "coupon-v001" },
        { ...first, id: "v002", order: 2 },
      ],
    } as unknown as Json,
    groups,
    "widget",
  );
  assert.match(parsed.errors[0], /more than one version/);
  const invalidPrimary = parseProductVersions(
    {
      schema_version: "1.0",
      product: "widget",
      versions: [{ ...first, primary_group: "coupon-v001" }],
    } as unknown as Json,
    groups,
    "widget",
  );
  assert.match(invalidPrimary.errors[0], /cannot be a coupon/);
  const invalidOwnership = parseProductVersions(
    {
      schema_version: "1.0",
      product: "widget",
      versions: [first],
    } as unknown as Json,
    [{ ...groups[0], package: "package/shared.3mf" }, groups[1]],
    "widget",
  );
  assert.match(invalidOwnership.errors[0], /owned and named/);
});

test("group parsing preserves coupon kind and checksummed original-mesh provenance", () => {
  const value = group("v001", "coupon");
  const mesh = value.parts[0].meshes[0];
  mesh.source = { asset: "export/legacy.stl", sha256: mesh.sha256 };
  const parsed = parseModelGroups([value as unknown as Json]);
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.groups[0], value);
});

test("brief selection is explicit or unambiguous, refuses traversal, symlinks and oversized documents", async (t) => {
  const { root, item, directory } = await briefFixture(t);
  assert.equal((await loadProductBrief(root, item)).path, "brief.md");
  item.assets.push(asset("doc/brief.md"));
  assert.match((await loadProductBrief(root, item)).finding!, /Ambiguous/);
  item.manifest.brief = "brief.md";
  assert.match((await loadProductBrief(root, item)).content!, /Canonical/);
  item.manifest.brief = "../brief.md";
  assert.match((await loadProductBrief(root, item)).finding!, /Invalid/);
  await writeFile(path.join(root, "outside.md"), "outside product");
  await symlink(
    path.join(root, "outside.md"),
    path.join(directory, "outside.md"),
  );
  item.manifest.brief = "outside.md";
  assert.match(
    (await loadProductBrief(root, item)).finding!,
    /within this product/,
  );
  await writeFile(path.join(directory, "large.md"), "x".repeat(256 * 1024 + 1));
  item.manifest.brief = "large.md";
  assert.match((await loadProductBrief(root, item)).finding!, /256 KB/);
  item.manifest.brief = "missing.md";
  assert.match((await loadProductBrief(root, item)).finding!, /Cannot read/);
});

test("safe Markdown renders headings, lists and inline structure without executing HTML or unsafe links", () => {
  const rendered = renderToStaticMarkup(
    createElement(SafeMarkdown, {
      baseUrl: "/product",
      content:
        "# Brief\n\n**Strong** and `code`\n\n- Print safely\n- [Document](brief.md)\n\n<script>window.injected=true</script>\n[Unsafe](javascript:alert)\n[External](https://example.org)",
    }),
  );
  assert.match(rendered, /<h2>Brief/);
  assert.match(rendered, /<strong>Strong/);
  assert.match(rendered, /<li>Print safely/);
  assert.match(rendered, /&lt;script&gt;/);
  assert.ok(!rendered.includes('href="javascript:'));
  assert.match(rendered, /tab=documents&amp;file=brief.md/);
});

test("workflow progress bar records stage position, never inferred asset/physical success or unknown position", () => {
  const known = renderToStaticMarkup(
    createElement(WorkflowProgress, {
      stage: "design",
      completedStages: ["brief"],
    }),
  );
  assert.match(known, /<progress[^>]*value="1"/);
  assert.match(known, /aria-valuetext="design, stage 2 of 5"/);
  assert.match(known, /aria-current="step"/);
  const unknown = renderToStaticMarkup(
    createElement(WorkflowProgress, { stage: "unknown" }),
  );
  assert.ok(!unknown.includes("<progress"));
  assert.match(unknown, /no stage progress is claimed/);
  assert.ok(!unknown.includes('data-status="recorded"'));
});

test("Overview findings prioritize version/evidence errors, provide targeted actions, and deduplicate displayed gates", () => {
  const item = product();
  item.findings = [
    {
      severity: "warning",
      path: `${item.path}/assets.yaml`,
      message: "Not inventoried: loose document",
    },
    {
      severity: "error",
      path: `${item.path}/versions.yaml`,
      message: "Version metadata: unknown group",
    },
    {
      severity: "error",
      path: `${item.path}/product.yaml`,
      message: "Invalid product metadata",
    },
    {
      severity: "warning",
      path: `${item.path}/versions.yaml`,
      message: "Unresolved STL is not owned by a named version group",
    },
    {
      severity: "error",
      path: `${item.path}/workflow.yaml`,
      message: "Physical print status must be passed before release",
    },
    {
      severity: "warning",
      path: `${item.path}/assets.yaml`,
      message: "Not inventoried: loose document",
    },
    {
      severity: "warning",
      path: `${item.path}/brief.md`,
      message: "Canonical brief is missing.",
    },
    {
      severity: "warning",
      path: `${item.path}/assets.yaml`,
      message: "Additional inventory warning",
    },
    {
      severity: "error",
      path: `${item.path}/preview/missing-v002.png`,
      message: "Missing or inaccessible asset: preview/missing-v002.png",
    },
  ];
  const items = actionableOverviewFindings(item, "/product", [
    "Physical print status must be passed before release",
    "Canonical brief is missing.",
    "Explicit primary_image preview/missing-v002.png is missing; repair versions.yaml.",
  ]);
  assert.equal(items.length, 5);
  assert.match(items[0].message, /unknown group/);
  assert.equal(items[0].href, "/product?tab=models");
  assert.equal(items[1].href, "/product?tab=documents&file=product.yaml");
  assert.equal(
    items.find((finding) => finding.message.includes("Not inventoried"))?.href,
    "/product?tab=assets",
  );
  const rendered = renderToStaticMarkup(
    createElement(OverviewFindings, { items }),
  );
  assert.ok(
    rendered.indexOf("unknown group") < rendered.indexOf("Not inventoried"),
  );
  assert.match(rendered, /Additional findings \(1\)/);
  assert.ok(!rendered.includes("Physical print status must be passed"));
  assert.ok(!rendered.includes("Canonical brief is missing"));
});

test("latest image never borrows an older hero, and current component imagery is honestly labeled", () => {
  const item = product();
  item.versions = [version("v001", 1), version("v002", 2)];
  const older = asset("preview/old-hero.png");
  item.assets = [older];
  item.versions[0].primary_image = older.name;
  item.groupPreviews = [
    {
      groupId: "product-v001",
      revision: "v001",
      image: older,
      width: 10,
      height: 10,
    },
  ];
  assert.equal(latestProductImage(item).asset, undefined);
  item.versions[1].primary_image = older.name;
  assert.equal(latestProductImage(item).asset, undefined);
  const current = asset("preview/v002-layout.png");
  item.assets.push(current);
  item.groupPreviews.push({
    groupId: "product-v002",
    revision: "v002",
    image: current,
    kind: "component-layout",
    width: 10,
    height: 10,
  });
  assert.equal(latestProductImage(item).asset, current);
  assert.equal(latestProductImage(item).kind, "component-layout");
  assert.match(
    latestProductImage(item).finding!,
    /explicit primary_image.*older version/,
  );
  item.versions[1].primary_image = "preview/missing-primary-v002.png";
  assert.equal(latestProductImage(item).asset, current);
  assert.match(
    latestProductImage(item).finding!,
    /explicit primary_image preview\/missing-primary-v002.png/,
  );
  item.versions[1].primary_image = current.name;
  current.sizeMismatch = true;
  assert.match(latestProductImage(item).finding!, /explicit primary_image/);
  assert.equal(
    workflowActionUrl("/product", "print-result"),
    "#workflow-actions",
  );
  assert.equal(
    workflowActionUrl("/product", "review/report.json"),
    "/product?tab=documents&file=review%2Freport.json",
  );
});

test("non-blocking readiness diagnostics become deduplicated actionable Overview warnings", () => {
  const item = product();
  item.findings = [
    {
      severity: "warning",
      path: `${item.path}/review/export-v002.json`,
      message: "Selected source report is stale; regenerate it",
    },
  ];
  const result = actionableOverviewFindings(
    item,
    "/product",
    [],
    [
      {
        reason: "Selected source report is stale; regenerate it",
        evidence: "review/export-v002.json",
        actionTarget: "assets",
        severity: "warning",
      },
    ],
  );
  assert.equal(result[0].severity, "warning");
  assert.equal(result.length, 1);
  assert.equal(result[0].href, "/product?tab=assets");
  assert.match(
    renderToStaticMarkup(createElement(OverviewFindings, { items: result })),
    /Selected source report is stale/,
  );
});
