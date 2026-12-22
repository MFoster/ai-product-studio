import { expect, test } from "@playwright/test";
import { widgetUrl, releaseUrl, advanceUrl } from "./studio-fixture";

test("Overview safely renders the canonical brief, current design, recorded progress and actionable gates", async ({
  page,
}) => {
  await page.goto(widgetUrl);
  const brief = page.getByRole("region", { name: "Canonical product brief" });
  await expect(
    brief.getByRole("heading", { name: "Printable widget brief" }),
  ).toBeVisible();
  await expect(
    brief.getByRole("link", { name: "Open full brief" }),
  ).toBeVisible();
  await expect(brief.locator("script")).toHaveCount(0);
  expect(await page.evaluate(() => "unsafeBrief" in window)).toBe(false);
  await expect(brief.locator('a[href^="javascript:"]')).toHaveCount(0);
  const progress = page.getByRole("region", { name: "Workflow progress" });
  await expect(
    progress.getByRole("progressbar", {
      name: "Recorded workflow stage position",
    }),
  ).toHaveAttribute("value", "1");
  await expect(progress.getByRole("progressbar")).toHaveAttribute(
    "aria-valuetext",
    "design, stage 2 of 5",
  );
  await expect(progress.locator('li[aria-current="step"]')).toContainText(
    "design",
  );
  await expect(progress.locator('li[data-status="recorded"]')).toContainText([
    "brief",
  ]);
  await expect(
    progress.getByRole("link", { name: "Resolve approval" }),
  ).toHaveAttribute("href", "#workflow-actions");
  await expect(progress).toContainText("Physical print: pending");
  const findings = page.getByRole("region", {
    name: "Prioritized product findings",
  });
  await expect(findings).toContainText(
    "Unresolved STL is not owned by a named version group",
  );
  await expect(
    findings.getByRole("link", { name: "Inspect models" }).first(),
  ).toHaveAttribute("href", `${widgetUrl}?tab=models`);
  await expect(
    page
      .getByRole("region", { name: "Latest product design" })
      .getByRole("img"),
  ).toHaveAttribute("src", /product-v003/);
  await expect(
    page.getByRole("region", { name: "Latest product design" }),
  ).toContainText("explicit primary_image preview/missing-primary-v003.png");
  await expect(
    page.getByRole("region", { name: "Latest product design" }),
  ).toContainText("Preview of Foundry assembly v003 only");
  await expect(
    page.getByRole("link", { name: "Repair primary image reference" }),
  ).toHaveAttribute("href", `${widgetUrl}?tab=documents&file=versions.yaml`);
  await page
    .getByText("Product specifications (secondary metadata)", { exact: true })
    .click();
  await expect(
    page.getByText("dimensions mm", { exact: false }).first(),
  ).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(progress).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await page.goto(`${widgetUrl}?tab=documents&file=versions.yaml`);
  await expect(
    page.getByRole("heading", { name: "versions.yaml" }),
  ).toBeVisible();
  await expect(page.locator(".document-panel")).toContainText(
    "Latest Foundry design",
  );
});

test("latest without imagery never substitutes the photographed older design and exposes a meaningful inspection fallback", async ({
  page,
}) => {
  await page.goto("/lines/demo/default/no-image");
  const design = page.getByRole("region", { name: "Latest product design" });
  await expect(design.getByRole("img")).toHaveCount(0);
  await expect(design).toContainText(
    "older-version images are not substituted",
  );
  await expect(
    page.getByRole("region", { name: "Canonical product brief" }),
  ).toContainText("Cannot read canonical brief");
  await design
    .getByRole("link", { name: "Inspect current components" })
    .click();
  await expect(page.getByLabel("Filter model version")).toHaveValue("v003");
  await expect(page.locator(".results-caption")).toContainText("3 mesh files");
  await expect(page.locator(".group-overview")).toContainText(
    "not an assembled product",
  );
  await expect(page.locator(".group-overview")).toContainText(
    "aps assets preview product-line/demo/variant/default/no-image --group product-v003",
  );
  await expect(page.locator(".stl-viewport canvas")).toBeVisible();
});

test("version-first cards preserve old file deep links, coupon labels, URL navigation and per-version filters", async ({
  page,
}) => {
  await page.goto(`${widgetUrl}?tab=models`);
  await expect(page.getByLabel("Filter model version")).toHaveValue("v003");
  await expect(page.locator(".assembly-card").first()).toContainText(
    "Primary inspection group",
  );
  await expect(page.locator(".model-list")).not.toContainText(
    "widget-v000.stl",
  );
  await page
    .getByText("Calibration coupons and test groups", { exact: true })
    .click();
  await page
    .getByRole("link", { name: /Hinge clearance coupon v003 · Coupon/ })
    .click();
  await expect(page.locator(".group-overview img")).toHaveAttribute(
    "alt",
    /Component layout.*assembly placement unavailable/,
  );
  await expect(page.locator(".group-overview")).toContainText(
    "Not an assembled product",
  );
  await page.getByLabel("Filter model version").selectOption("v001");
  await expect(page.getByLabel("Filter model group")).toHaveValue("");
  await expect(page.locator(".assembly-cards")).not.toContainText("v003");
  await page.goBack();
  await expect(page.locator(".group-overview img")).toHaveAttribute(
    "alt",
    /Component layout/,
  );
  const oldFile = "export/stl/v001/widget-product-v001-stone.stl";
  await page.goto(
    `${widgetUrl}?tab=models&file=${encodeURIComponent(oldFile)}`,
  );
  await expect(page.getByLabel("Filter model version")).toHaveValue("v001");
  await expect(
    page.getByRole("heading", { name: oldFile, exact: true }),
  ).toBeVisible();
  await expect(page.locator(".stl-viewport canvas")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Filter model version")).toHaveValue("v001");
});

test("review meshes remain inspectable evidence without inflating offered models or unresolved warnings", async ({
  page,
}) => {
  const file = "review/v003-attempt/diagnostic.stl";
  await page.goto(`${widgetUrl}?tab=models`);
  await expect(page.locator(".results-caption")).toContainText("9 mesh files");
  await expect(
    page.locator(".model-issues").filter({ hasText: file }),
  ).toHaveCount(0);
  await page.goto(`${widgetUrl}?tab=assets`);
  await page.getByRole("link", { name: "diagnostic.stl", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: file, exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Historical or diagnostic evidence; not an offered model."),
  ).toBeVisible();
  await expect(page.locator(".results-caption")).toContainText("9 mesh files");
});

test("advancement errors retain user input; confirmed success refreshes version-bound progress", async ({
  page,
}) => {
  await page.goto(advanceUrl);
  const form = page.getByRole("form", {
    name: "Advance workflow",
    exact: true,
  });
  await form.getByLabel("Advancement note").fill("Synthetic review note");
  await form
    .getByLabel("Advancement approval reference")
    .fill("review/test-approval.md");
  await page.route(
    "**/api/workflow",
    (route) =>
      route.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify({ error: "State changed. Refresh and retry." }),
      }),
    { times: 1 },
  );
  await form
    .getByRole("button", { name: "Advance to review", exact: true })
    .click();
  await expect(
    page.getByRole("region", { name: "Workflow actions" }).getByRole("alert"),
  ).toContainText("State changed");
  await expect(form.getByLabel("Advancement note")).toHaveValue(
    "Synthetic review note",
  );
  await expect(form.getByLabel("Advancement approval reference")).toHaveValue(
    "review/test-approval.md",
  );
  await form
    .getByRole("button", { name: "Advance to review", exact: true })
    .click();
  await expect(
    page.getByRole("region", { name: "Workflow actions" }),
  ).toContainText("Advanced to review");
  await expect(
    page.locator('.workflow-progress li[aria-current="step"]'),
  ).toContainText("review");
});

test("failed and passed physical evidence remain explicit and immutable release requires confirmation", async ({
  page,
}) => {
  await page.goto(releaseUrl);
  const print = page.getByRole("form", {
    name: "Record physical print",
    exact: true,
  });
  const release = page.getByRole("form", {
    name: "Create immutable release",
    exact: true,
  });
  await expect(
    release.getByRole("button", { name: "Create immutable release" }),
  ).toBeDisabled();
  await expect(print.getByLabel("Print result")).toHaveValue("");
  await print
    .getByLabel("Physical evidence reference")
    .fill("Evidence without an explicit result");
  expect(
    await print
      .getByLabel("Print result")
      .evaluate((select: HTMLSelectElement) => select.validity.valueMissing),
  ).toBe(true);
  await print.getByRole("button", { name: "Record print result" }).click();
  await expect(page.locator(".workflow-progress")).toContainText(
    "Physical print: pending",
  );
  await print.getByLabel("Print result").selectOption("failed");
  await print
    .getByLabel("Physical evidence reference")
    .fill("Synthetic full-assembly failure record");
  await print.getByRole("button", { name: "Record print result" }).click();
  await expect(page.locator(".workflow-progress")).toContainText(
    "Physical print: failed",
  );
  await expect(print.getByLabel("Print result")).toHaveValue("");
  await print.getByLabel("Print result").selectOption("passed");
  expect(
    await print
      .getByLabel("Physical evidence reference")
      .evaluate((input: HTMLInputElement) => input.validity.valueMissing),
  ).toBe(true);
  await print
    .getByLabel("Physical evidence reference")
    .fill("Synthetic full-assembly passing record");
  await print.getByRole("button", { name: "Record print result" }).click();
  await expect(page.locator(".workflow-progress")).toContainText(
    "Physical print: passed",
  );
  await expect(
    release.getByRole("button", { name: "Create immutable release" }),
  ).toBeEnabled();
  await release.getByLabel("Release identifier").fill("invalid/release");
  expect(
    await release
      .getByLabel("Release identifier")
      .evaluate((input: HTMLInputElement) => input.validity.patternMismatch),
  ).toBe(true);
  await release.getByLabel("Release identifier").fill("1.0.0");
  await release
    .getByLabel("Release approval reference")
    .fill("Synthetic release approval");
  await release
    .getByLabel("Release notes")
    .fill("Synthetic release only, no real physical claim.");
  await release
    .getByRole("button", { name: "Create immutable release" })
    .click();
  await expect(
    page.locator('.workflow-progress li[aria-current="step"]'),
  ).toContainText("print-validation");
  await release.getByRole("checkbox").check();
  await release
    .getByRole("button", { name: "Create immutable release" })
    .click();
  await expect(
    page.getByRole("region", { name: "Workflow actions" }),
  ).toContainText("Immutable release created");
  await expect(
    page.getByRole("region", { name: "Workflow actions" }),
  ).toContainText("release/1.0.0/release.yaml");
  await expect(
    page.locator('.workflow-progress li[aria-current="step"]'),
  ).toContainText("release");
  await expect(
    release.getByRole("button", { name: "Create immutable release" }),
  ).toBeDisabled();
});

test("legacy unbound evidence and ambiguous briefs are visible and cannot mutate a design", async ({
  page,
}) => {
  await page.goto("/lines/demo/default/legacy");
  await expect(
    page.getByRole("region", { name: "Canonical product brief" }),
  ).toContainText("Ambiguous brief");
  await expect(page.locator(".workflow-progress")).toContainText(
    "version-unbound",
  );
  await expect(
    page.getByRole("region", { name: "Workflow actions" }),
  ).toContainText("version-unbound");
  await expect(
    page.getByRole("region", { name: "Workflow actions" }),
  ).toContainText(
    "aps workflow select-version product-line/demo/variant/default/legacy VERSION",
  );
  await expect(
    page.getByRole("button", { name: "Record print result" }),
  ).toBeDisabled();
});
