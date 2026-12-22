import Link from "next/link";
import { assetUrl, type Product } from "@/lib/types";
import {
  latestProductImage,
  workflowActionUrl,
  type ProductBrief,
} from "@/lib/product-overview";
import type { WorkflowReadiness } from "@/lib/workflow-server";
import { SafeMarkdown } from "./safe-markdown";
import { DataView } from "./data-view";
import { Badge } from "./ui";
import { WorkflowActions } from "./workflow-actions";
import { WorkflowProgress } from "./workflow-progress";
import { actionableOverviewFindings } from "@/lib/overview-findings";
import { OverviewFindings } from "./overview-findings";

export function ProductOverview({
  product,
  baseUrl,
  brief,
  readiness,
  workflowError,
}: {
  product: Product;
  baseUrl: string;
  brief: ProductBrief;
  readiness?: WorkflowReadiness;
  workflowError?: string;
}) {
  const latest = [...(product.versions ?? [])].sort(
    (a, b) => b.order - a.order,
  )[0];
  const hero = latestProductImage(product);
  const heroGroup = product.groups.find((group) =>
    product.groupPreviews.some(
      (preview) =>
        preview.image.path === hero.asset?.path && preview.groupId === group.id,
    ),
  );
  const state = readiness?.state;
  const stage = state?.current_stage ?? product.stage;
  const requirements =
    readiness?.requirements.filter(
      (requirement) => requirement.status === "unmet",
    ) ?? [];
  const actions = [
    ...new Map(
      requirements.map((requirement) => [
        `${requirement.reason}:${requirement.actionTarget}`,
        requirement,
      ]),
    ).values(),
  ];
  const findings = actionableOverviewFindings(
    product,
    baseUrl,
    [
      ...requirements.map((requirement) => requirement.reason),
      brief.finding ?? "",
      hero.finding ?? "",
      workflowError ?? "",
    ],
    readiness?.diagnostics,
  );
  return (
    <div className="product-overview">
      <div className="evidence-note">
        A render or geometry report does not prove package, slicer, or
        physical-print success.
      </div>
      <section
        className="panel workflow-progress"
        aria-label="Workflow progress"
      >
        <div className="section-heading">
          <h2>Workflow progress</h2>
          <Link href={`${baseUrl}?tab=workflow`} className="text-link">
            History and evidence
          </Link>
        </div>
        <WorkflowProgress
          stage={stage}
          completedStages={readiness?.completedStages}
        />
        <p>
          {readiness?.binding === "unbound"
            ? "Legacy version-unbound history; it does not qualify a new design."
            : `Active workflow version: ${readiness?.version ?? "Unavailable"}`}
        </p>
        <p>
          Next stage:{" "}
          {readiness?.nextStage ??
            (stage === "release"
              ? "None — release stage"
              : "Readiness unavailable")}
          . Physical print:{" "}
          <Badge
            tone={
              state?.physical_print_status === "passed"
                ? "green"
                : state?.physical_print_status === "failed"
                  ? "red"
                  : "amber"
            }
          >
            {state?.physical_print_status ?? product.physical}
          </Badge>
        </p>
        {workflowError && (
          <p role="alert">
            {workflowError}{" "}
            <Link href={`${baseUrl}?tab=workflow`}>
              Repair workflow metadata
            </Link>
          </p>
        )}
        {actions.length > 0 && (
          <div className="workflow-requirements">
            <h3>Before this product advances</h3>
            <ul>
              {actions.map((requirement) => (
                <li key={requirement.id}>
                  <span>{requirement.reason}</span>{" "}
                  <a
                    href={workflowActionUrl(baseUrl, requirement.actionTarget)}
                  >
                    Resolve {requirement.id}
                  </a>
                  {requirement.evidence && (
                    <small>Evidence: {requirement.evidence}</small>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
        {!!product.blockers.length && !readiness && (
          <ul>
            {product.blockers.map((blocker) => (
              <li key={blocker}>
                {blocker}{" "}
                <Link href={`${baseUrl}?tab=workflow`}>Review blocker</Link>
              </li>
            ))}
          </ul>
        )}
      </section>
      <OverviewFindings items={findings} />
      <div className="overview-design-grid">
        <section
          className="panel overview-brief"
          aria-label="Canonical product brief"
        >
          <div className="section-heading">
            <h2>Product brief</h2>
            {brief.path && (
              <Link
                href={`${baseUrl}?tab=documents&file=${encodeURIComponent(brief.path)}`}
                className="text-link"
              >
                Open full brief
              </Link>
            )}
          </div>
          {brief.content !== undefined ? (
            <SafeMarkdown content={brief.content} baseUrl={baseUrl} />
          ) : (
            <p role="status">
              {brief.finding}{" "}
              <Link href={`${baseUrl}?tab=documents&file=product.yaml`}>
                Edit canonical reference
              </Link>
            </p>
          )}
        </section>
        <section
          className="panel overview-design"
          aria-label="Latest product design"
        >
          <div className="section-heading">
            <h2>{latest?.name ?? "Latest design"}</h2>
            {latest && <Badge>{latest.id} · Latest design</Badge>}
          </div>
          {hero.asset ? (
            <Link
              href={`${baseUrl}?tab=models&version=${encodeURIComponent(latest!.id)}${heroGroup ? `&overview=${encodeURIComponent(heroGroup.id)}` : ""}`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={assetUrl(hero.asset.path)}
                alt={
                  heroGroup
                    ? `${heroGroup.name} ${hero.kind === "component-layout" ? "component layout — not assembled" : "group preview"}`
                    : `${latest?.name} current design`
                }
              />
            </Link>
          ) : (
            <p role="status">
              {hero.finding}{" "}
              <Link href={`${baseUrl}?tab=models`}>
                Inspect current components
              </Link>
            </p>
          )}
          {hero.asset && heroGroup && (
            <p>
              Preview of {heroGroup.name} only; other design groups are not
              shown.
            </p>
          )}
          {hero.kind === "component-layout" && (
            <p className="stl-evidence-note">
              Component layout — assembly placement unavailable. Not an
              assembled product.
            </p>
          )}
          {hero.asset && hero.finding && (
            <p role="status">
              {hero.finding}{" "}
              <Link
                className="text-link"
                href={`${baseUrl}?tab=documents&file=versions.yaml`}
              >
                Repair primary image reference
              </Link>
            </p>
          )}
          <p>
            Design status:{" "}
            {latest && readiness?.version !== latest.id
              ? "Not the active workflow version"
              : stage}
            . Release stage and physical qualification remain distinct.
          </p>
        </section>
      </div>
      {readiness && (
        <WorkflowActions
          productId={product.id}
          version={latest?.id}
          readiness={readiness}
        />
      )}
      <details className="panel overview-specifications">
        <summary>Product specifications (secondary metadata)</summary>
        <DataView data={product.manifest} />
      </details>
    </div>
  );
}
