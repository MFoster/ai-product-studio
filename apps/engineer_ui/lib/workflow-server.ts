import path from "node:path";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import type { WorkflowReadiness } from "../../aps_cli/src/workflow";
import { safePath, studioRoot } from "./files";

export type { WorkflowReadiness };
type WorkflowService = typeof import("../../aps_cli/src/workflow");
let service: Promise<WorkflowService> | undefined;
export function workflowService(): Promise<WorkflowService> {
  service ??= (async () => {
    const candidates = [
      path.resolve(process.cwd(), "../../aps_cli/src/workflow.ts"),
      path.resolve(process.cwd(), "../../src/workflow.ts"),
      path.resolve(process.cwd(), "apps/aps_cli/src/workflow.ts"),
      path.resolve(process.cwd(), "../aps_cli/src/workflow.ts"),
    ];
    const entry = candidates.find((file) =>
      existsSync(/*turbopackIgnore: true*/ file),
    );
    if (!entry)
      throw new WorkflowRequestError(
        "APS workflow service is not installed",
        422,
      );
    const require = createRequire(path.join(process.cwd(), "package.json"));
    const loaderUrl = pathToFileURL(
      require.resolve("tsx/esm/api").replace(/\.cjs$/, ".mjs"),
    ).href;
    const { tsImport } = await import(
      /* webpackIgnore: true */ /*turbopackIgnore: true*/ loaderUrl
    );
    return tsImport(
      pathToFileURL(entry).href,
      pathToFileURL(path.join(process.cwd(), "package.json")).href,
    ) as Promise<WorkflowService>;
  })();
  return service;
}
export interface WorkflowRequest {
  productId: string;
  version: string;
  expectedState: string;
  action: "advance" | "print-result" | "release";
  note?: string;
  approval?: string;
  evidence?: string;
  status?: "passed" | "failed";
  releaseVersion?: string;
  confirm?: boolean;
}
export class WorkflowRequestError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}
export function workflowWritable(): boolean {
  return process.env.APS_UI_READ_ONLY !== "1";
}

async function productDirectory(
  productId: string,
  root = studioRoot(),
): Promise<string> {
  if (
    !/^[a-z0-9]+(?:-[a-z0-9]+)*\/[a-z0-9]+(?:-[a-z0-9]+)*\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(
      productId,
    )
  )
    throw new WorkflowRequestError(
      "Invalid product identity; expected line/variant/product",
      400,
    );
  const [line, variant, product] = productId.split("/");
  const relative = `product-line/${line}/variant/${variant}/${product}`;
  const directory = await safePath(root, relative);
  await safePath(root, `${relative}/product.yaml`);
  await safePath(root, `${relative}/workflow.yaml`);
  if ((await workflowService()).loadWorkflowProduct(directory).slug !== product)
    throw new WorkflowRequestError(
      "Product identity does not match its manifest",
      409,
    );
  return directory;
}
export async function getWorkflowReadiness(
  productId: string,
  root = studioRoot(),
): Promise<WorkflowReadiness> {
  const directory = await productDirectory(productId, root);
  const { evaluateWorkflowReadiness } = await workflowService();
  return {
    ...evaluateWorkflowReadiness(directory),
    writable: workflowWritable(),
  };
}
export function validateWorkflowOrigin(request: Request): void {
  if (!workflowWritable())
    throw new WorkflowRequestError(
      "Workflow mutations are disabled by APS_UI_READ_ONLY=1",
      403,
    );
  const url = new URL(request.url);
  const local = (hostname: string) =>
    ["localhost", "127.0.0.1", "[::1]", "::1"].includes(hostname.toLowerCase());
  const host = request.headers.get("host")?.toLowerCase() ?? "";
  let authority: URL;
  try {
    authority = new URL(`${url.protocol}//${host}`);
  } catch {
    throw new WorkflowRequestError(
      "Workflow writes require a localhost host",
      403,
    );
  }
  if (
    !local(url.hostname) ||
    !local(authority.hostname) ||
    authority.host !== host ||
    authority.username ||
    authority.password
  )
    throw new WorkflowRequestError(
      "Workflow writes require a localhost host",
      403,
    );
  if (request.headers.get("origin") !== authority.origin)
    throw new WorkflowRequestError(
      "Workflow writes require a matching Origin",
      403,
    );
  // Next normalizes Request.url and adds forwarding headers even on direct local requests.
  if (
    request.headers.has("forwarded") ||
    (request.headers.has("x-forwarded-host") &&
      request.headers.get("x-forwarded-host")?.toLowerCase() !== host)
  )
    throw new WorkflowRequestError(
      "Forwarded workflow writes are not permitted",
      403,
    );
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none")
    throw new WorkflowRequestError(
      "Cross-site workflow writes are not permitted",
      403,
    );
}
function parseRequest(value: unknown): WorkflowRequest {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new WorkflowRequestError("Expected a JSON object", 400);
  const data = value as Record<string, unknown>;
  const keys = [
    "productId",
    "version",
    "expectedState",
    "action",
    "note",
    "approval",
    "evidence",
    "status",
    "releaseVersion",
    "confirm",
  ];
  if (Object.keys(data).some((key) => !keys.includes(key)))
    throw new WorkflowRequestError("Unknown workflow request field", 400);
  for (const key of keys.filter((key) => key !== "confirm")) {
    const required = [
      "productId",
      "version",
      "expectedState",
      "action",
    ].includes(key);
    if (
      (required || data[key] !== undefined) &&
      (typeof data[key] !== "string" || (data[key] as string).length > 4000)
    )
      throw new WorkflowRequestError(`Invalid ${key}`, 400);
  }
  if (
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(String(data.version)) ||
    !/^[a-f0-9]{64}$/.test(String(data.expectedState))
  )
    throw new WorkflowRequestError(
      "A selected version and expected state token are required",
      400,
    );
  if (!["advance", "print-result", "release"].includes(String(data.action)))
    throw new WorkflowRequestError("Unknown workflow action", 400);
  if (data.confirm !== undefined && typeof data.confirm !== "boolean")
    throw new WorkflowRequestError("Invalid confirmation", 400);
  return data as unknown as WorkflowRequest;
}
export async function mutateWorkflow(value: unknown) {
  if (!workflowWritable())
    throw new WorkflowRequestError("Workflow mutations are read-only", 403);
  const input = parseRequest(value);
  const directory = await productDirectory(input.productId);
  const {
    advance,
    createRelease,
    evaluateWorkflowReadiness,
    printResult,
    WorkflowError,
  } = await workflowService();
  const before = evaluateWorkflowReadiness(directory);
  if (!before.version)
    throw new WorkflowRequestError(
      "Legacy workflow is version-unbound; select a version through APS first",
      403,
    );
  const options = {
    version: input.version,
    expectedState: input.expectedState,
  };
  let release: string | undefined;
  let workflow;
  if (input.action === "advance") {
    if (!before.nextStage)
      throw new WorkflowError("Workflow is already at release", 409);
    if (before.nextStage === "release")
      throw new WorkflowRequestError(
        "Use release creation to enter release from the UI",
        422,
      );
    workflow = advance(
      directory,
      before.nextStage,
      input.note ?? "",
      input.approval,
      options,
    );
  } else if (input.action === "print-result") {
    workflow = printResult(
      directory,
      input.status ?? "",
      input.evidence ?? "",
      options,
    );
  } else {
    if (input.confirm !== true)
      throw new WorkflowRequestError(
        "Explicit release confirmation is required",
        400,
      );
    release = createRelease(
      directory,
      input.releaseVersion ?? "",
      input.approval ?? "",
      input.note ?? "",
      options,
    );
    // The evaluator reloads the committed state, including its immutable release transition.
    workflow = undefined;
  }
  const readiness = {
    ...evaluateWorkflowReadiness(directory),
    writable: workflowWritable(),
  };
  return {
    workflow: workflow ?? readiness.state,
    readiness,
    ...(release
      ? { release: path.relative(directory, release).split(path.sep).join("/") }
      : {}),
  };
}
export async function workflowPost(request: Request): Promise<Response> {
  try {
    validateWorkflowOrigin(request);
    if (
      !/^application\/json(?:;|$)/i.test(
        request.headers.get("content-type") ?? "",
      )
    )
      throw new WorkflowRequestError(
        "Content-Type must be application/json",
        400,
      );
    const text = await request.text();
    if (Buffer.byteLength(text) > 16384)
      throw new WorkflowRequestError("Workflow request is too large", 400);
    let input: unknown;
    try {
      input = JSON.parse(text);
    } catch {
      throw new WorkflowRequestError("Invalid JSON", 400);
    }
    return Response.json(await mutateWorkflow(input), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    const status =
      error instanceof WorkflowRequestError
        ? error.status
        : error instanceof Error && "status" in error
          ? Number(error.status)
          : 422;
    return Response.json(
      {
        error:
          error instanceof Error ? error.message : "Workflow operation failed",
      },
      { status, headers: { "Cache-Control": "no-store" } },
    );
  }
}
