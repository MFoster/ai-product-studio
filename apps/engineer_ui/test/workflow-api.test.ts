import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  workflowPost,
  getWorkflowReadiness,
  validateWorkflowOrigin,
} from "../lib/workflow-server";

test("workflow API rejects cross-origin, remote, forwarded, malformed and read-only writes", async (t) => {
  const previous = process.env.APS_UI_READ_ONLY;
  t.after(() => {
    if (previous === undefined) delete process.env.APS_UI_READ_ONLY;
    else process.env.APS_UI_READ_ONLY = previous;
  });
  delete process.env.APS_UI_READ_ONLY;
  assert.doesNotThrow(() =>
    validateWorkflowOrigin(
      new Request("http://localhost:3000/api/workflow", {
        headers: {
          host: "127.0.0.1:3000",
          origin: "http://127.0.0.1:3000",
          "x-forwarded-host": "127.0.0.1:3000",
          "sec-fetch-site": "same-origin",
        },
      }),
    ),
  );
  const send = (url: string, headers: Record<string, string>, body = "{}") =>
    workflowPost(
      new Request(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body,
      }),
    );
  assert.equal(
    (
      await send("http://localhost:3000/api/workflow", {
        host: "localhost:3000",
        origin: "https://evil.example",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await send("http://example.com/api/workflow", {
        host: "example.com",
        origin: "http://example.com",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await send("http://localhost:3000/api/workflow", {
        host: "localhost:3000",
        origin: "http://localhost:3000",
        "x-forwarded-host": "localhost",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await send(
        "http://localhost:3000/api/workflow",
        { host: "localhost:3000", origin: "http://localhost:3000" },
        "invalid",
      )
    ).status,
    400,
  );
  process.env.APS_UI_READ_ONLY = "1";
  assert.equal(
    (
      await send("http://localhost:3000/api/workflow", {
        host: "localhost:3000",
        origin: "http://localhost:3000",
      })
    ).status,
    403,
  );
});

test("localhost writes reject legacy-unbound success, unsafe identity and stale selected versions", async (t) => {
  const root = path.resolve(`.workflow-api-${randomUUID()}`);
  const product = path.join(root, "product-line/line/variant/default/model");
  mkdirSync(product, { recursive: true });
  const previous = process.env.APS_STUDIO_ROOT;
  process.env.APS_STUDIO_ROOT = root;
  t.after(() => {
    if (previous === undefined) delete process.env.APS_STUDIO_ROOT;
    else process.env.APS_STUDIO_ROOT = previous;
    rmSync(root, { recursive: true, force: true });
  });
  writeFileSync(
    path.join(product, "product.yaml"),
    "slug: model\nname: Model\n",
  );
  writeFileSync(path.join(product, "workflow.yaml"), "product: model\n");
  const readiness = await getWorkflowReadiness("line/default/model");
  assert.equal(readiness.binding, "unbound");
  const send = (body: unknown) =>
    workflowPost(
      new Request("http://localhost:3000/api/workflow", {
        method: "POST",
        headers: {
          host: "localhost:3000",
          origin: "http://localhost:3000",
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      }),
    );
  const input = {
    productId: "line/default/model",
    version: "v1",
    expectedState: readiness.stateToken,
    action: "advance",
  };
  assert.equal((await send(input)).status, 403);
  assert.equal(
    (await send({ ...input, productId: "../default/model" })).status,
    400,
  );
  writeFileSync(
    path.join(product, "workflow.yaml"),
    "product: model\nactive_version: v1\nversion_states:\n  v1:\n    current_stage: brief\n    approvals: {}\n    blockers: []\n    physical_print_status: pending\n    history: []\n",
  );
  const stale = await send(input);
  assert.equal(stale.status, 409, await stale.text());
  assert.equal(
    (
      await send({
        ...input,
        expectedState: (await getWorkflowReadiness("line/default/model"))
          .stateToken,
        action: "release",
        confirm: false,
      })
    ).status,
    400,
  );
  mkdirSync(path.join(product, "export/stl/v1"), { recursive: true });
  writeFileSync(path.join(product, "export/stl/v1/model-v1.stl"), "mesh");
  writeFileSync(
    path.join(product, "versions.yaml"),
    JSON.stringify({
      schema_version: "1.0",
      product: "model",
      versions: [
        {
          id: "v1",
          name: "First",
          order: 1,
          groups: ["model-v1"],
          primary_group: "model-v1",
        },
      ],
    }),
  );
  writeFileSync(
    path.join(product, "groups.yaml"),
    JSON.stringify({
      product: "model",
      groups: [
        {
          id: "model-v1",
          name: "Model",
          revision: "v1",
          package: "package/v1/model-v1.3mf",
          materials: [
            { id: "body", name: "Body", color: "#ffffff", material: "pla" },
          ],
          parts: [
            {
              id: "body",
              name: "Body",
              quantity: 1,
              meshes: [
                {
                  asset: "export/stl/v1/model-v1.stl",
                  material: "body",
                  sha256: createHash("sha256").update("mesh").digest("hex"),
                },
              ],
            },
          ],
        },
      ],
    }),
  );
  const current = {
    ...input,
    expectedState: (await getWorkflowReadiness("line/default/model"))
      .stateToken,
  };
  const success = await send(current);
  assert.equal(
    success.status,
    200,
    success.status !== 200 ? await success.text() : "",
  );
  assert.equal((await success.json()).readiness.state.current_stage, "design");
  assert.equal((await send(current)).status, 409);
  assert.equal(
    (
      await send({
        ...current,
        version: "v2",
        expectedState: (await getWorkflowReadiness("line/default/model"))
          .stateToken,
      })
    ).status,
    409,
  );
});
