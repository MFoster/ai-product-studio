import type { Finding, Product } from "./types";

export interface OverviewFinding {
  message: string;
  severity: Finding["severity"];
  href: string;
  action: string;
  path: string;
}

export function actionableOverviewFindings(
  product: Product,
  baseUrl: string,
  alreadyDisplayed: string[] = [],
  diagnostics: {
    reason: string;
    evidence?: string;
    actionTarget: string;
    severity: Finding["severity"];
  }[] = [],
): OverviewFinding[] {
  const normalized = (message: string) =>
    message
      .toLowerCase()
      .replace(
        /^(?:version metadata|group preview|cannot read manifest):\s*/g,
        "",
      )
      .replace(/\s+/g, " ")
      .trim();
  const displayed = alreadyDisplayed.map(normalized).filter(Boolean);
  const seen = new Set<string>();
  const priority = (finding: Finding) =>
    (finding.severity === "error" ? 0 : 2) +
    (/version|group|mesh|preview|checksum|physical|evidence/i.test(
      finding.message,
    )
      ? 0
      : 1);
  const diagnosticActions = new Map(
    diagnostics.map((diagnostic) => [
      normalized(diagnostic.reason),
      diagnostic.actionTarget,
    ]),
  );
  const all = [
    ...product.findings,
    ...diagnostics.map((diagnostic) => ({
      severity: diagnostic.severity,
      message: diagnostic.reason,
      path: `${product.path}/${diagnostic.evidence ?? "workflow.yaml"}`,
    })),
  ];
  return all
    .sort((a, b) => priority(a) - priority(b))
    .filter((finding) => {
      const message = normalized(finding.message);
      const relative = finding.path.startsWith(`${product.path}/`)
        ? finding.path.slice(product.path.length + 1).toLowerCase()
        : "";
      if (
        seen.has(message) ||
        displayed.some(
          (previous) =>
            (!!relative &&
              (relative.includes("/") || relative === product.manifest.brief) &&
              previous.includes(relative)) ||
            message === previous ||
            (Math.min(message.length, previous.length) > 20 &&
              (message.includes(previous) || previous.includes(message))),
        )
      )
        return false;
      seen.add(message);
      return true;
    })
    .map((finding) => {
      const relative = finding.path.startsWith(`${product.path}/`)
        ? finding.path.slice(product.path.length + 1)
        : undefined;
      let href = `${baseUrl}?tab=findings`;
      let action = "Review finding";
      if (
        /version|group|mesh|preview/i.test(finding.message) ||
        /\.(?:stl|3mf)$/.test(relative ?? "")
      ) {
        href = `${baseUrl}?tab=models`;
        action = "Inspect models";
      } else if (
        /inventory|inventoried|asset|size mismatch|checksum/i.test(
          finding.message,
        )
      ) {
        href = `${baseUrl}?tab=assets`;
        action = "Inspect inventory";
      } else if (relative === "workflow.yaml") {
        href = `${baseUrl}?tab=workflow`;
        action = "Inspect workflow";
      } else if (relative && /\.(?:yaml|yml|json|md)$/.test(relative)) {
        href = `${baseUrl}?tab=documents&file=${encodeURIComponent(relative)}`;
        action = "Open document";
      }
      const target = diagnosticActions.get(normalized(finding.message));
      if (
        target &&
        ["models", "assets", "workflow", "documents", "overview"].includes(
          target,
        )
      ) {
        href = `${baseUrl}?tab=${target}`;
        action =
          target === "models"
            ? "Inspect models"
            : target === "assets"
              ? "Inspect inventory"
              : "Inspect evidence";
      }
      return {
        message: finding.message,
        severity: finding.severity,
        href,
        action,
        path: finding.path,
      };
    });
}
